/**
 * La clave maestra contra la base, en SQLite y en PostgreSQL real:
 * - Al arrancar: sin clave con datos cifrados, o con otra clave, no abre (y no crea ni guarda una clave nueva); con la
 *   base vacía, la clave nueva se guarda y queda su testigo.
 * - Una fila que no abre con la clave actual no tumba ninguna lista (store y HTTP) y se registra una sola vez.
 * - `web:mantenimiento -- ilegibles`: en seco por defecto; con --si, respaldo y borrado solo de lo ilegible.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { sealSecret } from "../../agent/lib/security/vaultStore.js";
import { runMantenimiento } from "../server/mantenimiento.js";
import { KeyRing, type MasterKey } from "../server/security/crypto.js";
import { openStore, type OpenedStore } from "../server/store/db.js";
import { MasterKeyError, SEALED_TABLES } from "../server/store/keyCheck.js";
import { onUnreadable, type UnreadableNote } from "../server/store/unreadable.js";
import { addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, PG, closeTestStores, dropTestSchemas, newSchema, openTestStore, type Backend, type TestStore } from "./stores.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const opened: OpenedStore[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.close().catch(() => undefined);
  onUnreadable();
  await closeTestStores();
});
afterAll(dropTestSchemas);

type Base = { backend: Backend; dir: string; schema?: string };
const tmp = (p = "linky-clave-") => mkdtempSync(path.join(tmpdir(), p));
const freshBase = (backend: Backend): Base => ({ backend, dir: tmp(), schema: backend === "postgres" ? newSchema() : undefined });
const baseOf = (t: TestStore): Base => ({ backend: t.backend, dir: t.dir, schema: t.schema });
/** Otra conexión a la misma base (mismo archivo o esquema) con la clave que se indique; con `master`, se comprueba. */
async function open(b: Base, key: Buffer, master?: MasterKey) {
  const s = await openStore(b.dir, new KeyRing(key), b.backend === "postgres" ? { ...PG!, schema: b.schema } : null, master);
  opened.push(s);
  return s;
}
const fromFile = (key: Buffer): MasterKey => ({ key, source: "file" });

describe.each(BACKENDS)("clave maestra contra la base (%s)", (backend) => {
  it("base vacía: la clave nueva se guarda y queda su testigo; después se comprueba con él", async () => {
    const b = freshBase(backend);
    const key = randomBytes(32);
    const saved: string[] = [];
    const first = await open(b, key, { key, source: "keyring", save: async () => void saved.push("guardada") });
    expect(first.keyCheck).toEqual({ estado: "nueva" });
    expect(saved).toEqual(["guardada"]);
    expect(await first.keyWitness()).toBeTruthy();
    const u = await first.createUser("Ana", null, "usuario");
    await first.createConversation(u.id, "Registro del día");
    await first.close();
    const again = await open(b, key, { key, source: "keyring" });
    expect(again.keyCheck).toEqual({ estado: "testigo" });
    expect((await again.listConversations(u.id)).map((c) => c.title)).toEqual(["Registro del día"]);
  });

  it("base con datos y sin clave: no arranca, no guarda una clave nueva y dice cómo poner la original", async () => {
    // Con testigo (creada con esta versión) y sin él (base anterior): igual.
    for (const withWitness of [true, false]) {
      const b = freshBase(backend);
      const key = randomBytes(32);
      const s = await open(b, key, withWitness ? fromFile(key) : undefined);
      await s.createConversation((await s.createUser("Ana", null, "usuario")).id, "algo");
      await s.close();
      const saved: string[] = [];
      const fresh = randomBytes(32);
      const err = await open(b, fresh, { key: fresh, source: "keyring", save: async () => void saved.push("no") }).catch((e: Error) => e);
      expect(err).toBeInstanceOf(MasterKeyError);
      expect((err as Error).message).toMatch(/ya tiene datos cifrados.*no llegó su clave maestra/);
      expect((err as Error).message).toContain("LINKY_WEB_MASTER_KEY_FILE=");
      expect(saved).toEqual([]);
      expect(await open(b, key, fromFile(key)).then((x) => x.keyCheck?.estado)).toBe(withWitness ? "testigo" : "muestra");
    }
  });

  it("clave equivocada: no arranca, con testigo o sin él; con la correcta, la base anterior gana su testigo", async () => {
    const b = freshBase(backend);
    const [right, wrong] = [randomBytes(32), randomBytes(32)];
    const s = await open(b, right);
    const u = await s.createUser("Ana", null, "usuario");
    await s.addMemory({ id: randomUUID(), userId: u.id, kind: "fact", conversationId: null, text: "usa la etiqueta X", vector: null });
    await s.close();
    await expect(open(b, wrong, fromFile(wrong))).rejects.toThrow(/del archivo de LINKY_WEB_MASTER_KEY_FILE no abre los datos cifrados/);
    const ok = await open(b, right, fromFile(right));
    expect(ok.keyCheck).toEqual({ estado: "muestra", probadas: 1 });
    await ok.close();
    // Ya con testigo: la otra clave sigue sin abrir, aunque la base no tuviera más filas que probar.
    await expect(open(b, wrong, { key: wrong, source: "env" })).rejects.toThrow(/de LINKY_WEB_MASTER_KEY no abre/);
    expect((await open(b, right, fromFile(right))).keyCheck).toEqual({ estado: "testigo" });
  });

  it("sin filas cifradas pero con bóvedas de personas: tampoco acepta una clave nueva ni otra", async () => {
    const b = freshBase(backend);
    const key = new KeyRing(randomBytes(32));
    const id = randomUUID();
    const vault = path.join(b.dir, "users", id, "linky", "secrets");
    mkdirSync(vault, { recursive: true });
    writeFileSync(path.join(vault, "vault.json"), JSON.stringify({ "linky-azure-devops::pat": sealSecret(key.key(id, "vault"), "linky-azure-devops::pat", "pat-sintetico") }));
    const fresh = randomBytes(32);
    await expect(open(b, fresh, { key: fresh, source: "keyring", save: async () => undefined })).rejects.toThrow(/no llegó su clave maestra/);
    await expect(open(b, fresh, fromFile(fresh))).rejects.toThrow(/no abre los datos/);
  });
});

