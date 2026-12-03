/**
 * Regresión: escritura incierta porque la respuesta se perdió DESPUÉS de que el servidor escribió (Azure y Ripor).
 * Repetirla duplicaría horas: se concilia leyendo el sistema, y lo que ya llegó no se vuelve a escribir.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crearMundo, type Mundo } from "./mundo.js";

const TIMEOUT = 600_000;
const DAY = "2026-11-25";

let w: Mundo;
beforeAll(async () => {
  w = await crearMundo({ day: DAY, previousDay: "2026-11-24" });
}, TIMEOUT);
afterAll(() => w?.close());

const patches = () => w.azure.hits.filter((h) => h.method === "PATCH").length;

describe("escritura que llegó pero cuya respuesta se perdió", () => {
  const key501 = `hours::${DAY}::501::5.75`;
  let hash = "";

  it(
    "Azure: la Task queda incierta aunque ya tiene las horas; reaplicar no las duplica",
    async () => {
      const p = await w.cli("azure", "hours", "--date", DAY);
      hash = p.json.snapshotHash;
      w.azure.fault.next = "after";
      const r = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${hash}`);
      expect(r.ok).toBe(false);
      expect(r.json.resultados[0]).toMatchObject({ id: 501, ok: false });
      expect(r.json.resultados[1]).toMatchObject({ id: 502, ok: true });
      expect(w.azure.items.get(501)!.fields["Microsoft.VSTS.Scheduling.CompletedWork"]).toBe(5.75); // sí llegó
      expect(patches()).toBe(2);

      const otra = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${hash}`);
      expect(otra.ok).toBe(false);
      expect(otra.json.resultados[0].detalle).toMatch(/no se repite a ciegas/);
      expect(patches()).toBe(2);
    },
    TIMEOUT,
  );

  it(
    "Azure: reconciliar encuentra las horas en la Task y las da por aplicadas, sin escribir",
    async () => {
      const rec = await w.cli("reconcile", "--key", key501);
      expect(rec.ok, rec.text).toBe(true);
      expect(rec.json.result).toMatchObject({ workItemId: 501, status: "reconciled" });
      const otra = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${hash}`);
      expect(otra.ok, otra.text).toBe(true);
      expect(otra.json.resultados.every((x: { detalle: string }) => /ya aplicado/.test(x.detalle))).toBe(true);
      expect(patches()).toBe(2);
      expect(w.azure.hoursOn(DAY)).toBe(8.5);
      const sig = await w.cli("azure", "hours", "--date", DAY);
      expect(sig.json).toMatchObject({ yaRegistradas: 8.5, pendiente: 0, tareas: [] });
    },
    TIMEOUT,
  );

  it(
    "Ripor: el reporte llegó pero la respuesta se perdió; no se repite y reconciliar con el reporte presente no lo duplica",
    async () => {
      const p = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      expect(p.ok, p.text).toBe(true);
      w.ripor.fault.next = "after";
      const r = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${p.json.snapshotHash}`);
      expect(r.ok).toBe(false);
      expect(w.ripor.reports).toHaveLength(1); // sí llegó
      const otra = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${p.json.snapshotHash}`);
      expect(otra.ok).toBe(false);
      expect(w.ripor.posts).toHaveLength(1);

      const rec = await w.cli("ripor", "reconcile");
      expect(rec.json.open).toHaveLength(1);
      expect(rec.json.liveReportsByDate[DAY]).toHaveLength(1);
      expect(rec.json.liveReportsByDate[DAY][0].hours).toBe(8.5);
      const marcar = await w.cli("ripor", "reconcile", "--id", rec.json.open[0].id, "--status", "ok");
      expect(marcar.ok, marcar.text).toBe(true);

      // Con el reporte ya en Ripor, un nuevo preview no deja volver a escribir las mismas horas.
      const nuevo = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      expect(nuevo.json.existingHoursSameDay).toBe(8.5);
      expect(nuevo.json.blockers.length).toBeGreaterThan(0);
      expect(w.ripor.posts).toHaveLength(1);
      expect(w.ripor.hoursOn(DAY)).toBe(8.5);
    },
    TIMEOUT,
  );

  it(
    "el día termina cuadrado en Azure y Ripor (8,5 h cada uno, una sola vez)",
    async () => {
      const r = await w.cli("report", "hours", "--sprint", "Sprint 11");
      expect(r.json.dias.find((d: { fecha: string }) => d.fecha === DAY)).toMatchObject({ estado: "ok", azure: 8.5, ripor: 8.5, diferencia: 0 });
    },
    TIMEOUT,
  );
});
