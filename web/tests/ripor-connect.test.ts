/**
 * Ripor en el servidor sin abrir la consola del navegador: el botón de favoritos real (corre en una página simulada de ripor.co),
 * el servidor y el CLI reales, y un Ripor con la rotación de tokens de Supabase. También el enlace de Google Chat por persona y
 * por equipo, y que la sesión se mantiene viva sola.
 */
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { AUTH_COOKIE, fakeSupabase } from "../../tests/support/supabase.js";
import { MSG } from "../shared/messages.js";
import { cli } from "../server/linky/workspace.js";
import { createKeepRipor } from "../server/puente/keepRipor.js";
import { createConnectors } from "../server/linky/connectors.js";
import { cleanup, runCleanup, walk } from "./e2e/day.js";
import { FAST, HOST, addMember, bootstrapAdmin, makeApp, type Browser } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const ORIGEN = "https://linky.prueba.co", ANA = "ana@empresa.co";
vi.setConfig({ testTimeout: 180_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

/** ripor.co por HTTP, sobre el doble de Supabase. */
async function startRipor(auth: ReturnType<typeof fakeSupabase>) {
  const down = { on: false };
  const visit = auth.ripor();
  const server = createServer((req, res) => {
    if (down.on) return void res.socket?.destroy();
    void visit(req.url!, { headers: { cookie: req.headers.cookie ?? "" } }).then(async (r) => res.writeHead(r.status, Object.fromEntries(r.headers)).end(await r.text()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => void server.close(() => r())));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, down };
}

async function setup(backend: (typeof BACKENDS)[number], opts: Parameters<typeof fakeSupabase>[0] = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-ripor-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const netLog = path.join(dir, "red.jsonl");
  const auth = fakeSupabase({ email: ANA, ...opts });
  const ripor = await startRipor(auth);
  const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: ORIGEN }, FAST, true, {
    workspaces: (base) => ({
      ...base,
      forUser(u) {
        const ws = base.forUser(u);
        Object.assign(ws.env, { NODE_OPTIONS: `--import=${GUARD}`, LINKY_TEST_NET_MAP: JSON.stringify({ "https://ripor.co": ripor.url }), LINKY_TEST_NET_LOG: netLog });
        return ws;
      },
    }),
  });
  const admin = await bootstrapAdmin(a);
  const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
  const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
  const net = () => { try { return readFileSync(netLog, "utf8"); } catch { return ""; } };
  return { a, admin, ana, user, auth, ripor, ws, net };
}
type Server = Awaited<ReturnType<typeof setup>>["a"];
const button = async (p: Browser) => String((await p.req("POST", "/api/connectors/ripor/button")).body.boton);

/** Pulsa el botón en una página con esas cookies. `csp`: la página no deja usar fetch (queda el formulario). */
async function press(a: Server, boton: string, cookies: Record<string, string>, opts: { host?: string; csp?: boolean } = {}) {
  const jar = new Map(Object.entries(cookies));
  const alerts: string[] = [];
  let went = "", formPage = "";
  const post = (url: string, body: string, headers: Record<string, string>) => {
    expect(url).toBe(`${ORIGEN}/api/puente/ripor`); // la dirección exacta, sin nada más
    return a.app.inject({ method: "POST", url: "/api/puente/ripor", headers: { host: HOST, origin: "https://ripor.co", "content-type": "application/x-www-form-urlencoded", ...headers }, payload: body });
  };
  let busy: Promise<unknown> = Promise.resolve();
  const el = (): Record<string, unknown> => ({ kids: [] as Array<{ name: string; value: string }>, appendChild(x: never) { (this.kids as unknown[]).push(x); }, submit() { const body = new URLSearchParams((this.kids as Array<{ name: string; value: string }>).map((k) => [k.name, k.value])).toString(); busy = post(String(this.action), body, { "sec-fetch-mode": "navigate" }).then((r) => void (formPage = r.body)); } });
  const ctx = {
    alert: (s: string) => void alerts.push(s),
    location: { hostname: opts.host ?? "ripor.co", set href(u: string) { went = u; } },
    encodeURIComponent, decodeURIComponent, Promise,
    document: {
      get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join("; "); },
      set cookie(s: string) { const [pair] = s.split(";"); const k = pair.slice(0, pair.indexOf("=")); if (/max-age=0/.test(s)) jar.delete(k); else jar.set(k, pair.slice(pair.indexOf("=") + 1)); },
      createElement: el, body: { appendChild: () => undefined },
    },
    fetch: (url: string, init: { body: string; headers: Record<string, string>; credentials: string }) => {
      expect(init.credentials).toBe("omit");
      if (opts.csp) return Promise.reject(new TypeError("Failed to fetch"));
      const p = post(url, init.body, init.headers).then((r) => {
        expect(r.headers["access-control-allow-origin"]).toBe("https://ripor.co");
        return { ok: r.statusCode === 200, json: async () => r.json() };
      });
      busy = p;
      return p;
    },
  };
  vm.runInNewContext(decodeURIComponent(boton.slice("javascript:".length)), ctx);
  for (let i = 0; i < 4; i++) {
    await busy;
    await new Promise((r) => setTimeout(r, 10));
  }
  return { alerts, went, formPage, jar };
}