/** Una fila en cada tabla cifrada, con la clave del store. */
async function oneOfEach(store: OpenedStore, ana: string, luis: string) {
  const conv = await store.createConversation(ana, "conversación");
  await store.addMemory({ id: randomUUID(), userId: ana, kind: "fact", conversationId: null, text: "recuerdo", vector: [0.5] });
  const fileId = randomUUID();
  await store.addFile({ id: fileId, userId: ana, name: "acta.txt", mediaType: "text/plain", kind: "text", size: 1, blob: randomBytes(32).toString("hex"), digest: randomBytes(32).toString("hex"), createdAt: Date.now() });
  await store.addFileDoc({ fileId, userId: ana, rootId: fileId, fromId: null, version: 1, body: { cambios: [] } as never, createdAt: Date.now() });
  await store.addApproval({ id: randomUUID(), userId: ana, conversationId: conv, toolCallId: "t", toolName: "ripor_apply", input: { a: 1 } });
  const req = await store.addRequest({ fromUser: ana, toUser: luis, text: "solicitud", items: [] });
  await store.settleRequest(luis, req, "hecha", "respuesta");
  await store.addMessage({ fromUser: ana, toUser: luis, text: "hola", items: [] });
  const auto = await store.addAutomation(ana, { nombre: "x", activa: true } as never, null);
  await store.addRun(ana, auto, "hecha", { detail: [] });
  await store.addNotice(ana, "recordatorio", { title: "t", text: "x", link: null });
  const template = await store.addTemplate(ana, { titulo: "Plantilla", texto: "", icono: "bolt", draft: { nombre: "x" } as never, compartida: true });
  await store.setTemplateShares(ana, template, [luis], { titulo: "Plantilla", texto: "", icono: "bolt", draft: { nombre: "x" } as never });
  await store.saveBridge(ana, "huella", { cuenta: "ana@empresa.co", version: 1, problemas: [] });
  await store.putGoogleDay(ana, "calendario", "2026-12-14", []);
  const task = await store.addGoogleTask(ana, "hoja_leer", "pendiente", { hoja: "x" });
  await store.moveGoogleTask(ana, task, "pendiente", "hecha", { ok: true });
  const sheet = await store.addSheet(ana, { nombre: "Cronograma" } as never);
  await store.setSheetShares(ana, sheet, [{ toUser: luis, body: { permiso: "leer" } as never }]);
  await store.setChatSpace(ana, { url: "https://chat.google.com/room/x", name: "Equipo", team: true });
  await store.saveAiConnection({ id: "deepseek", provider: "deepseek", name: "DeepSeek", secret: { apiKey: "sk-sintetica-0000000000" }, keyHint: "sk-…", location: null, model: "deepseek-chat", models: [], test: null, updatedBy: null });
  return conv;
}

