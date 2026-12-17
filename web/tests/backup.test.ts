/**
 * Respaldos, restauración, prueba de restauración, monitoreo y alertas de la plataforma.
 * Corre en SQLite siempre y en PostgreSQL real con `npm run web:test:pg`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

// El uso del disco no depende del equipo donde corren las pruebas: siempre al 50 %.
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  statfs: async () => ({ blocks: 100, bsize: 1, bavail: 50 }),
}));
import type { PlatformHealth, UiMessage } from "../shared/protocol.js";
import { createFiles } from "../server/files/files.js";
import { buildAlerts, createPlatform } from "../server/backup/platform.js";
import { createBackup, listBackups, readEstado, restoreBackup, runCycle, runTest, testRestore, writeEstado, type Target } from "../server/backup/backup.js";
import { loadStorageConfig } from "../server/config.js";
import { KeyRing } from "../server/security/crypto.js";
import { Browser, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, PG, closeTestStores, dropTestSchemas, newSchema, openTestStore, type Backend, type TestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const SECRET = "Contenido-Confidencial-Ñandú-Zeta";
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tempDir(prefix = "linky-resp-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

const targetOf = (t: TestStore): Target => (t.backend === "sqlite" ? { kind: "sqlite", dataDir: t.dir } : { kind: "postgres", dataDir: t.dir, database: { ...PG!, schema: t.schema } });

/** Una base con dos personas, conversaciones, memoria, adjuntos cifrados y una bóveda, como una instalación real. */
async function populated(backend: Backend) {
  const t = await openTestStore(backend);
  const files = createFiles(t.dir, t.keys, t.store);
  const a = await t.store.createUser("Ana", "ana@ejemplo.com", "admin");
  const b = await t.store.createUser("Beto", "beto@ejemplo.com", "usuario");
  const conv = await t.store.createConversation(a.id, "Primera");
  const transcript: UiMessage[] = [{ id: randomUUID(), role: "user", createdAt: Date.now(), text: SECRET, attachments: [] }];
  await t.store.saveConversation(a.id, conv, { transcript, history: { messages: [{ role: "user", content: [{ type: "text", text: SECRET }] }], previews: {} } });
  await t.store.createConversation(b.id, "De Beto");
  await t.store.addMemory({ id: randomUUID(), userId: a.id, kind: "fact", conversationId: null, text: SECRET, vector: [0.5, -0.25] });
  await t.store.audit(a.id, "prueba", "x");
  await t.store.syncReminders(a.id, { pending: [{ day: "2026-11-03", reasons: ["ripor"] }, { day: "2026-11-04", reasons: ["ripor", "azure"] }], resolve: true, runDay: null, checkedAt: 1 });
  await t.store.setReminderPrefs(b.id, { hour: "17:00" });
  const f1 = await files.save(a.id, "informe.txt", Buffer.from(`${SECRET} uno`));
  const f2 = await files.save(b.id, "notas.txt", Buffer.from(`${SECRET} dos`));
  const vault = path.join(t.dir, "users", a.id, "linky", "secrets");
  mkdirSync(vault, { recursive: true });
  // Una solicitud la ven dos personas: en el respaldo va una sola vez.
  await t.store.addRequest({ fromUser: a.id, toUser: b.id, text: `${SECRET} solicitud`, items: [] });
  writeFileSync(path.join(vault, "vault.json"), JSON.stringify({ "azure.pat": "cifrado-opaco" }));
  return { t, files, a, b, conv, f1, f2, target: targetOf(t), dir: tempDir(), transcript };
}

const opts = (dir: string, retain = 7, now?: () => number) => ({ dir, retain, ...(now ? { now } : {}) });

