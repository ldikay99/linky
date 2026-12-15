import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StreamEvent } from "../shared/protocol.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { createFiles } from "../server/files/files.js";
import { createMemory } from "../server/memory/memory.js";
import { APPROVALS, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const call = (id: string, toolName: string, input: unknown) => [{ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

let prevMode: string | undefined;
beforeAll(() => {
  // El CLI corre con el doble HTTP de Azure: ninguna prueba llama a Azure.
  prevMode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
});
afterAll(() => {
  if (prevMode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = prevMode;
});

async function setup() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "linky-web-task-"));
  const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
  const keys = new KeyRing(randomBytes(32));
  const store = await openStore(dataDir, keys);
  const files = createFiles(dataDir, keys, store);
  const user = await store.createUser("Persona Prueba", null, "usuario");
  const workspaces = createWorkspaces(config, keys);
  // Cada respuesta del modelo: partes fijas o calculadas a partir de lo que el modelo ya vio (p. ej. el snapshot).
  const responses: Array<unknown[] | ((seen: string) => unknown[])> = [];
  let n = 0;
  const model = new MockLanguageModelV4({
    doStream: async (opts: { prompt: unknown }) =>
      ({
        stream: new ReadableStream({
          start(c) {
            const r = responses[Math.min(n++, responses.length - 1)];
            for (const p of typeof r === "function" ? r(JSON.stringify(opts.prompt)) : r) c.enqueue(p);
            c.close();
          },
        }),
      }) as never,
  });
  const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
  const deps: Deps = { config, ai, store, files, workspaces, memory: createMemory(store, null) };
  return { deps, store, files, user, responses, ws: workspaces.forUser(user) };
}

async function turn(deps: Deps, user: Parameters<typeof runTurn>[1], conv: string, input: Parameters<typeof runTurn>[3]) {
  const events: StreamEvent[] = [];
  await runTurn(deps, user, conv, input, (e) => events.push(e), new AbortController().signal);
  return events;
}

describe("Task en Azure desde el chat", () => {
  it("preview → tarjeta con el resumen → Aprobar crea la Task con la foto adjunta", async () => {
    const { deps, store, files, user, responses, ws } = await setup();
    expect(APPROVALS.azure_task_apply.previews).toEqual(["azure_task_preview"]);
    const f = await files.save(user.id, "captura.png", PNG);
    const image = path.join(ws.scratchDir, "evidence", f.id, f.name);
    responses.push(
      call("s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }),
      call("a1", "attachment_path", { id: f.id }),
      call("p1", "azure_task_preview", {
        parent: 4100,
        title: "Publicar indicadores por canal - Datos",
        description: "Se publicaron los indicadores de solicitudes por canal.",
        estimate: 3,
        completed: 2,
        tags: "Equipo Datos",
        state: "entregado",
        evidence: "Tablero revisado con el equipo",
        images: [image],
        // Un día hábil dentro del sprint del Azure simulado: la prueba no depende de la fecha en que corre.
        date: "2026-12-03",
      }),
      // El modelo pide la escritura con el snapshot del preview que acaba de ver.
      (seen) => call("w1", "azure_task_apply", { snapshot: /snapshotHash\\*":\s*\\*"([0-9a-f]{64})/.exec(seen)?.[1] }),
      say("Listo, quedó registrada."),
    );
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const first = await turn(deps, user, conv, { kind: "message", text: "crea la Task con esta foto", attachments: [] });
    const failed = first.filter((e) => e.type === "part-update" && (e.patch as { status?: string }).status === "error");
    expect(failed).toEqual([]);
    const card = first.find((e) => e.type === "part" && e.part.type === "approval") as Extract<StreamEvent, { type: "part" }>;
    const part = card.part as { id: string; title: string; summary: string[]; status: string };
    expect(part.title).toBe("Registrar la Task en Azure");
    expect(part.summary[0]).toMatch(/Crear Task bajo la HU #4100/);
    expect(part.summary.join("\n")).toMatch(/captura\.png/);
    expect(part.summary.join("\n")).toMatch(/Después de crearla pasa a: Entregado/);

    const second = await turn(deps, user, conv, { kind: "approval", approvalId: part.id, approve: true });
    const upd = second.find((e) => e.type === "part-update" && e.id === part.id) as Extract<StreamEvent, { type: "part-update" }>;
    expect(upd.patch).toMatchObject({ status: "approved" });
    const result = JSON.parse(String((upd.patch as { result: string }).result));
    expect(result).toMatchObject({ ok: true, accion: "create", workItemId: 4200 });
    expect(result.detalle.join(" ")).toMatch(/imagen/);
  }, 90_000);

  it("solo acepta fotos adjuntas en la conversación y rechaza un snapshot distinto al último preview", async () => {
    const { deps, store, user, ws } = await setup();
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const history = { messages: [], previews: {} as Record<string, string> };
    const ctx: ToolContext = { user, conversationId: conv, ws, files: deps.files, memory: deps.memory, history };
    await expect(runTool("azure_task_preview", { id: 4103, state: "en_curso", images: [path.join(tmpdir(), "otra.png")] }, ctx)).rejects.toThrow(/adjuntos/);
    expect(history.previews).toEqual({});

    history.previews.azure_task_preview = JSON.stringify({ snapshotHash: "nuevo", mostrarAlUsuario: ["Actualizar Task #4103"] });
    const r = await runApproved("azure_task_apply", { snapshot: "viejo" }, ctx);
    expect(r).toEqual({ ok: false, text: "El snapshot no coincide con el preview mostrado; se canceló por seguridad." });
  });
});

describe("Papelera y cierre en Azure desde el chat", () => {
  it("la papelera exige la huella del preview y el mismo work item; si no, no ejecuta nada", async () => {
    const { deps, store, user, ws } = await setup();
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const history = { messages: [], previews: {} as Record<string, string> };
    const ctx: ToolContext = { user, conversationId: conv, ws, files: deps.files, memory: deps.memory, history };
    const cancel = { snapshot: "El snapshot no coincide con el preview mostrado; se canceló por seguridad.", id: "El work item no es el del preview mostrado; se canceló por seguridad." };

    expect((await runApproved("azure_delete_confirm", { id: "41", snapshot: "h41" }, ctx)).text).toMatch(/No hay un preview previo/);
    history.previews.azure_delete = JSON.stringify({ preview: { id: 41, title: "Task de prueba" }, snapshotHash: "h41", mostrarAlUsuario: ["Enviar a la papelera #41"] });
    expect(await runApproved("azure_delete_confirm", { id: "41" }, ctx)).toEqual({ ok: false, text: cancel.snapshot });
    expect(await runApproved("azure_delete_confirm", { id: "41", snapshot: "otra" }, ctx)).toEqual({ ok: false, text: cancel.snapshot });
    expect(await runApproved("azure_delete_confirm", { id: "42", snapshot: "h41" }, ctx)).toEqual({ ok: false, text: cancel.id });
    history.previews.azure_delete = JSON.stringify({ preview: { id: 41 } });
    expect(await runApproved("azure_delete_confirm", { id: "41", snapshot: "h41" }, ctx)).toEqual({ ok: false, text: cancel.snapshot });
  });

  it("el preview del día rechaza cerrar (lo hace el líder) con el mismo error del CLI y sin guardar preview", async () => {
    const { deps, store, user, ws } = await setup();
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const history = { messages: [], previews: {} as Record<string, string> };
    const ctx: ToolContext = { user, conversationId: conv, ws, files: deps.files, memory: deps.memory, history };
    const r = await runTool("azure_day_preview", { day: { date: "2026-11-24", activities: [] }, intents: { a1: "cerrado" } }, ctx);
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.text)).toEqual({
      ok: false,
      error: "Linky no cierra work items: el cierre lo hace el líder del equipo. Intent cerrado en: a1. Usa entregado, en_curso o planeado.",
      siguiente: `npm run linky -- preview --day <json> --intents '{"a1":"entregado"}'`,
    });
    expect(history.previews).toEqual({});
    expect(ctx.history.dayPreviewFile).toBeUndefined();
  });
});