describe.each(BACKENDS)("filas que no abren con la clave actual (%s)", (backend) => {
  it("cada tabla cifrada está en el registro con su AAD: con la clave de la base nada sale; con otra, todas", async () => {
    const t = await openTestStore(backend);
    const [ana, luis] = [await t.store.createUser("Ana", "ana@empresa.co", "usuario"), await t.store.createUser("Luis", null, "usuario")];
    await oneOfEach(t.store, ana.id, luis.id);
    const good = await t.store.unreadableRows();
    expect(good.grupos).toEqual([]);
    expect(good.revisadas).toBe(SEALED_TABLES.length);
    const other = await open(baseOf(t), randomBytes(32));
    const bad = await other.unreadableRows();
    expect(bad.grupos.map((g) => g.tabla).sort()).toEqual(SEALED_TABLES.map((x) => x.table).sort());
    expect(bad.grupos.find((g) => g.tabla === "ai_connections")?.persona).toBeNull();
  });

  it("las listas responden sin ellas, se registran una sola vez y el conector pide volver a conectar", async () => {
    const t = await openTestStore(backend);
    const other = await open(baseOf(t), randomBytes(32));
    const notes: UnreadableNote[] = [];
    onUnreadable((n) => notes.push(n));
    const ana = await t.store.createUser("Ana", "ana@empresa.co", "usuario");
    const luis = await t.store.createUser("Luis", null, "usuario");
    const bad = await other.createConversation(ana.id, "de otra clave");
    const good = await t.store.createConversation(ana.id, "buena");
    await other.addMemory({ id: randomUUID(), userId: ana.id, kind: "fact", conversationId: null, text: "de otra clave", vector: [1] });
    await t.store.addMemory({ id: randomUUID(), userId: ana.id, kind: "fact", conversationId: null, text: "recuerdo bueno", vector: [1] });
    await other.addMessage({ fromUser: luis.id, toUser: ana.id, text: "de otra clave", items: [] });
    await new Promise((r) => setTimeout(r, 5)); // el bueno es el último del hilo
    await t.store.addMessage({ fromUser: ana.id, toUser: luis.id, text: "hola", items: [] });
    await other.addAutomation(ana.id, { nombre: "mala", activa: false } as never, null);
    await other.addNotice(ana.id, "recordatorio", { title: "t", text: "x", link: null });
    await other.addRequest({ fromUser: ana.id, toUser: luis.id, text: "de otra clave", items: [] });
    await other.setChatSpace(ana.id, { url: "https://chat.google.com/room/x", name: "Equipo", team: true });
    await other.saveBridge(ana.id, "huella", { cuenta: "ana@empresa.co", version: 1, problemas: [] });
    await other.saveAiConnection({ id: "deepseek", provider: "deepseek", name: "DeepSeek", secret: { apiKey: "sk-sintetica-0000000000" }, keyHint: "sk-…", location: null, model: "deepseek-chat", models: [], test: null, updatedBy: null });

    expect((await t.store.listConversations(ana.id)).map((c) => c.id)).toEqual([good]);
    expect(await t.store.listConversations(ana.id)).toHaveLength(1);
    expect(await t.store.conversation(ana.id, bad)).toBeNull();
    expect((await t.store.memories(ana.id)).map((m) => m.text)).toEqual(["recuerdo bueno"]);
    expect((await t.store.searchMemories(ana.id, "recuerdo otra clave", { limit: 10, recent: 10 })).map((m) => m.text)).toEqual(["recuerdo bueno"]);
    expect((await t.store.messages(ana.id, luis.id)).map((m) => m.text)).toEqual(["hola"]);
    expect((await t.store.threads(ana.id)).map((x) => x.last.text)).toEqual(["hola"]);
    expect(await t.store.automations(ana.id)).toEqual([]);
    expect(await t.store.notices(ana.id)).toEqual([]);
    expect(await t.store.requests(ana.id, "enviadas")).toEqual([]);
    expect(await t.store.chatSpace(ana.id)).toBeNull();
    expect(await t.store.bridge(ana.id)).toBeNull();
    expect(await t.store.aiConnections()).toMatchObject([{ provider: "deepseek", unreadable: true, secret: {} }]);
    // Una vez por fila: la segunda lectura de conversaciones no vuelve a registrar; sin datos, solo tabla y conteos.
    const convNotes = notes.filter((n) => n.tabla === "conversations");
    expect(convNotes).toHaveLength(1);
    expect(convNotes[0]).toMatchObject({ nuevas: 1, total: expect.any(Number) });
    expect(JSON.stringify(notes)).not.toContain("otra clave");
  });

  it("por HTTP: conversaciones, memoria y mensajes responden 200 sin la fila que no abre", async () => {
    const a = await makeApp(backend, "multi");
    const admin = await bootstrapAdmin(a);
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana");
    const luis = await addMember(a, admin, "luis@empresa.co", "Luis", "203.0.113.20");
    onUnreadable(() => undefined);
    const other = await open(baseOf(a.t), randomBytes(32));
    await other.createConversation(ana.user.id, "de otra clave");
    await other.addMemory({ id: randomUUID(), userId: ana.user.id, kind: "fact", conversationId: null, text: "de otra clave", vector: null });
    await other.addMessage({ fromUser: luis.user.id, toUser: ana.user.id, text: "de otra clave", items: [] });
    expect((await ana.browser.req("POST", "/api/memory", { text: "Ana etiqueta sus Tasks con DATOS-7" })).status).toBe(200);
    for (const url of ["/api/conversations", "/api/memory", "/api/people", `/api/people/${luis.user.id}/messages`]) {
      const r = await ana.browser.req("GET", url);
      expect(r.status, url).toBe(200);
      expect(r.raw, url).not.toContain("de otra clave");
    }
    expect((await ana.browser.req("GET", "/api/memory")).raw).toContain("DATOS-7");
  });
});

