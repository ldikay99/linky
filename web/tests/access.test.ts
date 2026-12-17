/**
 * Pruebas de seguridad de la API web por HTTP, en SQLite y en PostgreSQL real:
 * - Accesos por rol: CADA ruta registrada (se recorren todas, no una lista a mano) contra sin sesión, persona y admin;
 *   Origin y CSRF en toda escritura; solo /api/admin/* es de admin y lo es entero.
 * - Aislamiento: una persona no ve ni toca datos, chats, aprobaciones, archivos, memoria ni secretos de otra.
 * - Sesiones: cookie segura, vencimiento absoluto aunque haya uso, fijación, cierre y CSRF ligado a la sesión.
 * - Límites de uso: tamaño de subidas y de cuerpos, tope general de peticiones.
 * - Logs: sin cookies, CSRF ni contraseñas.
 * Lo que ya cubren auth.test.ts (bloqueo, rotación, inactividad), files.test.ts (adjuntos) y store.test.ts (cifrado en
 * la base, RLS) no se repite aquí.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import type { RouteOptions } from "fastify";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { openSecret, sealSecret } from "../../agent/lib/security/vaultStore.js";
import { MSG } from "../shared/messages.js";
import { SESSION_COOKIE } from "../server/security/auth.js";
import { createIncorporation } from "../server/incorporacion.js";
import { Browser, FAST, GOOD, HOST, INITIAL, ORIGIN, addMember, bootstrapAdmin, firstLogin, makeApp, type App } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PUBLIC = ["GET /api/health", "POST /api/auth/login"];
/** Las que llama una máquina o la página de Ripor, sin sesión: cada una exige su llave o su código de un solo uso. */
const OWN_KEY = ["POST /api/puente/canje", "POST /api/puente/vuelta", "POST /api/puente/ripor"];

type Route = { method: string; url: string; admin: boolean };

/** Rutas de la API registradas en el servidor (sin HEAD automáticos ni la ruta de prueba del arnés). */
function apiRoutes(a: App): Route[] {
  return a.routes
    .flatMap((r: RouteOptions) => (Array.isArray(r.method) ? r.method : [r.method]).map((m) => ({ method: String(m), url: r.url, admin: (r.config as { role?: string } | undefined)?.role === "admin" })))
    .filter((r) => r.method !== "HEAD" && r.url.startsWith("/api/") && r.url !== "/api/prueba" && !OWN_KEY.includes(`${r.method} ${r.url}`));
}

/** URL concreta de una ruta con parámetros válidos (ids con formato correcto que no existen). */
const concrete = (url: string) => url.replace(":which", "ripor").replace(":action", "logout").replace(/:id\b/g, randomUUID());

/** Petición cruda (sin el navegador de prueba), para probar cabeceras que la interfaz siempre manda. */
function raw(a: App, method: string, url: string, headers: Record<string, string>, ip: string) {
  const payload = UNSAFE.has(method) ? JSON.stringify({}) : undefined;
  return a.app.inject({ method: method as "GET", url, headers: { host: HOST, ...(payload ? { "content-type": "application/json" } : {}), ...headers }, remoteAddress: ip, payload });
}

