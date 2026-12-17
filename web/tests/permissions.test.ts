/**
 * Modos de permiso: qué se aplica sin preguntar, qué espera a la persona y cómo sigue la conversación con un permiso
 * pendiente. El CLI corre con el Azure simulado: ninguna prueba llama a Azure, Ripor ni Chat.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApprovalPart, StreamEvent } from "../shared/protocol.js";
import type { PermissionMode } from "../shared/roles.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { WAITING, fillMissingResults } from "../server/chat/pending.js";
import { createFiles } from "../server/files/files.js";
import { askReason } from "../server/linky/permissions.js";
import { createMemory } from "../server/memory/memory.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";
import type { StoredHistory } from "../server/store/types.js";
import { revisor } from "./revisor.js";
import { FAST, Browser, addMember, bootstrapAdmin, makeApp } from "./harness.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const call = (id: string, toolName: string, input: unknown) => [{ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];
const history = (h: Partial<StoredHistory> = {}): StoredHistory => ({ messages: [], previews: {}, ...h });

let prevMode: string | undefined;
beforeAll(() => {
  prevMode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
});
afterAll(() => {
  if (prevMode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = prevMode;
});

/** Huellas de los previews que el modelo ya vio, en orden. */
const hashes = (seen: string) => [...new Set([...seen.matchAll(/snapshotHash\\*":\s*\\*"([0-9a-f]{64})/g)].map((m) => m[1]))];
const applyNth = (id: string, n: number) => (seen: string) => call(id, "azure_task_apply", { snapshot: hashes(seen)[n] });
const newTask = (title: string, extra: Record<string, unknown> = {}) => ({ parent: 4100, title, description: "Se prepara el tablero de indicadores.", estimate: 2, date: "2026-12-03", tags: "Equipo Datos", ...extra });

async function setup(mode: PermissionMode) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "linky-web-perm-"));
  const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
  const keys = new KeyRing(randomBytes(32));
  const store = await openStore(dataDir, keys);
  const files = createFiles(dataDir, keys, store);
  const created = await store.createUser("Persona Prueba", null, "usuario");
  expect(created.permissionMode).toBe("normal"); // por defecto
  await store.updateUser(created.id, { permissionMode: mode });
  const user = (await store.userById(created.id))!;
  const responses: Array<unknown[] | ((seen: string) => unknown[])> = [
    call("s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }),
  ];
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: revisor(),
    doStream: async (opts: { prompt: unknown }) => {
      const r = responses.shift() ?? say("(sin guion)");
      const seen = JSON.stringify(opts.prompt);
      prompts.push(seen);
      return {
        stream: new ReadableStream({
          start(c) {
            for (const p of typeof r === "function" ? r(seen) : r) c.enqueue(p);
            c.close();
          },
        }),
      } as never;
    },
  });
  const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
  const deps: Deps = { config, ai, store, files, workspaces: createWorkspaces(config, keys), memory: createMemory(store, null) };
  const conv = await store.createConversation(user.id, "Nueva conversación");
  const turn = async (input: Parameters<typeof runTurn>[3]) => {
    const events: StreamEvent[] = [];
    await runTurn(deps, user, conv, input, (e) => events.push(e), new AbortController().signal);
    expect(events.filter((e) => e.type === "part" && e.part.type === "notice")).toEqual([]);
    return events;
  };
  const cards = async () => (await store.conversation(user.id, conv))!.transcript.flatMap((m) => m.parts ?? []).filter((p): p is ApprovalPart => p.type === "approval");
  return { store, user, responses, prompts, turn, cards, conv, message: (text: string) => turn({ kind: "message", text, attachments: [] }), decide: (id: string, approve: boolean) => turn({ kind: "approval", approvalId: id, approve }) };
}

