/**
 * Acceso a la web.
 * - Modo single (equipo de la persona): se entra directo, sin contraseña. La sesión de la dueña se crea sola. Es
 *   seguro porque el servidor solo escucha en loopback y se valida el Host (bloquea DNS rebinding).
 * - Modo multi: cada persona entra con su correo y su contraseña (argon2id, ver password.ts). Las cuentas las crea un
 *   admin; la persona fija su contraseña con un enlace de un solo uso.
 * - Bloqueo progresivo por intentos fallidos, por cuenta y por IP (ver accounts.ts); el mensaje de error es el mismo
 *   exista o no la cuenta, y el tiempo de respuesta también.
 * - Sesión en cookie httpOnly + SameSite=Strict + Secure; en la base solo quedan el hash del id y el del CSRF. Se rota
 *   al iniciar sesión y al cambiar la contraseña, vence a los 7 días y se cierra tras 12 h sin uso (configurable).
 * - Toda petición que cambia algo exige el encabezado CSRF de la sesión y un Origin permitido.
 * - Autorización por rol en cada ruta: `config: { role: "admin" }` deja pasar solo a admin (y a la dueña del equipo).
 */
import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MSG } from "../../shared/messages.js";
import { passwordMessage, passwordProblem } from "../../shared/password.js";
import { Schemas, firstError } from "../../shared/schemas.js";
import type { Config } from "../config.js";
import type { Store, UserRow } from "../store/db.js";
import { THROTTLE_KEEP_MS } from "../store/types.js";
import { LOCKOUT, accountKey, ipKey, isAdmin, lockMs } from "./accounts.js";
import { randomToken, safeEqual, sha256 } from "./crypto.js";
import { PASSWORD_PARAMS, dummyHash, hashPassword, needsRehash, verifyPassword, type Argon2Params } from "./password.js";

export const SESSION_COOKIE = "linky_sid";
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PUBLIC = new Set(["/api/health", "/api/auth/login", "/api/auth/accept"]);

declare module "fastify" {
  interface FastifyRequest {
    user?: UserRow;
    csrf?: string;
    sessionHash?: string;
  }
  interface FastifyContextConfig {
    /** Rol mínimo de la ruta. Sin él, basta con tener sesión. */
    role?: "admin";
  }
}

/** El CSRF se deriva del id de sesión: la base guarda solo su hash y nunca puede entregarlo. */
export const csrfFor = (sid: string) => createHmac("sha256", sid).update("linky-web/csrf/v1").digest("base64url");

