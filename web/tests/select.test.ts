/**
 * Qué herramientas y reglas viajan en cada mensaje: se buscan por vectores, con salida siempre que la búsqueda no acierte. Las
 * frases son una muestra para medir la búsqueda; no están en el producto.
 */
import { MockEmbeddingModelV4, MockLanguageModelV4 } from "ai/test";
import { generateText } from "ai";
import { describe, expect, it } from "vitest";
import { SECTIONS } from "../server/ai/knowledge.js";
import { BASE_TOOLS, FIND_TOOL, queryOf, select, showOnly, type RulesPart } from "../server/ai/select.js";
import { createIndex } from "../server/ai/vectors.js";
import { trimOldResults } from "../server/chat/engine.js";
import { APPROVALS, buildToolSet, compact, pairsOf, toolDocs } from "../server/linky/tools.js";
import type { StoredHistory } from "../server/store/db.js";
import type { Role } from "../shared/roles.js";

const docsFor = (role: Role) => toolDocs(buildToolSet({ user: { role }, teamHours: async () => 0, requests: {}, work: { automations: { google: () => ({}) } }, sheets: {} } as never));
const DOCS = docsFor("lider");
const said = (...texts: string[]): StoredHistory => ({ messages: texts.map((t, i) => ({ role: i % 2 ? "assistant" : "user", content: [{ type: "text", text: t }] })), previews: {} });
const pick = (h: StoredHistory, extra?: string[]) => select(h, DOCS, { pairs: pairsOf, extra });
const rulesIn = (h: StoredHistory) => (h.messages as Array<{ role: string; content: Array<RulesPart | { type: "text" }> }>).map((m) => m.content.flatMap((p) => (p.type === "rules" ? p.ids : [])));

const SAMPLE: Array<[string, string]> = [
  ["muéstrame el detalle de la task 501", "azure_item"],
  ["registra las horas de ese día en mis tareas", "azure_hours_apply"],
  ["¿qué días del mes me faltan por reportar en ripor?", "ripor_month"],
  ["revisa si incumplo alguna regla del área en el sprint", "report_rules"],
  ["todos los viernes a las 4 recuérdame cerrar la semana", "automatizacion_guardar"],
  ["clona la historia 4100 con sus tareas al próximo sprint", "azure_manage_preview"],
  ["mándale un mensaje a Laura diciendo que ya terminé", "mensaje_enviar"],
  ["borra la task 33", "azure_delete_confirm"],
  ["pásala a en curso", "azure_task_preview"],
  ["qué reuniones tuve ayer", "calendar_day"],
  ["la daily es una reunión de trabajo, márcala", "calendar_confirm"],
  ["qué commits hice hoy", "dev_day"],
  ["mi token se vence pronto?", "linky_alerts"],
  ["entrega la tarea con esta foto de evidencia", "azure_task_apply"],
  ["escribe el mensaje de cierre de jornada para el chat", "chat_draft"],
  ["elimina el reporte de ripor del lunes", "ripor_delete_preview"],
  ["qué correos envié ayer", "mail_day"],
  ["cuántas horas llevo en el sprint", "report_hours"],
  ["muéstrame el tablero del sprint", "azure_board"],
  ["vincula mi repositorio de azure", "dev_azure"],
  ["qué pull requests me toca revisar", "azure_code"],
  ["faltan las fechas de entrega planeada de mis tareas, ponlas", "azure_task_target_apply"],
  ["cuál es el código de proyecto CECO de este cliente", "azure_ceco"],
  ["did I break any rule of the area in this sprint?", "report_rules"],
  ["qué dice mi fila en la hoja de cálculo del cronograma", "hoja_leer"],
  ["pon un 3 en la celda del martes de la hoja de cálculo", "hoja_preparar"],
];