describe("qué pide permiso", () => {
  const del = { id: "r", tool: "ripor_delete_preview", file: "x", snapshot: "h", op: "delete", dateYmd: "2026-12-03", card: { title: "Borrar", summary: [] } } as const;
  it("borrar pide permiso siempre, también en acceso total y también en Ripor", async () => {
    for (const mode of ["normal", "total"] as const) {
      expect(await askReason(mode, "azure_delete_confirm", history(), {})).toMatch(/borrado/);
      expect(await askReason(mode, "ripor_apply", history({ ripor: del }), {})).toMatch(/borrado/);
    }
  });

  it("acceso total aplica lo demás; normal pregunta en horas, Ripor, mensajes, lotes y en cualquier escritura desconocida", async () => {
    for (const tool of ["ripor_apply", "azure_hours_apply", "azure_day_apply", "chat_send", "otra_escritura_nueva"]) {
      expect(await askReason("total", tool, history(), {}), tool).toBeNull();
      expect(await askReason("normal", tool, history(), {}), tool).toBeTruthy();
    }
    expect(await askReason("normal", "azure_task_target_apply", history(), {})).toBeNull();
  });

  it("normal, en una Task: crear, planear o pasar a En Curso no pregunta; entregar, cerrar, horas, avisos o reasignar sí; ilegible, también", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "linky-perm-"));
    const file = path.join(dir, "p.json");
    const why = async (p: unknown, assigned = false) => {
      await writeFile(file, typeof p === "string" ? p : JSON.stringify(p));
      return askReason("normal", "azure_task_apply", history(), { file, assigned });
    };
    const state = (s: string) => ({ kind: "update", fields: { "System.State": s }, avisos: [], blockers: [] });
    for (const s of ["2. En Curso", "1. En Planeacion", "Active", "In Progress", "To Do"]) expect(await why(state(s)), s).toBeNull();
    for (const s of ["3. Entregado", "4. Cerrado", "Closed", "Done", "Removed", "5. Cancelado"]) expect(await why(state(s)), s).toMatch(/estado/);
    expect(await why({ kind: "create", fields: { "System.Title": "x", "Custom.Campo": "y" }, avisos: [] })).toBeNull();
    expect(await why({ kind: "create", fields: {}, transition: { to: "3. Entregado", fields: {} } })).toMatch(/estado/);
    expect(await why({ kind: "create", fields: { "Microsoft.VSTS.Scheduling.CompletedWork": 2 } })).toMatch(/horas/);
    expect(await why({ kind: "create", fields: {}, avisos: ["Sin evidencia: agrega una.", "Regla del área E5: falta la entrega."] })).toMatch(/^Regla del área E5/);
    expect(await why({ kind: "create", fields: {}, avisos: ["Sin evidencia: agrega una."] })).toBeNull(); // consejo de rutina
    expect(await why({ kind: "create", fields: {} }, true)).toMatch(/asigna/);
    expect(await why({ kind: "update", fields: { "System.AssignedTo": "otra@empresa.co" } })).toMatch(/rutina/);
    for (const bad of ["no es json", {}, { kind: "otro" }]) expect(await why(bad)).toMatch(/revisar/);
    expect(await askReason("normal", "azure_task_apply", history(), {})).toMatch(/revisar/);
  });
});

describe("el historial con llamadas sin resultado", () => {
  it("cada llamada queda con su resultado justo después, sin tocar las que ya lo tienen y corriendo la marca del resumen", () => {
    const h = history({
      messages: [
        { role: "user", content: [{ type: "text", text: "a" }] },
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName: "x" }, { type: "tool-call", toolCallId: "2", toolName: "y" }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "x", output: { type: "text", value: "ok" } }] },
        { role: "user", content: [{ type: "text", text: "b" }] },
      ],
      summarizedUpTo: 3,
    });
    fillMissingResults(h);
    expect((h.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool", "user"]);
    expect(JSON.stringify(h.messages[3])).toContain(WAITING);
    expect(h.summarizedUpTo).toBe(4);
    const before = JSON.stringify(h);
    fillMissingResults(h);
    expect(JSON.stringify(h)).toBe(before);
  });
});

