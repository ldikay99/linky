/**
 * En la web la persona nunca ve comandos del CLI, y preguntar por Ripor no esconde lo que falta en Azure. El modelo es
 * simulado: lo que se mide es lo que las herramientas le entregan (y con qué instrucciones) para que no tenga un comando que
 * repetir, y que lo de Ripor y lo de Azure le lleguen juntos y sin contradicción.
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it } from "vitest";
import { holidayName } from "../../agent/lib/ripor/holidays.js";
import { monthDays } from "../../agent/lib/ripor/month.js";
import { expectedHoursForDate, isWorkday } from "../../agent/lib/ripor/schedule.js";
import type { Ai } from "../server/ai/providers.js";
import { rulesText } from "../server/ai/select.js";
import { paraElModelo, sinComandos } from "../server/linky/sinComandos.js";
import { runCleanup, send, toolResults, world } from "./e2e/day.js";
import { ME, riporRawReport } from "./e2e/fakes.js";
import { revisor } from "./revisor.js";
import { closeTestStores } from "./stores.js";

const COMANDO = /npm run|linky --|--date|--auto|--snapshot|--approve/;
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

describe("comandos del CLI convertidos para el modelo", () => {
  it("un comando con sus datos pasa a la herramienta equivalente", () => {
    expect(sinComandos("npm run linky -- ripor preview --auto --date 2026-12-18")).toBe("la herramienta ripor_preview (auto, date=2026-12-18)");
    expect(sinComandos("Para Ripor: npm run linky -- ripor preview --auto --date <día>")).toBe("Para Ripor: la herramienta ripor_preview (auto, date)");
    expect(sinComandos("Ejecuta: npm run linky -- google login")).toBe("Ejecuta: un paso del panel Conectores");
    expect(sinComandos("`ripor month [--suggest]`: días pendientes")).toBe("la herramienta ripor_month [--suggest]: días pendientes");
    expect(sinComandos("Ripor: npm run linky -- ripor login → ripor catalog --from-date <día> → ripor setup")).toBe("Ripor: un paso del panel Conectores");
    expect(sinComandos("Sin cambios en `status` ni en la palabra preview.")).toBe("Sin cambios en `status` ni en la palabra preview.");
  });

  it("en el JSON desaparece la instrucción de aprobación del CLI y los siguientes pasos quedan como herramientas", () => {
    const out = JSON.parse(
      paraElModelo(
        JSON.stringify({
          resumen: { diasPendientes: ["2026-12-18"] },
          siguiente: "Mostrar a la persona y, solo con su sí: npm run linky -- azure task apply --approve --snapshot abc123",
          siguientes: ["npm run linky -- ripor preview --auto --date 2026-12-18"],
          accion: "npm run linky -- cleanup",
        }),
      ),
    );
    expect(out.siguiente).toBeUndefined();
    expect(out.siguientes).toEqual(["la herramienta ripor_preview (auto, date=2026-12-18)"]);
    expect(out.accion).toBe("la herramienta linky_cleanup");
    expect(JSON.stringify(out)).not.toMatch(COMANDO);
  });

  it("las reglas de las skills llegan sin comandos", () => {
    const text = rulesText(["linky-ripor/1", "linky-ripor/2", "linky-ripor/3", "linky-ripor/4", "uso-8"]);
    expect(text.length).toBeGreaterThan(200);
    expect(text).not.toMatch(/npm run/);
  });
});

describe("preguntar por Ripor del mes (chat con modelo simulado, Azure y Ripor simulados)", () => {
  it("el modelo recibe lo de Ripor y, aparte, lo de Azure, sin ningún comando", async () => {
    const prompts: string[] = [];
    let first = "";
    let pending = 0;
    const model = new MockLanguageModelV4({
      doGenerate: revisor() as never,
      doStream: async (opts: { prompt: unknown }) =>
        ({
          stream: new ReadableStream({
            start(c) {
              const prompt = opts.prompt as Array<{ role: string; content: unknown }>;
              prompts.push(JSON.stringify(prompt));
              first ||= String(prompt.find((m) => m.role === "system")?.content ?? "");
              const text = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }];
              const asked = toolResults(prompt).some((r) => r.name === "ripor_month");
              const parts = asked
                ? [...text("Ripor está completo; en Azure faltan dos días."), { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage }]
                : [{ type: "tool-call", toolCallId: "m1", toolName: "ripor_month", input: JSON.stringify({ month: "2026-11" }) }, { type: "finish", finishReason: { unified: "tool-calls", raw: "tool-calls" }, usage }];
              pending++;
              for (const p of parts) c.enqueue(p);
              c.close();
            },
          }),
        }) as never,
    });
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
    const w = await world("2026-11-25", "2026-11-24", { ai });

    // Ripor completo todo noviembre salvo un día; Azure sin horas dos días.
    const laborables = monthDays("2026-11").filter((d) => isWorkday(d) && !holidayName(d));
    const item = w.azure.items.get(501)!;
    let acumulado = 0;
    let id = 1000;
    for (const d of laborables) {
      const horas = expectedHoursForDate(d);
      if (d !== "2026-11-12") w.ripor.reports.push(riporRawReport(id++, d, horas, "Trabajo de la jornada en el tablero de solicitudes", "https://dev.azure.com/OrgPrueba/Proyecto%20Datos/_workitems/edit/500", "🏠 Trabajo Remoto"));
      if (["2026-11-04", "2026-11-10"].includes(d)) continue;
      item.updates.push({ id: item.updates.length + 1, rev: item.rev + item.updates.length + 1, revisedBy: ME, fields: { "System.ChangedDate": { newValue: `${d}T15:00:00Z` }, "Microsoft.VSTS.Scheduling.CompletedWork": { oldValue: acumulado, newValue: acumulado + horas } } });
      acumulado += horas;
    }

    await send(w, { kind: "message", text: "Qué días me faltan en Ripor este mes", attachmentIds: [] });
    expect(pending).toBeGreaterThanOrEqual(2);
    const seen = toolResults(JSON.parse(prompts.at(-1)!)).find((r) => r.name === "ripor_month")!;
    expect(seen.text).not.toMatch(COMANDO);
    const month = JSON.parse(seen.text) as { resumen: { diasPendientes: string[] }; azure: { estado: string; diasPendientes: Array<{ fecha: string }>; nota: string }; siguientes: string[] };
    expect(month.resumen.diasPendientes).toEqual(["2026-11-12"]);
    expect(month.azure.diasPendientes.map((d) => d.fecha)).toEqual(["2026-11-04", "2026-11-10"]);
    expect(month.azure.nota).toMatch(/Azure/);
    expect(month.siguientes).toEqual(["la herramienta ripor_preview (auto, date=2026-11-12)"]);

    // Las instrucciones lo dicen: nada de comandos, banderas ni nombres de herramientas con la persona.
    expect(first).toMatch(/nunca (con )?comandos/i);
  }, 240_000);
});
