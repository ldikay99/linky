/**
 * Regresión: «¿qué días me faltan?» no se contradice según la fuente. `ripor month` dice lo de Ripor y, aparte, lo que falta
 * en Azure con la misma regla que `reminders`: con Ripor completo y días sin horas en Azure, el que pregunta por Ripor se
 * entera de lo de Azure, y la lista coincide con la de `reminders`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holidayName } from "../../agent/lib/ripor/holidays.js";
import { monthDays } from "../../agent/lib/ripor/month.js";
import { expectedHoursForDate, isWorkday } from "../../agent/lib/ripor/schedule.js";
import { riporRawReport, ME } from "../../web/tests/e2e/fakes.js";
import { crearMundo, type Mundo } from "./mundo.js";

const TIMEOUT = 600_000;
const MES = "2026-11";
const COMPLETED = "Microsoft.VSTS.Scheduling.CompletedWork";
/** Días que en Azure quedan sin horas completadas. */
const SIN_AZURE = ["2026-11-04", "2026-11-10"];

let w: Mundo;

beforeAll(async () => {
  w = await crearMundo({ day: "2026-11-25", previousDay: "2026-11-24" });
  const laborables = monthDays(MES).filter((d) => isWorkday(d) && !holidayName(d));
  const item = w.azure.items.get(501)!;
  let acumulado = 0;
  let id = 1000;
  for (const d of laborables) {
    const horas = expectedHoursForDate(d);
    // Ripor: la jornada completa todos los días.
    w.ripor.reports.push(riporRawReport(id++, d, horas, "Trabajo de la jornada en el tablero de solicitudes", "https://dev.azure.com/OrgPrueba/Proyecto%20Datos/_workitems/edit/500", "🏠 Trabajo Remoto"));
    if (SIN_AZURE.includes(d)) continue;
    // Azure: la jornada completa, salvo los días de SIN_AZURE.
    item.updates.push({
      id: item.updates.length + 1,
      rev: item.rev + item.updates.length + 1,
      revisedBy: ME,
      fields: { "System.ChangedDate": { newValue: `${d}T15:00:00Z` }, [COMPLETED]: { oldValue: acumulado, newValue: acumulado + horas } },
    });
    acumulado += horas;
  }
}, TIMEOUT);
afterAll(() => w?.close());

describe("ripor month y reminders dicen lo mismo de Azure", () => {
  it(
    "con Ripor completo, ripor month avisa aparte de los días que faltan en Azure",
    async () => {
      const r = await w.cli("ripor", "month", "--month", MES);
      expect(r.ok, r.text).toBe(true);
      expect(r.json.resumen.diasPendientes).toEqual([]); // Ripor: nada
      expect(r.json.azure.estado).toBe("ok");
      expect(r.json.azure.diasPendientes.map((d: { fecha: string }) => d.fecha)).toEqual(SIN_AZURE);
      expect(r.json.azure.nota).toContain("2026-11-04");
      expect(r.json.alcance).toMatch(/Azure va aparte/);
    },
    TIMEOUT,
  );

  it(
    "reminders da los mismos días con su fuente",
    async () => {
      const r = await w.cli("reminders", "--date", "2026-11-30", "--include-today");
      expect(r.ok, r.text).toBe(true);
      expect(r.json.diasPendientes.map((d: { fecha: string; motivos: string[] }) => [d.fecha, d.motivos])).toEqual(SIN_AZURE.map((d) => [d, ["azure"]]));
    },
    TIMEOUT,
  );

  it(
    "--solo-ripor no lee Azure",
    async () => {
      const antes = w.azure.hits.length;
      const r = await w.cli("ripor", "month", "--month", MES, "--solo-ripor");
      expect(r.ok, r.text).toBe(true);
      expect(r.json.azure).toBeUndefined();
      expect(r.json.alcance).toBe("Solo Ripor");
      expect(w.azure.hits.length).toBe(antes);
    },
    TIMEOUT,
  );
});