describe("permisos en el chat (Azure simulado)", () => {
  it("acceso total: crea y entrega la Task sin preguntar, la muestra en el chat y sigue con el resultado", async () => {
    const t = await setup("total");
    t.responses.push(call("p1", "azure_task_preview", newTask("Publicar indicadores - Datos", { completed: 2, state: "entregado", evidence: "Tablero revisado" })), applyNth("w1", 0), say("Quedó registrada."));
    const events = await t.message("crea la Task y entrégala");
    const [card] = await t.cards();
    expect(card).toMatchObject({ status: "approved", auto: "total", toolName: "azure_task_apply" });
    expect(card.summary[0]).toMatch(/Crear Task bajo la HU #4100/);
    expect(JSON.parse(card.result!)).toMatchObject({ ok: true, accion: "create" });
    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("Quedó registrada.");
    expect(t.prompts.at(-1)).toContain("workItemId"); // el modelo leyó el resultado antes de responder
    expect((await t.store.auditEntries(5)).some((e) => e.action === "approval.auto" && e.detail === "azure_task_apply (modo total)")).toBe(true);
    expect(await t.store.pendingApprovals(t.user.id, t.conv)).toEqual([]);
  }, 120_000);

  it("normal: entregar espera permiso; la persona habla de otra cosa, se le recuerda y al permitirlo se aplica lo que vio", async () => {
    const t = await setup("normal");
    t.responses.push(call("p1", "azure_task_preview", newTask("Publicar indicadores - Datos", { completed: 2, state: "entregado", evidence: "Tablero revisado" })), applyNth("w1", 0));
    await t.message("crea la Task y entrégala");
    let [card] = await t.cards();
    expect(card).toMatchObject({ status: "pending", why: expect.stringMatching(/estado/) });
    expect(card.auto).toBeUndefined();

    // Otra Task mientras tanto: se sigue conversando y la pendiente conserva su vista previa.
    t.responses.push(call("p2", "azure_task_preview", newTask("Documentar el tablero - Datos", { completed: 1, state: "entregado", evidence: "Documento publicado" })), applyNth("w2", 1));
    await t.message("antes, crea otra para la documentación");
    expect(t.prompts.at(-1)).toContain(WAITING);
    expect(t.prompts.at(-1)).toContain("Permisos pendientes en esta conversación");
    expect(t.prompts.at(-1)).toContain(card.id);
    let all = await t.cards();
    expect(all.map((c) => c.status)).toEqual(["pending", "pending"]);
    expect(all[1].summary.join(" ")).toMatch(/Documentar el tablero/);

    t.responses.push(say("Listo el primero."));
    await t.decide(card.id, true);
    expect(t.prompts.at(-1)).toContain("Aviso de la interfaz sobre un permiso");
    all = await t.cards();
    [card] = all;
    expect(card.status).toBe("approved");
    expect(card.result).toContain("\"accion\": \"create\"");
    expect(all[1].status).toBe("pending");

    t.responses.push(say("¿Qué le cambio?"));
    await t.decide(all[1].id, false);
    expect((await t.cards())[1].status).toBe("rejected");
    expect(t.prompts.at(-1)).toContain("no permitió");
  }, 180_000);

  it("pedir un cambio reemplaza el permiso de la misma Task, y el asistente puede retirar el que ya no aplica", async () => {
    const t = await setup("normal");
    const deliver = { id: 4103, state: "entregado", completed: 2, date: "2026-12-03", evidence: "Revisado" };
    t.responses.push(call("p1", "azure_task_preview", deliver), applyNth("w1", 0));
    await t.message("entrega la 4103 con 2 horas");
    t.responses.push(call("p2", "azure_task_preview", { ...deliver, completed: 3 }), applyNth("w2", 1));
    await t.message("mejor con 3 horas");
    const [first, second] = await t.cards();
    expect([first.status, second.status]).toEqual(["replaced", "pending"]);
    // El reemplazado ya no se puede aplicar.
    const late = runTurnError(t.decide(first.id, true));
    expect(await late).toMatch(/ya se resolvió/);

    t.responses.push(call("x1", "permiso_retirar", { id: second.id }), call("x2", "permiso_retirar", { id: second.id }), say("Retirado."));
    await t.message("olvídalo");
    expect((await t.cards()).map((c) => c.status)).toEqual(["replaced", "replaced"]);
    expect(t.prompts.at(-1)).toContain("ya se resolvió");
  }, 180_000);
});

const runTurnError = (p: Promise<unknown>) => p.then(() => "sin error", (e: Error) => e.message);

describe("cambiar el modo", () => {
  it("lo cambia solo la persona, solo el suyo, y queda en la auditoría; un valor inventado se rechaza", async () => {
    const a = await makeApp("sqlite", "multi", {}, FAST, true);
    try {
      const admin = await bootstrapAdmin(a);
      const { browser: ana, user } = await addMember(a, admin, "ana@empresa.co", "Ana", "203.0.113.31");
      expect((await ana.session()).body.user).toMatchObject({ permissionMode: "normal" });
      expect((await ana.req("PATCH", "/api/me/permissions", { mode: "todo" })).status).toBe(400);
      expect((await ana.req("PATCH", "/api/me/permissions", { mode: "total" })).body).toEqual({ ok: true, mode: "total" });
      expect((await ana.session()).body.user).toMatchObject({ permissionMode: "total" });
      expect((await admin.session()).body.user).toMatchObject({ permissionMode: "normal" });
      expect((await a.store.auditEntries(10)).find((e) => e.action === "permissions.mode")).toMatchObject({ userId: user.id, detail: "total" });
      expect((await new Browser(a).req("PATCH", "/api/me/permissions", { mode: "total" })).status).toBe(401);
    } finally {
      await a.app.close();
    }
  }, 60_000);
});
