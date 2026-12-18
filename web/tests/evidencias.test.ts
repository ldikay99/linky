/**
 * Fotos de evidencia: cada una queda ligada a la Task de su tarjeta de permiso, a la vista y editable antes de permitir; y
 * las copias descifradas de `scratch/evidence` no sobreviven al turno ni a un reinicio. Corre el CLI real con el doble
 * HTTP de Azure y un modelo simulado: ninguna prueba llama a Azure ni a un modelo.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { ApprovalPart, StreamEvent } from "../shared/protocol.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { createFiles } from "../server/files/files.js";
import { editEvidence } from "../server/linky/evidenceEdit.js";
import { approvalCard } from "../server/linky/tools.js";
import { sweepEvidence } from "../server/linky/evidence.js";
import { createMemory } from "../server/memory/memory.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { KeyRing } from "../server/security/crypto.js";
import { openStore } from "../server/store/db.js";
import { docx, fixture, pdfOf, rtf } from "./archivos-fixtures.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const calls = (...c: Array<[string, string, unknown]>) => [...c.map(([id, toolName, input]) => ({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) })), finish("tool-calls")];
const say = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }, finish("stop")];
const hashes = (seen: string) => [...seen.matchAll(/snapshotHash\\*":\s*\\*"([0-9a-f]{64})/g)].map((m) => m[1]);

let prevMode: string | undefined;
beforeAll(() => {
  prevMode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
});
afterAll(() => {
  if (prevMode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = prevMode;
});

async function setup() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "linky-web-evid-"));
  const config = loadConfig({ LINKY_WEB_DATA_DIR: dataDir, LINKY_WEB_TENANCY: "single" });
  const keys = new KeyRing(randomBytes(32));
  const store = await openStore(dataDir, keys);
  const files = createFiles(dataDir, keys, store);
  const user = await store.createUser("Jonathan Contreras", null, "usuario");
  const other = await store.createUser("Otra Persona", null, "usuario");
  const workspaces = createWorkspaces(config, keys);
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
  const memory = createMemory(store, null);
  const deps: Deps = { config, ai, store, files, workspaces, memory };
  return { dataDir, deps, store, files, user, other, responses, ws: workspaces.forUser(user), edit: { store, files, workspaces, memory } };
}

async function turn(deps: Deps, user: Parameters<typeof runTurn>[1], conv: string, input: Parameters<typeof runTurn>[3]) {
  const events: StreamEvent[] = [];
  await runTurn(deps, user, conv, input, (e) => events.push(e), new AbortController().signal);
  return events;
}

const task = (title: string, image: string) => ({
  parent: 4100,
  title,
  description: "Se publicaron los indicadores de solicitudes por canal.",
  estimate: 3,
  completed: 2,
  tags: "Equipo Datos",
  evidence: "Tablero revisado con el equipo",
  images: [image],
  date: "2026-12-03",
});

/** Cuántos archivos descifrados quedan en scratch/evidence. */
const leftovers = (dir: string) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).length : 0);