describe.each(BACKENDS)("accesos por rol en cada ruta (%s)", (backend) => {
  it("el inventario de rutas: dos públicas (salud e inicio de sesión), todo /api/admin/* es de admin y nada más lo es", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const routes = apiRoutes(a);
    expect(routes.length).toBeGreaterThan(30);
    const keys = routes.map((r) => `${r.method} ${r.url}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(PUBLIC));
    // Informe de horas: el propio es de cualquier sesión; el del área y su CSV son de admin.
    expect(keys).toEqual(expect.arrayContaining(["GET /api/reports/hours", "GET /api/admin/reports/hours", "GET /api/admin/reports/hours.csv"]));
    for (const r of routes) expect(r.admin, `${r.method} ${r.url}`).toBe(r.url.startsWith("/api/admin/"));
  });

  it("las rutas sin sesión son solo las tres del puente y, sin su llave o código, no hacen nada", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const marked = a.routes.filter((r) => (r.config as { ownKey?: true } | undefined)?.ownKey).map((r) => `${String(r.method)} ${r.url}`);
    expect(marked.sort()).toEqual([...OWN_KEY].sort());
    const id = randomUUID(), secret = randomBytes(32).toString("base64url");
    const canje = await raw(a, "POST", "/api/puente/canje", {}, "198.18.9.1");
    expect(canje.statusCode).toBe(400);
    for (const codigo of [`${id}.${secret}`, `x.${secret}`, "a".repeat(40)]) {
      const r = await a.app.inject({ method: "POST", url: "/api/puente/canje", headers: { host: HOST, "content-type": "application/json" }, payload: JSON.stringify({ codigo, correo: "x@empresa.co", version: 1 }) });
      expect(r.json()).toEqual({ error: MSG.bridgeCode });
    }
    for (const authorization of ["", "Bearer", `Bearer ${id}.${secret}`]) expect((await raw(a, "POST", "/api/puente/vuelta", { authorization }, "198.18.9.2")).json()).toEqual({ revocada: true });
    expect((await raw(a, "POST", "/api/puente/ripor", { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" }, "198.18.9.3")).statusCode).toBe(403);
    // Un Host inventado tampoco llega.
    expect((await a.app.inject({ method: "POST", url: "/api/puente/vuelta", headers: { host: "evil.example" }, payload: {} })).statusCode).toBe(421);
    expect(await a.store.auditEntries(10)).toEqual([]);
  });

  it("sin sesión: 401 en toda ruta que no es pública; sin Origin o con uno ajeno: 403 en toda escritura", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    let n = 0;
    for (const r of apiRoutes(a)) {
      const url = concrete(r.url);
      const public_ = PUBLIC.includes(`${r.method} ${r.url}`);
      const label = `${r.method} ${r.url}`;
      const ip = `198.18.${Math.floor(n / 200)}.${(n++ % 200) + 1}`;
      if (!public_) {
        const res = await raw(a, r.method, url, UNSAFE.has(r.method) ? { origin: ORIGIN } : {}, ip);
        expect(res.statusCode, label).toBe(401);
        expect(res.json(), label).toMatchObject({ code: "login" });
        // Una cookie inventada tampoco abre la puerta.
        const forged = await raw(a, r.method, url, { cookie: `${SESSION_COOKIE}=${randomBytes(32).toString("base64url")}`, ...(UNSAFE.has(r.method) ? { origin: ORIGIN } : {}) }, ip);
        expect(forged.statusCode, label).toBe(401);
      }
      if (UNSAFE.has(r.method)) {
        for (const origin of [undefined, "https://evil.example", "null"]) {
          const res = await raw(a, r.method, url, origin ? { origin } : {}, ip);
          expect(res.statusCode, `${label} origin=${origin}`).toBe(403);
          expect(res.json(), label).toMatchObject({ code: "origin" });
        }
      }
    }
    expect(await a.store.auditEntries(10)).toEqual([]); // nada llegó a ejecutarse
  });

  it("con sesión: toda escritura exige el CSRF de SU sesión; la persona recibe 403 en cada ruta de admin y el admin entra", async () => {
    // La incorporación lee el diagnóstico de cada persona con el CLI: aquí, sin leer nada (solo importa el acceso por rol).
    const a = await makeApp(backend, "multi", {}, FAST, true, { incorporation: createIncorporation(async () => null) });
    const admin = await bootstrapAdmin(a);
    const { browser: member } = await addMember(a, admin, "miembro@empresa.co", "Persona Miembro");
    const routes = apiRoutes(a).filter((r) => !PUBLIC.includes(`${r.method} ${r.url}`));
    const before = (await a.store.auditEntries(500)).length;
    for (const r of routes) {
      const url = concrete(r.url);
      const label = `${r.method} ${r.url}`;
      if (UNSAFE.has(r.method)) {
        const cookie = `${SESSION_COOKIE}=${member.sid}`;
        for (const csrf of [undefined, "", admin.csrf, member.csrf.slice(0, -1)]) {
          const res = await raw(a, r.method, url, { origin: ORIGIN, cookie, ...(csrf !== undefined ? { "x-linky-csrf": csrf } : {}) }, member.ip);
          expect(res.statusCode, `${label} csrf=${csrf === admin.csrf ? "de otra sesión" : String(csrf)}`).toBe(403);
          expect(res.json(), label).toMatchObject({ code: "csrf" });
        }
      }
      if (r.admin) {
        const res = await member.req(r.method as "GET", url, {});
        expect(res.status, label).toBe(403);
        expect(res.body, label).toMatchObject({ code: "forbidden" });
      }
    }
    const forbidden = (await a.store.auditEntries(500)).slice(0, (await a.store.auditEntries(500)).length - before).filter((e) => e.action === "auth.forbidden");
    expect(forbidden).toHaveLength(routes.filter((r) => r.admin).length);
    for (const r of routes.filter((x) => x.admin && x.method === "GET")) expect((await admin.req("GET", r.url)).status, r.url).toBe(200);
  });

  it("informe de horas: cada persona el suyo; el del área y su CSV solo admin (403 a la persona, auditado)", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const admin = await bootstrapAdmin(a);
    const { browser: member, user } = await addMember(a, admin, "miembro@empresa.co", "Persona Miembro");
    const mine = await member.req("GET", "/api/reports/hours");
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ id: user.id, status: "sin_conectar" }); // sin Azure conectado no se lee nada
    for (const url of ["/api/admin/reports/hours", "/api/admin/reports/hours?sprint=Sprint%2012", "/api/admin/reports/hours.csv"]) {
      const res = await member.req("GET", url);
      expect(res.status, url).toBe(403);
      expect(res.body, url).toMatchObject({ code: "forbidden" });
      expect(res.raw, url).not.toContain("admin@empresa.co"); // ni una fila del área
    }
    expect((await a.store.auditEntries(50)).filter((e) => e.action === "auth.forbidden")).toHaveLength(3);
    const area = await admin.req("GET", "/api/admin/reports/hours");
    expect(area.status).toBe(200);
    expect((area.body as { people: Array<{ email: string }> }).people.map((p) => p.email).sort()).toEqual(["admin@empresa.co", "miembro@empresa.co"]);
    const csv = await admin.req("GET", "/api/admin/reports/hours.csv");
    expect(csv.status).toBe(200);
    expect(String(csv.headers["content-disposition"])).toMatch(/^attachment; filename="horas-/);
  });

  it("en el equipo de la persona (single) una escritura sin sesión no crea una: 401 y nada se ejecuta", async () => {
    const a = await makeApp(backend, "single", {}, FAST, true);
    await a.store.createUser("Dueña", null, "owner");
    for (const r of apiRoutes(a).filter((x) => UNSAFE.has(x.method) && !PUBLIC.includes(`${x.method} ${x.url}`))) {
      const res = await raw(a, r.method, concrete(r.url), { origin: ORIGIN }, "127.0.0.1");
      expect(res.statusCode, `${r.method} ${r.url}`).toBe(401);
      expect(res.headers["set-cookie"], `${r.method} ${r.url}`).toBeUndefined();
    }
  });
});

describe.each(BACKENDS)("aislamiento entre personas (%s)", (backend) => {
  it("memoria, aprobaciones, chats, archivos y borrado de datos: cada persona solo lo suyo, tampoco el admin", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const admin = await bootstrapAdmin(a);
    const { browser: ana, user: anaUser } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez");
    const { browser: luis, user: luisUser } = await addMember(a, admin, "luis@empresa.co", "Luis Gómez");

    // Memoria
    const saved = await ana.req("POST", "/api/memory", { text: "Ana etiqueta sus Tasks con DATOS-7" });
    expect(saved.status).toBe(200);
    const memId = String(saved.body.id);
    for (const other of [luis, admin]) {
      expect(JSON.stringify((await other.req("GET", "/api/memory")).body)).not.toContain("DATOS-7");
      expect((await other.req("DELETE", `/api/memory/${memId}`)).status).toBe(404);
      expect((await other.req("DELETE", "/api/memory")).status).toBe(200); // borra lo propio (nada)
    }
    expect(JSON.stringify((await ana.req("GET", "/api/memory")).body)).toContain("DATOS-7");

    // Aprobación pendiente de Ana: Luis no la ve ni la resuelve, ni en la conversación de Ana ni en la suya.
    const conv = await a.store.createConversation(anaUser.id, "Registro de Ana");
    const approvalId = randomUUID();
    await a.store.addApproval({ id: approvalId, userId: anaUser.id, conversationId: conv, toolCallId: "c1", toolName: "ripor_apply", input: { snapshot: "x" } });
    expect((await luis.req("POST", "/api/chat", { kind: "approval", conversationId: conv, approvalId, approve: true })).status).toBe(404);
    const own = await a.store.createConversation(luisUser.id, "De Luis");
    const tried = await luis.req("POST", "/api/chat", { kind: "approval", conversationId: own, approvalId, approve: true });
    expect(tried.events).toContainEqual({ type: "error", message: MSG.approvalNotFound });
    expect(await a.store.pendingApprovals(anaUser.id, conv)).toEqual([approvalId]);
    expect(await a.store.approval(luisUser.id, approvalId)).toBeNull();

    // Chats: listar, leer, renombrar, borrar y escribir en la de otra persona.
    for (const other of [luis, admin]) {
      expect(JSON.stringify((await other.req("GET", "/api/conversations")).body)).not.toContain("Registro de Ana");
      expect((await other.req("POST", "/api/chat", { kind: "message", conversationId: conv, text: "hola" })).status).toBe(404);
    }

    // Archivos: el de Ana no se lee, no se previsualiza ni se adjunta desde otra cuenta.
    const boundary = `----linky${randomBytes(6).toString("hex")}`;
    const up = await a.app.inject({
      method: "POST",
      url: "/api/files",
      headers: { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${ana.sid}`, "x-linky-csrf": ana.csrf, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="nota.txt"\r\nContent-Type: text/plain\r\n\r\nsolo de Ana\r\n--${boundary}--\r\n`),
      remoteAddress: ana.ip,
    });
    expect(up.statusCode).toBe(200);
    const fileId = (up.json() as { id: string }).id;
    for (const other of [luis, admin]) {
      expect((await other.req("GET", `/api/files/${fileId}`)).status).toBe(404);
      expect((await other.req("GET", `/api/files/${fileId}/preview`)).status).toBe(404);
      expect((await other.req("POST", "/api/chat", { kind: "message", text: "mira", attachmentIds: [fileId] })).status).toBe(404);
    }

    // "Borrar mis datos" de Luis no toca nada de Ana.
    expect((await luis.req("DELETE", "/api/me/data")).status).toBe(200);
    expect((await ana.req("GET", `/api/files/${fileId}`)).status).toBe(200);
    expect(await a.store.conversation(anaUser.id, conv)).not.toBeNull();
    expect((await a.store.memories(anaUser.id, "fact", 10)).map((m) => m.id)).toEqual([memId]);
  });

  it("secretos: cada persona tiene su espacio de Linky y su llave de bóveda; la de otra no abre lo ajeno", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const admin = await bootstrapAdmin(a);
    const { user: anaUser } = await addMember(a, admin, "ana.secretos@empresa.co", "Ana Pérez");
    const { user: luisUser } = await addMember(a, admin, "luis.secretos@empresa.co", "Luis Gómez");
    const wsAna = a.workspaces.forUser((await a.store.userById(anaUser.id))!);
    const wsLuis = a.workspaces.forUser((await a.store.userById(luisUser.id))!);
    expect(wsAna.linkyDir).not.toBe(wsLuis.linkyDir);
    expect(wsLuis.linkyDir.startsWith(wsAna.linkyDir) || wsAna.linkyDir.startsWith(wsLuis.linkyDir)).toBe(false);
    expect(wsAna.env.LINKY_SECRET_BACKEND).toBe("vault");
    expect(wsAna.env.LINKY_VAULT_KEY).not.toBe(wsLuis.env.LINKY_VAULT_KEY);
    const keyAna = Buffer.from(wsAna.env.LINKY_VAULT_KEY, "base64");
    const keyLuis = Buffer.from(wsLuis.env.LINKY_VAULT_KEY, "base64");
    const sealed = sealSecret(keyAna, "linky-azure-devops/pat", "pat-de-ana-que-nadie-mas-lee");
    expect(sealed).not.toContain("pat-de-ana");
    expect(openSecret(keyAna, "linky-azure-devops/pat", sealed)).toBe("pat-de-ana-que-nadie-mas-lee");
    expect(() => openSecret(keyLuis, "linky-azure-devops/pat", sealed)).toThrow();
    // La llave sale de la clave maestra y la persona: no queda en el espacio de nadie.
    expect(JSON.stringify(wsAna)).not.toContain(wsLuis.env.LINKY_VAULT_KEY);
  });

  it("recordatorios: rutas propias con sesión y CSRF, resumen solo para admin, y cada persona solo ve y cambia lo suyo", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const keys = apiRoutes(a).map((r) => `${r.method} ${r.url}`);
    expect(keys).toEqual(expect.arrayContaining(["GET /api/reminders", "PATCH /api/reminders/settings", "POST /api/reminders/check", "GET /api/admin/reminders"]));
    expect(apiRoutes(a).filter((r) => r.admin && r.url.includes("reminders")).map((r) => r.url)).toEqual(["/api/admin/reminders"]);

    const admin = await bootstrapAdmin(a);
    const { browser: ana, user: anaUser } = await addMember(a, admin, "ana.recordatorios@empresa.co", "Ana Pérez");
    const { browser: luis, user: luisUser } = await addMember(a, admin, "luis.recordatorios@empresa.co", "Luis Gómez");
    await a.store.syncReminders(anaUser.id, { pending: [{ day: "2026-11-04", reasons: ["ripor", "azure"] }], resolve: true, runDay: null, checkedAt: 1 });

    // Luis y el admin ven lo suyo (nada), no lo de Ana; sus cambios no tocan las preferencias de Ana.
    for (const other of [luis, admin]) {
      expect((await other.req("GET", "/api/reminders")).body).toMatchObject({ reminders: [], enabled: true });
      expect((await other.req("PATCH", "/api/reminders/settings", { enabled: false, hour: "07:00" })).status).toBe(200);
    }
    expect((await ana.req("GET", "/api/reminders")).body).toMatchObject({ enabled: true, hour: "18:00", reminders: [{ day: "2026-11-04" }] });
    expect(await a.store.reminders(anaUser.id)).toHaveLength(1);
    expect((await a.store.reminderPrefs(luisUser.id)).enabled).toBe(false);

    // El resumen es de admin: nombres, conteo y días; nunca el pedido ni el texto del recordatorio.
    const summary = await admin.req("GET", "/api/admin/reminders");
    expect(summary.status).toBe(200);
    expect(JSON.stringify(summary.body)).toContain("2026-11-04");
    expect(JSON.stringify(summary.body)).not.toMatch(/prompt|Registra mi jornada/);
    expect((await ana.req("GET", "/api/admin/reminders")).status).toBe(403);
    expect((await luis.req("GET", "/api/admin/reminders")).status).toBe(403);
  });
});

describe.each(BACKENDS)("sesiones (%s)", (backend) => {
  it("la cookie del inicio de sesión es HttpOnly, Secure, SameSite=Strict, de todo el sitio y vence con la sesión", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    await bootstrapAdmin(a);
    const b = new Browser(a);
    const r = await b.login("admin@empresa.co", GOOD);
    expect(r.status).toBe(200);
    const set = String(r.headers["set-cookie"]);
    expect(set).toMatch(new RegExp(`^${SESSION_COOKIE}=`));
    expect(set).toMatch(/; HttpOnly/i);
    expect(set).toMatch(/; Secure/i);
    expect(set).toMatch(/; SameSite=Strict/i);
    expect(set).toMatch(/; Path=\//i);
    expect(set).toContain(`Max-Age=${Math.floor(a.config.sessionMs / 1000)}`);
    // El CSRF va en el cuerpo, nunca en una cookie que el navegador mande solo.
    expect(set).not.toContain(b.csrf);
    expect(r.body.csrf).toBe(b.csrf);
  });

  it("fijación: un id de sesión puesto por otro no se adopta; al entrar hay uno nuevo y el plantado no sirve", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    await bootstrapAdmin(a);
    // Atacante con sesión propia válida que deja su cookie en el navegador de la víctima.
    const attacker = new Browser(a, "203.0.113.66");
    expect((await attacker.login("admin@empresa.co", GOOD)).status).toBe(200);
    const planted = [attacker.sid!, randomBytes(32).toString("base64url")];
    for (const sid of planted) {
      const victim = new Browser(a);
      victim.sid = sid;
      expect((await victim.login("admin@empresa.co", GOOD)).status).toBe(200);
      expect(victim.sid).not.toBe(sid);
      const old = new Browser(a);
      old.sid = sid;
      expect((await old.req("GET", "/api/session")).status).toBe(401);
    }
  });

  it("vencimiento absoluto: aunque se use sin parar, la sesión se cierra al cumplir su duración", async () => {
    // La sesión nace entre `antes` y `despues`: se usa hasta un segundo antes de que pueda vencer (un equipo lento no
    // la alcanza a vencer a mitad de uso) y se comprueba cerrada cuando ya venció con seguridad.
    const sessionMs = 2_500;
    const a = await makeApp(backend, "multi", { sessionMs, idleMs: 60_000 }, FAST, true);
    await bootstrapAdmin(a);
    const b = new Browser(a);
    const antes = Date.now();
    expect((await b.login("admin@empresa.co", GOOD)).status).toBe(200);
    const despues = Date.now();
    while (Date.now() < antes + sessionMs - 1_000) {
      expect((await b.req("GET", "/api/session")).status).toBe(200);
      await sleep(200);
    }
    await sleep(Math.max(0, despues + sessionMs + 300 - Date.now()));
    expect((await b.req("GET", "/api/session")).status).toBe(401);
  });

  it("cerrar sesión borra la cookie y la invalida en el servidor: repetirla, con su CSRF, ya no sirve", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    await bootstrapAdmin(a);
    const b = new Browser(a);
    await b.login("admin@empresa.co", GOOD);
    const { sid, csrf } = b;
    const out = await b.req("POST", "/api/auth/logout");
    expect(out.status).toBe(200);
    expect(String(out.headers["set-cookie"])).toMatch(new RegExp(`${SESSION_COOKIE}=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)`, "i"));
    const replay = new Browser(a);
    replay.sid = sid;
    replay.csrf = csrf;
    expect((await replay.req("GET", "/api/session")).status).toBe(401);
    expect((await replay.req("POST", "/api/memory", { text: "algo" })).status).toBe(401);
  });
});

describe.each(BACKENDS)("límites de uso (%s)", (backend) => {
  async function upload(a: App, b: Browser, bytes: Buffer) {
    const boundary = `----linky${randomBytes(6).toString("hex")}`;
    return a.app.inject({
      method: "POST",
      url: "/api/files",
      headers: { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${b.sid}`, "x-linky-csrf": b.csrf, "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="datos.csv"\r\nContent-Type: text/csv\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]),
      remoteAddress: b.ip,
    });
  }

  it("una subida mayor al tope responde 413 con el mensaje en español y no deja nada guardado", async () => {
    const a = await makeApp(backend, "multi", { maxUploadBytes: 1024 * 1024 }, FAST, true);
    const admin = await bootstrapAdmin(a);
    const { browser, user } = await addMember(a, admin, "sube@empresa.co");
    const big = await upload(a, browser, Buffer.from("a,b\n".repeat(262_145)));
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ error: MSG.fileTooBig(1) });
    expect(await a.store.fileUsage(user.id)).toEqual({ bytes: 0, files: 0 });
    expect((await upload(a, browser, Buffer.from("a,b\n1,2\n"))).statusCode).toBe(200);
  });

  it("un cuerpo JSON de más de 1 MB responde 413 sin llegar a la ruta", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const admin = await bootstrapAdmin(a);
    const r = await a.app.inject({
      method: "POST",
      url: "/api/memory",
      headers: { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${admin.sid}`, "x-linky-csrf": admin.csrf, "content-type": "application/json" },
      payload: JSON.stringify({ text: "x".repeat(1024 * 1024 + 10) }),
      remoteAddress: admin.ip,
    });
    expect(r.statusCode).toBe(413);
    expect(r.json()).toEqual({ error: MSG.tooLarge });
    expect(JSON.stringify((await admin.req("GET", "/api/memory")).body)).not.toContain("xxxx");
  });

  it("tope general por IP sin sesión: pasado el cupo del minuto responde 429; otra IP sigue", async () => {
    const a = await makeApp(backend, "multi", {}, FAST, true);
    const hit = (ip: string) => a.app.inject({ method: "GET", url: "/api/health", headers: { host: HOST }, remoteAddress: ip });
    let last = 0;
    for (let i = 0; i < 600; i++) last = (await hit("198.51.100.200")).statusCode;
    expect(last).toBe(200);
    const over = await hit("198.51.100.200");
    expect(over.statusCode).toBe(429);
    expect(over.json()).toEqual({ error: MSG.tooMany });
    expect((await hit("198.51.100.201")).statusCode).toBe(200);
  });
});

describe("logs del servidor", () => {
  it("no guardan cookies, CSRF ni contraseñas (tampoco la inicial), aunque haya errores", async () => {
    const lines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    // dev: nivel info, el más detallado (cada petición y su respuesta).
    const a = await makeApp("sqlite", "multi", { dev: true }, FAST, true, { logStream });
    const admin = await bootstrapAdmin(a);
    expect((await admin.req("POST", "/api/admin/users", { name: "Persona Log", email: "log@empresa.co", role: "usuario", password: INITIAL })).status).toBe(200);
    const b = new Browser(a);
    await firstLogin(b, "log@empresa.co", INITIAL);
    expect((await b.login("log@empresa.co", "contraseña equivocada larga")).status).toBe(401);
    expect((await b.login("log@empresa.co", GOOD)).status).toBe(200);
    await b.session();
    await b.req("POST", "/api/memory", { text: "Recuerdo de prueba para el log" });
    await b.req("GET", "/api/conversations/no-es-un-id");
    // Un error interno (500) también se registra, sin la petición que lo causó.
    a.store.listConversations = async () => {
      throw new Error("fallo simulado de la base");
    };
    expect((await b.req("GET", "/api/conversations")).status).toBe(500);
    const log = lines.join("");
    expect(log).toContain("fallo simulado de la base");
    expect(log.length).toBeGreaterThan(500);
    for (const secret of [admin.sid!, admin.csrf, b.sid!, b.csrf, GOOD, INITIAL, "contraseña equivocada larga"]) expect(log).not.toContain(secret);
    expect(log).not.toMatch(/linky_sid=/);
    expect(log).not.toContain("Recuerdo de prueba");
  });
});