describe("herramientas según lo que se pide", () => {
  it("sin proveedor de vectores, al menos nueve de cada diez pedidos traen la suya, con una fracción de las herramientas", () => {
    const found = SAMPLE.map(([q, want]) => ({ q, n: pick(said(q)).tools().length, ok: pick(said(q)).tools().includes(want) }));
    expect(found.filter((f) => f.ok).length / found.length, found.filter((f) => !f.ok).map((f) => f.q).join("; ")).toBeGreaterThanOrEqual(0.9);
    expect(found.reduce((s, f) => s + f.n, 0) / found.length).toBeLessThan(DOCS.length / 3);
  });

  it("una escritura nunca viaja sin su vista previa, ni la vista previa sin la escritura", () => {
    for (const [q] of SAMPLE) {
      const tools = pick(said(q)).tools();
      for (const name of tools) {
        if (APPROVALS[name]?.previews.length) expect(APPROVALS[name].previews.some((p) => tools.includes(p)), `${q}: ${name}`).toBe(true);
        for (const [apply, a] of Object.entries(APPROVALS)) if (a.previews.includes(name)) expect(tools, `${q}: ${name}`).toContain(apply);
      }
    }
  });

  it("un saludo no suma nada; lo de base y las demás por su nombre siempre están", () => {
    const s = pick(said("gracias, eso es todo"));
    expect(s.tools()).toEqual(BASE_TOOLS);
    expect(s.names).toEqual(DOCS.map((d) => d.name));
  });

  it("lo que no salió se trae por nombre o por lo que se necesita, con sus reglas, y queda a la vista", () => {
    const h = said("gracias");
    const s = pick(h);
    expect(s.find("", ["documento_crear"])).toMatchObject({ tools: ["documento_crear"], rules: expect.stringContaining("nunca inventes cifras") });
    expect(s.tools()).toContain("documento_crear");
    expect(s.find("marcar un evento del calendario como reunión de trabajo", []).tools).toContain("calendar_confirm");
    expect(s.find("xyzzy", ["qwxz_vkj"]).tools).toEqual([]);
    h.messages.push({ role: "assistant", content: [{ type: "text", text: "Listo." }] }, { role: "user", content: [{ type: "text", text: "otra cosa" }] });
    expect(pick(h).tools()).toEqual(expect.arrayContaining(["documento_crear", "calendar_confirm"]));
  });

  it("cada rol solo encuentra lo suyo", () => {
    const usuario = docsFor("usuario");
    const s = select(said("horas de mi equipo"), usuario, { pairs: pairsOf });
    expect(s.names).not.toContain("equipo_horas");
    expect(s.find("horas del equipo", ["equipo_horas"]).tools).not.toContain("equipo_horas");
    s.open(["equipo_horas"]);
    expect(s.tools()).not.toContain("equipo_horas");
  });

  it("todo se agrega al final: de un mensaje a otro el comienzo no cambia y una regla no se repite", () => {
    const h = said("clona la historia 4100 al próximo sprint");
    const first = pick(h).tools();
    const sent = JSON.stringify(h.messages);
    h.messages.push({ role: "assistant", content: [{ type: "text", text: "Lista la propuesta." }] }, { role: "user", content: [{ type: "text", text: "qué correos envié ayer" }] });
    const second = pick(h).tools();
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second).toContain("mail_day");
    expect(JSON.stringify(h.messages).startsWith(sent.slice(0, -1))).toBe(true);
    const all = rulesIn(h).flat();
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all).size).toBe(all.length);
    pick(h); // el mismo mensaje en la vuelta siguiente (tras un permiso): nada nuevo
    expect(rulesIn(h).flat()).toEqual(all);
  });

  it("un mensaje corto se entiende con lo último que dijo el asistente", () => {
    expect(queryOf(said("hola", "¿Quieres que lo registre en Ripor?", "sí"))).toContain("Ripor");
    expect(queryOf(said("hola", "¿Quieres que lo registre en Ripor?", "mejor muéstrame el tablero completo del sprint actual"))).not.toContain("Ripor");
  });

  it("con vectores del proveedor también encuentra en otras palabras; si fallan, sigue con los propios", async () => {
    // Doble: «papelera» y lo que la persona dice con otras palabras apuntan al mismo lado.
    const point = (t: string) => (/papelera|get rid/i.test(t) ? [1, 0.02] : [0.02, 1]);
    const model = new MockEmbeddingModelV4({ modelId: "doble", maxEmbeddingsPerCall: 500, doEmbed: async ({ values }) => ({ embeddings: values.map(point), usage: { tokens: 1 }, warnings: [] }) });
    const ask = () => select(said("please get rid of number 33"), DOCS, { pairs: pairsOf, embedder: model, vector: point("get rid") }).tools();
    ask(); // la primera vez calcula los textos por detrás
    await new Promise((r) => setTimeout(r, 50));
    expect(ask()).toContain("azure_delete");
    const broken = new MockEmbeddingModelV4({ modelId: "roto", doEmbed: async () => Promise.reject(new Error("caído")) });
    expect(select(said("muéstrame el tablero del sprint"), DOCS, { pairs: pairsOf, embedder: broken, vector: null }).tools()).toContain("azure_board");
  });

  it("las notas de la interfaz nombran herramientas que existen", () => {
    const names = new Set(DOCS.map((d) => d.name));
    for (const s of SECTIONS) for (const t of s.tools ?? []) expect(names, s.id).toContain(t);
    for (const t of BASE_TOOLS) expect(names).toContain(t);
    expect(new Set(SECTIONS.map((s) => s.id)).size).toBe(SECTIONS.length);
  });

  it("el modelo solo recibe las que están a la vista, en su orden", async () => {
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
    const model = new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: "text", text: "ok" }], finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [] }) as never });
    const tools = buildToolSet({ user: { role: "lider" } } as never);
    await generateText({ model: showOnly(model, () => ["ripor_month", FIND_TOOL]), prompt: "x", tools });
    expect(model.doGenerateCalls[0].tools!.map((t) => t.name)).toEqual(["ripor_month", FIND_TOOL]);
  });
});