describe.each(BACKENDS)("web:mantenimiento -- ilegibles (%s)", (backend) => {
  async function mixed() {
    const t = await openTestStore(backend);
    const other = await open(baseOf(t), randomBytes(32));
    const ana = await t.store.createUser("Ana", "ana@empresa.co", "usuario");
    const good = await t.store.createConversation(ana.id, "buena");
    await other.createConversation(ana.id, "de otra clave");
    await other.addMemory({ id: randomUUID(), userId: ana.id, kind: "fact", conversationId: null, text: "de otra clave", vector: null });
    await other.saveAiConnection({ id: "deepseek", provider: "deepseek", name: "DeepSeek", secret: { apiKey: "sk-sintetica-0000000000" }, keyHint: "sk-…", location: null, model: "deepseek-chat", models: [], test: null, updatedBy: null });
    return { t, other, ana, good };
  }

  it("en seco lista por tabla y persona sin borrar; con --si respalda y borra solo lo ilegible", async () => {
    const { t, ana, good } = await mixed();
    const backups: string[] = [];
    const backup = async () => (backups.push("r"), "respaldo-prueba");
    const dry = await runMantenimiento(["ilegibles"], { store: t.store, source: "file", backup });
    expect(dry.ok).toBe(true);
    expect(dry.lines.join("\n")).toContain("No abren con la clave actual: 3 fila(s).");
    expect(dry.lines).toEqual(expect.arrayContaining(["  conversaciones · Ana <ana@empresa.co>: 1 de 2", "  memoria · Ana <ana@empresa.co>: 1 de 1", "  conexiones de IA · plataforma: 1 de 1"]));
    expect(dry.lines.at(-1)).toContain("En seco: no se borró nada");
    expect(backups).toEqual([]);
    expect((await t.store.unreadableRows()).grupos).toHaveLength(3);

    const done = await runMantenimiento(["ilegibles", "--si"], { store: t.store, source: "file", backup });
    expect(backups).toEqual(["r"]);
    expect(done.json).toMatchObject({ ilegibles: 3, borradas: 3, respaldo: "respaldo-prueba" });
    expect((await t.store.unreadableRows()).grupos).toEqual([]);
    expect((await t.store.listConversations(ana.id)).map((c) => c.id)).toEqual([good]);
    // Sin nada ilegible, --si no hace respaldo ni borra.
    await runMantenimiento(["ilegibles", "--si"], { store: t.store, source: "file", backup });
    expect(backups).toEqual(["r"]);
  });

  it("si el respaldo falla no borra nada, y una fila reescrita entre la revisión y el borrado no se toca", async () => {
    const { t, other, ana } = await mixed();
    await expect(runMantenimiento(["ilegibles", "--si"], { store: t.store, source: "file", backup: () => Promise.reject(new Error("disco lleno")) })).rejects.toThrow(/disco lleno/);
    expect((await t.store.unreadableRows()).grupos).toHaveLength(3);
    await other.setChatSpace(ana.id, { url: "https://chat.google.com/room/vieja", name: "Vieja", team: false });
    const scan = await t.store.unreadableRows();
    await t.store.setChatSpace(ana.id, { url: "https://chat.google.com/room/nueva", name: "Nueva", team: false });
    expect(await t.store.deleteUnreadable(scan.grupos)).toBe(3);
    expect(await t.store.chatSpace(ana.id)).toMatchObject({ name: "Nueva" });
  });

  it("--adoptar-clave: en seco no cambia nada; con --si borra lo ilegible y la clave actual queda como la de la base", async () => {
    const b = freshBase(backend);
    const [lost, next] = [randomBytes(32), randomBytes(32)];
    const s = await open(b, lost, fromFile(lost));
    await s.createConversation((await s.createUser("Ana", null, "usuario")).id, "de la clave perdida");
    await s.close();
    await expect(open(b, next, fromFile(next))).rejects.toThrow(MasterKeyError);
    const store = await open(b, next);
    const backup = async () => "respaldo-prueba";
    await runMantenimiento(["ilegibles", "--adoptar-clave"], { store, source: "file", backup });
    await expect(open(b, next, fromFile(next))).rejects.toThrow(MasterKeyError);
    const r = await runMantenimiento(["ilegibles", "--adoptar-clave", "--si"], { store, source: "file", backup });
    expect(r.json).toMatchObject({ borradas: 1 });
    expect(r.lines.at(-1)).toMatch(/queda como la clave maestra de la base/);
    expect((await open(b, next, fromFile(next))).keyCheck).toEqual({ estado: "testigo" });
  });
});

