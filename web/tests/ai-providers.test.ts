/**
 * Proveedores de IA del administrador: solo el admin los ve y los cambia (interfaz y API), la llave se prueba al
 * guardarla, va cifrada y nunca vuelve a salir; los modelos cambian sin reiniciar; cada tarea usa lo mejor conectado y
 * tiene plan B; saldo y consumo por persona; sin nada en la base, sigue la configuración del entorno.
 * Sin créditos de IA: modelos simulados (ai/test) y un fetch simulado para las pruebas de llave y el saldo.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generateText } from "ai";
import { afterEach, describe, expect, it } from "vitest";
import { AI_MSG, type AiAdminView, type AiBalance, type AiUsageReport } from "../shared/ai.js";
import type { StreamEvent } from "../shared/protocol.js";
import { createAiHub, type AiHub } from "../server/ai/hub.js";
import { createAi, type Ai } from "../server/ai/providers.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { loadConfig } from "../server/config.js";
import { createFiles } from "../server/files/files.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { KeyRing } from "../server/security/crypto.js";
import { createMemory } from "../server/memory/memory.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { KEYS, fakeFactory, fakeFetch, type Call } from "./e2e/ai.js";
import { closeTestStores, openTestStore } from "./stores.js";

afterEach(closeTestStores);

const settle = () => new Promise((r) => setTimeout(r, 30));

async function hubOnStore(opts: { down?: Set<string>; env?: NodeJS.ProcessEnv; base?: Ai } = {}) {
  const t = await openTestStore("sqlite");
  const env = opts.env ?? { LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single" };
  const config = loadConfig(env);
  const calls: Call[] = [];
  const log: string[] = [];
  const hub = createAiHub({ config, store: t.store, env, base: opts.base, fetch: fakeFetch(log), factory: fakeFactory(calls, opts.down) });
  await hub.ready;
  const user = await t.store.createUser("Persona Prueba", null, "usuario");
  return { t, config, hub, calls, log, user };
}

describe("panel de proveedores: solo el administrador", () => {
  it("la persona recibe 403 en cada ruta de proveedores (ver, agregar, editar, probar, hacer principal, quitar, elegir, saldo, consumo) y nunca ve una llave", async () => {
    const calls: Call[] = [];
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { aiFor: (store, config) => createAiHub({ config, store, fetch: fakeFetch(), factory: fakeFactory(calls) }) });
    const admin = await bootstrapAdmin(a);
    const { browser: member } = await addMember(a, admin, "miembro@empresa.co");
    expect((await admin.req("POST", "/api/admin/ai/connections", { provider: "deepseek", key: KEYS.deepseek })).status).toBe(200);
    const attempts: Array<["GET" | "POST" | "PATCH" | "DELETE", string, unknown?]> = [
      ["GET", "/api/admin/ai"],
      ["POST", "/api/admin/ai/connections", { provider: "openai", key: KEYS.openai }],
      ["PATCH", "/api/admin/ai/connections/deepseek", { name: "Otro nombre" }],
      ["POST", "/api/admin/ai/connections/deepseek/test"],
      ["POST", "/api/admin/ai/connections/deepseek/main"],
      ["DELETE", "/api/admin/ai/connections/deepseek"],
      ["PATCH", "/api/admin/ai/settings", { chat: "deepseek", vision: "auto", embed: "auto", dictation: "auto", fallback: true }],
      ["GET", "/api/admin/ai/balance"],
      ["GET", "/api/admin/ai/usage"],
    ];
    for (const [method, url, body] of attempts) {
      const r = await member.req(method, url, body);
      expect(r.status, `${method} ${url}`).toBe(403);
      expect(r.body).toMatchObject({ code: "forbidden" });
      expect(r.raw).not.toContain("sk-");
    }
    // Nada cambió por los intentos de la persona: sigue solo DeepSeek, con su llave.
    const view = (await admin.req("GET", "/api/admin/ai")).body as unknown as AiAdminView;
    expect(view.connections.map((p) => p.id)).toEqual([expect.stringMatching(/^deepseek-[0-9a-f]{8}$/)]);
    // La sesión de la persona dice qué asistente hay, nunca la llave.
    const s = await member.req("GET", "/api/session");
    expect(s.body.ai).toEqual({ configured: true, provider: "deepseek", model: "deepseek-flash" });
    expect(s.raw).not.toContain(KEYS.deepseek);
    expect(s.raw).not.toContain("keyHint");
    // Los intentos quedan auditados como accesos denegados.
    expect((await a.store.auditEntries(100)).filter((e) => e.action === "auth.forbidden")).toHaveLength(attempts.length);
  });

  it("la llave se prueba al guardarla: si el proveedor la rechaza no se guarda; si sirve, se guarda cifrada y solo se ve su comienzo", async () => {
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { aiFor: (store, config) => createAiHub({ config, store, fetch: fakeFetch(), factory: fakeFactory([]) }) });
    const admin = await bootstrapAdmin(a);
    const bad = await admin.req("POST", "/api/admin/ai/connections", { provider: "openai", key: "sk-otra-llave-que-no-sirve-000000" });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toBe(AI_MSG.rejected);
    expect(((await admin.req("GET", "/api/admin/ai")).body as unknown as AiAdminView).connections).toEqual([]);

    const ok = await admin.req("POST", "/api/admin/ai/connections", { provider: "openai", key: KEYS.openai });
    expect(ok.status).toBe(200);
    expect(ok.raw).not.toContain(KEYS.openai);
    const view = ok.body.view as unknown as AiAdminView;
    expect(view.connections[0]).toMatchObject({ provider: "openai", name: "OpenAI", keyHint: "sk-op••••••", model: "gpt-6.2-sol", test: { ok: true } });
    expect(view.connections[0].models).toEqual(["gpt-6.2-sol", "gpt-6.1-terra"]); // solo los de conversación
    expect(view.source).toBe("db");
    // En la base la llave no queda en claro (ni en el archivo de SQLite ni en la auditoría).
    const db = readFileSync(path.join(a.t.dir, "linky-web.db"));
    expect(db.includes(Buffer.from(KEYS.openai))).toBe(false);
    expect(JSON.stringify(await a.store.auditEntries(50))).not.toContain(KEYS.openai);
    // Volver a probar la guardada.
    const again = await admin.req("POST", `/api/admin/ai/connections/${view.connections[0].id}/test`, {});
    expect(again.body).toMatchObject({ ok: true });
  });
});

describe("proveedores: modelos sin reiniciar y plan B", () => {
  it("el admin cambia el modelo y el principal, y el chat lo usa en el acto", async () => {
    const { hub, calls, user } = await hubOnStore();
    const added = await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    expect(added.ok).toBe(true);
    expect(hub.status).toEqual({ configured: true, provider: "deepseek", model: "deepseek-flash" });
    expect((await hub.edit(added.id!, { model: "deepseek-v4-pro" }, user.id)).ok).toBe(true);
    expect(hub.status.model).toBe("deepseek-v4-pro");
    expect((await hub.edit(added.id!, { model: "no-existe" }, user.id)).ok).toBe(false);
    await hub.add({ provider: "anthropic", key: KEYS.anthropic }, user.id);
    expect((await hub.saveSettings({ chat: "anthropic", vision: "auto", embed: "auto", dictation: "auto", fallback: true }, user.id)).ok).toBe(true);
    const r = await generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola" });
    expect(r.text).toBe("respuesta de anthropic");
    expect(calls.at(-1)).toMatchObject({ provider: "anthropic", modelId: "claude-sonnet-5-5" });
    // Una tarea no se le asigna a quien no puede hacerla.
    expect((await hub.saveSettings({ chat: "anthropic", vision: "auto", embed: "deepseek", dictation: "auto", fallback: true }, user.id)).message).toBe(AI_MSG.noCap("crear vectores"));
  });

  it("si el principal falla, responde el siguiente conectado y el consumo queda a nombre de la persona con quien respondió", async () => {
    const { hub, t, user } = await hubOnStore({ down: new Set(["deepseek"]) });
    await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    await hub.add({ provider: "openai", key: KEYS.openai }, user.id);
    expect(hub.status.provider).toBe("deepseek");
    const r = await generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola" });
    expect(r.text).toBe("respuesta de openai");
    await settle();
    expect(await t.store.aiUsage("2000-01-01")).toEqual([expect.objectContaining({ userId: user.id, provider: "openai", model: "gpt-6.2-sol", purpose: "chat", calls: 1, inputTokens: 10, outputTokens: 5 })]);
    // Sin respaldo, la falla del principal llega a la persona como error.
    await hub.saveSettings({ chat: "deepseek", vision: "auto", embed: "auto", dictation: "auto", fallback: false }, user.id);
    await expect(generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola", maxRetries: 0 })).rejects.toThrow("deepseek caído");
  });

  it("imágenes: DeepSeek no las lee y otro proveedor con visión las lee por él; sin ninguno, plan B", async () => {
    const { hub, user, t, config, calls } = await hubOnStore();
    await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    expect(hub.readsNatively!("image/png")).toBe(false);
    const png = { id: "f1", name: "captura.png", mediaType: "image/png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) };
    expect(await hub.readAttachment!(user.id, png)).toBeNull(); // plan B: el texto que extrae Linky

    await hub.add({ provider: "gemini", key: KEYS.gemini }, user.id);
    expect(hub.status.provider).toBe("deepseek"); // el principal no cambia al conectar otro
    expect((await hub.view()).routes.vision).toMatchObject({ provider: "gemini", model: "gemini-3.8-flash" });

    // De punta a punta: la persona adjunta una foto; Gemini la lee y DeepSeek recibe esa lectura como texto.
    const files = createFiles(t.dir, t.keys, t.store);
    const f = await files.save(user.id, "captura.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
    const conv = await t.store.createConversation(user.id, "Nueva conversación");
    const deps: Deps = { config, ai: hub, store: t.store, files, workspaces: createWorkspaces(config, t.keys), memory: createMemory(t.store, () => hub.embedder) };
    const events: StreamEvent[] = [];
    await runTurn(deps, user, conv, { kind: "message", text: "¿qué dice la captura?", attachments: [{ id: f.id, name: f.name, mediaType: f.mediaType, kind: "image", size: f.size }] }, (e) => events.push(e), new AbortController().signal);
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("respuesta de deepseek");
    const toGemini = calls.find((c) => c.provider === "gemini")!;
    expect(JSON.stringify(toGemini.prompt)).toContain('"type":"file"');
    const toDeepseek = JSON.stringify(calls.filter((c) => c.provider === "deepseek").at(-1)!.prompt);
    expect(toDeepseek).toContain("<contenido leído por otro proveedor de IA>\\nrespuesta de gemini");
    expect(toDeepseek).not.toContain('"type":"file"');
    await settle();
    const used = await t.store.aiUsage("2000-01-01");
    expect(used.map((u) => `${u.provider}:${u.purpose}`).sort()).toEqual(["deepseek:chat", "gemini:adjuntos", "gemini:memoria"]); // los vectores del mensaje: memoria, herramientas y reglas
    // La lectura se reutiliza: en el siguiente turno no se vuelve a pagar.
    const before = calls.filter((c) => c.provider === "gemini").length;
    expect(await hub.readAttachment!(user.id, { ...png, id: f.id })).toBe("respuesta de gemini");
    expect(calls.filter((c) => c.provider === "gemini").length).toBe(before);
    // Con la lectura de adjuntos apagada, vuelve al plan B.
    await hub.saveSettings({ chat: "deepseek", vision: "none", embed: "auto", dictation: "auto", fallback: true }, user.id);
    expect(await hub.readAttachment!(user.id, { ...png, id: "f2" })).toBeNull();
  });

  it("memoria: vectores del proveedor que los tiene; sin ninguno, búsqueda por palabras; el consumo se anota", async () => {
    const { hub, user, t } = await hubOnStore();
    await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    const memory = createMemory(t.store, () => hub.embedder, (u, n) => hub.embedUsed!(u, n));
    expect(hub.embedder).toBeNull();
    expect(memory.semantic).toBe(false);
    expect((await hub.view()).routes.embed).toMatchObject({ provider: null, fallback: "Búsqueda por palabras" });
    await hub.add({ provider: "openai", key: KEYS.openai }, user.id);
    expect(memory.semantic).toBe(true); // sin reiniciar
    expect((await memory.remember(user.id, "Prefiere las Tasks con título corto")).ok).toBe(true);
    await settle();
    expect(await t.store.aiUsage("2000-01-01")).toEqual([expect.objectContaining({ provider: "openai", model: "text-embedding-3-small", purpose: "memoria", inputTokens: 7 })]);
    await hub.saveSettings({ chat: "deepseek", vision: "auto", embed: "none", dictation: "auto", fallback: true }, user.id);
    expect(memory.semantic).toBe(false);
  });

  it("dictado: en el servidor si hay un proveedor que transcribe (y el siguiente si falla); si no, el del navegador", async () => {
    const { hub, user } = await hubOnStore({ down: new Set(["openai"]) });
    await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    expect(hub.dictation).toBe("browser");
    await hub.add({ provider: "openai", key: KEYS.openai }, user.id);
    await hub.add({ provider: "gemini", key: KEYS.gemini }, user.id);
    expect(hub.dictation).toBe("server");
    expect(await hub.transcribe!(user.id, new Uint8Array([1, 2, 3]), "audio/webm", "", new AbortController().signal, 3)).toBe("dictado con gemini");
    await hub.saveSettings({ chat: "deepseek", vision: "auto", embed: "auto", dictation: "browser", fallback: true }, user.id);
    expect(hub.dictation).toBe("browser");
  });
});

describe("saldo y consumo por persona", () => {
  it("saldo de DeepSeek por su API; los demás dicen dónde revisarlo", async () => {
    const { hub, user, log } = await hubOnStore();
    await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    await hub.add({ provider: "anthropic", key: KEYS.anthropic }, user.id);
    const b = await hub.balances();
    expect(b.find((x) => x.provider === "deepseek")).toMatchObject({ available: true, balances: [{ currency: "USD", total: 12.34 }], message: null });
    expect(b.find((x) => x.provider === "anthropic")).toMatchObject({ available: null, message: AI_MSG.noBalance });
    expect(log).toContain("https://api.deepseek.com/user/balance");
  });

  it("el admin ve el consumo por persona (llamadas y tokens, por proveedor y uso), nunca el contenido", async () => {
    const calls: Call[] = [];
    let hub!: AiHub;
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { aiFor: (store, config) => (hub = createAiHub({ config, store, fetch: fakeFetch(), factory: fakeFactory(calls) })) });
    const admin = await bootstrapAdmin(a);
    const { user } = await addMember(a, admin, "ana@empresa.co", "Ana Pérez");
    await admin.req("POST", "/api/admin/ai/connections", { provider: "deepseek", key: KEYS.deepseek });
    await generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "registra mi día" });
    await generateText({ model: hub.modelFor!(user.id, "resumen")!, prompt: "resume" });
    await settle();
    const r = await admin.req("GET", "/api/admin/ai/usage?days=7");
    const report = r.body as unknown as AiUsageReport;
    expect(report.people).toEqual([
      expect.objectContaining({ userId: user.id, name: "Ana Pérez", calls: 2, inputTokens: 20, outputTokens: 10, byProvider: [{ provider: "deepseek", model: "deepseek-flash", calls: 2, inputTokens: 20, outputTokens: 10 }] }),
    ]);
    expect(report.people[0].byPurpose.map((p) => p.purpose)).toEqual(["chat", "resumen"]);
    expect(r.raw).not.toContain("registra mi día");
    const bal = (await admin.req("GET", "/api/admin/ai/balance")).body as unknown as AiBalance[];
    expect(bal[0]).toMatchObject({ provider: "deepseek", balances: [{ currency: "USD", total: 12.34 }] });
  });
});

describe("compatibilidad: sin proveedores en la base siguen las variables de entorno", () => {
  it("DeepSeek por entorno con la llave en archivo: mismo modelo, saldo y consumo; al conectar en el panel manda la base y al quitarlo vuelve el entorno", async () => {
    const t0 = await openTestStore("sqlite");
    const keyFile = path.join(t0.dir, "deepseek.key");
    writeFileSync(keyFile, `${KEYS.deepseek}\n`);
    const env: NodeJS.ProcessEnv = { LINKY_WEB_DATA_DIR: t0.dir, LINKY_WEB_TENANCY: "single", LINKY_AI_PROVIDER: "deepseek", LINKY_AI_MODEL: "deepseek-flash", LINKY_AI_API_KEY_FILE: keyFile };
    const config = loadConfig(env);
    expect(createAi(config, env).status).toEqual({ configured: true, provider: "deepseek", model: "deepseek-flash" });
    const calls: Call[] = [];
    const mock = fakeFactory(calls)({ id: "deepseek", name: "DeepSeek", provider: "deepseek", secret: {}, keyHint: "", location: null, model: "deepseek-flash", models: [], test: null, updatedAt: 0, updatedBy: null }).chat("deepseek-flash");
    const base: Ai = { ...createAi(config, env), model: mock };
    const hub = createAiHub({ config, store: t0.store, env, base, fetch: fakeFetch(), factory: fakeFactory(calls) });
    await hub.ready;
    const user = await t0.store.createUser("Dueña", null, "owner");
    expect(hub.status).toEqual({ configured: true, provider: "deepseek", model: "deepseek-flash" });
    const view = await hub.view();
    expect(view).toMatchObject({ source: "env", env: { provider: "deepseek", model: "deepseek-flash" }, connections: [] });
    expect(view.routes.vision).toMatchObject({ provider: null, fallback: "El texto que Linky extrae de cada adjunto" });
    expect((await hub.balances())[0]).toMatchObject({ provider: "deepseek", balances: [{ currency: "USD", total: 12.34 }] });
    expect((await generateText({ model: hub.modelFor!(user.id, "chat")!, prompt: "hola" })).text).toBe("respuesta de deepseek");
    await settle();
    expect(await t0.store.aiUsage("2000-01-01")).toEqual([expect.objectContaining({ provider: "deepseek", model: "deepseek-flash", purpose: "chat" })]);

    await hub.add({ provider: "gemini", key: KEYS.gemini }, user.id);
    expect(hub.status).toEqual({ configured: true, provider: "gemini", model: "gemini-3.8-flash" });
    expect((await hub.view()).source).toBe("db");
    await hub.remove((await hub.view()).connections[0].id);
    expect(hub.status).toEqual({ configured: true, provider: "deepseek", model: "deepseek-flash" });
    expect((await hub.view()).source).toBe("env");
  });

  it("un solo proveedor por entorno: si ve imágenes también lee las hojas escaneadas; si no, se sabe", async () => {
    const reader = async (provider: "anthropic" | "deepseek") => {
      const calls: Call[] = [];
      const model = fakeFactory(calls)({ id: provider, name: provider, provider, secret: {}, keyHint: "", location: null, model: "m", models: [], test: null, updatedAt: 0, updatedBy: null }).chat("m");
      const base: Ai = { status: { configured: true, provider, model: "m" }, model, transcriber: null, embedder: null, problem: null };
      const { hub, user } = await hubOnStore({ base });
      return { sees: hub.sees!("image/jpeg"), said: await hub.readAttachment!(user.id, { id: "f#p1", name: "acta.pdf, página 1", mediaType: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff]) }) };
    };
    expect(await reader("anthropic")).toEqual({ sees: true, said: "respuesta de anthropic" });
    expect(await reader("deepseek")).toEqual({ sees: false, said: null });
  });

  it("con otra clave maestra las llaves guardadas no abren: sigue el entorno y el panel lo dice", async () => {
    const { hub, t, user } = await hubOnStore();
    await hub.add({ provider: "deepseek", key: KEYS.deepseek }, user.id);
    await t.store.close();
    const other = await openTestStore("sqlite", { dir: t.dir, keys: new KeyRing(randomBytes(32)) });
    const config = loadConfig({ LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single" });
    const again = createAiHub({ config, store: other.store, env: {}, fetch: fakeFetch(), factory: fakeFactory([]) });
    await again.ready;
    expect(again.status.configured).toBe(false);
    expect((await again.view()).problem).toMatch(/No se pudieron leer las conexiones/);
  });

  it("LINKY_AI_PROVIDER=gemini es el mismo Gemini de siempre (google)", () => {
    expect(loadConfig({ LINKY_WEB_TENANCY: "single", LINKY_AI_PROVIDER: "gemini" }).ai.provider).toBe("google");
  });
});
