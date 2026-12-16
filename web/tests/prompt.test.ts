import { describe, expect, it } from "vitest";
import { STRICT_RULES } from "../server/ai/knowledge.js";
import { systemPrompt } from "../server/ai/system.js";
import { LABELS } from "../server/linky/tools.js";
import * as mcp from "../../agent/lib/mcp/tools.js";

const FACT = { id: "0a1b2c3d-0000-4000-8000-000000000001", text: "Prefiere tablas" };
const ana = systemPrompt({ userName: "Ana", today: "2026-12-15", timeZone: "America/Bogota", facts: [FACT], summary: "Hablaron del sprint.", tools: ["linky_day", "ripor_month"], connections: ["Ripor: tu sesión venció"] });

describe("instrucciones del asistente", () => {
  it("no traen preguntas de ejemplo con su respuesta o su herramienta: la intención la entiende el modelo", () => {
    expect(ana).not.toMatch(/[«"“]\s*¿[^»"”]*\?/); // ninguna pregunta literal entre comillas para comparar
    expect(ana).not.toMatch(/si (te )?(pregunta|dice|escribe)n? ["«“]/i);
  });

  it("responde en el idioma de la persona, no en uno fijo", () => {
    expect(ana).toContain("En el idioma en que escribe la persona");
    expect(ana).not.toMatch(/Estilo de respuesta: español/);
  });

  it("las reglas estrictas de la plataforma van completas en todos los mensajes", () => {
    expect(STRICT_RULES.length).toBeGreaterThan(1_500);
    expect(ana).toContain(STRICT_RULES);
    for (const rule of ["Aprobación", "No inventar", "Sin fechas en descripciones", "Jornada", "Reuniones", "Incertidumbre = parar"]) expect(ana).toContain(`**${rule}**`);
    expect(ana).toContain("Nunca pidas tokens, contraseñas ni cookies");
  });

  it("trae lo de la persona: conectores, recuerdos con su id y los nombres de las herramientas de su rol", () => {
    expect(ana).toContain("Ripor: tu sesión venció");
    expect(ana).toContain("[0a1b2c3d] Prefiere tablas");
    expect(ana).toContain("linky_day, ripor_month");
  });

  it("lo que es igual para todas las personas va primero y lo propio al final (el proveedor reutiliza ese comienzo)", () => {
    const luis = systemPrompt({ userName: "Luis", today: "2026-12-16", timeZone: "America/Bogota", mode: "total", tools: ["linky_day", "ripor_month"], pending: [{ id: "1", title: "Registrar", summary: "" }] });
    let same = 0;
    while (ana[same] === luis[same]) same++;
    expect(same / ana.length).toBeGreaterThan(0.9);
    expect(ana.slice(same - 20)).toContain("Prefiere tablas");
  });

  it("dice qué día de la semana es", () => {
    expect(ana).toContain("Hoy es martes 2026-12-15");
  });

  it("cada herramienta tiene un nombre claro para la persona: ninguna sale con el técnico", () => {
    const tools = Object.values(mcp).find((x): x is Array<{ name: string }> => Array.isArray(x) && typeof x[0]?.name === "string")!;
    expect(tools.length).toBeGreaterThan(40);
    expect(tools.map((t) => t.name).filter((n) => !LABELS[n])).toEqual([]);
  });
});