describe.each(BACKENDS)("conectar Ripor con un clic (%s)", (backend) => {
  it("entrega la sesión una sola vez, la quita del navegador y queda cifrada, solo a nombre de esa persona", async () => {
    const { a, ana, user, auth, ws, net } = await setup(backend);
    const session = auth.signIn();
    const boton = await button(ana);
    expect(boton).not.toMatch(/\s/);
    const jar = { [AUTH_COOKIE]: session, _ga: "analitica-de-terceros" };

    expect((await press(a, boton, jar, { host: "ejemplo.co" })).alerts[0]).toMatch(/estando en ripor\.co/);
    expect((await press(a, boton, { _ga: "x" })).alerts[0]).toMatch(/No encuentro tu sesión/);

    const ok = await press(a, boton, jar);
    expect(ok.alerts).toEqual([expect.stringMatching(/^Listo: Ripor quedó conectado/)]);
    expect(ok.went).toBe("https://ripor.co/");
    expect([...ok.jar.keys()]).toEqual(["_ga"]); // Linky queda con la sesión; el navegador, sin ella
    expect((await cli(ws, ["ripor", "session"])).json).toMatchObject({ present: true, authCookies: 1, email: ANA, backend: "vault" });
    for (const f of walk(a.t.dir)) expect(readFileSync(f).includes(session), f).toBe(false);

    // Usado otra vez: no conecta nada y la sesión vuelve al navegador como estaba.
    const again = await press(a, boton, { [AUTH_COOKIE]: auth.signIn() });
    expect(again.alerts).toEqual([MSG.riporCode]);
    expect(again.jar.has(AUTH_COOKIE)).toBe(true);

    // Si la página no permite fetch, el formulario hace lo mismo y responde una página.
    const form = await press(a, await button(ana), { [AUTH_COOKIE]: auth.signIn() }, { csp: true });
    expect(form.formPage).toContain("Ripor quedó conectado con Linky");

    const audit = (await a.store.auditEntries(20)).filter((e) => e.action === "connector.ripor.connect" && e.userId === user.id);
    expect(audit.map((e) => e.detail)).toEqual(["ok", "ok"]);
    expect(net()).toBe("");
  });

  it("rechaza la sesión de otra cuenta, otro origen, códigos ajenos y lo que no es una sesión", async () => {
    const { a, admin, ana, ws } = await setup(backend, { email: "otra@empresa.co" });
    const auth = fakeSupabase({ email: "otra@empresa.co" });
    const wrong = await press(a, await button(ana), { [AUTH_COOKIE]: auth.signIn() });
    expect(wrong.alerts[0]).toMatch(/es de otra@empresa\.co/);
    expect((await cli(ws, ["ripor", "session"])).json).toMatchObject({ present: false });

    const code = /codigo=.*?encodeURIComponent\('([^']+)'\)/.exec(decodeURIComponent(await button(ana)))![1];
    const post = (origin: string | undefined, codigo: string, sesion: string) => a.app.inject({ method: "POST", url: "/api/puente/ripor", headers: { host: HOST, "content-type": "application/x-www-form-urlencoded", ...(origin ? { origin } : {}) }, payload: new URLSearchParams({ codigo, sesion }).toString() });
    expect((await post("https://evil.co", code, `${AUTH_COOKIE}=x`)).statusCode).toBe(403);
    expect((await post(undefined, code, `${AUTH_COOKIE}=x`)).statusCode).toBe(403);
    const { user: luis } = await addMember(a, admin, "luis@empresa.co", "Luis Gómez");
    expect((await post("https://ripor.co", `${luis.id}.${code.split(".")[1]}`, `${AUTH_COOKIE}=xxxxxxxxxxxxxxxxxxxxxxxx`)).statusCode).toBe(409);
    expect((await post("https://ripor.co", code, "_ga=algo-que-no-es-una-sesion")).json()).toMatchObject({ intacta: true });
  });

  it("se mantiene viva sola por semanas; si vence de verdad, avisa una vez y no abre un navegador", async () => {
    const { a, ana, user, auth, ripor, ws, net } = await setup(backend);
    await press(a, await button(ana), { [AUTH_COOKIE]: auth.signIn() });
    const sent: string[] = [];
    const keep = createKeepRipor({ store: a.store, workspaceFor: (u) => a.workspaces.forUser(u), connectors: createConnectors(), notices: { send: async (_id, _k, b) => void sent.push(b.title) }, on: true });
    const day = 24 * 3600_000;
    expect((await keep.pass(Date.now()))[user.id]).toBe("viva");
    expect((await keep.pass(Date.now() + 60_000))[user.id]).toBeUndefined(); // ya le tocó hoy
    ripor.down.on = true;
    expect((await keep.pass(Date.now() + 2 * day))[user.id]).toBe("sin_respuesta");
    expect(sent).toEqual([]); // una caída no es un vencimiento
    ripor.down.on = false;
    expect((await keep.pass(Date.now() + 4 * day))[user.id]).toBe("viva");

    // Una sesión que Ripor ya no acepta no se guarda; y la buena, cerrada desde otro lado, sí venció.
    const dead = fakeSupabase({ email: ANA }).signIn();
    await cli(ws, ["ripor", "logout"]);
    expect((await ana.req("POST", "/api/connectors/ripor/session", { session: `${AUTH_COOKIE}=${dead}` })).status).toBe(422);
    const good = auth.signIn();
    expect((await ana.req("POST", "/api/connectors/ripor/session", { session: `${AUTH_COOKIE}=${good}` })).status).toBe(200);
    auth.kill((JSON.parse(Buffer.from(good.slice(7), "base64url").toString("utf8")) as { refresh_token: string }).refresh_token);
    expect((await keep.pass(Date.now() + 8 * day))[user.id]).toBe("vencida");
    expect((await keep.pass(Date.now() + 10 * day))[user.id]).toBe("vencida");
    expect(sent).toEqual(["Vuelve a conectar Ripor"]);
    const month = await cli(ws, ["ripor", "session", "--check"]);
    expect(month.text).toContain("vuelve a conectarla en Conectores › Ripor");
    expect(net()).not.toContain("browser");
  });

  it("Google Chat por el enlace del espacio: el de la persona o el de su líder, cifrado y nunca devuelto", async () => {
    const { a, admin, ana, user } = await setup(backend);
    const { browser: lider, user: jefe } = await addMember(a, admin, "lider@empresa.co", "Persona Líder", "203.0.113.12", { role: "lider" });
    const key = "llave-" + "de-espacio-9";
    const enlace = `https://chat.googleapis.com/v1/spaces/AAAA/messages?key=${key}&token=${key}`;
    expect((await lider.req("PUT", "/api/connectors/chat/space", { enlace: "https://evil.co/v1/spaces/A/messages?key=a&token=b", nombre: "x" })).body.error).toBe(MSG.chatLink);
    expect((await lider.req("PUT", "/api/connectors/chat/space", { enlace, nombre: "Equipo de Datos", equipo: true })).status).toBe(200);
    expect((await ana.req("GET", "/api/connectors/chat/space")).body).toEqual({ espacio: null, puedeCompartir: false });
    await a.store.updateUser(user.id, { leaderId: jefe.id });
    // Elegirlo no basta: lo que comparte con su equipo llega cuando él lo confirma.
    expect((await ana.req("GET", "/api/connectors/chat/space")).body).toEqual({ espacio: null, puedeCompartir: false });
    expect((await ana.req("PUT", `/api/me/team/${user.id}`, { esDeMiEquipo: true })).status).toBe(409);
    expect((await lider.req("PUT", `/api/me/team/${user.id}`, { esDeMiEquipo: true })).status).toBe(200);
    const mine = await ana.req("GET", "/api/connectors/chat/space");
    expect(mine.body).toEqual({ espacio: { nombre: "Equipo de Datos", propio: false, equipo: true }, puedeCompartir: false });
    expect((await ana.req("GET", "/api/connectors/chat?force=1")).body).toMatchObject({ state: "connected", account: "Equipo de Datos" });
    const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
    const draft = await cli(ws, ["chat", "draft", "--text", "Inicio de jornada"]);
    expect(draft.json).toMatchObject({ destino: "Equipo de Datos", mostrarAlUsuario: "*Ana Pérez*\nInicio de jornada" });
    expect(`${mine.raw}${draft.text}`).not.toContain(key);
    for (const f of walk(a.t.dir)) expect(readFileSync(f).includes(key), f).toBe(false);
    expect((await lider.req("DELETE", "/api/connectors/chat/space")).status).toBe(200);
    expect((await ana.req("GET", "/api/connectors/chat/space")).body).toMatchObject({ espacio: null });
  });
});
