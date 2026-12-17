/**
 * Conectar Ripor con un clic desde ripor.co: un botón para la barra de favoritos, hecho para esta persona y para una sola vez.
 *
 * Al pulsarlo en ripor.co toma las cookies `sb-…-auth-token` (las de Supabase, que la página puede leer: @supabase/ssr las crea
 * con httpOnly en false), las borra de ese navegador y las envía a la dirección exacta de Linky con el código de un solo uso.
 * Van en el cuerpo de la petición, nunca en la dirección.
 *
 * Borrarlas del navegador es lo que deja a Linky con su propia sesión. Supabase cambia el token de renovación en cada uso y
 * cierra la sesión si uno viejo se vuelve a usar: con dos dueños, el segundo en renovar cerraría la del otro. Borrar las cookies
 * no es «cerrar sesión» (eso sí la anularía para los dos): la persona vuelve a entrar a Ripor y recibe una sesión distinta.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { RIPOR_EXPECT_EMAIL_ENV, RIPOR_ORIGIN, RIPOR_SESSION_INPUT_ENV, extractAuthCookiesFromPaste } from "../../../agent/lib/ripor/http/session.js";
import { MSG } from "../../shared/messages.js";
import { PUENTE, SheetSchemas } from "../../shared/puente.js";
import { cliError } from "../linky/cliError.js";
import { cli, type Workspace } from "../linky/workspace.js";
import { randomToken, sha256 } from "../security/crypto.js";
import type { Store, UserRow } from "../store/db.js";

const ROUTE = "/api/puente/ripor";

/** El botón. `origen` y `codigo` salen del servidor (sin comillas ni espacios posibles). */
export function riporButton(origen: string, codigo: string): string {
  const js = `(function(){
if(location.hostname!=='ripor.co'){alert('Pulsa este botón estando en ripor.co, con tu sesión abierta.');return}
var c=document.cookie.split('; ').filter(function(x){return/^sb-[a-z0-9]+-auth-token(\\.\\d+)?=/i.test(x)});
if(!c.length){alert('No encuentro tu sesión de Ripor. Inicia sesión en ripor.co y pulsa el botón otra vez. Si se repite, usa la otra forma que aparece en Linky.');return}
var pon=function(x,v){document.cookie=x.split('=')[0]+'='+(v?x.slice(x.indexOf('=')+1)+';max-age=34560000':';max-age=0')+';path=/;samesite=lax;secure'};
c.forEach(function(x){pon(x,false)});
var d='codigo='+encodeURIComponent('${codigo}')+'&sesion='+encodeURIComponent(c.join('; '));
var listo=function(){alert('Listo: Ripor quedó conectado con Linky. Para seguir usando Ripor aquí, vuelve a iniciar sesión: será otra sesión, aparte de la de Linky.');location.href='https://ripor.co/'};
fetch('${origen}${ROUTE}',{method:'POST',credentials:'omit',headers:{'content-type':'application/x-www-form-urlencoded'},body:d}).then(function(r){return r.json().then(function(j){if(r.ok)return listo();if(j.intacta)c.forEach(function(x){pon(x,true)});alert(j.error||'No se pudo conectar.')})}).catch(function(){
var f=document.createElement('form');f.method='POST';f.action='${origen}${ROUTE}';f.target='_blank';
d.split('&').forEach(function(p){var i=document.createElement('input');i.type='hidden';i.name=p.split('=')[0];i.value=decodeURIComponent(p.slice(p.indexOf('=')+1));f.appendChild(i)});
document.body.appendChild(f);f.submit()})
})()`;
  return `javascript:${encodeURIComponent(js.replace(/\n/g, ""))}`;
}

const escaped = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function registerRiporHandOff(app: FastifyInstance, deps: { store: Store; origin: string; workspaceFor: (u: UserRow) => Workspace; onChange: (u: UserRow) => void }) {
  const { store } = deps;
  const connected = new Map<string, number>();
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: "1 minute" } });

  app.post("/api/connectors/ripor/button", { config: limit(10) }, async (req) => {
    const code = `${req.user!.id}.${randomToken()}`;
    await store.putConnectCode(req.user!.id, "ripor", sha256(code), Date.now() + PUENTE.codeMs);
    return { boton: riporButton(deps.origin, code), minutos: PUENTE.codeMs / 60_000, desde: Date.now() };
  });
  /** Lo pregunta la pantalla mientras espera: no revisa Ripor, solo si el botón ya entregó la sesión. */
  app.get<{ Querystring: { desde?: string } }>("/api/connectors/ripor/button", { config: limit(60) }, async (req) => ({ conectado: (connected.get(req.user!.id) ?? 0) >= Number(req.query.desde ?? Infinity) }));

  // Sin cookies de Linky: la autoriza el código. Solo se responde a la página de ripor.co (o a un formulario suyo).
  void app.register(async (scope) => {
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
    scope.post(ROUTE, { config: { ...limit(30), ownKey: true as const } }, async (req, reply) => {
      const page = req.headers["sec-fetch-mode"] === "navigate";
      reply.header("Access-Control-Allow-Origin", RIPOR_ORIGIN).header("Vary", "Origin").header("Cache-Control", "no-store");
      const answer = (r: FastifyReply, code: number, body: { ok?: true; error?: string; intacta?: boolean }) =>
        page
          ? r.code(code).type("text/html; charset=utf-8").send(`<!doctype html><meta name="viewport" content="width=device-width"><title>Linky</title><h1>${body.ok ? "Listo" : "No se pudo conectar"}</h1><p>${escaped(body.ok ? "Ripor quedó conectado con Linky. Ya puedes cerrar esta pestaña y volver a iniciar sesión en Ripor." : body.error!)}</p>`)
          : r.code(code).send(body);
      if (req.headers.origin !== RIPOR_ORIGIN) return answer(reply, 403, { error: MSG.origin, intacta: true });
      const p = SheetSchemas.riporHandOff.safeParse(req.body);
      const userId = p.success ? p.data.codigo.split(".")[0] : "";
      if (!p.success || !(await store.takeConnectCode(userId, "ripor", sha256(p.data.codigo)))) return answer(reply, 409, { error: MSG.riporCode, intacta: true });
      const user = await store.userById(userId);
      if (!user || user.disabledAt) return answer(reply, 409, { error: MSG.riporCode, intacta: true });
      let session: string;
      try {
        session = Object.entries(extractAuthCookiesFromPaste(p.data.sesion)).map(([k, v]) => `${k}=${v}`).join("; ");
      } catch {
        return answer(reply, 400, { error: "Lo que llegó no es una sesión de Ripor.", intacta: true });
      }
      const r = await cli(deps.workspaceFor(user), ["ripor", "login", "--paste"], { timeoutMs: 60_000, env: { [RIPOR_SESSION_INPUT_ENV]: session, ...(user.email ? { [RIPOR_EXPECT_EMAIL_ENV]: user.email } : {}) } });
      await store.audit(user.id, "connector.ripor.connect", r.ok ? "ok" : "error");
      deps.onChange(user);
      if (r.ok) connected.set(user.id, Date.now());
      return r.ok ? answer(reply, 200, { ok: true }) : answer(reply, 422, { error: cliError(r.text) });
    });
  });
}