describe("comando web:mantenimiento (SQLite en una carpeta, clave por archivo)", () => {
  it("en seco por defecto; con --si deja un respaldo y borra; con otra clave se niega", async () => {
    const dir = tmp("linky-mant-");
    const respaldos = tmp("linky-mant-resp-");
    const key = randomBytes(32);
    const keyFile = path.join(tmp("linky-mant-clave-"), "master.key");
    writeFileSync(keyFile, key.toString("base64"));
    const s = await open({ backend: "sqlite", dir }, key, fromFile(key));
    const ana = await s.createUser("Ana", "ana@empresa.co", "usuario");
    await s.createConversation(ana.id, "buena");
    const other = await open({ backend: "sqlite", dir }, randomBytes(32));
    await other.createConversation(ana.id, "de otra clave");
    await other.close();
    await s.close();
    const env: NodeJS.ProcessEnv = { ...process.env, LINKY_WEB_DATA_DIR: dir, LINKY_WEB_MASTER_KEY_FILE: keyFile, LINKY_WEB_RESPALDO_DIR: respaldos };
    for (const k of ["DATABASE_URL", "LINKY_WEB_MASTER_KEY", "LINKY_WEB_PUBLIC_URL"]) delete env[k];
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(WEB, "node_modules", "tsx", "dist", "cli.mjs"), path.join(WEB, "server", "mantenimiento.ts"), ...args], { env, encoding: "utf8", cwd: WEB });

    const dry = run("ilegibles");
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toContain("conversaciones · Ana <ana@empresa.co>: 1 de 2");
    expect(dry.stdout).toContain("En seco");
    expect(readdirSync(respaldos)).toEqual([]);
    const yes = run("ilegibles", "--si", "--json");
    expect(yes.status, yes.stderr).toBe(0);
    expect(JSON.parse(yes.stdout)).toMatchObject({ ilegibles: 1, borradas: 1, respaldo: expect.stringMatching(/^respaldo-/) });
    expect(readdirSync(respaldos).filter((n) => n.startsWith("respaldo-"))).toHaveLength(1);
    expect(run("ilegibles").stdout).toContain("Todas abren con la clave actual");

    writeFileSync(keyFile, randomBytes(32).toString("base64"));
    const wrong = run("ilegibles", "--si");
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toMatch(/no abre los datos cifrados/);
    expect(wrong.stderr).toContain("--adoptar-clave");
  }, 120_000);
});
