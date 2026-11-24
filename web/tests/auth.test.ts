/**
 * Acceso a la web de punta a punta (HTTP), en SQLite y en PostgreSQL real: entrada directa en el equipo de la persona,
 * inicio de sesión con contraseña, bloqueo y desbloqueo, cierre de sesión, rotación, inactividad, permisos por rol y
 * aislamiento entre personas. Usa las rutas reales del servidor.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { AccountLink, AdminUser, SecretAccessEntry } from "../shared/protocol.js";
import { createAi } from "../server/ai/providers.js";
import { loadConfig, type Config } from "../server/config.js";
import { runCuentas } from "../server/cuentas.js";
import { createFiles } from "../server/files/files.js";
import { createHttp } from "../server/http.js";
import { createConnectors } from "../server/linky/connectors.js";
import { cli, createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import { registerRoutes } from "../server/routes.js";
import { LOCKOUT, accountKey, ipKey } from "../server/security/accounts.js";
import { SESSION_COOKIE, createAuth, csrfFor } from "../server/security/auth.js";
import { sha256 } from "../server/security/crypto.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "../server/security/secretAccess.js";
import type { Argon2Params } from "../server/security/password.js";
import type { OpenedStore } from "../server/store/db.js";
import { SQLITE_FILE } from "../server/store/sqlite.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, rawPool, type Backend, type TestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

/** Parámetros bajos solo para que las pruebas sean rápidas; los de producción se prueban en password.test.ts. */
const FAST: Argon2Params = { memoryKiB: 1024, passes: 1, parallelism: 1 };
const HOST = "127.0.0.1:4780";
const ORIGIN = `http://${HOST}`;
const GOOD = "una frase larga que solo yo sé";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type App = { app: FastifyInstance; store: OpenedStore; config: Config; t: TestStore };

/** `hardened`: el servidor del arranque (límites de peticiones y manejador de errores); si no, Fastify con cookies. */
async function makeApp(backend: Backend, tenancy: "single" | "multi", overrides: Partial<Config> = {}, params: Argon2Params = FAST, hardened = false): Promise<App> {
  const t = await openTestStore(backend);
  const env = { LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: tenancy, LINKY_WEB_MASTER_KEY: randomBytes(32).toString("base64"), LINKY_WEB_SECRET_BACKEND: "vault" };
  const config = { ...loadConfig(env), ...overrides };
  const ai = createAi(config);
  const app = hardened ? await createHttp(config, { logger: false }) : Fastify();
  if (!hardened) await app.register(cookie);
  createAuth(config, t.store, { passwordParams: params }).register(app);
  registerRoutes(app, { config, ai, store: t.store, files: createFiles(t.dir, t.keys, t.store), workspaces: createWorkspaces(config, t.keys), memory: createMemory(t.store, ai.embedder) }, createConnectors());
  app.get("/api/prueba", async (req) => ({ user: req.user?.id, csrf: req.csrf }));
  return { app, store: t.store, config, t };
}

/** Navegador de prueba: guarda la cookie de sesión y el CSRF como lo hace la interfaz. */
class Browser {
  sid: string | null = null;
  csrf = "";
  constructor(
    readonly a: App,
    readonly ip = "203.0.113.10",
  ) {}
  async req(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) {
    const headers: Record<string, string> = { host: HOST };
    if (this.sid) headers.cookie = `${SESSION_COOKIE}=${this.sid}`;
    if (method !== "GET") Object.assign(headers, { origin: ORIGIN, "x-linky-csrf": this.csrf, "content-type": "application/json" });
    const r = await this.a.app.inject({ method, url, headers, remoteAddress: this.ip, ...(method !== "GET" ? { payload: JSON.stringify(payload ?? {}) } : {}) });
    const set = r.cookies.find((c) => c.name === SESSION_COOKIE);
    if (set) this.sid = set.value || null;
    const body = r.body ? (JSON.parse(r.body) as Record<string, unknown>) : {};
    if (typeof body.csrf === "string") this.csrf = body.csrf;
    return { status: r.statusCode, body, cookie: set, headers: r.headers };
  }
  login(email: string, password: string) {
    return this.req("POST", "/api/auth/login", { email, password });
  }
  async session() {
    const r = await this.req("GET", "/api/session");
    if (r.status === 200) this.csrf = String(r.body.csrf);
    return r;
  }
}

