import { describe, expect, it } from "vitest";
import { systemPrompt } from "../server/ai/system.js";

const ana = systemPrompt({ userName: "Ana", today: "2026-12-15", timeZone: "America/Bogota", facts: ["Prefiere tablas"], summary: "Hablaron del sprint." });

describe("instrucciones del asistente", () => {
  it("no traen preguntas de ejemplo con su respuesta o su herramienta: la intención la entiende el modelo", () => {
    const rules = ana.slice(0, ana.indexOf("Conocimiento de Linky"));
    expect(rules).not.toMatch(/[«"“]\s*¿[^»"”]*\?/); // ninguna pregunta literal entre comillas para comparar
    expect(rules).not.toMatch(/si (te )?(pregunta|dice|escribe)n? ["«“]/i);
  });

  it("responde en el idioma de la persona, no en uno fijo", () => {
    expect(ana).toContain("en el idioma en que escribe la persona");
    expect(ana).not.toMatch(/Estilo de respuesta: español/);
  });

  it("lo que es igual para todas las personas va primero y lo propio al final (el proveedor reutiliza ese comienzo)", () => {
    const luis = systemPrompt({ userName: "Luis", today: "2026-12-16", timeZone: "America/Bogota", mode: "total", pending: [{ id: "1", title: "Registrar", summary: "" }] });
    let same = 0;
    while (ana[same] === luis[same]) same++;
    expect(same / ana.length).toBeGreaterThan(0.95);
    expect(ana.slice(same - 20)).toContain("Prefiere tablas");
  });
});