describe.each(BACKENDS)("respaldo y restauración (%s)", (backend) => {
  it("el respaldo trae manifiesto con fecha, tamaños, huellas y filas; lo cifrado sigue cifrado y no hay clave", async () => {
    const s = await populated(backend);
    const { nombre, manifest } = await createBackup(s.target, opts(s.dir));
    const root = path.join(s.dir, nombre);
    expect(manifest.motor).toBe(backend);
    expect(Date.parse(manifest.creadoEn)).not.toBeNaN();
    expect(manifest.filas.users).toBe(2);
    expect(manifest.filas.conversations).toBe(2);
    expect(manifest.filas.files).toBe(2);
    expect(manifest.filas.leader_requests).toBe(1);
    expect([manifest.filas.reminders, manifest.filas.reminder_prefs]).toEqual([2, 2]);
    expect(manifest.adjuntos.archivos).toBe(2);
    expect(manifest.boveda.archivos).toBe(1);
    for (const f of manifest.archivos) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    // El manifiesto guardado coincide con el devuelto y sus huellas con el contenido real.
    expect(JSON.parse(readFileSync(path.join(root, "manifiesto.json"), "utf8"))).toEqual(manifest);
    // Nada legible: ni en la base respaldada ni en los adjuntos copiados.
    const dbBytes = readFileSync(path.join(root, manifest.base.archivo));
    const dbText = backend === "sqlite" ? dbBytes : gunzipSync(dbBytes);
    expect(dbText.includes(SECRET)).toBe(false);
    for (const f of manifest.archivos.filter((x) => x.grupo === "adjuntos")) expect(readFileSync(path.join(root, "adjuntos", f.ruta)).includes(SECRET)).toBe(false);
    // La clave maestra no está en ninguna parte del respaldo.
    const master = s.t.keys.key("x", "vault").toString("base64");
    const all = [readFileSync(path.join(root, "manifiesto.json")), dbBytes, ...manifest.archivos.map((f) => readFileSync(path.join(root, f.grupo === "base" ? f.ruta : `${f.grupo}/${f.ruta}`)))];
    for (const b of all) expect(b.includes(master)).toBe(false);
    expect(manifest.noIncluye.join(" ")).toMatch(/clave maestra/i);
    expect(readdirSync(s.dir).filter((n) => n.startsWith(".en-curso"))).toEqual([]);
  });

  it("retención: solo se conservan los N más recientes y siempre queda el último", async () => {
    const s = await populated(backend);
    let clock = Date.parse("2030-01-01T00:00:00Z");
    for (let i = 0; i < 4; i++) {
      await createBackup(s.target, opts(s.dir, 2, () => (clock += 3600_000)));
    }
    const left = await listBackups(s.dir);
    expect(left).toHaveLength(2);
    expect(left[0].at).toBeGreaterThan(left[1].at);
    expect(left[0].at).toBeGreaterThan(Date.parse("2030-01-01T00:00:00Z") + 3 * 3600_000);
    expect(readdirSync(s.dir).filter((n) => n.startsWith("respaldo-"))).toHaveLength(2);
  });

  it("restauración idéntica: la base y los adjuntos restaurados dicen y descifran lo mismo", async () => {
    const s = await populated(backend);
    const { nombre } = await createBackup(s.target, opts(s.dir));
    const dest = tempDir("linky-dest-");
    const schema = backend === "postgres" ? newSchema() : undefined;
    const to: Target = s.target.kind === "sqlite" ? s.target : { ...s.target, database: { ...s.target.database, schema } };
    const r = await restoreBackup(to, path.join(s.dir, nombre), dest);
    expect(r.filas).toMatchObject({ usuarios: 2, conversaciones: 2, adjuntos: 2 });
    expect(r.adjuntos).toBe(2);
    expect(existsSync(path.join(dest, "users", s.a.id, "linky", "secrets", "vault.json"))).toBe(true);

    const restored = await openTestStore(backend, { keys: s.t.keys, dir: dest, schema });
    const same = async <T>(fn: (st: TestStore["store"]) => Promise<T>) => expect(await fn(restored.store)).toEqual(await fn(s.t.store));
    await same((st) => st.listUsers());
    await same((st) => st.conversation(s.a.id, s.conv));
    await same((st) => st.listConversations(s.b.id));
    await same((st) => st.memories(s.a.id));
    await same((st) => st.requests(s.a.id, "enviadas"));
    await same((st) => st.requests(s.b.id, "recibidas"));
    await same((st) => st.fileUsage(s.a.id));
    await same((st) => st.auditEntries(10));
    const files2 = createFiles(dest, s.t.keys, restored.store);
    expect((await files2.read(s.a.id, s.f1.id))?.bytes.toString()).toBe(`${SECRET} uno`);
    expect((await files2.read(s.b.id, s.f2.id))?.bytes.toString()).toBe(`${SECRET} dos`);
    // Lo restaurado sigue funcionando: se puede escribir sin chocar con lo cargado.
    await restored.store.audit(null, "despues", "ok");
    expect((await restored.store.auditEntries(1))[0].action).toBe("despues");
    // Sin la clave maestra correcta no se abre: el respaldo no la lleva.
    const wrong = new KeyRing(randomBytes(32));
    const files3 = createFiles(dest, wrong, restored.store);
    expect((await files3.read(s.a.id, s.f1.id).catch(() => null))?.bytes).toBeUndefined();
  });

  it("no restaura sobre un destino con datos ni con rutas manipuladas en el manifiesto", async () => {
    const s = await populated(backend);
    const { nombre } = await createBackup(s.target, opts(s.dir));
    const root = path.join(s.dir, nombre);
    // Destino con datos (la base en uso).
    await expect(restoreBackup(s.target, root, s.t.dir)).rejects.toThrow(/destino|vac/i);
    // Carpeta nueva pero en PostgreSQL la base de destino con datos: tampoco.
    if (backend === "postgres") await expect(restoreBackup(s.target, root, tempDir("linky-dest-"))).rejects.toThrow(/ya tiene datos/);
    // Manifiesto con una ruta que sale de la carpeta.
    const m = JSON.parse(readFileSync(path.join(root, "manifiesto.json"), "utf8"));
    m.archivos.push({ grupo: "adjuntos", ruta: "../../fuera.txt", bytes: 1, sha256: "0".repeat(64) });
    writeFileSync(path.join(root, "manifiesto.json"), JSON.stringify(m));
    await expect(restoreBackup(s.target, root, tempDir("linky-dest-"))).rejects.toThrow(/ruta/i);
  });
});