describe("búsqueda por vectores propios", () => {
  it("encuentra variantes de una palabra y no se confía de una coincidencia suelta", () => {
    const ix = createIndex(["registrar horas en las tareas", "leer los correos enviados", "reuniones del calendario"]);
    expect(ix.search("registro de la hora", 3)[0].i).toBe(0);
    expect(ix.search("correo que envié", 3)[0].i).toBe(1);
    expect(ix.search("receta de cocina con papas criollas", 3)).toEqual([]);
    expect(ix.search("", 3)).toEqual([]);
  });
});

describe("lo que se le manda de más", () => {
  it("el JSON de las herramientas viaja sin sangrías y lo que no es JSON, igual", () => {
    expect(compact('{\n  "a": [\n    1\n  ]\n}')).toBe('{"a":[1]}');
    expect(compact("Guardado: {x}")).toBe("Guardado: {x}");
    expect(compact("{roto")).toBe("{roto");
  });

  it("los resultados viejos se recortan por tramos y el historial guardado queda completo", () => {
    const turn = (i: number) => [
      { role: "user", content: [{ type: "text", text: `pedido ${i}` }] },
      { role: "assistant", content: [{ type: "tool-call", toolCallId: `t${i}`, toolName: "linky_day", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: `t${i}`, toolName: "linky_day", output: { type: "text", value: "x".repeat(3_200) } }] },
    ];
    const h: StoredHistory = { messages: [0, 1, 2].flatMap(turn), previews: {} };
    trimOldResults(h, 36_000);
    expect(h.trimmedUpTo).toBeUndefined(); // aún cabe
    h.messages.push(...[3, 4, 5].flatMap(turn));
    trimOldResults(h, 36_000);
    expect(h.trimmedUpTo).toBe(9); // los tres últimos turnos van completos
    h.messages.push(...turn(6));
    trimOldResults(h, 36_000);
    expect(h.trimmedUpTo).toBe(9); // el corte no se mueve en cada mensaje
    expect(JSON.stringify(h.messages)).toContain("x".repeat(3_200));
  });
});
