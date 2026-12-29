/**
 * «Continuar con Google» (OAuth con PKCE) para el servidor del área, donde no se puede abrir una ventana de Google.
 *
 * 1. `start`: crea el estado y el verificador de un solo uso de esta persona y devuelve la dirección de Google.
 * 2. Google devuelve a la persona a la página de Linky con un código. La interfaz lo entrega a `finish` con su sesión y
 *    su CSRF: ninguna visita desde fuera conecta nada, y un código de otra persona no coincide con su estado.
 *    Con `extra`, el permiso es de una cuenta adicional de solo lectura: se guarda aparte y la principal no cambia.
 * 3. El CLI de la persona cambia el código por el permiso y lo guarda cifrado en su bóveda. Aquí no queda nada.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { GOOGLE_CODE_INPUT_ENV, GOOGLE_SCOPES } from "../../agent/lib/google/oauth.js";
import { MSG } from "../shared/messages.js";
import { Schemas } from "../shared/schemas.js";
import type { Config } from "./config.js";
import { bad, parse } from "./http.js";
import { cliError } from "./linky/cliError.js";
import type { Connectors } from "./linky/connectors.js";
import { cli, type createWorkspaces } from "./linky/workspace.js";
import type { Store } from "./store/db.js";

const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });
/** Tiempo para elegir la cuenta y aceptar en Google. */
const KEEP_MS = 10 * 60_000;
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function registerGoogleRoutes(app: FastifyInstance, deps: { config: Config; store: Store; workspaces: ReturnType<typeof createWorkspaces>; connectors: Connectors }) {
  const { config, store, workspaces, connectors } = deps;
  /** Un intento por persona: empezar otra vez reemplaza el anterior. */
  const open = new Map<string, { state: string; verifier: string; at: number; extra: boolean }>();

  app.post("/api/connectors/google/oauth/start", perMinute(10), async (req, reply) => {
    if (!config.google) return bad(reply, MSG.googleNotReady, 409);
    const body = parse(Schemas.googleStart, req.body ?? {}, reply);
    if (!body) return;
    const u = req.user!;
    for (const [id, p] of open) if (Date.now() - p.at > KEEP_MS) open.delete(id);
    const state = randomBytes(32).toString("base64url"), verifier = randomBytes(48).toString("base64url");
    open.set(u.id, { state, verifier, at: Date.now(), extra: body.extra });
    const q = new URLSearchParams({
      client_id: config.google.id,
      redirect_uri: config.google.redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent select_account",
      ...(u.email && !body.extra ? { login_hint: u.email } : {}),
      ...(config.google.domain ? { hd: config.google.domain } : {}),
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` };
  });

  app.post("/api/connectors/google/oauth/finish", perMinute(10), async (req, reply) => {
    if (!config.google) return bad(reply, MSG.googleNotReady, 409);
    const body = parse(Schemas.googleFinish, req.body, reply);
    if (!body) return;
    const u = req.user!;
    const mine = open.get(u.id);
    open.delete(u.id); // un solo uso, también si falla
    if (!mine || Date.now() - mine.at > KEEP_MS || !same(mine.state, body.state)) return bad(reply, MSG.googleExpired, 409);
    const r = await cli(workspaces.forUser(u), ["google", "connect", ...(mine.extra ? ["--extra"] : [])], { timeoutMs: 60_000, env: { [GOOGLE_CODE_INPUT_ENV]: JSON.stringify({ code: body.code, verifier: mine.verifier, redirectUri: config.google.redirectUri }) } });
    connectors.invalidate(u, "google");
    await store.audit(u.id, mine.extra ? "connector.google-extra.connect" : "connector.google.connect", r.ok ? "ok" : "error");
    if (!r.ok) return bad(reply, cliError(r.text), 422);
    return { ok: true, account: String((r.json as { cuenta?: string } | null)?.cuenta ?? ""), ...(mine.extra ? { extra: true } : {}) };
  });

  app.post("/api/connectors/google/oauth/disconnect", perMinute(10), async (req, reply) => {
    const r = await cli(workspaces.forUser(req.user!), ["google", "disconnect"], { timeoutMs: 60_000 });
    connectors.forget(req.user!, "google");
    await store.audit(req.user!.id, "connector.google.disconnect", r.ok ? "ok" : "error");
    return r.ok ? { ok: true } : bad(reply, cliError(r.text), 422);
  });
}
