/**
 * Regresión: la jornada y a qué día pertenecen las horas. Festivos de Colombia y fines de semana no se exigen ni se
 * llenan (salvo que la persona lo pida), y las horas se atribuyen al día en que se trabajó, no al de la escritura.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crearMundo, dia, ME, type Mundo } from "./mundo.js";

const TIMEOUT = 600_000;
const DAY = "2026-11-25";
const COMPLETED = "Microsoft.VSTS.Scheduling.CompletedWork";
const EVIDENCIA = "https://dev.azure.com/OrgPrueba/Proyecto%20Datos/_workitems/edit/500";

let w: Mundo;

/** Un cambio de horas de la persona en una Task, con la fecha del cambio y, si la hay, la fecha de inicio del trabajo. */
function cambio(taskId: number, changed: string, from: number, to: number, start?: string) {
  const item = w.azure.items.get(taskId)!;
  item.updates.push({
    id: item.updates.length + 1,
    rev: item.rev + item.updates.length + 1,
    revisedBy: ME,
    fields: {
      "System.ChangedDate": { newValue: changed },
      ...(start ? { "Microsoft.VSTS.Scheduling.StartDate": { newValue: start } } : {}),
      [COMPLETED]: { oldValue: from, newValue: to },
    },
  });
}

beforeAll(async () => {
  w = await crearMundo({ day: DAY, previousDay: "2026-11-24" });
}, TIMEOUT);
afterAll(() => w?.close());

describe("jornada y día de las horas", () => {
  it(
    "festivo de Colombia: jornada 0 h, nada que proponer y Ripor no deja reportarlo",
    async () => {
      const h = await w.cli("azure", "hours", "--date", "2026-11-16"); // Independencia de Cartagena
      expect(h.ok, h.text).toBe(true);
      expect(h.json).toMatchObject({ jornada: 0, pendiente: 0, tareas: [] });
      expect(h.json.avisos.join(" ")).toMatch(/no laborable/i);
      const r = await w.cli("ripor", "preview", "--date", "2026-11-16", "--notes", "Mantenimiento del tablero de solicitudes por canal", "--evidence", EVIDENCIA);
      expect(r.ok).toBe(false);
      expect(r.json.expectedHoursForDay).toBe(0);
      expect(r.json.blockers.join(" ")).toMatch(/festivo|no laborable|fin de semana/i);
      expect(w.ripor.posts).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "fin de semana: jornada 0 h; solo se reporta si la persona lo pide con sus horas",
    async () => {
      const h = await w.cli("azure", "hours", "--date", "2026-11-21"); // sábado
      expect(h.json).toMatchObject({ jornada: 0, pendiente: 0, tareas: [] });
      const base = ["ripor", "preview", "--date", "2026-11-21", "--notes", "Mantenimiento del tablero de solicitudes por canal", "--evidence", EVIDENCIA];
      const sinPedir = await w.cli(...base);
      expect(sinPedir.ok).toBe(false);
      expect(sinPedir.json.blockers.join(" ")).toMatch(/festivo|no laborable|fin de semana/i);
      const pedido = await w.cli(...base, "--hours", "3", "--trabajo-extra");
      expect(pedido.json.proposedTotalHours).toBe(3);
      expect(pedido.json.blockers.join(" ")).not.toMatch(/festivo|no laborable|fin de semana/i);
      expect(w.ripor.posts).toEqual([]); // un preview nunca escribe
    },
    TIMEOUT,
  );

  it(
    "las horas de un cambio se atribuyen al día de trabajo, no al día en que se escribieron",
    async () => {
      // 3 h escritas el viernes 27 pero con inicio el miércoles 25; y 1 h escrita a las 22:00 de Bogotá del 25
      // (ya es el 26 en UTC): también es del 25.
      cambio(501, "2026-11-27T15:00:00Z", 0, 3, "2026-11-25T14:00:00Z");
      cambio(502, "2026-11-26T03:00:00Z", 0, 1);
      const h = await w.cli("azure", "hours", "--date", DAY);
      expect(h.json).toMatchObject({ yaRegistradas: 4, pendiente: 4.5 });
      const viernes = await w.cli("azure", "hours", "--date", "2026-11-27");
      expect(viernes.json).toMatchObject({ jornada: 8, yaRegistradas: 0 });
      const r = await w.cli("report", "hours", "--sprint", "Sprint 11");
      expect(r.ok, r.text).toBe(true);
      expect(dia(r.json, DAY)).toMatchObject({ azure: 4, estado: "sin_ripor" });
      expect(dia(r.json, "2026-11-26").azure).toBe(0);
      expect(dia(r.json, "2026-11-27").azure).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "el informe marca el festivo y el fin de semana como no exigidos y la jornada de cada día",
    async () => {
      const r = await w.cli("report", "hours", "--sprint", "Sprint 11");
      expect(dia(r.json, "2026-11-16")).toMatchObject({ estado: "festivo", esperado: 0 });
      expect(dia(r.json, "2026-11-21")).toMatchObject({ estado: "fin de semana", esperado: 0 });
      expect(dia(r.json, "2026-11-22")).toMatchObject({ estado: "fin de semana", esperado: 0 });
      expect(dia(r.json, "2026-11-17").esperado).toBe(8.5); // martes
      expect(dia(r.json, "2026-11-20").esperado).toBe(8); // viernes
      expect(r.json.diasConDiferencias).not.toContain("2026-11-16");
      expect(r.json.diasConDiferencias).not.toContain("2026-11-21");
      // Dos semanas: la primera sin el lunes festivo (3 × 8,5 + 8) y la segunda completa (4 × 8,5 + 8).
      expect(r.json.totales.esperadoSprint).toBe(8.5 * 3 + 8 + 8.5 * 4 + 8);
    },
    TIMEOUT,
  );
});