const tokenOf = (link: string) => link.split("#invitacion=")[1];

/** Primera cuenta admin por la herramienta de cuentas, activada con su enlace. */
async function bootstrapAdmin(a: App, email = "admin@empresa.co") {
  const r = await runCuentas(["admin", "--correo", email, "--nombre", "Ana Admin"], { config: a.config, store: a.store });
  expect(r.ok).toBe(true);
  const link = r.lines.join("\n").match(/https?:\/\/\S+#invitacion=\S+/)![0];
  const b = new Browser(a, "198.51.100.1");
  expect((await b.req("POST", "/api/auth/accept", { token: tokenOf(link), password: GOOD })).status).toBe(200);
  expect((await b.session()).status).toBe(200);
  return b;
}

/** El admin crea a la persona y ella activa su cuenta con el enlace. */
async function addMember(a: App, admin: Browser, email: string, name = "Persona Miembro", ip?: string) {
  const r = await admin.req("POST", "/api/admin/users", { name, email, role: "member" });
  expect(r.status).toBe(200);
  const body = r.body as unknown as AccountLink;
  const b = new Browser(a, ip);
  expect((await b.req("POST", "/api/auth/accept", { token: tokenOf(body.link), password: GOOD })).status).toBe(200);
  expect((await b.session()).status).toBe(200);
  return { browser: b, user: body.user };
}

describe("equipo de la persona (modo single)", () => {
  it("se entra directo, la cookie es segura y no hay inicio de sesión con contraseña", async () => {
    const a = await makeApp("sqlite", "single");
    const owner = await a.store.createUser("Persona", null, "owner");
    const b = new Browser(a);
    const r = await b.session();
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ id: owner.id, role: "owner" });
    const set = String(r.headers["set-cookie"]);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Strict/i);
    expect(set).toMatch(/Secure/i);
    expect((await b.login("x@empresa.co", GOOD)).body.error).toBe(MSG.loginLocal);
    // La dueña tiene permisos de admin.
    expect((await b.req("GET", "/api/admin/users")).status).toBe(200);
  });

  it("un dominio ajeno apuntado a 127.0.0.1 no entra (DNS rebinding)", async () => {
    const a = await makeApp("sqlite", "single");
    await a.store.createUser("Persona", null, "owner");
    expect((await a.app.inject({ method: "GET", url: "/api/session", headers: { host: "evil.example:4780" } })).statusCode).toBe(421);
  });

  it("en el servidor del área entra por el nombre y por la IP del servidor, y por nada más", async () => {
    const server = loadConfig({ LINKY_WEB_HOST: "0.0.0.0", LINKY_WEB_PUBLIC_URL: "https://linky.datos.local", LINKY_WEB_EXTRA_URLS: "https://192.168.2.6:8443" });
    const a = await makeApp("sqlite", "multi", { origins: server.origins, publicUrl: server.publicUrl });
    const get = (host: string) => a.app.inject({ method: "GET", url: "/api/health", headers: { host } });
    expect((await get("linky.datos.local")).statusCode).toBe(200);
    expect((await get("192.168.2.6:8443")).statusCode).toBe(200);
    expect((await get("192.168.2.6")).statusCode).toBe(421);
    expect((await get("linky.datos.local.evil.example")).statusCode).toBe(421);
    const login = (origin: string) =>
      a.app.inject({ method: "POST", url: "/api/auth/login", headers: { host: "192.168.2.6:8443", origin, "content-type": "application/json" }, payload: "{}" });
    expect((await login("https://evil.example")).statusCode).toBe(403);
    expect((await login("https://192.168.2.6:8443")).statusCode).not.toBe(403);
  });

  it("las escrituras exigen Origin permitido y el CSRF de la sesión", async () => {
    const a = await makeApp("sqlite", "single");
    await a.store.createUser("Persona", null, "owner");
    const b = new Browser(a);
    await b.session();
    const base = { host: HOST, cookie: `${SESSION_COOKIE}=${b.sid}`, "content-type": "application/json" };
    const post = (headers: Record<string, string>) => a.app.inject({ method: "POST", url: "/api/onboarding/complete", payload: "{}", headers: { ...base, ...headers } });
    expect((await post({ origin: "https://evil.example", "x-linky-csrf": b.csrf })).statusCode).toBe(403);
    expect((await post({ origin: ORIGIN })).statusCode).toBe(403);
    expect((await post({ origin: ORIGIN, "x-linky-csrf": "otro" })).statusCode).toBe(403);
    expect((await post({ origin: ORIGIN, "x-linky-csrf": b.csrf })).statusCode).toBe(200);
  });
});

