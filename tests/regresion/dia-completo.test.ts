/**
 * Regresión de punta a punta (CLI real, Azure DevOps y Ripor simulados): el registro de un miércoles completo como lo
 * hace la persona, y que repetir o aprobar algo viejo no escribe de más.
 *
 *   day → azure hours (propuesta) → apply con el hash aprobado → ripor preview → ripor apply → report hours
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crearMundo, dia, expectSinFugas, type Mundo } from "./mundo.js";
import { todayYmd, ymdInTimeZone } from "../../agent/lib/planning/dates.js";
import { workTimeZone } from "../../agent/lib/planning/schedule.js";

const TIMEOUT = 600_000;
const DAY = "2026-11-25"; // miércoles: jornada de 8,5 h

let w: Mundo;
beforeAll(async () => {
  w = await crearMundo({ day: DAY, previousDay: "2026-11-24" });
}, TIMEOUT);
afterAll(() => w?.close());

describe("día completo (miércoles)", () => {
  let azureHash = "";
  let riporHash = "";

  it(
    "lee el día: jornada de 8,5 h y solo las Tasks que la persona trabajó ese día",
    async () => {
      const r = await w.cli("day", "--date", DAY);
      expect(r.ok, r.text).toBe(true);
      expect(r.json.jornada).toMatchObject({ laborable: true, horasRipor: 8.5 });
      const org = r.json.azure.organizaciones[0];
      expect(org.horasCompletadas).toBe(0);
      expect(org.actividad.map((a: { id: number }) => a.id).sort()).toEqual([501, 502]); // ni la de otra persona ni la de ayer
      expect(w.azure.writes()).toEqual([]);
      expect(w.ripor.posts).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "propone las horas de Azure sin escribir y reparte exactamente la jornada",
    async () => {
      const r = await w.cli("azure", "hours", "--date", DAY);
      expect(r.ok, r.text).toBe(true);
      expect(r.json).toMatchObject({ jornada: 8.5, yaRegistradas: 0, pendiente: 8.5 });
      expect(r.json.tareas.map((t: { id: number; propuesta: number }) => [t.id, t.propuesta])).toEqual([
        [501, 5.75],
        [502, 2.75],
      ]);
      expect(r.json.tareas.reduce((s: number, t: { propuesta: number }) => s + t.propuesta, 0)).toBe(8.5);
      expect(r.json.mostrarAlUsuario.join("\n")).toContain("#501");
      azureHash = r.json.snapshotHash;
      expect(w.azure.writes()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "un hash de snapshot viejo se rechaza en Azure y no escribe nada",
    async () => {
      // Una propuesta distinta reemplaza el preview guardado: el hash que la persona aprobó ya no es el vigente.
      const otra = await w.cli("azure", "hours", "--date", DAY, "--set", "501=1");
      expect(otra.json.snapshotHash).not.toBe(azureHash);
      const viejo = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${azureHash}`);
      expect(viejo.ok).toBe(false);
      expect(viejo.text).toMatch(/snapshot no coincide/i);
      const sinAprobar = await w.cli("azure", "hours", "--apply", `--snapshot=${otra.json.snapshotHash}`);
      expect(sinAprobar.ok).toBe(false);
      expect(sinAprobar.text).toMatch(/--approve/);
      expect(w.azure.writes()).toEqual([]);
      // La propuesta completa vuelve a ser la vigente.
      const vigente = await w.cli("azure", "hours", "--date", DAY);
      expect(vigente.json.snapshotHash).toBe(azureHash);
    },
    TIMEOUT,
  );

  it(
    "aprobada con su hash, escribe una vez por Task con control de revisión y Azure queda en 8,5 h",
    async () => {
      const r = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${azureHash}`);
      expect(r.ok, r.text).toBe(true);
      expect(r.json.resultados.map((x: { id: number; ok: boolean }) => [x.id, x.ok])).toEqual([
        [501, true],
        [502, true],
      ]);
      const writes = w.azure.writes();
      expect(writes.map((h) => `${h.method} ${h.path.split("/").at(-1)}`).sort()).toEqual(["PATCH 501", "PATCH 502"]);
      for (const h of writes) {
        const body = JSON.parse(h.body) as Array<{ op: string; path: string; value: unknown }>;
        expect(body.slice(0, 2)).toEqual([
          { op: "test", path: "/rev", value: expect.any(Number) },
          { op: "add", path: "/fields/Microsoft.VSTS.Scheduling.CompletedWork", value: expect.any(Number) },
        ]);
        // Un día ya pasado: el mismo cambio fija el inicio ese día, para que las horas cuenten para él.
        const inicio = body.find((op) => op.path === "/fields/Microsoft.VSTS.Scheduling.StartDate");
        if (DAY < todayYmd()) expect(ymdInTimeZone(Date.parse(String(inicio?.value)), workTimeZone())).toBe(DAY);
        else expect(inicio).toBeUndefined();
        expect(body).toHaveLength(inicio ? 3 : 2);
      }
      expect(w.azure.hoursOn(DAY)).toBe(8.5);
      expect(w.ripor.posts).toEqual([]); // Ripor todavía nada
    },
    TIMEOUT,
  );

  it(
    "reaplicar el mismo preview no duplica horas (idempotencia) y la propuesta siguiente ya no tiene nada pendiente",
    async () => {
      const r = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${azureHash}`);
      expect(r.ok, r.text).toBe(true);
      expect(r.json.resultados.every((x: { detalle: string }) => /ya aplicado/.test(x.detalle))).toBe(true);
      expect(w.azure.writes()).toHaveLength(2);
      expect(w.azure.hoursOn(DAY)).toBe(8.5);
      const otra = await w.cli("azure", "hours", "--date", DAY);
      expect(otra.json).toMatchObject({ yaRegistradas: 8.5, pendiente: 0, tareas: [] });
      expect(otra.json.avisos.join(" ")).toMatch(/jornada completa/);
    },
    TIMEOUT,
  );

  it(
    "Ripor: el preview trae notas sin fechas y la evidencia de la HU; un hash viejo se rechaza",
    async () => {
      const p = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      expect(p.ok, p.text).toBe(true);
      expect(p.json).toMatchObject({ blockers: [], proposedTotalHours: 8.5, expectedHoursForDay: 8.5 });
      const f = p.json.mostrarAlUsuario;
      expect(f.horas).toBe(8.5);
      expect(f.descripcion).toMatch(/construir consulta de solicitudes por canal/i);
      expect(f.descripcion).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}/);
      expect(f.evidencia).toEqual(["https://dev.azure.com/OrgPrueba/Proyecto%20Datos/_workitems/edit/500"]);
      riporHash = p.json.snapshotHash;

      const otro = await w.cli("ripor", "preview", "--auto", "--date", DAY, "--notes", "Datos: consulta por canal y diccionario del tablero.");
      expect(otro.json.snapshotHash).not.toBe(riporHash);
      const viejo = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${riporHash}`);
      expect(viejo.ok).toBe(false);
      expect(w.ripor.posts).toEqual([]);

      const vigente = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      riporHash = vigente.json.snapshotHash;
    },
    TIMEOUT,
  );

  it(
    "Ripor: aprobado, escribe una sola vez las 8,5 h y reaplicar no duplica el reporte",
    async () => {
      const r = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${riporHash}`);
      expect(r.ok, r.text).toBe(true);
      expect(w.ripor.posts).toHaveLength(1);
      const f = w.ripor.posts[0].form;
      expect(w.ripor.posts[0].action).toBe("create");
      expect(f.get("date")).toBe(DAY);
      expect(Number(f.get("hours"))).toBe(8.5);
      expect(f.get("notes")).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      expect(w.ripor.hoursOn(DAY)).toBe(8.5);

      const otra = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${riporHash}`);
      expect(otra.ok).toBe(false); // el reporte ya existe: no se repite
      expect(w.ripor.posts).toHaveLength(1);
      expect(w.ripor.reports).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "report hours: el día queda cuadrado (Azure = Ripor = jornada de 8,5 h)",
    async () => {
      const r = await w.cli("report", "hours", "--sprint", "Sprint 11");
      expect(r.ok, r.text).toBe(true);
      expect(r.json.jornada).toEqual({ lunesAJueves: 8.5, viernes: 8 });
      expect(dia(r.json, DAY)).toMatchObject({ estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5, diferencia: 0 });
      expect(r.json.diasConDiferencias).not.toContain(DAY);
      expect(r.json.totales).toMatchObject({ azure: 8.5, ripor: 8.5, diferencia: 0 });
      expect(r.json.fuentes).toEqual({ azure: true, ripor: true });
      expectSinFugas(w);
    },
    TIMEOUT,
  );
});
