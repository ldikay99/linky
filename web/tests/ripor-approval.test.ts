/**
 * Registro del día en Ripor desde el chat: vista previa → tarjeta → Aprobar/Cancelar → resultado.
 * Ripor es SIEMPRE el simulado del núcleo (LINKY_RIPOR_MODE=mock) con su estado en un archivo de la prueba
 * (LINKY_RIPOR_MOCK_STATE): preview y apply corren en procesos distintos del CLI, como en la web real.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildRiporProfileFromSetup } from "../../agent/lib/ripor/setup.js";
import { saveRiporProfile } from "../../agent/lib/ripor/profileStore.js";
import { loadRiporJournal } from "../../agent/lib/ripor/journal.js";
import type { ApprovalPart, StreamEvent } from "../shared/protocol.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { createFiles } from "../server/files/files.js";
import { createMemory } from "../server/memory/memory.js";
import { approvalCard, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import { uncertainWrites } from "../server/linky/uncertain.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const call = (id: string, toolName: string, input: unknown) => [{ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];

const NOTES = "Se publicaron los indicadores de solicitudes por canal y se revisaron con el equipo de datos.";
const EVIDENCE = "https://dev.azure.com/demo/Datos/_workitems/edit/4100";
/** Martes laborable ya pasado (jornada de 8,5 h). */
const TUESDAY = "2026-11-24";
/** El modelo pide la escritura con el hash de la vista previa que acaba de ver. */
const applyCall = (seen: string) => call("w1", "ripor_apply", { snapshot: /snapshotHash\\*":\s*\\*"([0-9a-f]{32})/.exec(seen)?.[1] ?? "sin-hash" });
const day = (date: string, over: Record<string, unknown> = {}) => ({ date, notes: NOTES, evidence: [EVIDENCE], sustained: 8.5, ...over });

const ENV = ["LINKY_RIPOR_MODE", "LINKY_RIPOR_MOCK_STATE", "LINKY_AZURE_MODE"] as const;
const prevEnv: Partial<Record<(typeof ENV)[number], string | undefined>> = {};
let stateFile = "";

beforeAll(() => {
  for (const k of ENV) prevEnv[k] = process.env[k];
  process.env.LINKY_RIPOR_MODE = "mock";
  process.env.LINKY_AZURE_MODE = "mock";
});
afterAll(() => {
  for (const k of ENV) {
    if (prevEnv[k] === undefined) delete process.env[k];
    else process.env[k] = prevEnv[k];
  }
});

type MockState = { projects?: Array<Record<string, unknown>>; existing?: Record<string, Array<{ id: string; hours: number; summary?: string }>>; nextId?: number; applyError?: string };
const readState = async (): Promise<MockState> => JSON.parse(await readFile(stateFile, "utf8").catch(() => "{}")) as MockState;
const writeState = (s: MockState) => writeFile(stateFile, JSON.stringify(s));

async function setup() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "linky-web-ripor-"));
  stateFile = path.join(dataDir, "ripor-simulado.json");
  process.env.LINKY_RIPOR_MOCK_STATE = stateFile;
  const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
  const keys = new KeyRing(randomBytes(32));
  const store = await openStore(dataDir, keys);
  const files = createFiles(dataDir, keys, store);
  const user = await store.createUser("Persona Prueba", null, "usuario");
  const workspaces = createWorkspaces(config, keys);
  const ws = workspaces.forUser(user);
  // Perfil de Ripor ya configurado (proyecto de área, tarea y transporte), como tras `ripor setup`.
  const setupResult = buildRiporProfileFromSetup({
    uiObserved: true,
    uiAreaProjects: [{ label: "Área Demo", verifiedFromUi: false }],
    chosenAreaProjectLabel: "Área Demo",
    uiTransportOptions: [{ label: "Trabajo remoto", verifiedFromUi: true }],
    chosenTransportLabel: "Trabajo remoto",
    azureProjectHints: ["Datos"],
  });
  await saveRiporProfile(setupResult.profile!, ws.linkyDir);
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
  const conv = await store.createConversation(user.id, "Nueva conversación");
  const history = { messages: [], previews: {} } as ToolContext["history"];
  const ctx: ToolContext = { user, conversationId: conv, ws, files, memory: deps.memory, history };
  return { deps, store, user, responses, model, ws, conv, ctx };
}