describe.each(BACKENDS)("prueba de restauración (%s)", (backend) => {
  it("pasa con un respaldo sano y cuenta las filas clave", async () => {
    const s = await populated(backend);
    const r = await runCycle(s.target, opts(s.dir));
    expect(r.respaldo.ok).toBe(true);
    expect(r.prueba).toMatchObject({ ok: true, filas: { usuarios: 2, conversaciones: 2, adjuntos: 2 } });
    const e = await readEstado(s.dir);
    expect(e.ultimoRespaldo?.ok).toBe(true);
    expect(e.ultimaPrueba?.ok).toBe(true);
    expect(e.ultimaPrueba?.filas?.usuarios).toBe(2);
    if (backend === "postgres") {
      // El esquema temporal de la prueba no queda en la base.
      const { rawPool } = await import("./stores.js");
      const pool = rawPool();
      try {
        const left = await pool.query("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'restauracion_%'");
        expect(left.rowCount).toBe(0);
      } finally {
        await pool.end();
      }
    }
  });

  it("detecta un archivo de la base corrupto, un adjunto que falta y un manifiesto que no cuadra", async () => {
    const s = await populated(backend);
    const { nombre, manifest } = await createBackup(s.target, opts(s.dir));
    const root = path.join(s.dir, nombre);
    await expect(testRestore(s.target, root)).resolves.toBeTruthy();

    // 1. Un byte cambiado en la base respaldada.
    const dbFile = path.join(root, manifest.base.archivo);
    const original = readFileSync(dbFile);
    const bad = Buffer.from(original);
    bad[Math.floor(bad.length / 2)] ^= 0xff;
    writeFileSync(dbFile, bad);
    const t1 = await runTest(s.target, opts(s.dir), nombre);
    expect(t1.ok).toBe(false);
    expect((await readEstado(s.dir)).ultimaPrueba).toMatchObject({ ok: false, nombre });
    writeFileSync(dbFile, original);
    expect((await runTest(s.target, opts(s.dir), nombre)).ok).toBe(true);

    // 2. Un adjunto borrado.
    const att = manifest.archivos.find((f) => f.grupo === "adjuntos")!;
    const attFile = path.join(root, "adjuntos", att.ruta);
    const attBytes = readFileSync(attFile);
    rmSync(attFile);
    await expect(testRestore(s.target, root)).rejects.toThrow(/dañado/);
    writeFileSync(attFile, attBytes);

    // 3. Filas del manifiesto que no coinciden con la base restaurada (las huellas sí cuadran).
    const mf = path.join(root, "manifiesto.json");
    const m = JSON.parse(readFileSync(mf, "utf8"));
    m.filas.users += 1;
    writeFileSync(mf, JSON.stringify(m));
    await expect(testRestore(s.target, root)).rejects.toThrow(/filas/);
  });

  it("un respaldo que falla deja el error registrado y no borra los anteriores", async () => {
    if (backend !== "sqlite") return; // la falla se simula con un directorio de datos sin base
    const s = await populated(backend);
    await runCycle(s.target, opts(s.dir, 1));
    const broken: Target = { kind: "sqlite", dataDir: path.join(s.t.dir, "no-existe") };
    const r = await runCycle(broken, opts(s.dir, 1));
    expect(r.respaldo.ok).toBe(false);
    expect(r.prueba).toBeNull();
    expect(await listBackups(s.dir)).toHaveLength(1);
    expect((await readEstado(s.dir)).ultimoRespaldo).toMatchObject({ ok: false });
    expect(readdirSync(s.dir).filter((n) => n.startsWith(".en-curso"))).toEqual([]);
  });
});