describe("fotos de evidencia ligadas a la Task de su tarjeta", () => {
  it("la tarjeta muestra cada foto y a qué Task va; se mueve, se quita y se agrega antes de permitir; las copias no sobreviven", async () => {
    const { deps, store, files, user, other, responses, ws, edit } = await setup();
    const a = await files.save(user.id, "pantalla-uno.png", fixture("foto.png"));
    const b = await files.save(user.id, "pantalla-dos.png", fixture("foto.jpg"));
    const note = await files.save(user.id, "notas.txt", Buffer.from("no es una imagen"));
    const foreign = await files.save(other.id, "ajena.png", fixture("foto.png"));
    const dir = path.join(ws.scratchDir, "evidence");
    const first = (id: string, name: string) => path.join(dir, id, name);
    responses.push(
      calls(["s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }]),
      calls(["a1", "attachment_path", { id: a.id }], ["a2", "attachment_path", { id: b.id }]),
      calls(["p1", "azure_task_preview", task("Publicar indicadores por canal - Datos", first(a.id, a.name))], ["p2", "azure_task_preview", task("Revisar tablero de solicitudes - Datos", first(b.id, b.name))]),
      (seen) => {
        const [one, two] = hashes(seen);
        return calls(["w1", "azure_task_apply", { snapshot: one }], ["w2", "azure_task_apply", { snapshot: two }]);
      },
      say("Listo."),
    );
    const conv = await store.createConversation(user.id, "Nueva conversación");
    await store.linkFiles(user.id, conv, [a.id, b.id, note.id]);
    const events = await turn(deps, user, conv, { kind: "message", text: "crea dos Tasks, una con cada foto", attachments: [] });
    expect(events.filter((e) => e.type === "part-update" && (e.patch as { status?: string }).status === "error")).toEqual([]);
    const cards = events.flatMap((e) => (e.type === "part" && e.part.type === "approval" ? [e.part] : []));
    expect(cards).toHaveLength(2);
    const [cardA, cardB] = cards;

    // La tarjeta dice a qué Task va y qué foto lleva, sin depender de lo que el modelo cuente.
    expect(cardA.target).toBe("Task nueva «Publicar indicadores por canal - Datos» bajo la HU #4100");
    expect(cardA.evidence).toEqual([{ id: a.id, name: "pantalla-uno.png", mediaType: "image/png" }]);
    expect(cardB.target).toBe("Task nueva «Revisar tablero de solicitudes - Datos» bajo la HU #4100");
    // Una foto JPEG que se llamaba .png se guarda con su extensión real.
    expect(b.name).toBe("pantalla-dos.jpg");
    expect(cardB.evidence).toEqual([{ id: b.id, name: "pantalla-dos.jpg", mediaType: "image/jpeg" }]);
    expect(cardA.summary.join("\n")).toMatch(/pantalla-uno\.png/);

    // Las copias descifradas se borraron al terminar el turno.
    expect(leftovers(dir)).toBe(0);

    // Mover la foto de la primera Task a la segunda.
    const moved = await editEvidence(edit, user, cardA.id, { attachmentId: a.id, to: cardB.id });
    expect(moved.map((p) => p.id).sort()).toEqual([cardA.id, cardB.id].sort());
    const partA = moved.find((p) => p.id === cardA.id) as ApprovalPart;
    const partB = moved.find((p) => p.id === cardB.id) as ApprovalPart;
    expect(partA.evidence).toEqual([]);
    expect(partA.summary.join("\n")).not.toMatch(/pantalla-uno\.png/);
    expect(partB.evidence?.map((e) => e.id)).toEqual([b.id, a.id]);
    expect(partB.summary.join("\n")).toMatch(/2 imagen\(es\)/);
    expect(leftovers(dir)).toBe(0);
    // El cambio queda en la conversación guardada: abrirla otra vez muestra lo mismo.
    const saved = (await store.conversation(user.id, conv))!.transcript.flatMap((m) => m.parts ?? []).filter((p): p is ApprovalPart => p.type === "approval");
    expect(saved.find((p) => p.id === cardB.id)?.evidence).toHaveLength(2);

    // Quitar una y agregar otra.
    const removed = await editEvidence(edit, user, cardB.id, { attachmentId: b.id, to: null });
    expect((removed[0] as ApprovalPart).evidence?.map((e) => e.id)).toEqual([a.id]);
    const added = await editEvidence(edit, user, cardA.id, { attachmentId: b.id, to: cardA.id });
    expect((added[0] as ApprovalPart).evidence?.map((e) => e.id)).toEqual([b.id]);

    // Lo que no se puede: adjuntos ajenos, que no son imágenes, tarjetas que no existen o fotos que no están.
    const fails = (p: Promise<unknown>) => p.then(() => null, (e: Error & { statusCode?: number }) => ({ status: e.statusCode, message: e.message }));
    expect(await fails(editEvidence(edit, user, cardA.id, { attachmentId: foreign.id, to: cardA.id }))).toMatchObject({ status: 404 });
    expect(await fails(editEvidence(edit, user, cardA.id, { attachmentId: note.id, to: cardA.id }))).toEqual({ status: 422, message: MSG.evidenceOnlyImages });
    expect(await fails(editEvidence(edit, user, cardA.id, { attachmentId: a.id, to: null }))).toEqual({ status: 404, message: MSG.evidencePhotoMissing });
    expect(await fails(editEvidence(edit, other, cardA.id, { attachmentId: a.id, to: null }))).toMatchObject({ status: 404 });
    expect(await fails(editEvidence(edit, user, "00000000-0000-4000-8000-000000000000", { attachmentId: a.id, to: null }))).toMatchObject({ status: 404 });

    // Permitir aplica lo que la tarjeta muestra, aunque el turno anterior ya borró las copias: se descifran de nuevo.
    expect(leftovers(dir)).toBe(0);
    const second = await turn(deps, user, conv, { kind: "approval", approvalId: cardB.id, approve: true });
    const upd = second.find((e) => e.type === "part-update" && e.id === cardB.id) as Extract<StreamEvent, { type: "part-update" }>;
    expect(upd.patch, String((upd.patch as { result?: string }).result)).toMatchObject({ status: "approved" });
    const result = JSON.parse(String((upd.patch as { result: string }).result));
    expect(result).toMatchObject({ ok: true, accion: "create" });
    expect(result.detalle.join(" ")).toMatch(/imagen/);
    expect(leftovers(dir)).toBe(0);

    // Una tarjeta ya resuelta no admite cambios.
    expect(await fails(editEvidence(edit, user, cardB.id, { attachmentId: a.id, to: null }))).toEqual({ status: 409, message: MSG.approvalDone });
  }, 180_000);

  it("un PDF o un Word va a la Task igual que una foto: en la tarjeta con su ícono, se agrega antes de permitir y queda adjunto", async () => {
    const { deps, store, files, user, responses, ws, edit } = await setup();
    const pdf = await files.save(user.id, "informe-final.pdf", pdfOf("Informe de cierre"));
    const word = await files.save(user.id, "acta.docx", docx(["Acta de la reunión de cierre."]));
    const other = await files.save(user.id, "carta.rtf", Buffer.from(rtf));
    const dir = path.join(ws.scratchDir, "evidence");
    responses.push(
      calls(["s1", "azure_style", { kind: "task", title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo" }]),
      calls(["a1", "attachment_path", { id: pdf.id }]),
      calls(["p1", "azure_task_preview", task("Documentar el cierre del tablero - Datos", path.join(dir, pdf.id, pdf.name))]),
      (seen) => calls(["w1", "azure_task_apply", { snapshot: hashes(seen)[0] }]),
      say("Revisa la tarjeta."),
    );
    const conv = await store.createConversation(user.id, "Nueva conversación");
    await store.linkFiles(user.id, conv, [pdf.id, word.id, other.id]);
    const events = await turn(deps, user, conv, { kind: "message", text: "crea la Task con el informe", attachments: [] });
    const [card] = events.flatMap((e) => (e.type === "part" && e.part.type === "approval" ? [e.part] : []));
    expect(card.evidence).toEqual([{ id: pdf.id, name: "informe-final.pdf", mediaType: "application/pdf" }]);
    expect(card.summary.join("\n")).toMatch(/1 documento\(s\) \(informe-final\.pdf/);

    const added = (await editEvidence(edit, user, card.id, { attachmentId: word.id, to: card.id }))[0] as ApprovalPart;
    expect(added.evidence?.map((e) => e.mediaType)).toEqual(["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]);
    expect(added.summary.join("\n")).toMatch(/2 documento\(s\)/);
    // Un formato que Azure no recibe como evidencia no se ofrece ni se agrega.
    const fails = (p: Promise<unknown>) => p.then(() => null, (e: Error & { statusCode?: number }) => ({ status: e.statusCode, message: e.message }));
    expect(await fails(editEvidence(edit, user, card.id, { attachmentId: other.id, to: card.id }))).toEqual({ status: 422, message: MSG.evidenceOnlyImages });

    const second = await turn(deps, user, conv, { kind: "approval", approvalId: card.id, approve: true });
    const upd = second.find((e) => e.type === "part-update" && e.id === card.id) as Extract<StreamEvent, { type: "part-update" }>;
    expect(upd.patch, String((upd.patch as { result?: string }).result)).toMatchObject({ status: "approved" });
    const result = JSON.parse(String((upd.patch as { result: string }).result));
    expect(result).toMatchObject({ ok: true, accion: "create" });
    expect(result.detalle.join(" ")).toMatch(/2 documento\(s\) adjunto\(s\) en la Task/);
    expect(leftovers(dir)).toBe(0);
  }, 180_000);

  it("el plan del día muestra cada foto con la actividad a la que va, sin permitir cambiarla ahí", () => {
    const history = {
      messages: [],
      previews: { azure_day_preview: JSON.stringify({ snapshotHash: "a".repeat(64), humanSummary: ["Crear 2 Tasks"] }) },
      dayEvidence: [
        { id: "11111111-1111-4111-8111-111111111111", name: "tablero.png", path: "/x/tablero.png", to: "Actividad «Publicar indicadores»" },
        { id: "22222222-2222-4222-8222-222222222222", name: "reporte.jpg", path: "/x/reporte.jpg", to: "Task #4101 «Revisar reporte»" },
      ],
    };
    const card = approvalCard("azure_day_apply", history);
    expect(card.evidenceLocked).toBe(true);
    expect(card.evidence).toEqual([
      { id: "11111111-1111-4111-8111-111111111111", name: "tablero.png", mediaType: "image/png", to: "Actividad «Publicar indicadores»" },
      { id: "22222222-2222-4222-8222-222222222222", name: "reporte.jpg", mediaType: "image/jpeg", to: "Task #4101 «Revisar reporte»" },
    ]);
    // Sin fotos, la tarjeta del día no trae sección de evidencias.
    expect(approvalCard("azure_day_apply", { ...history, dayEvidence: [] }).evidence).toBeUndefined();
  });

  it("al arrancar se borra cualquier copia descifrada que haya quedado (un corte, un reinicio), sin tocar lo demás", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "linky-web-barrido-"));
    const make = (...parts: string[]) => {
      const dir = path.join(dataDir, ...parts);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "foto.png"), "copia descifrada");
      return dir;
    };
    const single = make("scratch", "11111111-1111-4111-8111-111111111111", "evidence", "22222222-2222-4222-8222-222222222222");
    const multi = make("users", "33333333-3333-4333-8333-333333333333", "scratch", "evidence", "44444444-4444-4444-8444-444444444444");
    const keep = path.join(dataDir, "users", "33333333-3333-4333-8333-333333333333", "scratch", "preview-1.json");
    writeFileSync(keep, "{}");
    expect(await sweepEvidence(dataDir)).toBe(2);
    expect(existsSync(single)).toBe(false);
    expect(existsSync(multi)).toBe(false);
    expect(existsSync(keep)).toBe(true);
    expect(await sweepEvidence(dataDir)).toBe(0);
  });
});
