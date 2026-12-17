/**
 * Acceso a la web.
 * - Cada persona entra con su correo y su contraseña (argon2id, ver password.ts). Las cuentas las crea un admin con una
 *   contraseña inicial; sin enlaces de invitación ni enlaces mágicos. Mientras la persona no la cambie, solo puede ver su
 *   sesión, cambiarla y salir.
 * - No hay registro: las cuentas las crean owner y admin. Las primeras (owner y admin), quien instala, con la herramienta
 *   de cuentas (cuentas.ts).
 * - Modo single (sin cuentas): se entra directo como owner. Solo en loopback y validando el Host (bloquea DNS rebinding).
 * - Bloqueo progresivo por intentos fallidos (ver accounts.ts); el mensaje de error es el mismo exista o no la cuenta, y el
 *   tiempo de respuesta también. Un equipo en el que la persona ya entró se cuenta aparte: un tercero no la deja por fuera.
 * - Cada intento queda registrado para el admin, y la persona recibe un aviso si alguien entra desde un equipo nuevo.
 * - Sesión en cookie httpOnly + SameSite=Strict + Secure; en la base solo quedan el hash del id y el del CSRF. Se rota
 *   al iniciar sesión y al cambiar la contraseña, vence a los 7 días y se cierra tras 12 h sin uso (configurable).
 * - Toda petición que cambia algo exige el encabezado CSRF de la sesión y un Origin permitido.
 * - Autorización por rol en cada ruta: `config: { role: "admin" }` deja pasar solo a admin (y a owner).
 */
import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MSG } from "../../shared/messages.js";
import type { LoginResult } from "../../shared/protocol.js";
import { passwordMessage, passwordProblem } from "../../shared/password.js";
import { isAdmin } from "../../shared/roles.js";
import { Schemas } from "../../shared/schemas.js";
import type { Config } from "../config.js";
import { bad, parse } from "../http.js";
import type { Store } from "../store/db.js";
import { THROTTLE_KEEP_MS } from "../store/types.js";
import { LOCKOUT, accountKey, deviceKey, deviceLabel, ipKey, lockMs, pairKey } from "./accounts.js";
import { randomToken, safeEqual, sha256 } from "./crypto.js";
import { PASSWORD_PARAMS, dummyHash, hashPassword, needsRehash, verifyPassword, type Argon2Params } from "./password.js";

export const SESSION_COOKIE = "linky_sid";
/** Reconoce un navegador en el que la persona ya entró. No da acceso a nada: solo cambia cómo se cuentan los intentos. */
export const DEVICE_COOKIE = "linky_eq";
const DEVICE_MS = 400 * 86_400_000;
/** Una persona que no existe: las consultas se hacen igual y el tiempo no la delata. */
const NOBODY = "00000000-0000-4000-8000-000000000000";
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PUBLIC = new Set(["/api/health", "/api/auth/login"]);
/** Lo único que se puede hacer con una contraseña puesta por el admin, antes de cambiarla. */
const BEFORE_CHANGE = new Set(["GET /api/session", "POST /api/auth/password", "POST /api/auth/logout", "POST /api/auth/logout-all"]);

/** El CSRF se deriva del id de sesión: la base guarda solo su hash y nunca puede entregarlo. */
export const csrfFor = (sid: string) => createHmac("sha256", sid).update("linky-web/csrf/v1").digest("base64url");

/** Publicada en internet, el navegador solo acepta estas cookies si las puso esta misma dirección (prefijo `__Host-`). */
export const cookieName = (config: Pick<Config, "published">, name: string) => (config.published ? `__Host-${name}` : name);

export type AccountNotice = { title: string; text: string; link: null };

