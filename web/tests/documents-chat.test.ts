/**
 * Documentos en el chat: la herramienta del asistente arma el archivo, queda como adjunto cifrado de la persona en esa
 * conversación (mismo almacén, cuota y borrado) y el chat recibe su tarjeta. Corre en SQLite siempre y en PostgreSQL real
 * con `npm run web:test:pg`. El modelo es simulado: ninguna prueba llama a uno real.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { FilePart, StreamEvent, ToolPart } from "../shared/protocol.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { runTurn, type Deps } from "../server/chat/engine.js";
import { buildPdf } from "../server/documents/pdf.js";
import { resolveDoc } from "../server/documents/resolve.js";
import { docSpec } from "../server/documents/spec.js";
import { createFiles, type FilesOptions } from "../server/files/files.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, type Backend } from "./stores.js";
import { AUTHOR, TODAY, sample } from "./documents-sample.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const streamOf = (parts: unknown[]) => ({
  stream: new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  }),
});
const say = (id: string, t: string) => [
  { type: "text-start", id },
  { type: "text-delta", id, delta: t },
  { type: "text-end", id },
];
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: reason }, usage });
const call = (id: string, input: unknown, name = "documento_crear") => ({ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) });

async function setup(backend: Backend, responses: unknown[][], files: FilesOptions = {}) {
  const t = await openTestStore(backend);
  const config = loadConfig({ LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single" });
  const fl = createFiles(t.dir, t.keys, t.store, files);
  let n = 0;
  const model = new MockLanguageModelV4({ doStream: async () => streamOf(responses[Math.min(n++, responses.length - 1)]) as never });
  const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
  const user = await t.store.createUser(AUTHOR, null, "usuario");
  const other = await t.store.createUser("Otra Persona", null, "usuario");
  const deps: Deps = { config, ai, store: t.store, files: fl, workspaces: createWorkspaces(config, t.keys), memory: createMemory(t.store, null) };
  return { t, deps, store: t.store, files: fl, user, other, model };
}

async function turn(deps: Deps, user: Parameters<typeof runTurn>[1], conv: string, text: string) {
  const events: StreamEvent[] = [];
  await runTurn(deps, user, conv, { kind: "message", text, attachments: [] }, (e) => events.push(e), new AbortController().signal);
  return events;
}
const fileParts = (events: StreamEvent[]) => events.flatMap((e) => (e.type === "part" && e.part.type === "file" ? [e.part as FilePart] : []));
const toolParts = (events: StreamEvent[]) => events.flatMap((e) => (e.type === "part" && e.part.type === "tool" ? [e.part as ToolPart] : []));
const diskFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);

describe.each(BACKENDS)("documentos del asistente en %s", (backend) => {
  it("el modelo pide el documento: se arma, queda como adjunto cifrado de la conversación y el chat recibe su tarjeta", async () => {
    const { t, deps, store, files, user, model } = await setup(backend, [
      [...say("a", "Lo armo. "), call("d1", sample("docx")), finish("tool-calls")],
      [...say("b", "Listo: el informe tiene el resumen y las gráficas."), finish("stop")],
    ]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const events = await turn(deps, user, conv, "hazme un informe de ventas en Word");

    const [card] = fileParts(events);
    expect(fileParts(events)).toHaveLength(1);
    expect(card).toMatchObject({ type: "file", format: "docx", version: 1, file: { name: "Informe de ventas del primer trimestre.docx", kind: "word", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } });
    expect(card.file.size).toBeGreaterThan(10_000);
    // La herramienta terminó bien y le dice al modelo el id y que no repita el contenido.
    const tool = events.find((e) => e.type === "part-update" && (e.patch as { status?: string }).status === "done") as Extract<StreamEvent, { type: "part-update" }>;
    expect(JSON.parse((tool.patch as { output: string }).output)).toMatchObject({ id: card.file.id, formato: "docx", version: 1 });
    expect(toolParts(events)[0].label).toBe("Armando el documento");

    // Quedó en la conversación (transcripción y enlace) y lo lee su dueña.
    const saved = (await store.conversation(user.id, conv))!;
    expect(saved.transcript.flatMap((m) => m.parts ?? []).filter((p) => p.type === "file")).toHaveLength(1);
    expect(await store.conversationFiles(user.id, conv)).toContain(card.file.id);
    const f = (await files.read(user.id, card.file.id))!;
    expect(f.bytes.subarray(0, 2).toString()).toBe("PK");
    expect(strFromU8(unzipSync(f.bytes)["docProps/core.xml"])).toContain(`<dc:creator>${AUTHOR}</dc:creator>`);
    // Vista previa desde el contenido: tablas y gráficas incluidas.
    const view = (await files.preview(user.id, card.file.id))!;
    expect(view.kind).toBe("document");
    if (view.kind === "document") {
      expect(view.doc.autor).toBe(AUTHOR);
      expect(view.doc.secciones[0].bloques.some((b) => b.tipo === "tabla")).toBe(true);
      expect(view.doc.secciones.flatMap((s) => s.bloques).filter((b) => b.tipo === "grafica")).toHaveLength(5);
    }
    // El asistente la puede leer como adjunto (texto) y la ve como adjunto de una Task (attachment_path).
    expect(await files.textFor(user.id, card.file.id)).toContain("Norte lidera con 38 %");

    // Cifrado en reposo: en disco no hay ni el zip ni su texto.
    for (const p of diskFiles(path.join(t.dir, "files"))) {
      const raw = readFileSync(p);
      expect(raw.subarray(0, 2).toString()).not.toBe("PK");
      expect(raw.toString("latin1")).not.toContain("word/document.xml");
      expect(raw.toString("latin1")).not.toContain("Informe de ventas");
    }
    // Cada herramienta es chica: está a la vista desde que la persona pide el documento, sin gastar otra vuelta.
    const tools = (model.doStreamCalls[0] as { tools?: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }> }).tools ?? [];
    expect(tools.map((x) => x.name)).toEqual(expect.arrayContaining(["documento_crear"]));
    expect(Object.keys(tools.find((x) => x.name === "documento_crear")!.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["formato", "titulo", "secciones"]));
  });

  it("corregir crea otra versión y no pierde la anterior; el mismo nombre en otro formato empieza de nuevo; dos pedidos a la vez toman versiones distintas", async () => {
    const { deps, store, files, user } = await setup(backend, [
      [call("d1", sample("docx")), finish("tool-calls")],
      [...say("a", "Hecho."), finish("stop")],
      [call("d2", sample("docx", { subtitulo: "Corregido" })), finish("tool-calls")],
      [...say("b", "Corregido."), finish("stop")],
      [call("d3", sample("pdf")), call("d4", sample("pdf")), finish("tool-calls")],
      [...say("c", "Dos PDF."), finish("stop")],
    ]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const first = fileParts(await turn(deps, user, conv, "informe en Word"))[0];
    const second = fileParts(await turn(deps, user, conv, "corrige el subtítulo"))[0];
    expect(first.file.name).toBe("Informe de ventas del primer trimestre.docx");
    expect(second.file.name).toBe("Informe de ventas del primer trimestre v2.docx");
    expect(second.version).toBe(2);
    expect(second.file.id).not.toBe(first.file.id);
    // La anterior sigue intacta y con su contenido.
    const before = (await files.preview(user.id, first.file.id))!;
    const after = (await files.preview(user.id, second.file.id))!;
    expect(before.kind === "document" && before.doc.subtitulo).toBe("Resultados por región y producto");
    expect(after.kind === "document" && after.doc.subtitulo).toBe("Corregido");
    const pdfs = fileParts(await turn(deps, user, conv, "ahora en PDF, dos copias"));
    expect(pdfs.map((p) => p.file.name).sort()).toEqual(["Informe de ventas del primer trimestre v2.pdf", "Informe de ventas del primer trimestre.pdf"]);
    expect(new Set((await store.conversationFiles(user.id, conv))).size).toBe(4);
  });

  it("un documento incorrecto vuelve al asistente con la frase para corregirlo y no deja nada guardado", async () => {
    const { deps, store, user } = await setup(backend, [
      [call("d1", { formato: "docx", titulo: "X", secciones: [{ titulo: "S", bloques: [{ tipo: "tabla", columnas: [{ titulo: "Monto", formato: "entero" }], filas: [["mucho"]] }] }] }), finish("tool-calls")],
      [...say("a", "Lo corrijo."), finish("stop")],
    ]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const events = await turn(deps, user, conv, "hazlo");
    expect(fileParts(events)).toHaveLength(0);
    const upd = events.find((e) => e.type === "part-update") as Extract<StreamEvent, { type: "part-update" }>;
    expect(upd.patch).toMatchObject({ status: "error" });
    expect((upd.patch as { output: string }).output).toMatch(/^ERROR: Sección 1 «S», bloque 1, fila 1, columna «Monto»: se esperaba un número/);
    expect((await store.fileUsage(user.id)).files).toBe(0);
  });

  it("cuota: al llegar al máximo el documento no se guarda, el aviso es el de siempre y no queda rastro; uno más chico sí cabe", async () => {
    const { t, deps, store, user } = await setup(
      backend,
      [
        [call("d1", sample("csv")), finish("tool-calls")],
        [call("d2", sample("md")), finish("tool-calls")],
        [...say("a", "No cabe."), finish("stop")],
      ],
      { quota: { maxBytes: 100_000, maxFiles: 1 } },
    );
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const events = await turn(deps, user, conv, "dos documentos");
    expect(fileParts(events)).toHaveLength(1);
    const errors = events.filter((e) => e.type === "part-update" && (e.patch as { status?: string }).status === "error") as Array<Extract<StreamEvent, { type: "part-update" }>>;
    expect(errors).toHaveLength(1);
    expect((errors[0].patch as { output: string }).output).toBe(`ERROR: ${MSG.fileQuotaCount(1)}`);
    expect((await store.fileUsage(user.id)).files).toBe(1);
    expect(diskFiles(path.join(t.dir, "files"))).toHaveLength(1);
  });

  it("cuota de espacio: un documento que no cabe por tamaño no se guarda", async () => {
    const { t, deps, store, user } = await setup(backend, [[call("d1", sample("docx")), finish("tool-calls")], [...say("a", "No cabe."), finish("stop")]], { quota: { maxBytes: 5_000, maxFiles: 10 } });
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const events = await turn(deps, user, conv, "informe");
    expect(fileParts(events)).toHaveLength(0);
    const upd = events.find((e) => e.type === "part-update") as Extract<StreamEvent, { type: "part-update" }>;
    expect((upd.patch as { output: string }).output).toMatch(/^ERROR: No hay espacio para este adjunto/);
    expect(diskFiles(path.join(t.dir, "files"))).toHaveLength(0);
  });

  it("aislamiento: otra persona no lee, no previsualiza ni obtiene la ruta del documento; borrar la conversación lo borra con su archivo", async () => {
    const { t, deps, store, files, user, other } = await setup(backend, [[call("d1", sample("xlsx")), finish("tool-calls")], [...say("a", "Listo."), finish("stop")]]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const card = fileParts(await turn(deps, user, conv, "Excel"))[0];
    expect(await files.read(other.id, card.file.id)).toBeNull();
    expect(await files.preview(other.id, card.file.id)).toBeNull();
    const ctx = (u: typeof user): ToolContext => ({ user: u, conversationId: conv, ws: deps.workspaces.forUser(u), files, memory: deps.memory, history: { messages: [], previews: {} } as never });
    expect(await runTool("documento_leer", { id: card.file.id }, ctx(other))).toEqual({ ok: false, text: "Documento no encontrado." });
    expect((await runTool("attachment_path", { id: card.file.id }, ctx(other))).ok).toBe(false);
    // La dueña sí: la ruta sirve para adjuntarlo a una Task.
    const mine = await runTool("attachment_path", { id: card.file.id }, ctx(user));
    expect(mine.ok).toBe(true);
    expect(JSON.parse(mine.text)).toMatchObject({ name: "Informe de ventas del primer trimestre.xlsx", mediaType: card.file.mediaType });
    // Otra persona no puede crear en la conversación ajena ni verla.
    expect(await store.conversationFiles(other.id, conv)).toEqual([]);

    const used = await store.conversationFiles(user.id, conv);
    expect(used).toContain(card.file.id);
    expect(await store.deleteConversation(user.id, conv)).toBe(true);
    await files.releaseConversationFiles(user.id, used);
    expect(await store.file(user.id, card.file.id)).toBeNull();
    expect(diskFiles(path.join(t.dir, "files"))).toHaveLength(0);
  });

  it("documento_leer devuelve el esquema y, si se pide, el contenido de un documento de Linky; de uno editado por fuera, lo que dice ahora", async () => {
    const { deps, store, files, user } = await setup(backend, [[call("d1", sample("pptx")), finish("tool-calls")], [...say("a", "Listo."), finish("stop")], [call("d2", sample("docx")), finish("tool-calls")], [...say("b", "Listo."), finish("stop")]]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const card = fileParts(await turn(deps, user, conv, "presentación"))[0];
    const ctx: ToolContext = { user, conversationId: conv, ws: deps.workspaces.forUser(user), files, memory: deps.memory, history: { messages: [], previews: {} } as never };
    const r = await runTool("documento_leer", { id: card.file.id }, ctx);
    expect(r.ok).toBe(true);
    // La portada que abre la presentación cuenta como la primera lámina, igual que la ve la persona.
    expect(JSON.parse(r.text)).toMatchObject({ id: card.file.id, tamano: { unidad: "diapositiva", n: 4 }, esquema: expect.arrayContaining(["d1 portada «Informe de ventas del primer trimestre»", "d2.grafica gráfica columnas «Ventas por región» (Marzo)"]) });
    const full = JSON.parse((await runTool("documento_leer", { id: card.file.id, en: ["d4.tabla", "d9"] }, ctx)).text);
    expect(full.contenido["d4.tabla"].filas).toEqual([["Norte", 14.8], ["Sur", 12.1]]);
    expect(full.contenido.d9).toBe("no existe");
    // Un PDF dañado que la persona subió.
    const upload = await files.save(user.id, "nota.pdf", Buffer.from("%PDF-1.4\n%%EOF"));
    expect((await runTool("documento_leer", { id: upload.id }, ctx)).ok).toBe(false);
    // Si la persona lo edita en Word y lo vuelve a subir, ya no es el documento de Linky: se ve como cualquier Word.
    const word = fileParts(await turn(deps, user, conv, "ahora en Word"))[0];
    const original = (await files.read(user.id, word.file.id))!.bytes;
    const parts = unzipSync(original);
    parts["word/document.xml"] = new TextEncoder().encode(strFromU8(parts["word/document.xml"]).replace("Resumen", "Resumen editado por la persona"));
    const edited = await files.save(user.id, "editado.docx", Buffer.from(zipSync(parts)));
    const view = (await files.preview(user.id, edited.id))!;
    expect(view.kind).toBe("html");
    expect(view.kind === "html" && view.html).toContain("Resumen editado por la persona");
    const now = await runTool("documento_leer", { id: edited.id }, ctx);
    expect(now.ok).toBe(true);
    expect(JSON.parse(now.text).esquema).toContain("Resumen editado por la persona");
  });

  it("el nombre pedido: sin repetir la extensión y con signos que una expresión regular entiende; cada uno lleva su cuenta de versiones", async () => {
    const { deps, store, user } = await setup(backend, [
      [call("a", sample("docx", { nombre: "Informe (final) [v1].docx" })), call("b", sample("docx", { nombre: "Informe (final) [v1]" })), finish("tool-calls")],
      [...say("z", "Dos."), finish("stop")],
    ]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const names = fileParts(await turn(deps, user, conv, "dos")).map((c) => c.file.name).sort();
    expect(names).toEqual(["Informe (final) [v1] v2.docx", "Informe (final) [v1].docx"]);
  });

  it("el tiempo de armado se corta: un PDF con el plazo vencido se rechaza", async () => {
    const ir = resolveDoc(docSpec.parse(sample("pdf")), { author: AUTHOR, today: TODAY });
    await expect(buildPdf(ir, new Date(), Date.now() - 1)).rejects.toThrow("tiempo");
  });

  it("varios armados a la vez terminan todos y sin mezclarse (hacen fila)", async () => {
    const { deps, store, user } = await setup(backend, [
      [call("a", sample("docx", { nombre: "A" })), call("b", sample("pdf", { nombre: "B" })), call("c", sample("xlsx", { nombre: "C" })), call("d", sample("pptx", { nombre: "D" })), call("e", sample("md", { nombre: "E" })), call("f", sample("csv", { nombre: "F" })), finish("tool-calls")],
      [...say("z", "Seis documentos."), finish("stop")],
    ]);
    const conv = await store.createConversation(user.id, "Nueva conversación");
    const cards = fileParts(await turn(deps, user, conv, "todo"));
    expect(cards.map((c) => c.file.name).sort()).toEqual(["A.docx", "B.pdf", "C.xlsx", "D.pptx", "E.md", "F.csv"]);
    expect(new Set(cards.map((c) => c.file.kind))).toEqual(new Set(["word", "pdf", "sheet", "slides", "text"]));
  });
});

