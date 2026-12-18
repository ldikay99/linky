/**
 * Varias conexiones de IA por proveedor: agregar, editar (se prueba antes de reemplazar la llave), hacer principal y
 * quitar; respaldo en orden cuando la principal falla; consumo y saldo por conexión; la llave cifrada y atada a su
 * conexión; y la migración que conserva la llave de cada proveedor como su primera conexión (SQLite y PostgreSQL).
 * Sin créditos de IA: modelos y fetch simulados.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { generateText } from "ai";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AI_MSG, type AiAdminView, type AiUsageReport } from "../shared/ai.js";
import { createAiHub, type AiHub } from "../server/ai/hub.js";
import { loadConfig } from "../server/config.js";
import { onUnreadable } from "../server/store/unreadable.js";
import { KeyRing, PLATFORM } from "../server/security/crypto.js";
import { migratePostgres } from "../server/store/postgres.js";
import { SQLITE_FILE, migrateSqlite } from "../server/store/sqlite.js";
import { tempDir } from "../../tests/support/tempDir.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { KEYS, fakeFactory, fakeFetch, type Call } from "./e2e/ai.js";
import { BACKENDS, closeTestStores, dropTestSchemas, newSchema, openTestStore, rawPool, type Backend } from "./stores.js";

afterEach(async () => {
  onUnreadable();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const settle = () => new Promise((r) => setTimeout(r, 40));
const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../server/store/migrations");

async function hubOn(backend: Backend, opts: { down?: Set<string> } = {}) {
  const t = await openTestStore(backend);
  const env = { LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single" };
  const calls: Call[] = [];
  const log: string[] = [];
  const hub = createAiHub({ config: loadConfig(env), store: t.store, env, fetch: fakeFetch(log), factory: fakeFactory(calls, opts.down) });
  await hub.ready;
  const user = await t.store.createUser("Persona Prueba", null, "usuario");
  return { t, hub, calls, log, user };
}
const names = async (hub: AiHub) => (await hub.view()).connections.map((c) => c.name);

describe.each(BACKENDS)("varias conexiones por proveedor (%s)", (backend) => {
  it("agrega dos de Gemini con nombre propio: la primera es la principal, el nombre no se repite y sin nombre lleva su número", async () => {
    const { hub, user, t } = await hubOn(backend);
    expect((await hub.add({ provider: "gemini", name: "Producción", key: KEYS.gemini }, user.id)).ok).toBe(true);
    expect((await hub.add({ provider: "gemini", name: "producción", key: KEYS.gemini2 }, user.id)).message).toBe(AI_MSG.nameTaken);
    expect((await hub.add({ provider: "gemini", name: "Pruebas", key: KEYS.gemini2 }, user.id)).ok).toBe(true);
    expect((await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id)).ok).toBe(true);
    expect((await hub.add({ provider: "deepseek", key: KEYS.deepseek2 }, user.id)).ok).toBe(true);
    const view = await hub.view();
    expect(await names(hub)).toEqual(["Producción", "Pruebas", "DeepSeek", "DeepSeek 2"]);
    expect(view.main).toBe(view.connections[0].id);
    expect(view.connections.every((c) => /^(gemini|deepseek)-[0-9a-f]{8}$/.test(c.id))).toBe(true);
    expect(view.routes.backup.map((b) => b.name)).toEqual(["Pruebas", "DeepSeek", "DeepSeek 2"]);
    expect(hub.status).toEqual({ configured: true, provider: "gemini", model: "gemini-3.8-flash" });
    // Una llave rechazada no crea nada.
    expect((await hub.add({ provider: "gemini", name: "Mala", key: "AIzaOtraLlaveQueNoSirve-0000000" }, user.id)).message).toBe(AI_MSG.rejected);
    expect(await names(hub)).toHaveLength(4);
    // Cada una guarda su llave cifrada y distinta: ninguna se lee en el archivo.
    const rows = await t.store.aiConnections();
    expect(new Set(rows.map((r) => r.secret.apiKey)).size).toBe(4);
  });

  it("editar: cambia nombre y modelo sin tocar la llave; una llave nueva se prueba antes y una mala deja intacta la guardada", async () => {
    const { hub, user, t } = await hubOn(backend);
    const { id } = await hub.add({ provider: "deepseek", name: "Producción", key: KEYS.deepseek }, user.id);
    const before = (await t.store.aiConnections())[0];
    expect((await hub.edit(id!, { name: "Producción 2026", model: "deepseek-v4-pro" }, user.id)).ok).toBe(true);
    const renamed = (await t.store.aiConnections())[0];
    expect(renamed).toMatchObject({ id, name: "Producción 2026", model: "deepseek-v4-pro", secret: before.secret, keyHint: before.keyHint });
    expect(hub.status.model).toBe("deepseek-v4-pro");
    // Llave nueva que el proveedor rechaza: la guardada sigue igual.
    const bad = await hub.edit(id!, { key: "sk-otra-llave-que-no-sirve-000000" }, user.id);
    expect(bad).toEqual({ ok: false, message: AI_MSG.rejected });
    expect((await t.store.aiConnections())[0].secret).toEqual(before.secret);
    // Llave nueva buena: reemplaza, en su misma posición y con su misma id.
    expect((await hub.edit(id!, { key: KEYS.deepseek2 }, user.id)).ok).toBe(true);
    expect((await t.store.aiConnections())[0]).toMatchObject({ id, secret: { apiKey: KEYS.deepseek2 }, model: "deepseek-v4-pro" });
    // Nombre ya usado por otra, modelo que no existe y conexión que no existe.
    await hub.add({ provider: "deepseek", name: "Pruebas", key: KEYS.deepseek }, user.id);
    expect((await hub.edit(id!, { name: "pruebas" }, user.id)).message).toBe(AI_MSG.nameTaken);
    expect((await hub.edit(id!, { model: "no-existe" }, user.id)).ok).toBe(false);
    expect((await hub.edit("deepseek-00000000", { name: "x" }, user.id)).message).toBe(AI_MSG.noConnection);
  });

  it("hacer principal: pasa al primer lugar, la conversación la usa y las demás respaldan en orden; quitar la principal sube a la siguiente", async () => {
    const { hub, user, calls, t } = await hubOn(backend);
    await hub.add({ provider: "gemini", name: "Gemini A", key: KEYS.gemini }, user.id);
    const b = await hub.add({ provider: "openai", name: "OpenAI B", key: KEYS.openai }, user.id);
    const c = await hub.add({ provider: "gemini", name: "Gemini C", key: KEYS.gemini2 }, user.id);
    expect(await names(hub)).toEqual(["Gemini A", "OpenAI B", "Gemini C"]);
    expect((await hub.makeMain(c.id!, user.id)).message).toBe("Gemini C es ahora la conexión principal.");
    expect(await names(hub)).toEqual(["Gemini C", "Gemini A", "OpenAI B"]);
    expect((await hub.view()).main).toBe(c.id);
    await generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola" });
    expect(calls.at(-1)).toMatchObject({ provider: "gemini", name: "Gemini C" });
    // Otra de otro proveedor: la conversación pasa a ese proveedor.
    await hub.makeMain(b.id!, user.id);
    expect(hub.status.provider).toBe("openai");
    expect((await t.store.aiSettings()).chat).toBe("openai");
    expect((await hub.makeMain("openai-00000000", user.id)).message).toBe(AI_MSG.noConnection);
    // Quitar la principal: la siguiente en el orden pasa a ser principal.
    expect(await hub.remove(b.id!)).toBe(true);
    expect(await hub.remove(b.id!)).toBe(false);
    expect((await hub.view()).connections.map((x) => x.name)).toEqual(["Gemini C", "Gemini A"]);
    expect(hub.status.provider).toBe("gemini");
    expect((await hub.view()).main).toBe(c.id);
  });

  it("si la principal falla por saldo, cuota o caída, responde la siguiente en el orden aunque sea del mismo proveedor, y el consumo queda en la conexión que respondió", async () => {
    const { hub, user, t } = await hubOn(backend, { down: new Set(["Producción"]) });
    await hub.add({ provider: "deepseek", name: "Producción", key: KEYS.deepseek }, user.id);
    const pruebas = await hub.add({ provider: "deepseek", name: "Pruebas", key: KEYS.deepseek2 }, user.id);
    const r = await generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola" });
    expect(r.text).toBe("respuesta de deepseek");
    await settle();
    const used = await t.store.aiUsage("2000-01-01");
    expect(used).toEqual([expect.objectContaining({ userId: user.id, provider: "deepseek", connection: pruebas.id, purpose: "chat", calls: 1, inputTokens: 10, outputTokens: 5 })]);
    const report = await hub.usage(7);
    expect(report.connections).toEqual([{ id: pruebas.id, name: "Pruebas", provider: "deepseek", calls: 1, inputTokens: 10, outputTokens: 5 }]);
    // Sin respaldo, solo la principal y su falla llega como error.
    await hub.saveSettings({ ...(await hub.view()).settings, fallback: false }, user.id);
    await expect(generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola", maxRetries: 0 })).rejects.toThrow("deepseek caído");
    // Quitada la conexión, su consumo sigue contado con una etiqueta clara.
    await hub.remove(pruebas.id!);
    expect((await hub.usage(7)).connections[0].name).toBe("Conexión quitada");
  });

  it("el saldo sale por conexión (dos de DeepSeek, dos saldos) y los demás proveedores dicen dónde revisarlo", async () => {
    const { hub, user } = await hubOn(backend);
    const a = await hub.add({ provider: "deepseek", name: "Producción", key: KEYS.deepseek }, user.id);
    const b = await hub.add({ provider: "deepseek", name: "Pruebas", key: KEYS.deepseek2 }, user.id);
    const g = await hub.add({ provider: "anthropic", key: KEYS.anthropic }, user.id);
    const bal = await hub.balances();
    expect(bal.map((x) => [x.id, x.name])).toEqual([[a.id, "Producción"], [b.id, "Pruebas"], [g.id, "Anthropic (Claude)"]]);
    expect(bal[0]).toMatchObject({ available: true, balances: [{ currency: "USD", total: 12.34 }] });
    expect(bal[2]).toMatchObject({ available: null, message: AI_MSG.noBalance });
  });

  it("probar de nuevo es por conexión y la llave solo abre en su propia fila: copiada a otra conexión queda ilegible", async () => {
    onUnreadable(() => undefined);
    const { hub, user, t } = await hubOn(backend);
    const a = await hub.add({ provider: "deepseek", name: "Producción", key: KEYS.deepseek }, user.id);
    const b = await hub.add({ provider: "deepseek", name: "Pruebas", key: KEYS.deepseek2 }, user.id);
    expect((await hub.retest(a.id!, user.id)).ok).toBe(true);
    expect((await hub.retest("deepseek-00000000", user.id)).message).toBe(AI_MSG.noConnection);
    if (backend === "sqlite") {
      const db = new DatabaseSync(path.join(t.dir, SQLITE_FILE));
      try {
        const sealed = (id: string) => (db.prepare("SELECT secret FROM ai_connections WHERE id = ?").get(id) as { secret: Uint8Array }).secret;
        db.prepare("UPDATE ai_connections SET secret = ? WHERE id = ?").run(sealed(a.id!), b.id!);
      } finally {
        db.close();
      }
    } else {
      const pool = rawPool(t.schema);
      try {
        await pool.query("UPDATE ai_connections SET secret = (SELECT secret FROM ai_connections WHERE id = $1) WHERE id = $2", [a.id, b.id]);
      } finally {
        await pool.end();
      }
    }
    const rows = await t.store.aiConnections();
    expect(rows.find((r) => r.id === a.id)?.unreadable).toBeUndefined();
    expect(rows.find((r) => r.id === b.id)).toMatchObject({ unreadable: true, secret: {} });
    await hub.reload();
    expect((await hub.view()).connections.find((c) => c.id === b.id)?.test?.message).toBe(AI_MSG.reconnect);
    expect((await hub.retest(b.id!, user.id)).message).toBe(AI_MSG.reconnect);
    // Sin llave nueva no se puede editar; con una buena, vuelve a abrir.
    expect((await hub.edit(b.id!, { name: "Pruebas 2" }, user.id)).message).toBe(AI_MSG.reconnect);
    expect((await hub.edit(b.id!, { key: KEYS.deepseek2 }, user.id)).ok).toBe(true);
    expect((await t.store.aiConnections()).find((r) => r.id === b.id)).toMatchObject({ name: "Pruebas", secret: { apiKey: KEYS.deepseek2 } });
  });

  it("el orden se guarda: ordenar nombra primero lo pedido y deja el resto como estaba", async () => {
    const t = await openTestStore(backend);
    const mk = (id: string, provider: "gemini" | "openai") => t.store.saveAiConnection({ id, provider, name: id, secret: { apiKey: "k".repeat(20) }, keyHint: "k", location: null, model: "m", models: [], test: null, updatedBy: null });
    await mk("gemini", "gemini");
    await mk("openai", "openai");
    await mk("gemini-aaaaaaaa", "gemini");
    expect((await t.store.aiConnections()).map((r) => r.id)).toEqual(["gemini", "openai", "gemini-aaaaaaaa"]);
    await t.store.orderAiConnections(["gemini-aaaaaaaa", "no-existe"]);
    expect((await t.store.aiConnections()).map((r) => r.id)).toEqual(["gemini-aaaaaaaa", "gemini", "openai"]);
    // Guardar de nuevo una existente no la mueve.
    await mk("gemini", "gemini");
    expect((await t.store.aiConnections()).map((r) => r.id)).toEqual(["gemini-aaaaaaaa", "gemini", "openai"]);
    expect(await t.store.deleteAiConnection("gemini")).toBe(true);
  });
});

describe.each(BACKENDS)("API del panel con varias conexiones (%s)", (backend) => {
  it("el admin agrega, edita, prueba, hace principal y quita por HTTP; todo queda auditado y la llave no sale", async () => {
    const calls: Call[] = [];
    const a = await makeApp(backend, "multi", {}, FAST, true, { aiFor: (store, config) => createAiHub({ config, store, fetch: fakeFetch(), factory: fakeFactory(calls) }) });
    const admin = await bootstrapAdmin(a);
    const add1 = await admin.req("POST", "/api/admin/ai/connections", { provider: "gemini", name: "Producción", key: KEYS.gemini });
    const add2 = await admin.req("POST", "/api/admin/ai/connections", { provider: "gemini", name: "Pruebas", key: KEYS.gemini2 });
    expect([add1.status, add2.status]).toEqual([200, 200]);
    expect(add1.raw + add2.raw).not.toContain(KEYS.gemini);
    const [first, second] = (add2.body.view as unknown as AiAdminView).connections;
    expect([first.name, second.name]).toEqual(["Producción", "Pruebas"]);
    expect((await admin.req("POST", "/api/admin/ai/connections", { provider: "gemini", name: "Pruebas", key: KEYS.gemini2 })).status).toBe(422);
    expect((await admin.req("POST", "/api/admin/ai/connections", { provider: "nada", key: KEYS.gemini })).status).toBe(400);
    const edit = await admin.req("PATCH", `/api/admin/ai/connections/${second.id}`, { name: "Staging", model: "gemini-3.5-flash-lite" });
    expect(edit.status).toBe(200);
    expect((edit.body.view as unknown as AiAdminView).connections[1]).toMatchObject({ name: "Staging", model: "gemini-3.5-flash-lite" });
    expect((await admin.req("PATCH", `/api/admin/ai/connections/${second.id}`, { key: "AIzaOtraLlaveQueNoSirve-0000000" })).status).toBe(422);
    expect((await admin.req("PATCH", "/api/admin/ai/connections/gemini-00000000", { name: "x" })).status).toBe(404);
    expect((await admin.req("POST", `/api/admin/ai/connections/${second.id}/test`, {})).body).toMatchObject({ ok: true });
    const main = await admin.req("POST", `/api/admin/ai/connections/${second.id}/main`, {});
    expect((main.body.view as unknown as AiAdminView).main).toBe(second.id);
    expect((main.body.view as unknown as AiAdminView).connections.map((c) => c.name)).toEqual(["Staging", "Producción"]);
    expect((await admin.req("POST", "/api/admin/ai/connections/openai-00000000/main", {})).status).toBe(404);
    expect((await admin.req("DELETE", `/api/admin/ai/connections/${second.id}`)).status).toBe(200);
    expect((await admin.req("DELETE", `/api/admin/ai/connections/${second.id}`)).status).toBe(404);
    expect((await admin.req("GET", "/api/admin/ai")).body).toMatchObject({ main: first.id });
    const actions = (await a.store.auditEntries(100)).map((e) => e.action);
    for (const act of ["admin.ai.connection.added", "admin.ai.connection.saved", "admin.ai.connection.tested", "admin.ai.connection.main", "admin.ai.connection.removed"]) expect(actions, act).toContain(act);
    expect(JSON.stringify(await a.store.auditEntries(100))).not.toContain(KEYS.gemini);
    // Una persona no puede nada de esto.
    const { browser: member } = await addMember(a, admin, "miembro@empresa.co");
    expect((await member.req("POST", "/api/admin/ai/connections", { provider: "openai", key: KEYS.openai })).status).toBe(403);
    expect((await member.req("POST", `/api/admin/ai/connections/${first.id}/main`, {})).status).toBe(403);
    // El informe de consumo trae la lista por conexión (vacía sin uso).
    expect(((await admin.req("GET", "/api/admin/ai/usage?days=7")).body as unknown as AiUsageReport).connections).toEqual([]);
  });
});

/** Base del formato anterior: ai_providers (una llave por proveedor, AAD ai-provider:<proveedor>) con consumo y su principal. */
describe.each(BACKENDS)("migración 0019: una base con llaves del formato anterior no pierde ninguna (%s)", (backend) => {
  it("cada proveedor pasa como su primera conexión, sin volver a cifrar; la principal queda primera; el consumo se ata a su conexión", async () => {
    const keys = new KeyRing(randomBytes(32));
    const userId = randomUUID();
    const t0 = Date.now() - 86_400_000;
    const sealOld = (provider: string, apiKey: string) => keys.seal(PLATFORM, "ai-keys", `ai-provider:${provider}`, JSON.stringify({ apiKey }));
    const legacy = [
      { provider: "deepseek", key: KEYS.deepseek, model: "deepseek-flash" },
      { provider: "gemini", key: KEYS.gemini, model: "gemini-3.8-flash" },
      { provider: "openai", key: KEYS.openai, model: "gpt-6.2-sol" },
    ];
    const settings = { chat: "gemini", vision: "auto", embed: "auto", dictation: "auto", fallback: true };
    const usage = [
      ["deepseek", "deepseek-flash", "chat", 3, 30, 9],
      ["gemini", "gemini-3.8-flash", "adjuntos", 2, 200, 40],
      ["otro", "modelo-viejo", "chat", 1, 5, 1], // de un proveedor que ya no está
    ] as const;
    const old = await tempDir(`linky-mig-${backend}-v18-`);
    for (const f of readdirSync(path.join(MIGRATIONS, backend)).filter((n) => Number.parseInt(n, 10) < 19)) cpSync(path.join(MIGRATIONS, backend, f), path.join(old, f));
    const dir = await tempDir("linky-ai-mig-");
    let schema: string | undefined;

    if (backend === "sqlite") {
      const db = new DatabaseSync(path.join(dir, SQLITE_FILE));
      try {
        db.exec("PRAGMA foreign_keys = ON;");
        expect(migrateSqlite(db, old).version).toBe(18);
        db.prepare("INSERT INTO users (id, name, email, role, onboarded, created_at) VALUES (?, 'Dueña', NULL, 'owner', 1, ?)").run(userId, t0);
        for (const [i, l] of legacy.entries()) {
          db.prepare("INSERT INTO ai_providers (provider, secret, key_hint, location, model, models, test_ok, test_at, test_message, updated_at, updated_by) VALUES (?, ?, 'hint', NULL, ?, '[\"a\",\"b\"]', 1, ?, 'Llave válida', ?, NULL)").run(l.provider, sealOld(l.provider, l.key), l.model, t0, t0 + i);
        }
        db.prepare("INSERT INTO ai_settings (id, settings, updated_at, updated_by) VALUES (1, ?, ?, NULL)").run(JSON.stringify(settings), t0);
        for (const u of usage) db.prepare("INSERT INTO ai_usage (user_id, day, provider, model, purpose, calls, input_tokens, output_tokens) VALUES (?, '2026-12-10', ?, ?, ?, ?, ?, ?)").run(userId, ...u);
      } finally {
        db.close();
      }
    } else {
      schema = newSchema();
      const pool = rawPool(schema);
      try {
        expect((await migratePostgres(pool, schema, old)).version).toBe(18);
        await pool.query("INSERT INTO users (id, name, role, onboarded, created_at) VALUES ($1, 'Dueña', 'owner', true, $2)", [userId, new Date(t0)]);
        for (const [i, l] of legacy.entries()) {
          await pool.query("INSERT INTO ai_providers (provider, secret, key_hint, model, models, test_ok, test_at, test_message, updated_at) VALUES ($1, $2, 'hint', $3, '[\"a\",\"b\"]'::jsonb, true, $4, 'Llave válida', $5)", [l.provider, sealOld(l.provider, l.key), l.model, new Date(t0), new Date(t0 + i)]);
        }
        await pool.query("INSERT INTO ai_settings (id, settings) VALUES (1, $1::jsonb)", [JSON.stringify(settings)]);
        for (const u of usage) await pool.query("INSERT INTO ai_usage (user_id, day, provider, model, purpose, calls, input_tokens, output_tokens) VALUES ($1, '2026-12-10', $2, $3, $4, $5, $6, $7)", [userId, ...u]);
      } finally {
        await pool.end();
      }
    }

    const t = await openTestStore(backend, { dir, keys, schema });
    // Desde la 18 se aplican la 0019 y todas las que vinieron después, sin depender de cuál sea la última.
    const nuevas = readdirSync(path.join(MIGRATIONS, backend)).map((n) => Number.parseInt(n, 10)).filter((n) => n >= 19).sort((x, y) => x - y);
    expect(t.store.migration.applied).toEqual(nuevas);
    const rows = await t.store.aiConnections();
    // La principal (gemini) va primero; el resto, por proveedor. Ninguna llave se perdió ni quedó ilegible.
    expect(rows.map((r) => r.id)).toEqual(["gemini", "deepseek", "openai"]);
    expect(rows.map((r) => r.name)).toEqual(["Gemini", "DeepSeek", "OpenAI"]);
    expect(rows.some((r) => r.unreadable)).toBe(false);
    for (const l of legacy) expect(rows.find((r) => r.id === l.provider)).toMatchObject({ provider: l.provider, secret: { apiKey: l.key }, model: l.model, models: ["a", "b"], keyHint: "hint", test: { ok: true, message: "Llave válida" } });
    expect(await t.store.aiSettings()).toMatchObject({ chat: "gemini", fallback: true });
    expect(await t.store.keyWitness()).toBeDefined();
    // El consumo anterior se ata a la conexión de su proveedor; el de un proveedor que ya no está queda sin conexión.
    const used = (await t.store.aiUsage("2000-01-01")).map((u) => `${u.provider}:${u.connection}:${u.calls}:${u.inputTokens}`).sort();
    expect(used).toEqual(["deepseek:deepseek:3:30", "gemini:gemini:2:200", "otro::1:5"]);
    // La tabla anterior ya no existe.
    if (backend === "sqlite") {
      await t.store.close();
      const db = new DatabaseSync(path.join(dir, SQLITE_FILE));
      try {
        expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ai_providers'").get()).toBeUndefined();
        expect(readFileSync(path.join(dir, SQLITE_FILE)).includes(Buffer.from(KEYS.gemini))).toBe(false);
      } finally {
        db.close();
      }
    } else {
      const pool = rawPool(schema);
      try {
        expect((await pool.query("SELECT to_regclass('ai_providers') AS t")).rows[0].t).toBeNull();
      } finally {
        await pool.end();
      }
    }

    // Y el hub las usa tal cual: la llave de antes responde, y se puede agregar otra del mismo proveedor.
    const t2 = await openTestStore(backend, { dir, keys, schema });
    const env = { LINKY_WEB_DATA_DIR: dir, LINKY_WEB_TENANCY: "single" };
    const calls: Call[] = [];
    const hub = createAiHub({ config: loadConfig(env), store: t2.store, env, fetch: fakeFetch(), factory: fakeFactory(calls) });
    await hub.ready;
    expect(hub.status).toEqual({ configured: true, provider: "gemini", model: "gemini-3.8-flash" });
    expect((await hub.retest("gemini", userId)).ok).toBe(true);
    const second = await hub.add({ provider: "gemini", key: KEYS.gemini2 }, userId);
    expect(second.ok).toBe(true);
    expect((await hub.view()).connections.map((c) => c.name)).toEqual(["Gemini", "DeepSeek", "OpenAI", "Gemini 2"]);
    expect((await t2.store.aiConnections()).find((r) => r.id === second.id)?.secret.apiKey).toBe(KEYS.gemini2);
    // Una clave maestra distinta no abre ninguna (el cifrado sigue siendo el de la plataforma).
    await t2.store.close();
    const other = await openTestStore(backend, { dir, keys: new KeyRing(randomBytes(32)), schema });
    expect((await other.store.aiConnections()).every((r) => r.unreadable)).toBe(true);
  });
});
