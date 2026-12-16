/**
 * Mucha gente a la vez en el mismo servidor: cada persona pregunta en su chat y el asistente consulta Azure (simulado
 * dentro del CLI, en un proceso por consulta). Mide que nadie se quede esperando a los demás y que todos reciben lo suyo.
 * LINKY_LOAD_PEOPLE cambia cuántas personas (por defecto, pocas para que la suite siga rápida).
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { createSlots, defaultHosts, defaultSlots } from "../server/linky/slots.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Browser } from "./harness.js";

const PEOPLE = Number(process.env.LINKY_LOAD_PEOPLE) || 6;
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (r: string) => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });

let mode: string | undefined;
beforeAll(() => {
  mode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
});
afterAll(() => {
  if (mode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = mode;
});

describe("mucha gente a la vez", () => {
  it(`${PEOPLE} personas preguntan al mismo tiempo y todas reciben respuesta con sus datos`, async () => {
    // El modelo pide dos consultas y contesta con el nombre de quien pregunta (sale de las instrucciones).
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const seen = JSON.stringify(prompt);
        const name = /Persona: (Persona \d+)\./.exec(seen)?.[1] ?? "?";
        const parts = seen.includes("tool-result")
          ? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: `Listo, ${name}.` }, { type: "text-end", id: "t" }, finish("stop")]
          : [
              { type: "tool-call", toolCallId: "a", toolName: "report_rules", input: "{}" },
              { type: "tool-call", toolCallId: "b", toolName: "dev_repos", input: "{}" },
              finish("tool-calls"),
            ];
        return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) } as never;
      },
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { ai });
    try {
      const admin = await bootstrapAdmin(a);
      const people: Browser[] = [];
      for (let i = 0; i < PEOPLE; i++) people.push((await addMember(a, admin, `p${i}@empresa.co`, `Persona ${i}`, `203.0.113.${100 + i}`)).browser);
      // La segunda vez, quienes caben en memoria ya tienen su proceso caliente.
      for (const wave of ["primera", "segunda"]) {
        const t0 = Date.now();
        const took = await Promise.all(
          people.map(async (b, i) => {
            const r = await b.req("POST", "/api/chat", { kind: "message", text: "¿cómo voy?", attachmentIds: [] });
            const text = r.events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
            expect(text).toBe(`Listo, Persona ${i}.`);
            expect(r.events.filter((e) => e.type === "part-update").map((e) => (e as { patch: { status?: string } }).patch.status)).toEqual(["done", "done"]);
            return Date.now() - t0;
          }),
        );
        took.sort((x, y) => x - y);
        process.stdout.write(`\n  ${PEOPLE} personas a la vez (${PEOPLE * 2} consultas), ${wave} vez: la mitad en ${(took[PEOPLE >> 1] / 1000).toFixed(2)} s, la última en ${(took.at(-1)! / 1000).toFixed(2)} s\n`);
      }
    } finally {
      await a.app.close();
    }
  }, 300_000);
});

describe("aislamiento con roles distintos", () => {
  it("al mismo tiempo, cada persona escribe con su rol y ve solo lo suyo, aunque otra tenga más permisos", async () => {
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const seen = JSON.stringify(prompt);
        const name = /Persona: ([^.]+)\./.exec(seen)?.[1] ?? "?";
        const parts = seen.includes("tool-result")
          ? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Listo." }, { type: "text-end", id: "t" }, finish("stop")]
          : [{ type: "tool-call", toolCallId: "a", toolName: "azure_manage_preview", input: JSON.stringify({ actions: [{ accion: "crear_hu", sprint: "Sprint 12", titulo: `HU de ${name}`, descripcion: `Trabajo de ${name}` }] }) }, finish("tool-calls")];
        return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) } as never;
      },
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", {}, FAST, true, { ai });
    try {
      const admin = await bootstrapAdmin(a);
      const people = [];
      for (let i = 0; i < 12; i++) people.push({ name: `Gente ${i}`, role: i % 2 ? ("lider" as const) : ("usuario" as const), b: (await addMember(a, admin, `g${i}@empresa.co`, `Gente ${i}`, `203.0.113.${20 + i}`, { role: i % 2 ? "lider" : "usuario" })).browser });
      for (let round = 0; round < 2; round++) {
        await Promise.all(
          people.map(async ({ name, role, b }) => {
            const r = await b.req("POST", "/api/chat", { kind: "message", text: "crea la HU", attachmentIds: [] });
            const out = r.events.flatMap((e) => (e.type === "part-update" && typeof (e.patch as { output?: string }).output === "string" ? [(e.patch as { output: string }).output] : [])).join("\n");
            if (role === "usuario") expect(out).toMatch(/líder/);
            else expect(out).toContain(`HU de ${name}`);
            for (const other of people) if (other.name !== name) expect(out).not.toMatch(new RegExp(`HU de ${other.name}\\b`));
          }),
        );
      }
    } finally {
      await a.app.close();
    }
  }, 300_000);
});

describe("cupo de procesos", () => {
  const gate = () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  };

  it("los procesos a la vez caben en la memoria del contenedor", () => {
    const GB = 1024 ** 3;
    expect(defaultSlots(4, undefined, 16 * GB)).toBe(8);
    expect(defaultSlots(4, 2 ** 63, 16 * GB)).toBe(8); // sin límite
    expect(defaultSlots(16, 2 * GB, 32 * GB)).toBe(10); // por núcleos serían 32
    expect(defaultSlots(2, 4 * GB, 8 * GB)).toBe(6);
    expect(defaultSlots(8, GB / 2, 8 * GB)).toBe(2);
    expect(defaultHosts(10, 2 * GB, 32 * GB)).toBe(10); // los que esperan también caben en el contenedor
    expect(defaultHosts(4, 8 * GB, 32 * GB)).toBe(54);
    expect(defaultHosts(8, undefined, 16 * GB)).toBe(29);
  });

  it("nunca pasa del máximo y, al liberarse un puesto, entra primero quien menos tiene corriendo", async () => {
    const slots = createSlots(2);
    const order: string[] = [];
    const g = gate();
    const job = (user: string, name: string, until: Promise<void> = Promise.resolve()) =>
      slots.run(user, async () => {
        order.push(name);
        expect(slots.active()).toBeLessThanOrEqual(2);
        await until;
      });
    const first = gate();
    const all = [job("ana", "ana-1", g.wait), job("ana", "ana-2", first.wait), job("ana", "ana-3"), job("luis", "luis-1")];
    await Promise.resolve();
    expect(slots.waiting()).toBe(2);
    first.open();
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(["ana-1", "ana-2", "luis-1", "ana-3"]); // Ana pidió antes, pero ya tenía uno corriendo
    g.open();
    await Promise.all(all);
    expect([slots.active(), slots.waiting()]).toEqual([0, 0]);
  });

  it("un error libera el puesto y se puede esperar a que una persona quede sin procesos", async () => {
    const slots = createSlots(1);
    await expect(slots.run("ana", async () => Promise.reject(new Error("falló")))).rejects.toThrow("falló");
    const g = gate();
    const p = slots.run("ana", () => g.wait);
    let idle = false;
    const w = slots.idle("ana", 5_000).then(() => (idle = true));
    await slots.idle("luis", 5_000);
    expect(idle).toBe(false);
    g.open();
    await Promise.all([p, w]);
    expect(idle).toBe(true);
  });
});
