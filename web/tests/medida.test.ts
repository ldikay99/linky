/**
 * Medida de la velocidad y del tamaño de lo que se le manda al modelo, con datos ficticios (Azure y Ripor simulados en este
 * equipo y un modelo simulado). No forma parte de la suite: corre con LINKY_MEDIDA=<carpeta>, donde deja las cifras
 * (medida.json) y cada petición al modelo (turnos.json), para contar sus tokens aparte.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { guardarPerfil } from "../../tests/regresion/perfil.js";
import type { Ai } from "../server/ai/providers.js";
import { cli } from "../server/linky/workspace.js";
import { runCleanup, toolResults, world } from "./e2e/day.js";
import { ME } from "./e2e/fakes.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

const OUT = process.env.LINKY_MEDIDA?.trim();
const DAY = "2026-11-25";
const SPRINT = { name: "Sprint 11", start: "2026-11-16", finish: "2026-11-27" };
const REPEAT = Number(process.env.LINKY_MEDIDA_VECES) || 9;

/** Una conversación de trabajo: lo que escribe la persona y la herramienta que un modelo usaría para responder. */
const TURNS: Array<{ text: string; use: Array<[string, Record<string, unknown>]> }> = [
  { text: "hola, ¿en qué me puedes ayudar?", use: [] },
  { text: `¿cómo me fue el ${DAY}? quiero ver qué hice y qué quedó`, use: [["linky_day", { date: DAY }]] },
  { text: "muéstrame el detalle de la task 501", use: [["azure_item", { id: "501" }]] },
  { text: "registra las horas de ese día en mis tareas", use: [["azure_hours", { date: DAY }]] },
  { text: "¿qué días del mes me faltan por reportar en ripor?", use: [["ripor_month", { month: "2026-11" }]] },
  { text: "did I break any rule of the area in this sprint?", use: [["report_rules", {}]] },
  { text: "quiero que todos los viernes a las 4 me recuerdes cerrar la semana", use: [["automatizaciones", {}]] },
  { text: "prefiero que las respuestas sean en tabla, recuérdalo", use: [["memoria_guardar", { texto: "Prefiere las respuestas en tabla" }]] },
  { text: "gracias, eso es todo", use: [] },
];

const TOOLS: Array<[string, string[]]> = [
  ["azure_item", ["azure", "item", "--id=501"]],
  ["azure_find", ["azure", "find", "--text=tablero"]],
  ["azure_board", ["azure", "board"]],
  ["azure_hours", ["azure", "hours", `--date=${DAY}`]],
  ["report_rules", ["report", "rules"]],
  ["ripor_list", ["ripor", "list", `--date=${DAY}`]],
  ["ripor_month", ["ripor", "month", "--month=2026-11"]],
  ["dev_repos", ["dev", "repos"]],
  ["linky_day", ["day", `--date=${DAY}`]],
];

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (r: string) => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });
type Sent = { turn: number; at: number; tools: unknown[]; prompt: unknown[] };

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

describe.skipIf(!OUT)("medida", () => {
  it("tiempo por herramienta y petición al modelo en cada turno", async () => {
    const sent: Sent[] = [];
    let turn = 0;
    let n = 0;
    const model = new MockLanguageModelV4({
      doStream: async (o: { prompt: unknown; tools?: unknown }) => {
        const tools = (o.tools ?? []) as Array<{ name: string }>;
        const prompt = o.prompt as Array<{ role: string; content: unknown }>;
        sent.push({ turn, at: performance.now(), tools, prompt });
        const last = prompt.findLastIndex((m) => m.role === "user");
        const done = toolResults(prompt.slice(last) as never).map((r) => r.name);
        const want = TURNS[turn].use.find(([name]) => !done.includes(name));
        const call = (name: string, input: unknown) => [{ type: "tool-call", toolCallId: `m${++n}`, toolName: name, input: JSON.stringify(input) }, finish("tool-calls")];
        // Como haría un modelo: si la herramienta que necesita no está a la vista, la pide primero.
        const parts = !want
          ? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Listo, aquí tienes lo que encontré." }, { type: "text-end", id: "t" }, finish("stop")]
          : tools.some((t) => t.name === want[0])
            ? call(want[0], want[1])
            : call("herramientas_buscar", { necesidad: TURNS[turn].text, nombres: [want[0]] });
        return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) } as never;
      },
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
    const w = await world(DAY, "2026-11-24", { sprints: [SPRINT], ai });
    const ws = w.a.workspaces.forUser((await w.a.store.userByEmail(ME.mail))!);
    await guardarPerfil(ws.linkyDir);

    const median = (xs: number[]) => Math.round([...xs].sort((a, b) => a - b)[xs.length >> 1]);
    const herramientas: Record<string, { mediana: number; primera: number; peor: number }> = {};
    await cli(ws, ["chat", "status"]);
    for (const [name, args] of TOOLS) {
      const ms: number[] = [];
      for (let i = 0; i < REPEAT; i++) {
        const t0 = performance.now();
        const r = await cli(ws, args);
        ms.push(performance.now() - t0);
        expect(r.json, `${name}: ${r.text.slice(0, 300)}`).toBeTruthy();
      }
      herramientas[name] = { mediana: median(ms), primera: Math.round(ms[0]), peor: Math.round(Math.max(...ms)) };
    }

    const turnos: Array<Record<string, unknown>> = [];
    let conversationId: string | undefined;
    for (const [i, t] of TURNS.entries()) {
      turn = i;
      const t0 = performance.now();
      const r = await w.person.req("POST", "/api/chat", { kind: "message", text: t.text, attachmentIds: [], ...(conversationId ? { conversationId } : {}) });
      expect(r.status, r.raw.slice(0, 300)).toBe(200);
      conversationId ??= (r.events.find((e) => e.type === "conversation") as { id: string }).id;
      const mine = sent.filter((s) => s.turn === i);
      expect(mine.length, r.raw.slice(0, 600)).toBeGreaterThan(0);
      expect(r.events.filter((e) => e.type === "part-update" && e.patch.status === "error"), r.raw.slice(0, 2000)).toEqual([]);
      const size = (s: Sent) => ({ herramientas: s.tools.length, caracteres: JSON.stringify(s.tools).length + JSON.stringify(s.prompt).length });
      turnos.push({ texto: t.text, peticiones: mine.length, primera: size(mine[0]), caracteres: mine.reduce((x, s) => x + size(s).caracteres, 0), msHastaElModelo: Math.round(mine[0].at - t0), msTurno: Math.round(performance.now() - t0), usadas: r.events.filter((e) => e.type === "part" && e.part.type === "tool").map((e) => (e as { part: { name: string } }).part.name) });
    }
    await mkdir(OUT!, { recursive: true });
    await writeFile(path.join(OUT!, "medida.json"), JSON.stringify({ herramientas, turnos }, null, 2));
    await writeFile(path.join(OUT!, "turnos.json"), JSON.stringify(sent.map(({ at: _at, ...s }) => s)));
    process.stdout.write(`\n${JSON.stringify({ herramientas, turnos }, null, 1)}\n`);
  }, 600_000);
});