describe.each(BACKENDS)("cuentas y sesiones en %s (modo multi)", (backend) => {
  it("sin sesión pide iniciar sesión; nunca hay entrada directa", async () => {
    const a = await makeApp(backend, "multi");
    const r = await new Browser(a).session();
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: MSG.loginRequired, code: "login" });
  });

  it("inicio de sesión correcto e incorrecto, con el mismo mensaje exista o no la cuenta", async () => {
    const a = await makeApp(backend, "multi");
    await bootstrapAdmin(a);
    const b = new Browser(a);
    const wrong = await b.login("admin@empresa.co", "otra frase que no es la mía");
    const unknown = await b.login("nadie@empresa.co", GOOD);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error).toBe(MSG.loginFailed);
    expect(b.sid).toBeNull();
    const ok = await b.login("ADMIN@empresa.co ", GOOD);
    expect(ok.status).toBe(200);
    expect(ok.cookie?.httpOnly).toBe(true);
    const s = await b.session();
    expect(s.body.user).toMatchObject({ email: "admin@empresa.co", role: "admin" });
    const actions = (await a.store.auditEntries(50)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.login.ok", "auth.login.failed", "auth.password.set"]));
    // La auditoría no guarda contraseñas ni correos.
    expect(JSON.stringify(await a.store.auditEntries(50))).not.toMatch(/frase|@empresa/);
  });

  it("la contraseña se guarda como argon2id y el CSRF solo como hash", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const u = (await a.store.userByEmail("admin@empresa.co"))!;
    const stored = (await a.store.passwordHash(u.id))!;
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=1024,t=1,p=1\$/);
    expect(stored).not.toContain(GOOD);
    const row = await a.store.session(sha256(admin.sid!), a.config.idleMs);
    expect(row?.csrfHash).toBe(sha256(admin.csrf));
    expect(row?.csrfHash).not.toBe(admin.csrf);
    expect(admin.csrf).toBe(csrfFor(admin.sid!));
  });

  it("política de contraseña: corta, común o con el nombre se rechaza; el enlace sirve una sola vez", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const r = await admin.req("POST", "/api/admin/users", { name: "Carla Ruiz", email: "carla@empresa.co", role: "member" });
    const token = tokenOf((r.body as unknown as AccountLink).link);
    const b = new Browser(a);
    expect((await b.req("POST", "/api/auth/accept", { token, password: "corta" })).body.error).toBe(MSG.passwordShort);
    expect((await b.req("POST", "/api/auth/accept", { token, password: "password1234" })).body.error).toBe(MSG.passwordCommon);
    expect((await b.req("POST", "/api/auth/accept", { token, password: "carla es la mejor del área" })).body.error).toBe(MSG.passwordPersonal);
    expect((await b.req("POST", "/api/auth/accept", { token, password: GOOD })).status).toBe(200);
    expect((await new Browser(a).req("POST", "/api/auth/accept", { token, password: GOOD })).body.error).toBe(MSG.inviteInvalid);
    expect((await new Browser(a).req("POST", "/api/auth/accept", { token: "x".repeat(43), password: GOOD })).body.error).toBe(MSG.inviteInvalid);
  });

  it("bloqueo por cuenta: tras 5 fallos ni la contraseña correcta entra; se desbloquea por tiempo y por un admin", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "bea@empresa.co");
    const b = new Browser(a, "192.0.2.50");
    for (let i = 1; i < LOCKOUT.account; i++) expect((await b.login("bea@empresa.co", `intento fallido ${i} xx`)).status).toBe(401);
    const fifth = await b.login("bea@empresa.co", "intento fallido 5 xx");
    expect(fifth.status).toBe(429);
    expect(fifth.body).toEqual({ error: MSG.loginLocked(1), code: "locked" });
    expect((await b.login("bea@empresa.co", GOOD)).status).toBe(429);
    // Una cuenta que no existe se bloquea igual: el bloqueo no revela si existe.
    for (let i = 0; i < LOCKOUT.account; i++) await b.login("fantasma@empresa.co", `intento ${i} de prueba`);
    expect((await b.login("fantasma@empresa.co", GOOD)).status).toBe(429);
    // El admin ve el bloqueo y lo quita.
    const list = (await admin.req("GET", "/api/admin/users")).body as unknown as AdminUser[];
    expect(list.find((u) => u.id === user.id)?.lockedUntil).toBeGreaterThan(Date.now());
    expect((await admin.req("POST", `/api/admin/users/${user.id}/unlock`)).status).toBe(200);
    expect((await b.login("bea@empresa.co", GOOD)).status).toBe(200);
    // Por tiempo: el bloqueo vence solo.
    const other = new Browser(a, "192.0.2.51");
    for (let i = 0; i < LOCKOUT.account; i++) await other.login("bea@empresa.co", `otro intento ${i} xx`);
    expect((await other.login("bea@empresa.co", GOOD)).status).toBe(429);
    await a.store.lockThrottle(accountKey("bea@empresa.co"), Date.now() + 30);
    await sleep(60);
    expect((await other.login("bea@empresa.co", GOOD)).status).toBe(200);
    const actions = (await a.store.auditEntries(200)).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.login.blocked", "admin.user.unlocked"]));
  });

  it("bloqueo por IP: muchos fallos desde una IP la bloquean para cualquier cuenta; otra IP sigue entrando", async () => {
    const a = await makeApp(backend, "multi");
    await bootstrapAdmin(a);
    const attacker = new Browser(a, "192.0.2.99");
    for (let i = 0; i < LOCKOUT.ip; i++) await attacker.login(`p${i}@empresa.co`, "contraseña adivinada xx");
    expect((await attacker.login("admin@empresa.co", GOOD)).status).toBe(429);
    expect((await a.store.throttle(ipKey("192.0.2.99")))?.lockedUntil).toBeGreaterThan(Date.now());
    expect((await new Browser(a, "192.0.2.100").login("admin@empresa.co", GOOD)).status).toBe(200);
  });

  it("rotación: iniciar sesión crea un id nuevo y borra el anterior del navegador", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const before = admin.sid!;
    expect((await admin.login("admin@empresa.co", GOOD)).status).toBe(200);
    expect(admin.sid).not.toBe(before);
    expect(await a.store.session(sha256(before), a.config.idleMs)).toBeNull();
    expect((await admin.session()).status).toBe(200);
  });

  it("cerrar sesión: la actual deja de servir y las demás siguen; cerrar todas las cierra todas", async () => {
    const a = await makeApp(backend, "multi");
    const one = await bootstrapAdmin(a);
    const two = new Browser(a);
    await two.login("admin@empresa.co", GOOD);
    await two.session();
    const oldSid = one.sid!;
    expect((await one.req("POST", "/api/auth/logout")).status).toBe(200);
    one.sid = oldSid;
    expect((await one.session()).status).toBe(401);
    expect((await two.session()).status).toBe(200);
    const three = new Browser(a);
    await three.login("admin@empresa.co", GOOD);
    expect((await two.req("POST", "/api/auth/logout-all")).body).toMatchObject({ ok: true, closed: 2 });
    expect((await three.session()).status).toBe(401);
    expect((await two.session()).status).toBe(401);
  });

  it("cambiar la contraseña exige la actual, cierra las demás sesiones y rota la propia", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const other = new Browser(a);
    await other.login("admin@empresa.co", GOOD);
    const next = "otra frase distinta y larga";
    expect((await admin.req("POST", "/api/auth/password", { current: "no es la actual xx", next })).body.error).toBe(MSG.passwordWrong);
    const before = admin.sid;
    const r = await admin.req("POST", "/api/auth/password", { current: GOOD, next });
    expect(r.status).toBe(200);
    expect(admin.sid).not.toBe(before);
    expect((await admin.req("POST", "/api/onboarding/complete")).status).toBe(200); // el CSRF nuevo sirve
    expect((await other.session()).status).toBe(401);
    expect((await new Browser(a).login("admin@empresa.co", GOOD)).status).toBe(401);
    expect((await new Browser(a).login("admin@empresa.co", next)).status).toBe(200);
  });

  it("inactividad: la sesión se cierra tras el tiempo sin uso aunque no haya vencido", async () => {
    const a = await makeApp(backend, "multi", { idleMs: 1500 });
    const admin = await bootstrapAdmin(a);
    await sleep(700);
    expect((await admin.session()).status).toBe(200); // usarla la mantiene abierta
    await sleep(1700);
    expect((await admin.session()).status).toBe(401);
  });

  it("un hash con parámetros viejos se rehace al iniciar sesión", async () => {
    const a = await makeApp(backend, "multi");
    await bootstrapAdmin(a);
    const u = (await a.store.userByEmail("admin@empresa.co"))!;
    const stronger = createAuth(a.config, a.store, { passwordParams: { memoryKiB: 2048, passes: 2, parallelism: 1 } });
    const app2 = Fastify();
    await app2.register(cookie);
    stronger.register(app2);
    const r = await app2.inject({ method: "POST", url: "/api/auth/login", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" }, payload: JSON.stringify({ email: "admin@empresa.co", password: GOOD }) });
    expect(r.statusCode).toBe(200);
    expect(await a.store.passwordHash(u.id)).toMatch(/^\$argon2id\$v=19\$m=2048,t=2,p=1\$/);
  });

  it("permisos por rol: miembro recibe 403 en rutas de admin; admin gestiona personas", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: member, user } = await addMember(a, admin, "memo@empresa.co");
    const adminId = (await a.store.userByEmail("admin@empresa.co"))!.id;
    for (const [method, url, body] of [
      ["GET", "/api/admin/users"],
      ["POST", "/api/admin/users", { name: "X", email: "x@empresa.co", role: "admin" }],
      ["PATCH", `/api/admin/users/${adminId}`, { disabled: true }],
      ["POST", `/api/admin/users/${user.id}/unlock`],
      ["POST", `/api/admin/users/${adminId}/link`],
      ["GET", "/api/admin/audit"],
      ["GET", "/api/admin/secret-access"],
    ] as const) {
      const r = await member.req(method, url, body);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body).toEqual({ error: MSG.forbidden, code: "forbidden" });
    }
    expect(await a.store.userByEmail("x@empresa.co")).toBeNull();
    expect((await a.store.userById(adminId))?.disabledAt).toBeNull();
    expect((await a.store.auditEntries(100)).filter((e) => e.action === "auth.forbidden")).toHaveLength(7);
    // Lo suyo sí.
    expect((await member.session()).body.user).toMatchObject({ role: "member" });
    expect((await member.req("GET", "/api/conversations")).status).toBe(200);
    // El admin: correo repetido, su propia cuenta y roles.
    expect((await admin.req("POST", "/api/admin/users", { name: "Otra", email: "MEMO@empresa.co", role: "member" })).body.error).toBe(MSG.emailTaken);
    expect((await admin.req("PATCH", `/api/admin/users/${adminId}`, { role: "member" })).body.error).toBe(MSG.selfChange);
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { role: "admin" })).body).toMatchObject({ role: "admin" });
    expect((await member.req("GET", "/api/admin/users")).status).toBe(200);
    const audit = (await admin.req("GET", "/api/admin/audit")).body as unknown as Array<{ action: string }>;
    expect(audit.map((e) => e.action)).toContain("admin.user.updated");
  });

  it("auditoría de secretos: el admin ve quién, qué secreto, acción y resultado de cada acceso; nunca el valor", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "sofi@empresa.co", "Sofía Ripor");
    const cookie = `${"sb-" + "demoref" + "-auth-token"}=sesion-${randomBytes(16).toString("hex")}`;
    const value = cookie.split("=")[1];
    startSecretAccessLog();
    try {
      await attachSecretAccessLog(a.store);
      // El CLI real de la persona, como lo llama la web: guarda, lee y borra su sesión de Ripor en su bóveda.
      const ws = createWorkspaces(a.config, a.t.keys).forUser((await a.store.userById(user.id))!);
      const runs = [
        await cli(ws, ["ripor", "login", "--paste"], { env: { LINKY_HIDDEN_INPUT_FALLBACK: cookie } }),
        await cli(ws, ["ripor", "session"]),
        await cli(ws, ["ripor", "logout"]),
      ];
      for (const r of runs) {
        expect(r.ok, r.text).toBe(true);
        expect(r.text).not.toContain(value);
      }
      const rows = (await admin.req("GET", "/api/admin/secret-access")).body as unknown as SecretAccessEntry[];
      const mine = rows.filter((e) => e.userId === user.id).reverse();
      expect(mine.map((e) => `${e.actor} ${e.secret} ${e.action} ${e.result} ${e.backend}`)).toEqual([
        "web web.vault-key read ok derived",
        "web ripor.session write ok vault",
        "web ripor.session read ok vault",
        "web ripor.session delete ok vault",
      ]);
      expect(mine.every((e) => e.who === "Sofía Ripor")).toBe(true);
      expect(JSON.stringify(rows)).not.toContain(value);
      // Ni en la base ni en los archivos de trabajo de la persona (el registro del CLI se borra al pasarlo a la base).
      if (a.t.backend === "sqlite") {
        for (const f of readdirSync(a.t.dir).filter((n) => n.startsWith(SQLITE_FILE))) expect(readFileSync(path.join(a.t.dir, f)).includes(value)).toBe(false);
      } else {
        const pool = rawPool(a.t.schema);
        try {
          expect(JSON.stringify((await pool.query("SELECT * FROM secret_access")).rows)).not.toContain(value);
        } finally {
          await pool.end();
        }
      }
      expect(readdirSync(ws.scratchDir).filter((n) => n.endsWith(".secretos.jsonl"))).toEqual([]);
    } finally {
      await stopSecretAccessLog();
    }
  }, 120_000);

  it("desactivar: la cuenta pierde sus sesiones, no inicia sesión y su enlace deja de servir; reactivar la devuelve", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: member, user } = await addMember(a, admin, "dani@empresa.co");
    const pendingLink = (await admin.req("POST", `/api/admin/users/${user.id}/link`)).body as unknown as AccountLink;
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { disabled: true })).body).toMatchObject({ disabled: true });
    expect((await member.session()).status).toBe(401);
    const again = await new Browser(a).login("dani@empresa.co", GOOD);
    expect(again.status).toBe(401);
    expect(again.body.error).toBe(MSG.loginFailed);
    expect((await new Browser(a).req("POST", "/api/auth/accept", { token: tokenOf(pendingLink.link), password: GOOD })).body.error).toBe(MSG.inviteInvalid);
    await admin.req("PATCH", `/api/admin/users/${user.id}`, { disabled: false });
    expect((await new Browser(a).login("dani@empresa.co", GOOD)).status).toBe(200);
  });

  it("la sesión, el Origin y el rol se deciden por la ruta que responde: una URL codificada no los esquiva", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    await a.store.createConversation((await a.store.userByEmail("admin@empresa.co"))!.id, "Privada");
    const anon = (method: "GET" | "POST", url: string, headers: Record<string, string> = {}, payload?: unknown) =>
      a.app.inject({ method, url, headers: { host: HOST, ...headers }, remoteAddress: "203.0.113.20", ...(payload ? { payload } : {}) });
    // /%61pi/… llega a la ruta /api/… (el enrutador decodifica): sin sesión no entra.
    for (const url of ["/%61pi/conversations", "/%61pi/admin/users", "/%61pi/admin/audit", "/%61pi/admin/secret-access", "/api/%61dmin/users"]) {
      const r = await anon("GET", url);
      expect(r.statusCode, url).toBe(401);
      expect(r.body, url).not.toMatch(/Privada|admin@empresa/);
    }
    // Escribir por esa vía exige Origin, sesión y CSRF como cualquier escritura.
    const create = await anon("POST", "/%61pi/admin/users", { "content-type": "application/json" }, { name: "Intrusa", email: "intrusa@evil.example", role: "admin" });
    expect(create.statusCode).toBe(403);
    const withOrigin = await anon("POST", "/%61pi/admin/users", { "content-type": "application/json", origin: ORIGIN }, { name: "Intrusa", email: "intrusa@evil.example", role: "admin" });
    expect(withOrigin.statusCode).toBe(401);
    expect(await a.store.userByEmail("intrusa@evil.example")).toBeNull();
    expect((await anon("GET", "/api//conversations")).statusCode).not.toBe(200);
    expect((await admin.req("GET", "/api/conversations")).status).toBe(200);
  });

  it("en el servidor del área: sin repositorios del servidor ni ventana de inicio de sesión, con el mismo aviso que la interfaz", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: member } = await addMember(a, admin, "repos@empresa.co");
    expect(a.config.interactiveLogin).toBe(false);
    expect((await member.session()).body).toMatchObject({ interactiveLogin: false, tenancy: "multi" });
    for (const [method, url, body] of [
      ["GET", "/api/connectors/dev/repos"],
      ["POST", "/api/connectors/dev/scan", { root: "/" }],
      ["POST", "/api/connectors/dev/remove", { repo: "/app" }],
    ] as const) {
      const r = await member.req(method, url, body);
      expect(r.status, url).toBe(409);
      expect(r.body.error, url).toBe(MSG.repoLocalOnly);
    }
    for (const which of ["google", "ripor", "chat"]) {
      expect((await member.req("POST", `/api/connectors/${which}/login`)).body.error).toBe(MSG.noInteractiveLogin);
    }
  });

  it("límites de peticiones por sesión validada o por IP: una cookie inventada en cada intento no abre un cupo nuevo", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    // /api/auth/accept: 20 por minuto. Cada intento con una cookie distinta y la misma IP.
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      const r = await a.app.inject({
        method: "POST",
        url: "/api/auth/accept",
        headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", cookie: `${SESSION_COOKIE}=${randomBytes(24).toString("base64url")}` },
        remoteAddress: "203.0.113.77",
        payload: JSON.stringify({ token: "x".repeat(43), password: GOOD }),
      });
      statuses.push(r.statusCode);
      if (i === 20) expect(r.json()).toEqual({ error: MSG.tooMany });
    }
    expect(statuses.slice(0, 20).every((s) => s === 400)).toBe(true);
    expect(statuses[20]).toBe(429);
    // Con sesión, el cupo es de cada persona aunque compartan IP (la salida de una oficina).
    const admin = await bootstrapAdmin(a);
    const { browser: ana } = await addMember(a, admin, "ana.cupo@empresa.co", "Ana Cupo", "203.0.113.90");
    const { browser: luis } = await addMember(a, admin, "luis.cupo@empresa.co", "Luis Cupo", "203.0.113.90");
    for (let i = 0; i < 5; i++) expect((await ana.req("DELETE", "/api/memory")).status).toBe(200);
    expect((await ana.req("DELETE", "/api/memory")).status).toBe(429);
    expect((await luis.req("DELETE", "/api/memory")).status).toBe(200);
  });

  it("aislamiento: nadie ve las conversaciones de otra persona, tampoco el admin", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: ana, user: anaUser } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez");
    const { browser: luis } = await addMember(a, admin, "luis@empresa.co", "Luis Gómez");
    const conv = await a.store.createConversation(anaUser.id, "Solo de Ana");
    expect(((await ana.req("GET", "/api/conversations")).body as unknown as Array<{ id: string }>).map((c) => c.id)).toEqual([conv]);
    for (const other of [luis, admin]) {
      expect((await other.req("GET", "/api/conversations")).body).toEqual([]);
      expect((await other.req("GET", `/api/conversations/${conv}`)).status).toBe(404);
      expect((await other.req("PATCH", `/api/conversations/${conv}`, { title: "Mía" })).status).toBe(404);
      expect((await other.req("DELETE", `/api/conversations/${conv}`)).status).toBe(404);
    }
    expect((await ana.req("GET", `/api/conversations/${conv}`)).body).toMatchObject({ title: "Solo de Ana" });
    // La lista del admin no trae contenido de nadie.
    const people = JSON.stringify((await admin.req("GET", "/api/admin/users")).body);
    expect(people).not.toMatch(/Solo de Ana|argon2|csrf/i);
  });

  if (backend === "postgres") {
    it("en la base no queda ni la contraseña ni el CSRF en claro", async () => {
      const a = await makeApp(backend, "multi");
      const admin = await bootstrapAdmin(a);
      const pool = rawPool(a.t.schema);
      try {
        const dump = JSON.stringify([(await pool.query("SELECT * FROM credentials")).rows, (await pool.query("SELECT * FROM sessions")).rows, (await pool.query("SELECT * FROM auth_throttle")).rows]);
        expect(dump).not.toContain(GOOD);
        expect(dump).not.toContain(admin.csrf);
        expect(dump).not.toContain(admin.sid!);
      } finally {
        await pool.end();
      }
    });
  }
});