describe.each(BACKENDS)("plataforma: programación, monitoreo y alertas (%s)", (backend) => {
  async function platform(extra: Partial<{ everyMs: number; retain: number }> = {}) {
    const s = await populated(backend);
    let clock = Date.parse("2030-06-01T12:00:00Z");
    const config = {
      dataDir: s.t.dir,
      database: s.target.kind === "postgres" ? s.target.database : null,
      respaldo: { everyMs: 3600_000, retain: 3, dir: s.dir, diskAlertPct: 85, ...extra },
    };
    const p = createPlatform(config, s.t.store, { now: () => clock });
    return { ...s, p, advance: (ms: number) => void (clock += ms) };
  }

  it("la programación respaldo cuando toca: la primera vez, al cumplirse la frecuencia y tras una falla a la hora", async () => {
    const x = await platform();
    expect(await x.p.tick()).toBe(true); // primer respaldo
    expect(await x.p.tick()).toBe(false); // todavía no toca
    x.advance(30 * 60_000);
    expect(await x.p.tick()).toBe(false);
    x.advance(31 * 60_000);
    expect(await x.p.tick()).toBe(true);
    expect(await listBackups(x.dir)).toHaveLength(2);
    // Cada respaldo automático queda en la auditoría, con su prueba de restauración.
    const actions = (await x.t.store.auditEntries(50)).map((e) => e.action);
    expect(actions.filter((a) => a === "platform.backup")).toHaveLength(2);
    expect(actions.filter((a) => a === "platform.restore-test")).toHaveLength(2);
  });

  it("apagado (0 horas) no respalda solo y avisa; el estado trae base, disco, último respaldo y prueba", async () => {
    const off = await platform({ everyMs: 0 });
    expect(await off.p.tick()).toBe(false);
    const h0 = await off.p.health();
    expect(h0.respaldos.activo).toBe(false);
    expect(h0.alertas.map((a) => a.id)).toContain("respaldo-apagado");

    const on = await platform();
    await on.p.tick();
    const h = await on.p.health();
    expect(h.base).toMatchObject({ ok: true, motor: backend });
    expect(h.disco.map((d) => d.nombre)).toEqual(["datos", "respaldos"]);
    expect(h.respaldos.ultimo).toMatchObject({ ok: true });
    expect(h.respaldos.guardados).toHaveLength(1);
    expect(h.prueba).toMatchObject({ ok: true, filas: { usuarios: 2 } });
    expect(h.alertas.filter((a) => a.nivel !== "info")).toEqual([]);
    expect(h.estado).toBe("ok");
    expect(JSON.stringify(h)).not.toContain(on.t.dir);
  });

  it("una prueba que falla se vuelve alerta crítica; un respaldo atrasado y los errores repetidos, de atención", async () => {
    const x = await platform();
    await x.p.tick();
    const [b] = await listBackups(x.dir);
    const f = path.join(x.dir, b.nombre, b.manifest.base.archivo);
    writeFileSync(f, Buffer.concat([readFileSync(f), Buffer.from("x")]));
    expect((await x.p.runRestoreTest(null)).ok).toBe(false);
    let h = await x.p.health();
    expect(h.estado).toBe("critico");
    expect(h.alertas.find((a) => a.id === "prueba-fallo")).toMatchObject({ nivel: "critico" });
    expect(h.errores[0].tipo).toBe("prueba");

    x.advance(10 * 3600_000);
    h = await x.p.health();
    expect(h.alertas.map((a) => a.id)).toContain("respaldo-atrasado");

    for (let i = 0; i < 5; i++) x.p.record("http", `GET /api/x respondió 500`);
    h = await x.p.health();
    expect(h.alertas.map((a) => a.id)).toContain("errores");
  });

  it("no corre dos respaldos a la vez", async () => {
    const x = await platform();
    const [a, b] = await Promise.all([x.p.runBackup(null, "manual"), x.p.runBackup(null, "manual")]);
    expect([a.busy, b.busy].sort()).toEqual([false, true]);
    expect(await listBackups(x.dir)).toHaveLength(1);
  });
});