export function createAuth(config: Config, store: Store, opts: { passwordParams?: Argon2Params } = {}) {
  const allowedHosts = new Set([...config.origins].map((o) => new URL(o).host));
  const params = opts.passwordParams ?? PASSWORD_PARAMS;
  let dummy: Promise<string> | null = null;
  const dummyOnce = () => (dummy ??= dummyHash(params));
  const multi = config.tenancy === "multi";

  function cookieOptions(maxAgeMs: number) {
    return { path: "/", httpOnly: true, sameSite: "strict" as const, secure: true, maxAge: Math.floor(maxAgeMs / 1000) };
  }

  /** Sesión nueva (id nuevo: la anterior del navegador, si había, se borra). */
  async function startSession(reply: FastifyReply, userId: string, previousHash?: string | null) {
    if (previousHash) await store.deleteSession(previousHash);
    const sid = randomToken();
    const csrf = csrfFor(sid);
    const hash = sha256(sid);
    await store.createSession(hash, userId, sha256(csrf), config.sessionMs);
    reply.setCookie(SESSION_COOKIE, sid, cookieOptions(config.sessionMs));
    return { hash, csrf };
  }

  const cookieHash = (req: FastifyRequest) => {
    const sid = req.cookies[SESSION_COOKIE];
    return sid ? sha256(sid) : null;
  };

  /** Suma un fallo a la llave y la bloquea si llegó al umbral. Devuelve la duración del bloqueo (0 si no hay). */
  async function fail(key: string, threshold: number) {
    const n = await store.addFailure(key, THROTTLE_KEEP_MS);
    const ms = lockMs(n, threshold);
    if (ms) await store.lockThrottle(key, Date.now() + ms);
    return ms;
  }

  async function lockedFor(keys: string[]) {
    const rows = await Promise.all(keys.map((k) => store.throttle(k)));
    const until = Math.max(0, ...rows.map((r) => r?.lockedUntil ?? 0));
    return until > Date.now() ? until - Date.now() : 0;
  }

  const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));
  const locked = (reply: FastifyReply, ms: number) => reply.code(429).send({ error: MSG.loginLocked(minutes(ms)), code: "locked" });
  const badRequest = (reply: FastifyReply, message: string, code = 400) => reply.code(code).send({ error: message });

  function register(app: FastifyInstance) {
    app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
      // Solo los nombres de host esperados: una página externa que apunte su dominio a 127.0.0.1 no entra.
      const host = req.headers.host ?? "";
      if (!allowedHosts.has(host) && !(config.dev && host.endsWith(":5173"))) return reply.code(421).send({ error: MSG.host });
      const url = req.url.split("?")[0];
      if (!url.startsWith("/api/")) return;
      if (UNSAFE.has(req.method)) {
        const origin = req.headers.origin;
        if (!origin || !config.origins.has(origin)) return reply.code(403).send({ error: MSG.origin, code: "origin" });
      }
      if (PUBLIC.has(url)) return;
      const sid = req.cookies[SESSION_COOKIE];
      let hash = sid ? sha256(sid) : null;
      let session = hash ? await store.session(hash, config.idleMs) : null;
      let user = session ? await store.userById(session.userId) : null;
      if (session && (!user || user.disabledAt)) {
        await store.deleteSession(hash!);
        session = null;
        user = null;
      }
      let csrf = sid && session ? csrfFor(sid) : null;
      // Modo single: la dueña del equipo entra directo.
      if (!session && req.method === "GET" && !multi) {
        const owner = await store.owner();
        if (owner && !owner.disabledAt) {
          const created = await startSession(reply, owner.id, hash);
          hash = created.hash;
          csrf = created.csrf;
          user = owner;
          session = { userId: owner.id, csrfHash: sha256(created.csrf), expiresAt: Date.now() + config.sessionMs, lastSeen: Date.now() };
        }
      }
      if (!session || !user || !hash || !csrf) {
        return reply.code(401).send(multi ? { error: MSG.loginRequired, code: "login" } : { error: MSG.session, code: "session" });
      }
      if (UNSAFE.has(req.method)) {
        const sent = req.headers["x-linky-csrf"];
        if (typeof sent !== "string" || !safeEqual(sha256(sent), session.csrfHash)) return reply.code(403).send({ error: MSG.csrf, code: "csrf" });
      }
      if (req.routeOptions.config?.role === "admin" && !isAdmin(user)) {
        await store.audit(user.id, "auth.forbidden", url.replace(/[0-9a-f-]{36}/gi, ":id").slice(0, 200));
        return reply.code(403).send({ error: MSG.forbidden, code: "forbidden" });
      }
      req.user = user;
      req.csrf = csrf;
      req.sessionHash = hash;
    });

    // ---- inicio de sesión (modo multi)
    app.post("/api/auth/login", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!multi) return badRequest(reply, MSG.loginLocal, 409);
      const r = Schemas.login.safeParse(req.body);
      if (!r.success) return badRequest(reply, firstError(r.error));
      const { email, password } = r.data;
      const aKey = accountKey(email);
      const iKey = ipKey(req.ip);
      const user = await store.userByEmail(email);
      const wait = await lockedFor([aKey, iKey]);
      if (wait) {
        await store.audit(user?.id ?? null, "auth.login.blocked", `${minutes(wait)} min`);
        return locked(reply, wait);
      }
      const stored = user ? await store.passwordHash(user.id) : null;
      // Se verifica siempre (con un hash de relleno si no hay cuenta): el tiempo no revela si existe.
      const match = await verifyPassword(password, stored ?? (await dummyOnce()));
      if (!match || !user || !stored || user.disabledAt) {
        const lock = Math.max(await fail(aKey, LOCKOUT.account), await fail(iKey, LOCKOUT.ip));
        const why = !user ? "cuenta desconocida" : user.disabledAt ? "cuenta desactivada" : !stored ? "sin contraseña" : "contraseña";
        await store.audit(user?.id ?? null, "auth.login.failed", lock ? `${why}; bloqueo ${minutes(lock)} min` : why);
        if (lock) return locked(reply, lock);
        return reply.code(401).send({ error: MSG.loginFailed, code: "credentials" });
      }
      await store.clearThrottle(aKey);
      if (needsRehash(stored, params)) await store.setPassword(user.id, await hashPassword(password, params));
      const s = await startSession(reply, user.id, cookieHash(req));
      await store.audit(user.id, "auth.login.ok");
      return { ok: true, csrf: s.csrf };
    });

    // ---- activar la cuenta o fijar una contraseña nueva con el enlace de un solo uso
    app.post("/api/auth/accept", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!multi) return badRequest(reply, MSG.loginLocal, 409);
      const r = Schemas.acceptInvite.safeParse(req.body);
      if (!r.success) return badRequest(reply, firstError(r.error));
      const tokenHash = sha256(r.data.token);
      const userId = await store.inviteUser(tokenHash);
      const user = userId ? await store.userById(userId) : null;
      if (!user || user.disabledAt) return badRequest(reply, MSG.inviteInvalid);
      const problem = passwordProblem(r.data.password, user);
      if (problem) return badRequest(reply, passwordMessage(problem));
      const hash = await hashPassword(r.data.password, params);
      if ((await store.consumeInvite(tokenHash)) !== user.id) return badRequest(reply, MSG.inviteInvalid);
      await store.setPassword(user.id, hash);
      if (user.email) await store.clearThrottle(accountKey(user.email));
      await store.deleteSessions(user.id);
      const s = await startSession(reply, user.id, cookieHash(req));
      await store.audit(user.id, "auth.password.set", "enlace");
      return { ok: true, csrf: s.csrf };
    });

    // ---- cambiar la contraseña (cierra las demás sesiones y rota la actual)
    app.post("/api/auth/password", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
      const user = req.user!;
      if (!multi) return badRequest(reply, MSG.loginLocal, 409);
      const r = Schemas.changePassword.safeParse(req.body);
      if (!r.success) return badRequest(reply, firstError(r.error));
      const aKey = accountKey(user.email ?? user.id);
      const wait = await lockedFor([aKey]);
      if (wait) return locked(reply, wait);
      const stored = await store.passwordHash(user.id);
      if (!stored || !(await verifyPassword(r.data.current, stored))) {
        const lock = await fail(aKey, LOCKOUT.account);
        await store.audit(user.id, "auth.password.failed", lock ? `bloqueo ${minutes(lock)} min` : undefined);
        if (lock) return locked(reply, lock);
        return badRequest(reply, MSG.passwordWrong);
      }
      const problem = passwordProblem(r.data.next, user);
      if (problem) return badRequest(reply, passwordMessage(problem));
      await store.setPassword(user.id, await hashPassword(r.data.next, params));
      await store.clearThrottle(aKey);
      const closed = await store.deleteSessions(user.id, req.sessionHash);
      const s = await startSession(reply, user.id, req.sessionHash);
      await store.audit(user.id, "auth.password.changed", `${closed} sesiones cerradas`);
      return { ok: true, csrf: s.csrf };
    });

    // ---- cerrar sesión: la actual o todas
    app.post("/api/auth/logout", async (req, reply) => {
      if (req.sessionHash) await store.deleteSession(req.sessionHash);
      await store.audit(req.user!.id, "auth.logout");
      reply.clearCookie(SESSION_COOKIE, { path: "/" });
      return { ok: true };
    });

    app.post("/api/auth/logout-all", async (req, reply) => {
      const n = await store.deleteSessions(req.user!.id);
      await store.audit(req.user!.id, "auth.logout.all", `${n} sesiones`);
      reply.clearCookie(SESSION_COOKIE, { path: "/" });
      return { ok: true, closed: n };
    });
  }

  return { register };
}
