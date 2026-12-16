/**
 * Entrar desde internet, en SQLite y en PostgreSQL real: un tercero no deja por fuera a la persona, la dirección que cuenta
 * es la real, la persona se entera de un equipo nuevo y el admin ve cada intento.
 */
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { LoginAttemptEntry } from "../shared/protocol.js";
import { MSG } from "../shared/messages.js";
import { loadConfig, type Config } from "../server/config.js";
import { LOCKOUT, accountKey } from "../server/security/accounts.js";
import { hashPassword } from "../server/security/password.js";
import { Browser, FAST, GOOD, HOST, ORIGIN, addMember, bootstrapAdmin, makeApp, type App } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const PUBLIC_URL = "https://linky.203-0-113-10.sslip.io";
const BAD = "una clave adivinada cualquiera";

/** Petición tal como la entrega el proxy: conexión desde su dirección y la del cliente en X-Forwarded-For. */
const throughProxy = (a: App, forwarded: string, email: string, password = BAD) =>
  a.app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { host: HOST, origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": forwarded },
    remoteAddress: "172.31.255.250",
    payload: JSON.stringify({ email, password }),
  });

describe.each(BACKENDS)("entrar desde internet en %s", (backend) => {
  it("un tercero que falla desde otro lugar no bloquea a la persona, ni en su equipo ni en uno nuevo", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: ana } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.20");
    const attacker = new Browser(a, "198.51.100.66");
    for (let i = 0; i < LOCKOUT.account; i++) await attacker.login("ana@empresa.co", BAD);
    expect((await attacker.login("ana@empresa.co", GOOD)).status).toBe(429);
    expect((await new Browser(a, "203.0.113.21").login("ana@empresa.co", GOOD)).status).toBe(200);
    expect((await ana.login("ana@empresa.co", GOOD)).status).toBe(200);
  });

  it("intentos repartidos entre muchas direcciones: se cierra a los equipos nuevos por 15 minutos, nunca al conocido", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: ana } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.20");
    for (let i = 0; i < LOCKOUT.spread; i++) await new Browser(a, `198.51.100.${Math.floor(i / 4)}`).login("ana@empresa.co", BAD);
    const fresh = await new Browser(a, "192.0.2.7").login("ana@empresa.co", GOOD);
    expect(fresh.status).toBe(429);
    expect(fresh.body.error).toBe(MSG.loginLocked(15));
    expect((await ana.login("ana@empresa.co", GOOD)).status).toBe(200);
    // Pasado ese rato el conteo empieza de nuevo: un fallo más no lo vuelve a cerrar ni lo alarga.
    await a.store.lockThrottle(accountKey("ana@empresa.co"), Date.now() - 1);
    expect((await new Browser(a, "192.0.2.8").login("ana@empresa.co", BAD)).status).toBe(401);
    expect((await new Browser(a, "192.0.2.9").login("ana@empresa.co", GOOD)).status).toBe(200);
  });

  it("el equipo conocido responde por sus propios fallos, y el admin lo desbloquea", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: ana, user } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.20");
    for (let i = 0; i < LOCKOUT.account; i++) await ana.login("ana@empresa.co", BAD);
    expect((await ana.login("ana@empresa.co", GOOD)).status).toBe(429);
    expect((await admin.req("POST", `/api/admin/users/${user.id}/unlock`)).status).toBe(200);
    expect((await ana.login("ana@empresa.co", GOOD)).status).toBe(200);
    // La cookie del equipo no sirve para otra cuenta.
    const thief = new Browser(a, "198.51.100.70");
    thief.device = ana.device;
    for (let i = 0; i < LOCKOUT.account; i++) await thief.login("admin@empresa.co", BAD);
    expect((await admin.login("admin@empresa.co", GOOD)).status).toBe(200);
  });

  it("cuenta la dirección real: ni la del proxy ni una que el cliente invente", async () => {
    const a = await makeApp(backend, "multi", { publicUrl: PUBLIC_URL } as Partial<Config>, FAST, true);
    const admin = await bootstrapAdmin(a);
    // El proxy agrega la real al final; lo que venga antes lo puso el cliente y no cuenta.
    for (let i = 0; i < LOCKOUT.account; i++) expect((await throughProxy(a, `10.9.9.${i}, 198.51.100.66`, "admin@empresa.co")).statusCode).toBe(i < LOCKOUT.account - 1 ? 401 : 429);
    expect((await throughProxy(a, "10.9.9.99, 198.51.100.66", "admin@empresa.co", GOOD)).statusCode).toBe(429);
    expect((await throughProxy(a, "198.51.100.67", "admin@empresa.co", GOOD)).statusCode).toBe(200);
    const log = (await admin.req("GET", "/api/admin/logins")).body as unknown as LoginAttemptEntry[];
    expect([...new Set(log.map((l) => l.ip))].sort()).toEqual(["198.51.100.1", "198.51.100.66", "198.51.100.67"]);
  });

  it("el admin ve cada intento: quién, desde dónde y cómo terminó, sin el correo de quien no existe", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a, "admin@empresa.co", "Responsable");
    const b = new Browser(a, "198.51.100.80");
    await b.login("nadie@empresa.co", BAD);
    await b.login("admin@empresa.co", BAD);
    const log = (await admin.req("GET", "/api/admin/logins")).body as unknown as LoginAttemptEntry[];
    expect(log.slice(0, 2)).toMatchObject([
      { result: "clave", who: "Responsable", ip: "198.51.100.80", device: "Chrome en Windows" },
      { result: "desconocida", who: null, userId: null },
    ]);
    expect(log.some((l) => l.result === "entro" && l.who === "Responsable")).toBe(true);
    expect(JSON.stringify(log)).not.toMatch(/nadie@|adivinada/);
  });

  it("entrar desde un equipo nuevo le avisa a la persona; el primero y el de siempre, no", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const { browser: ana } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.20");
    const notices = async () => ((await ana.req("GET", "/api/notices")).body.avisos as Array<{ clase: string; titulo: string; texto: string }>).filter((n) => n.clase === "cuenta");
    await ana.login("ana@empresa.co", GOOD);
    expect(await notices()).toEqual([]);
    const phone = new Browser(a, "198.51.100.90");
    phone.agent = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
    await phone.login("ana@empresa.co", GOOD);
    expect(await notices()).toMatchObject([{ titulo: "Entraste desde un equipo nuevo", texto: MSG.newDevice("Chrome en Android", "198.51.100.90") }]);
    // Cambiar la clave cierra la otra sesión y olvida ese equipo: si vuelve a entrar, avisa de nuevo.
    expect((await ana.req("POST", "/api/auth/password", { current: GOOD, next: `${GOOD} otra` })).status).toBe(200);
    expect((await phone.session()).status).toBe(401);
    await phone.login("ana@empresa.co", `${GOOD} otra`);
    expect(await notices()).toHaveLength(2);
  });

  it("publicada, las cookies llevan el prefijo __Host-: un vecino del mismo dominio compartido no puede ponerlas", async () => {
    const a = await makeApp(backend, "multi", { published: true });
    const admin = await bootstrapAdmin(a);
    const r = await admin.login("admin@empresa.co", GOOD);
    expect(r.cookie).toMatchObject({ name: "__Host-linky_sid", httpOnly: true, secure: true, sameSite: "Strict", path: "/" });
    expect(r.cookie?.domain).toBeUndefined();
    const planted = await a.app.inject({ method: "GET", url: "/api/session", headers: { host: HOST, cookie: `linky_sid=${admin.sid}` } });
    expect(planted.statusCode).toBe(401);
  });

  it("los archivos de la interfaz no gastan el cupo de la dirección; una petición de ingreso enorme no pasa", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const get = (url: string) => a.app.inject({ method: "GET", url, headers: { host: HOST }, remoteAddress: "203.0.113.99" });
    for (let i = 0; i < 620; i++) await get("/assets/no-existe.js");
    expect((await get("/api/health")).statusCode).toBe(200);
    expect((await throughProxy(a, "203.0.113.99", "admin@empresa.co", "x".repeat(20_000))).statusCode).toBe(413);
  });
});

describe("publicada en internet", () => {
  it("la dirección que ve la persona es la pública y la interna sigue valiendo", () => {
    const c = loadConfig({
      LINKY_WEB_HOST: "0.0.0.0",
      LINKY_WEB_PUBLIC_URL: PUBLIC_URL,
      LINKY_WEB_EXTRA_URLS: "https://linky.datos.local:8443,https://10.0.0.5:8443",
      LINKY_WEB_PUBLICADO: "1",
      LINKY_WEB_MASTER_KEY: randomBytes(32).toString("base64"),
    });
    expect(c).toMatchObject({ publicUrl: PUBLIC_URL, published: true });
    expect([...c.origins]).toEqual(expect.arrayContaining([PUBLIC_URL, "https://linky.datos.local:8443", "https://10.0.0.5:8443"]));
  });

  it("una avalancha de intentos no agota la memoria: los que pasan del tope esperan", async () => {
    const r = await Promise.allSettled(Array.from({ length: 100 }, () => hashPassword(GOOD, FAST)));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(63);
    expect((r.find((x) => x.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 429, message: MSG.tooMany });
    await expect(hashPassword(GOOD, FAST)).resolves.toMatch(/^\$argon2id/);
  });
});