async function turn(deps: Deps, user: Parameters<typeof runTurn>[1], conv: string, input: Parameters<typeof runTurn>[3]) {
  const events: StreamEvent[] = [];
  await runTurn(deps, user, conv, input, (e) => events.push(e), new AbortController().signal);
  return events;
}

const cardOf = (events: StreamEvent[]) => (events.find((e) => e.type === "part" && e.part.type === "approval") as Extract<StreamEvent, { type: "part" }>).part as ApprovalPart;
const updateOf = (events: StreamEvent[], id: string) => (events.find((e) => e.type === "part-update" && e.id === id) as Extract<StreamEvent, { type: "part-update" }>).patch as Partial<ApprovalPart>;
const field = (card: { fields?: Array<{ label: string; value: string }> }, label: string) => card.fields?.find((f) => f.label === label)?.value;
const reports = async (date: string) => (await readState()).existing?.[date] ?? [];

describe("Registro del día en Ripor desde el chat", () => {
  beforeEach(() => {
    stateFile = "";
  });

  it("vista previa → tarjeta clara → Aprobar registra una vez y el asistente cierra con el resultado", async () => {
    const { deps, store, user, responses, model, conv } = await setup();
    responses.push(
      call("p1", "ripor_preview", day(TUESDAY)),
      applyCall,
      say("Listo: quedó registrado tu martes en Ripor."),
    );
    const first = await turn(deps, user, conv, { kind: "message", text: "registra mi martes en Ripor", attachments: [] });
    expect(first.filter((e) => e.type === "part-update" && (e.patch as { status?: string }).status === "error")).toEqual([]);
    const card = cardOf(first);
    expect(card).toMatchObject({ title: "Registrar en Ripor", status: "pending", summary: ["Se creará este reporte del día."] });
    expect(card.blocked).toBeUndefined();
    expect(field(card, "Fecha")).toBe("martes, 24 de noviembre de 2026");
    expect(field(card, "Horas")).toBe("8,5 h de una jornada de 8,5 h");
    expect(field(card, "Notas")).toBe(NOTES);
    expect(field(card, "Evidencias")).toBe(EVIDENCE);
    expect(field(card, "Proyecto")).toBe("Área Demo");
    expect(field(card, "Transporte")).toBe("Trabajo remoto");
    // Nada se escribió todavía: el modelo se detuvo esperando a la persona.
    expect(await reports(TUESDAY)).toEqual([]);
    expect(model.doStreamCalls.length).toBe(2);

    const second = await turn(deps, user, conv, { kind: "approval", approvalId: card.id, approve: true });
    const upd = updateOf(second, card.id);
    expect(upd.status).toBe("approved");
    expect(upd.outcome).toEqual(["Quedó registrado en Ripor (reporte mock-1): martes, 24 de noviembre de 2026."]);
    expect(second.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("Listo: quedó registrado tu martes en Ripor.");
    expect(await reports(TUESDAY)).toEqual([{ id: "mock-1", hours: 8.5, summary: NOTES }]);
    const ws = deps.workspaces.forUser(user);
    expect((await loadRiporJournal(ws.linkyDir)).map((e) => e.status)).toEqual(["ok"]);

    // Doble clic o reenvío: la misma tarjeta no se aplica dos veces.
    await expect(turn(deps, user, conv, { kind: "approval", approvalId: card.id, approve: true })).rejects.toThrow(/ya se resolvió/);
    // Otra tarjeta con la misma vista previa tampoco.
    const saved = (await store.conversation(user.id, conv))!;
    const ctx: ToolContext = { user, conversationId: conv, ws, files: deps.files, memory: deps.memory, history: saved.history };
    const again = await runApproved("ripor_apply", { shownPreview: saved.history.riporApplied![0] }, ctx);
    expect(again).toMatchObject({ ok: false, outcome: ["Esta vista previa de Ripor ya se aplicó; no se repite. Si falta algo, pide una nueva vista previa."] });
    expect(await reports(TUESDAY)).toHaveLength(1);
  }, 120_000);

  it("si el asistente arma la vista previa y no pide el permiso, la tarjeta sale igual y decide la persona en cualquier modo", async () => {
    const { deps, store, user, responses, conv } = await setup();
    await store.updateUser(user.id, { permissionMode: "total" });
    responses.push(call("p1", "ripor_preview", day(TUESDAY)), say("Ya quedó: la tarjeta espera tu permiso."));
    const card = cardOf(await turn(deps, user, conv, { kind: "message", text: "registra mi martes", attachments: [] }));
    expect(card).toMatchObject({ toolName: "ripor_apply", status: "pending", why: "Revisa la vista previa y decide si se registra." });
    expect(await reports(TUESDAY)).toEqual([]);
    responses.push(say("Listo: quedó registrado."));
    const second = await turn(deps, user, conv, { kind: "approval", approvalId: card.id, approve: true });
    expect(updateOf(second, card.id).status).toBe("approved");
    expect(await reports(TUESDAY)).toHaveLength(1);
    // Un mensaje después, sin vista previa nueva, no saca otra tarjeta.
    responses.push(say("De nada."));
    expect((await turn(deps, user, conv, { kind: "message", text: "gracias", attachments: [] })).filter((e) => e.type === "part" && e.part.type === "approval")).toEqual([]);
  }, 120_000);

  it("Cancelar no escribe nada y el asistente lo sabe", async () => {
    const { deps, user, responses, model, conv } = await setup();
    responses.push(call("p1", "ripor_preview", day(TUESDAY)), applyCall, say("Entendido, no lo registro. ¿Qué cambio?"));
    const card = cardOf(await turn(deps, user, conv, { kind: "message", text: "registra mi martes", attachments: [] }));
    const second = await turn(deps, user, conv, { kind: "approval", approvalId: card.id, approve: false });
    expect(updateOf(second, card.id)).toEqual({ status: "rejected" });
    expect(JSON.stringify(model.doStreamCalls.at(-1)!.prompt)).toContain("execution-denied");
    expect(await reports(TUESDAY)).toEqual([]);
  }, 120_000);

  it("una tarjeta vieja no aplica la vista previa nueva: hay que aprobar la que se mostró", async () => {
    const { ctx } = await setup();
    // La tarjeta es la pregunta: la vista previa lista manda a pedir el permiso, no un «sí» escrito.
    expect(await runTool("ripor_preview", day(TUESDAY), ctx)).toMatchObject({ ok: true, text: expect.stringMatching(/Solicita ya ripor_apply/) });
    const shownA = approvalCard("ripor_apply", ctx.history).shown!;
    // La persona pide un cambio y Linky arma otra vista previa (otras notas).
    expect((await runTool("ripor_preview", day(TUESDAY, { notes: `${NOTES} También se documentaron los hallazgos.` }), ctx)).ok).toBe(true);
    const cardB = approvalCard("ripor_apply", ctx.history);
    expect(cardB.shown).not.toBe(shownA);

    const old = await runApproved("ripor_apply", { shownPreview: shownA }, ctx);
    expect(old).toMatchObject({ ok: false, outcome: ["La vista previa de Ripor cambió desde que se mostró esta tarjeta; no se aplicó nada. Pide una nueva vista previa y apruébala."] });
    expect(await reports(TUESDAY)).toEqual([]);
    const ok = await runApproved("ripor_apply", { shownPreview: cardB.shown }, ctx);
    expect(ok.ok).toBe(true);
    expect((await reports(TUESDAY))[0].summary).toMatch(/hallazgos/);
  }, 120_000);

  it("si Ripor cambió después de la vista previa (otro reporte ese día), no escribe y pide una nueva", async () => {
    const { ctx } = await setup();
    expect((await runTool("ripor_preview", day(TUESDAY), ctx)).ok).toBe(true);
    const shown = approvalCard("ripor_apply", ctx.history).shown;
    // Alguien registró ese día directamente en Ripor mientras la tarjeta esperaba.
    await writeState({ existing: { [TUESDAY]: [{ id: "manual-1", hours: 4, summary: "Registro hecho en Ripor" }] }, nextId: 1 });
    const r = await runApproved("ripor_apply", { shownPreview: shown }, ctx);
    expect(r).toMatchObject({ ok: false, uncertain: false });
    expect(r.outcome![0]).toMatch(/Ripor cambió desde la vista previa/);
    expect(await reports(TUESDAY)).toEqual([{ id: "manual-1", hours: 4, summary: "Registro hecho en Ripor" }]);
    // La vista previa quedó consumida: sin una nueva no se puede aprobar.
    expect(approvalCard("ripor_apply", ctx.history).blocked).toMatch(/No hay una vista previa vigente/);
  }, 120_000);

  it("guardado incierto: no se repite, la tarjeta lo dice y todo queda bloqueado hasta conciliar", async () => {
    const { deps, user, responses, conv, ws } = await setup();
    responses.push(call("p1", "ripor_preview", day(TUESDAY)), applyCall, say("No sé si Ripor lo guardó; revisemos antes de repetir."));
    const card = cardOf(await turn(deps, user, conv, { kind: "message", text: "registra mi martes", attachments: [] }));
    // Ripor no responde al guardar: no se sabe si quedó.
    await writeState({ applyError: "Tiempo agotado esperando a Ripor tras guardar" });
    const second = await turn(deps, user, conv, { kind: "approval", approvalId: card.id, approve: true });
    const upd = updateOf(second, card.id);
    expect(upd.status).toBe("uncertain");
    expect(upd.outcome).toEqual(["No se sabe si Ripor guardó el reporte. No se repite para no duplicarlo.", "Revisa el día en Ripor y concilia (ripor_reconcile) antes de volver a intentarlo."]);
    expect((await uncertainWrites(ws.linkyDir)).ripor).toBe(1);
    expect((await loadRiporJournal(ws.linkyDir)).map((e) => e.status)).toEqual(["unknown"]);

    // Ripor vuelve a responder, pero con el registro incierto abierto nada se escribe, ni con una vista previa nueva.
    await writeState({});
    const saved = (await deps.store.conversation(user.id, conv))!;
    const ctx: ToolContext = { user, conversationId: conv, ws, files: deps.files, memory: deps.memory, history: saved.history };
    expect(approvalCard("ripor_apply", ctx.history).blocked).toBeDefined();
    expect((await runTool("ripor_preview", day(TUESDAY), ctx)).ok).toBe(true);
    const r = await runApproved("ripor_apply", { shownPreview: approvalCard("ripor_apply", ctx.history).shown }, ctx);
    expect(r).toMatchObject({ ok: false, uncertain: true });
    expect(r.outcome![0]).toMatch(/sin conciliar/);
    expect(await reports(TUESDAY)).toEqual([]);
  }, 120_000);

  it("mismas reglas que el CLI: sin fechas en las notas, la jornada como máximo, festivos y fines de semana", async () => {
    const { ctx } = await setup();
    expect((await runTool("ripor_preview", day(TUESDAY), ctx)).ok).toBe(true);
    // Una vista previa que no pasa las reglas deja sin efecto la anterior: no queda nada viejo por aprobar.
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      ["fecha en las notas", day(TUESDAY, { notes: `El 24 de noviembre ${NOTES.toLowerCase()}` }), /La descripción no lleva fechas \(24 de noviembre\)/],
      ["domingo", day("2026-11-22"), /Fin de semana: en Ripor no se registra/],
      ["festivo", day("2026-11-16"), /Festivo \(Independencia de Cartagena\)/],
    ];
    for (const [name, input, why] of cases) {
      const r = await runTool("ripor_preview", input, ctx);
      expect(r.ok, name).toBe(false);
      expect((JSON.parse(r.text) as { blockers: string[] }).blockers.join(" "), name).toMatch(why);
      expect(ctx.history.ripor, name).toBeUndefined();
      expect(approvalCard("ripor_apply", ctx.history).blocked, name).toMatch(/No hay una vista previa vigente/);
    }
    expect(await runApproved("ripor_apply", {}, ctx)).toMatchObject({ ok: false });
    // El viernes la jornada es de 8 h.
    expect((await runTool("ripor_preview", day("2026-11-20", { sustained: 8 }), ctx)).ok).toBe(true);
    expect(field(approvalCard("ripor_apply", ctx.history), "Horas")).toBe("8 h de una jornada de 8 h");
    // Más horas que el tope de Ripor tampoco: queda en el tope y la tarjeta lo dice.
    expect((await runTool("ripor_preview", day(TUESDAY, { hours: 12 }), ctx)).ok).toBe(true);
    expect(field(approvalCard("ripor_apply", ctx.history), "Horas")).toBe("8,5 h de una jornada de 8,5 h");
    expect(approvalCard("ripor_apply", ctx.history)).toMatchObject({ warnings: expect.arrayContaining([expect.stringMatching(/^De 12 h, en Ripor van 8,5 h.*en Azure van todas/)]) });
    // Menos horas no frena nada: la tarjeta dice cuánto falta.
    expect((await runTool("ripor_preview", day(TUESDAY, { hours: 6, sustained: 6 }), ctx)).ok).toBe(true);
    expect(approvalCard("ripor_apply", ctx.history)).toMatchObject({ warnings: expect.arrayContaining(["Con esto el día queda en 6 h de 8,5 h: faltan 2,5 h."]) });
    expect(approvalCard("ripor_apply", ctx.history).blocked).toBeFalsy();
    // Lo que la persona pide para esa fecha se respeta y la tarjeta lo dice: menos horas. Un domingo no va en Ripor.
    expect((await runTool("ripor_preview", day(TUESDAY, { hours: 6, sustained: 6, under_hours: "cita médica" }), ctx)).ok).toBe(true);
    expect(field(approvalCard("ripor_apply", ctx.history), "Horas")).toBe("6 h de una jornada de 8,5 h (menos horas, como pediste: cita médica)");
    expect((await runTool("ripor_preview", day("2026-11-22", { hours: 4, sustained: 4 }), ctx)).ok).toBe(false);
    expect(await readState()).toEqual({});
  }, 240_000);

  it("7 h en un proyecto y 1,5 h en otro: una sola tarjeta con los dos reportes, y quedan los dos", async () => {
    const { ctx } = await setup();
    await writeState({ projects: [{ label: "005 - GESTIÓN DOCUMENTAL", projectId: 12, analyticAccountId: 22, code: "0005008", dedication: 0.8 }, { label: "Área Demo", projectId: 11, analyticAccountId: 21, code: "0416001", dedication: 0.2 }] });
    const partes = [
      { proyecto: "005", horas: 7, notas: "Se ajustaron los formularios de radicación y se probaron con el equipo.", evidencia: EVIDENCE },
      { proyecto: "área demo", horas: 1.5, notas: "Se hizo el seguimiento semanal y se revisaron los pendientes del equipo.", evidencia: EVIDENCE },
    ];
    // Un proyecto que no existe se dice con las opciones, antes de pedir permiso.
    const bad = await runTool("ripor_preview", { date: TUESDAY, partes: [{ ...partes[0], proyecto: "nómina" }] }, ctx);
    expect(bad.ok).toBe(false);
    expect(bad.text).toMatch(/«nómina».*«005 - GESTIÓN DOCUMENTAL»/);
    const r = await runTool("ripor_preview", { date: TUESDAY, partes }, ctx);
    expect(r.ok, r.text).toBe(true);
    const card = approvalCard("ripor_apply", ctx.history);
    expect(card.blocked).toBeFalsy();
    expect(card.summary).toEqual(["Se crearán 2 reportes ese día, uno por proyecto."]);
    expect(field(card, "Total del día")).toBe("8,5 h de una jornada de 8,5 h");
    expect(field(card, "Reporte 1")).toMatch(/^005 - GESTIÓN DOCUMENTAL · 7 h\nSe ajustaron/);
    expect(field(card, "Reporte 2")).toMatch(/^Área Demo · 1,5 h/);
    const done = await runApproved("ripor_apply", { shownPreview: card.shown }, ctx);
    expect(done.ok, done.text).toBe(true);
    expect((await reports(TUESDAY)).map((x) => x.hours)).toEqual([7, 1.5]);
  }, 120_000);

  it("borrar un reporte pide su propia tarjeta y aplica la confirmación de borrado", async () => {
    const { ctx } = await setup();
    await writeState({ existing: { [TUESDAY]: [{ id: "mock-7", hours: 8.5, summary: NOTES }] }, nextId: 8 });
    expect((await runTool("ripor_delete_preview", { date: TUESDAY, id: "mock-7" }, ctx)).ok).toBe(true);
    const card = approvalCard("ripor_apply", ctx.history);
    expect(card).toMatchObject({ title: "Borrar en Ripor", summary: ["Se borrará el reporte mock-7 de este día."] });
    expect(field(card, "Horas que se quitan")).toBe("8,5 h");
    const r = await runApproved("ripor_apply", { shownPreview: card.shown }, ctx);
    expect(r).toMatchObject({ ok: true, outcome: ["Se borró el reporte de Ripor (reporte mock-7): martes, 24 de noviembre de 2026."] });
    expect(await reports(TUESDAY)).toEqual([]);
  }, 120_000);
});