export function createAuth(config: Config, store: Store, opts: { passwordParams?: Argon2Params } = {}) {
  const sessionCookie = cookieName(config, SESSION_COOKIE);
  const deviceCookie = cookieName(config, DEVICE_COOKIE);
  let notify: (userId: string, body: AccountNotice) => Promise<unknown> = (userId, body) => store.addNotice(userId, "cuenta", body);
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
    reply.setCookie(sessionCookie, sid, cookieOptions(config.sessionMs));
    return { hash, csrf };
  }

  const cookieHash = (req: FastifyRequest) => {
    const sid = req.cookies[sessionCookie];
    return sid ? sha256(sid) : null;
  };

  const deviceHash = (req: FastifyRequest) => {
    const id = req.cookies[deviceCookie];
    return id ? sha256(id) : null;
  };

  /** Recuerda este navegador para la persona y le avisa si es nuevo (el primero de todos no es novedad). */
  async function rememberDevice(req: FastifyRequest, reply: FastifyReply, userId: string, known: string | null) {
    if (known) return;
    const id = req.cookies[deviceCookie] ?? randomToken();
    const label = deviceLabel(req.headers["user-agent"]);
    const others = await store.countDevices(userId);
    await store.saveDevice(userId, sha256(id), label);
    reply.setCookie(deviceCookie, id, cookieOptions(DEVICE_MS));
    if (others) await notify(userId, { title: "Entraste desde un equipo nuevo", text: MSG.newDevice(label, req.ip), link: null });
  }

  /** Suma un fallo a la llave y la bloquea si llegó al umbral. Devuelve la duración del bloqueo (0 si no hay). */
  async function fail(key: string, threshold: number) {
    const n = await store.addFailure(key, THROTTLE_KEEP_MS);
    const ms = lockMs(n, threshold);
    if (ms) await store.lockThrottle(key, Date.now() + ms);
    return ms;
  }

  /** Suma un fallo a la cuenta desde direcciones nuevas: cada `spread` fallos se cierra un rato y vuelve a contar. */
  async function failSpread(key: string) {
    const n = await store.addFailure(key, THROTTLE_KEEP_MS);
    if (n % LOCKOUT.spread) return 0;
    await store.lockThrottle(key, Date.now() + LOCKOUT.spreadMs);
    return LOCKOUT.spreadMs;
  }

  async function lockedFor(keys: string[]) {
    const rows = await Promise.all(keys.map((k) => store.throttle(k)));
    const until = Math.max(0, ...rows.map((r) => r?.lockedUntil ?? 0));
    return until > Date.now() ? until - Date.now() : 0;
  }

  const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));
  const locked = (reply: FastifyReply, ms: number) => bad(reply, MSG.loginLocked(minutes(ms)), 429, { code: "locked" });

  function register(app: FastifyInstance) {
    app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
      // Solo los nombres de host esperados: una página externa que apunte su dominio a 127.0.0.1 no entra.
      const host = req.headers.host ?? "";
      if (!allowedHosts.has(host) && !(config.dev && host.endsWith(":5173"))) return bad(reply, MSG.host, 421);
      // La ruta que respondió (no la URL tal como llegó): /%61pi/… o /api//… no esquivan la sesión.
      const route = req.routeOptions.url ?? req.url.split("?")[0];
      if (!route.startsWith("/api/") && !req.url.startsWith("/api/")) return;
      // El puente de Google y el botón de Ripor no traen sesión: su ruta revisa una llave o un código de un solo uso.
      if (req.routeOptions.config?.ownKey) return;
      if (UNSAFE.has(req.method)) {
        const origin = req.headers.origin;
        if (!origin || !config.origins.has(origin)) return bad(reply, MSG.origin, 403, { code: "origin" });
      }
      if (PUBLIC.has(route)) return;
      const sid = req.cookies[sessionCookie];
      let hash = sid ? sha256(sid) : null;
      let session = hash ? await store.session(hash, config.idleMs) : null;
      let user = session ? await store.userById(session.userId) : null;
      if (session && (!user || user.disabledAt)) {
        await store.deleteSession(hash!);
        session = null;
        user = null;
      }
      let csrf = sid && session ? csrfFor(sid) : null;
      // Modo single: owner entra directo.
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
        return multi ? bad(reply, MSG.loginRequired, 401, { code: "login" }) : bad(reply, MSG.session, 401, { code: "session" });
      }
      if (UNSAFE.has(req.method)) {
        const sent = req.headers["x-linky-csrf"];
        if (typeof sent !== "string" || !safeEqual(sha256(sent), session.csrfHash)) return bad(reply, MSG.csrf, 403, { code: "csrf" });
      }
      if (multi && user.mustChangePassword && !BEFORE_CHANGE.has(`${req.method} ${route}`)) {
        return bad(reply, MSG.passwordChangeRequired, 403, { code: "password-change" });
      }
      if (req.routeOptions.config?.role === "admin" && !isAdmin(user)) {
        await store.audit(user.id, "auth.forbidden", route.slice(0, 200));
        return bad(reply, MSG.forbidden, 403, { code: "forbidden" });
      }
      req.user = user;
      req.csrf = csrf;
      req.sessionHash = hash;
    });

    // ---- inicio de sesión
    app.post("/api/auth/login", { bodyLimit: 8 * 1024, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
      if (!multi) return bad(reply, MSG.loginLocal, 409);
      const body = parse(Schemas.login, req.body, reply);
      if (!body) return;
      const { email, password } = body;
      const user = await store.userByEmail(email);
      const attempt = (result: LoginResult) => store.addLoginAttempt({ userId: user?.id ?? null, result, ip: req.ip, device: deviceLabel(req.headers["user-agent"]) });
      const device = deviceHash(req);
      const known = device && (await store.knownDevice(user?.id ?? NOBODY, device)) ? device : null;
      // Un equipo conocido responde solo por sus fallos; los demás, por los de su dirección y los de la cuenta.
      const own = known ? deviceKey(email, known) : pairKey(email, req.ip);
      const wait = await lockedFor(known ? [own] : [own, ipKey(req.ip), accountKey(email)]);
      if (wait) {
        await attempt("bloqueado");
        return locked(reply, wait);
      }
      const stored = await store.passwordHash(user?.id ?? NOBODY);
      // Se verifica siempre (con un hash de relleno si no hay cuenta): el tiempo no revela si existe.
      const match = await verifyPassword(password, stored ?? (await dummyOnce()));
      if (!match || !user || !stored || user.disabledAt) {
        const lock = Math.max(await fail(own, LOCKOUT.account), ...(known ? [] : [await fail(ipKey(req.ip), LOCKOUT.ip), await failSpread(accountKey(email))]));
        await attempt(!user ? "desconocida" : user.disabledAt ? "desactivada" : "clave");
        if (user && lock) await store.audit(user.id, "auth.login.locked", `bloqueo ${minutes(lock)} min`);
        if (lock) return locked(reply, lock);
        return bad(reply, MSG.loginFailed, 401, { code: "credentials" });
      }
      await store.clearThrottle(own);
      if (needsRehash(stored, params)) await store.setPassword(user.id, await hashPassword(password, params));
      const s = await startSession(reply, user.id, cookieHash(req));
      await rememberDevice(req, reply, user.id, known);
      await attempt("entro");
      await store.audit(user.id, "auth.login.ok");
      return { ok: true, csrf: s.csrf };
    });

    // ---- cambiar la contraseña (cierra las demás sesiones y rota la actual)
    app.post("/api/auth/password", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
      const user = req.user!;
      if (!multi) return bad(reply, MSG.loginLocal, 409);
      const body = parse(Schemas.changePassword, req.body, reply);
      if (!body) return;
      // Aparte de los fallos al entrar: lo que intente un tercero no impide cambiarla.
      const aKey = deviceKey(user.email ?? user.id, "cambiar la contraseña");
      const wait = await lockedFor([aKey]);
      if (wait) return locked(reply, wait);
      const stored = await store.passwordHash(user.id);
      if (!stored || !(await verifyPassword(body.current, stored))) {
        const lock = await fail(aKey, LOCKOUT.account);
        await store.audit(user.id, "auth.password.failed", lock ? `bloqueo ${minutes(lock)} min` : undefined);
        if (lock) return locked(reply, lock);
        return bad(reply, MSG.passwordWrong);
      }
      const problem = passwordProblem(body.next, user);
      if (problem) return bad(reply, passwordMessage(problem, user.role));
      if (body.next === body.current) return bad(reply, MSG.passwordSame);
      await store.setPassword(user.id, await hashPassword(body.next, params));
      if (user.mustChangePassword) await store.updateUser(user.id, { mustChangePassword: false });
      await store.clearThrottle(aKey);
      const closed = await store.deleteSessions(user.id, req.sessionHash);
      // Los demás equipos dejan de ser conocidos: si alguien vuelve a entrar desde uno, la persona recibe el aviso.
      await store.forgetDevices(user.id, deviceHash(req) ?? undefined);
      const s = await startSession(reply, user.id, req.sessionHash);
      await store.audit(user.id, "auth.password.changed", `${closed} sesiones cerradas`);
      return { ok: true, csrf: s.csrf };
    });

    // ---- cerrar sesión: la actual o todas
    app.post("/api/auth/logout", async (req, reply) => {
      if (req.sessionHash) await store.deleteSession(req.sessionHash);
      await store.audit(req.user!.id, "auth.logout");
      reply.clearCookie(sessionCookie, { path: "/" });
      return { ok: true };
    });

    app.post("/api/auth/logout-all", async (req, reply) => {
      const n = await store.deleteSessions(req.user!.id);
      await store.audit(req.user!.id, "auth.logout.all", `${n} sesiones`);
      reply.clearCookie(sessionCookie, { path: "/" });
      return { ok: true, closed: n };
    });
  }

  return {
    register,
    /** Por dónde salen los avisos de la cuenta, cuando el canal en vivo ya existe. */
    notifyWith(send: typeof notify) {
      notify = send;
    },
  };
}