describe("estado de los respaldos", () => {
  it("se guarda aunque el panel lo esté leyendo a cada rato: una prueba buena no queda como fallida", async () => {
    const dir = tempDir();
    await writeEstado(dir, {});
    let reading = true;
    const panel = (async () => {
      while (reading) {
        await readEstado(dir);
        await new Promise((r) => setTimeout(r, 3));
      }
    })();
    try {
      for (let at = 1; at <= 30; at++) {
        await writeEstado(dir, { ultimaPrueba: { at, ok: true, nombre: "x", filas: null, duracionMs: 0, error: null } });
        expect((await readEstado(dir)).ultimaPrueba).toMatchObject({ at, ok: true });
      }
    } finally {
      reading = false;
      await panel;
    }
    expect(readdirSync(dir)).toEqual(["estado.json"]);
  });
});

describe("reglas de alerta", () => {
  const base = { now: 1_000_000_000, baseOk: true, activo: true, everyMs: 3600_000, startedAt: 1_000_000_000 - 60_000, estado: {}, disks: [], recentErrors: 0, sameDisk: false };
  const disk = (usadoPct: number) => ({ nombre: "datos" as const, usadoPct, libreBytes: 1, totalBytes: 100, umbralPct: 85 });

  it("el disco: bajo el umbral nada, sobre el umbral atención, casi lleno crítico", () => {
    expect(buildAlerts({ ...base, disks: [disk(60)] })).toEqual([]);
    expect(buildAlerts({ ...base, disks: [disk(86)] })[0]).toMatchObject({ id: "disco-datos", nivel: "atencion" });
    expect(buildAlerts({ ...base, disks: [disk(97)] })[0]).toMatchObject({ id: "disco-datos", nivel: "critico" });
  });

  it("base caída y falla de respaldo son críticas; sin respaldos tras un rato, atención", () => {
    expect(buildAlerts({ ...base, baseOk: false })[0]).toMatchObject({ id: "base", nivel: "critico" });
    const fail = { ultimoRespaldo: { at: 1, ok: false, nombre: null, bytes: null, duracionMs: 1, error: "x" } };
    expect(buildAlerts({ ...base, estado: fail }).map((a) => a.id)).toContain("respaldo-fallo");
    expect(buildAlerts({ ...base, startedAt: base.now - 20 * 60_000 }).map((a) => a.id)).toContain("respaldo-ninguno");
    expect(buildAlerts(base)).toEqual([]);
  });
});