describe.each(BACKENDS)("herramienta de cuentas en %s", (backend) => {
  it("crea el primer admin sin contraseña por defecto, da enlaces, desbloquea y pasa la dueña a modo multi", async () => {
    const a = await makeApp(backend, "multi");
    const run = (...args: string[]) => runCuentas(args, { config: a.config, store: a.store });
    expect((await run("lista")).lines).toEqual(["No hay cuentas."]);
    expect((await run("admin", "--correo", "no-es-correo", "--nombre", "X")).ok).toBe(false);
    expect((await run("admin", "--correo", "jefa@empresa.co")).ok).toBe(false);
    const created = await run("admin", "--correo", "jefa@empresa.co", "--nombre", "Jefa Área");
    expect(created.ok).toBe(true);
    const u = (await a.store.userByEmail("jefa@empresa.co"))!;
    expect(u.role).toBe("admin");
    expect(await a.store.passwordHash(u.id)).toBeNull();
    // Sin contraseña no hay forma de entrar: solo con el enlace.
    expect((await new Browser(a).login("jefa@empresa.co", "")).status).toBe(400);
    expect((await run("admin", "--correo", "jefa@empresa.co", "--nombre", "Otra")).ok).toBe(false);
    await a.store.addFailure(accountKey("jefa@empresa.co"), 60_000);
    await a.store.lockThrottle(accountKey("jefa@empresa.co"), Date.now() + 60_000);
    expect((await run("desbloquear", "--correo", "jefa@empresa.co")).ok).toBe(true);
    expect(await a.store.throttle(accountKey("jefa@empresa.co"))).toBeNull();
    const link = (await run("enlace", "--correo", "jefa@empresa.co")).lines.join("\n").match(/#invitacion=(\S+)/)![1];
    // El enlace nuevo invalida el anterior.
    const first = created.lines.join("\n").match(/#invitacion=(\S+)/)![1];
    expect((await new Browser(a).req("POST", "/api/auth/accept", { token: first, password: GOOD })).status).toBe(400);
    expect((await new Browser(a).req("POST", "/api/auth/accept", { token: link, password: GOOD })).status).toBe(200);
    // Dueña de una instalación single que pasa a multi: conserva su cuenta (y sus datos) y entra con correo.
    const owner = await a.store.createUser("Dueña", null, "owner");
    const d = await run("duena", "--correo", "duena@empresa.co");
    expect(d.ok).toBe(true);
    expect((await a.store.userById(owner.id))?.email).toBe("duena@empresa.co");
    expect((await run("lista")).lines).toHaveLength(2);
    expect((await run("borrar")).ok).toBe(false);
  });
});
