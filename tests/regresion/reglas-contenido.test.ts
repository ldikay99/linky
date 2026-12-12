/**
 * Regresión: lo que se escribe. Sin fechas en las descripciones y, de las reuniones del calendario, solo las que la
 * persona confirmó descuentan horas.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crearMundo, type Mundo } from "./mundo.js";

const TIMEOUT = 600_000;
const DAY = "2026-11-25";
const EVIDENCIA = "https://dev.azure.com/OrgPrueba/Proyecto%20Datos/_workitems/edit/500";

let w: Mundo;
beforeAll(async () => {
  w = await crearMundo({ day: DAY, previousDay: "2026-11-24", reuniones: ["Revisión de avance", "Pausa activa"] });
}, TIMEOUT);
afterAll(() => w?.close());

describe("descripciones y reuniones", () => {
  it(
    "una descripción de Ripor con fecha se bloquea (ISO o día/mes/año) y no se escribe nada",
    async () => {
      for (const notes of ["Trabajo del 2026-11-25 en el tablero de solicitudes por canal", "Avance del 25/11/2026 en el tablero de solicitudes por canal"]) {
        const r = await w.cli("ripor", "preview", "--date", DAY, "--notes", notes, "--evidence", EVIDENCIA, "--hours", "8.5", "--sustained", "8.5");
        expect(r.ok, notes).toBe(false);
        expect(r.json.blockers.join(" "), notes).toMatch(/fecha/i);
      }
      const limpia = await w.cli("ripor", "preview", "--date", DAY, "--notes", "Avance del tablero de solicitudes por canal y su diccionario de datos", "--evidence", EVIDENCIA, "--hours", "8.5", "--sustained", "8.5");
      expect(limpia.json.blockers.join(" ")).not.toMatch(/fecha/i);
      expect(w.ripor.posts).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "reuniones: sin confirmar no descuentan horas; solo la confirmada cuenta y la ignorada no",
    async () => {
      const antes = await w.cli("azure", "hours", "--date", DAY);
      expect(antes.ok, antes.text).toBe(true);
      expect(antes.json.reuniones).toBe(0);
      expect(antes.json.avisos.join(" ")).toMatch(/2 evento\(s\) sin confirmar/);
      expect(antes.json.pendiente).toBe(8.5);

      expect((await w.cli("calendar", "confirm", "--title", "Revisión de avance")).ok).toBe(true);
      expect((await w.cli("calendar", "ignore", "--title", "Pausa activa")).ok).toBe(true);

      const despues = await w.cli("azure", "hours", "--date", DAY, "--meetings-task", "502");
      expect(despues.ok, despues.text).toBe(true);
      expect(despues.json.reuniones).toBe(1); // la de 9 a 10; la pausa ignorada no cuenta
      expect(despues.json.pendiente).toBe(7.5);
      expect(despues.json.avisos.join(" ")).not.toMatch(/sin confirmar/);
      const total = despues.json.tareas.reduce((s: number, t: { propuesta: number }) => s + t.propuesta, 0);
      expect(total).toBe(8.5); // 7,5 de trabajo + 1 de reuniones = la jornada
      expect(despues.json.tareas.find((t: { id: number }) => t.id === 502).propuesta).toBeGreaterThanOrEqual(1);
      expect(w.azure.writes()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "una Task con fecha en el título se bloquea al crearla en Azure",
    async () => {
      const r = await w.cli("azure", "task", "preview", "--parent=500", "--title=Publicar tablero de canales 2026-11-25 - Datos", "--estimate=3");
      expect(r.ok).toBe(false);
      expect(r.text).toMatch(/no lleva fechas \(2026-11-25\)/);
      const limpia = await w.cli("azure", "task", "preview", "--parent=500", "--title=Publicar tablero de canales - Datos", "--estimate=3");
      expect(limpia.text).not.toMatch(/no lleva fechas/);
      expect(w.azure.writes()).toEqual([]);
    },
    TIMEOUT,
  );
});