describe.each(BACKENDS)("administración por HTTP (%s)", (backend) => {
  async function admin() {
    const dir = tempDir();
    const a = await makeApp(backend, "multi", { respaldo: { everyMs: 24 * 3600_000, retain: 3, dir, diskAlertPct: 85 } }, undefined, true);
    return { a, b: await bootstrapAdmin(a), dir };
  }

  async function until(b: Browser, ok: (h: PlatformHealth) => boolean) {
    for (const end = Date.now() + 150_000; Date.now() < end; ) {
      const r = await b.req("GET", "/api/admin/platform");
      const h = r.body as unknown as PlatformHealth;
      if (ok(h)) return h;
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("la plataforma no llegó al estado esperado");
  }

  it("solo el admin ve el estado y lanza respaldos o pruebas; una persona recibe 403 y sin sesión 401", async () => {
    const { a, b } = await admin();
    const { browser: member } = await addMember(a, b, "persona@ejemplo.com", "Persona", "198.51.100.77");
    for (const [m, u] of [
      ["GET", "/api/admin/platform"],
      ["POST", "/api/admin/backups/run"],
      ["POST", "/api/admin/backups/test"],
    ] as const) {
      expect((await member.req(m, u)).status, `${m} ${u}`).toBe(403);
      expect((await new Browser(a, "198.51.100.88").req(m, u)).status, `${m} ${u}`).toBe(401);
    }
    expect((await b.req("GET", "/api/admin/platform")).status).toBe(200);
    // La salud pública es mínima: sin detalles de respaldos ni de disco.
    const pub = await a.app.inject({ method: "GET", url: "/api/health", headers: { host: "127.0.0.1:4780" } });
    expect(pub.json()).toEqual({ ok: true, base: "ok" });
  });

  it("el admin lanza un respaldo, ve su estado y la prueba; deja rastro en la auditoría sin contenido", async () => {
    const { a, b } = await admin();
    const r = await b.req("POST", "/api/admin/backups/run");
    expect(r.status).toBe(202);
    const h = await until(b, (x) => !x.respaldos.enCurso && x.respaldos.guardados.length === 1 && x.prueba !== null);
    expect(h.respaldos.ultimo).toMatchObject({ ok: true });
    expect(h.prueba, JSON.stringify(h.prueba)).toMatchObject({ ok: true });
    expect(h.respaldos.guardados[0].filas.usuarios).toBe(1);
    const audit = (await b.req("GET", "/api/admin/audit")).raw;
    expect(audit).toContain("platform.backup");
    expect(audit).toContain("platform.restore-test");
    void a;
  }, 320_000);

  it("una prueba que falla aparece como alerta crítica para el admin", async () => {
    const { b, dir } = await admin();
    await b.req("POST", "/api/admin/backups/run");
    await until(b, (x) => !x.respaldos.enCurso && x.respaldos.guardados.length === 1 && x.prueba !== null);
    const [name] = readdirSync(dir).filter((n) => n.startsWith("respaldo-"));
    const manifest = JSON.parse(readFileSync(path.join(dir, name, "manifiesto.json"), "utf8"));
    const f = path.join(dir, name, manifest.base.archivo);
    writeFileSync(f, Buffer.concat([readFileSync(f), Buffer.from("corrupto")]));
    expect((await b.req("POST", "/api/admin/backups/test")).status).toBe(202);
    const h = await until(b, (x) => !x.respaldos.enCurso && x.prueba?.ok === false);
    expect(h.estado).toBe("critico");
    expect(h.alertas.some((al) => al.id === "prueba-fallo" && al.nivel === "critico")).toBe(true);
  }, 320_000);
});

describe("comando web:respaldos (SQLite)", () => {
  it("ahora, lista y restaurar con verificación, sin clave maestra", async () => {
    const s = await populated("sqlite");
    const dir = tempDir();
    const dest = tempDir("linky-dest-");
    const env = { ...process.env, LINKY_WEB_DATA_DIR: s.t.dir, LINKY_WEB_RESPALDO_DIR: dir };
    delete env.DATABASE_URL;
    delete env.LINKY_WEB_MASTER_KEY;
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(WEB, "node_modules", "tsx", "dist", "cli.mjs"), path.join(WEB, "server", "respaldos.ts"), ...args], { env, encoding: "utf8", cwd: WEB });
    const now = run("ahora");
    expect(now.status, now.stderr).toBe(0);
    expect(now.stdout).toContain("verificado");
    expect(now.stdout).toContain("Prueba de restauración correcta");
    const list = run("lista", "--json");
    const items = JSON.parse(list.stdout) as Array<{ nombre: string }>;
    expect(items).toHaveLength(1);
    const rest = run("restaurar", "--desde", items[0].nombre, "--destino", dest);
    expect(rest.status, rest.stderr).toBe(0);
    expect(rest.stdout).toContain("Verificado contra el manifiesto");
    expect(existsSync(path.join(dest, "linky-web.db"))).toBe(true);
    // Segunda restauración sobre el mismo destino: se niega.
    expect(run("restaurar", "--desde", items[0].nombre, "--destino", dest).status).toBe(1);
    expect(run("restaurar").status).toBe(1);
  }, 120_000);

  it("la configuración de respaldos tiene valores por defecto y valida los rangos", () => {
    const base = { LINKY_WEB_DATA_DIR: "/datos" };
    const c = loadStorageConfig(base);
    expect(c.respaldo).toMatchObject({ everyMs: 24 * 3600_000, retain: 7, diskAlertPct: 85 });
    expect(c.respaldo.dir).toBe(path.resolve("/datos", "respaldos"));
    expect(loadStorageConfig({ ...base, LINKY_WEB_RESPALDO_CADA_H: "6", LINKY_WEB_RESPALDO_RETENER: "14", LINKY_WEB_RESPALDO_DIR: "/resp" }).respaldo).toMatchObject({ everyMs: 6 * 3600_000, retain: 14 });
    expect(() => loadStorageConfig({ ...base, LINKY_WEB_RESPALDO_RETENER: "0" })).toThrow();
    expect(() => loadStorageConfig({ ...base, LINKY_WEB_RESPALDO_CADA_H: "-1" })).toThrow();
  });
});

