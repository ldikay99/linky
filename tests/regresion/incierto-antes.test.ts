/**
 * Regresión: escritura incierta porque la conexión se cortó ANTES de que el servidor escribiera (Azure y Ripor).
 * Una escritura incierta no se reintenta a ciegas: exige reconciliar, y reconciliar la deja lista para repetirse.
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

describe("escritura que no llegó (conexión cortada antes de escribir)", () => {
  let hash = "";
  const key501 = `hours::${DAY}::501::5.75`;

  it(
    "Azure: una Task queda incierta, la otra se escribe, y reaplicar no repite a ciegas",
    async () => {
      const p = await w.cli("azure", "hours", "--date", DAY);
      hash = p.json.snapshotHash;
      w.azure.fault.next = "before";
      const r = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${hash}`);
      expect(r.ok).toBe(false);
      const [a, b] = r.json.resultados;
      expect(a).toMatchObject({ id: 501, ok: false });
      expect(b).toMatchObject({ id: 502, ok: true });
      expect(patches()).toBe(2);
      expect(w.azure.hoursOn(DAY)).toBe(2.75);

      const otra = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${hash}`);
      expect(otra.ok).toBe(false);
      expect(otra.json.resultados[0].detalle).toMatch(/no se repite a ciegas/);
      expect(otra.json.resultados[0].detalle).toContain(`reconcile --key "${key501}"`);
      expect(otra.json.resultados[1].detalle).toMatch(/ya aplicado/);
      expect(patches()).toBe(2); // ni un pedido más
    },
    TIMEOUT,
  );

  it(
    "Azure: reconciliar verifica en la Task que no llegó y deja repetirla una sola vez",
    async () => {
      const rec = await w.cli("reconcile", "--key", key501);
      expect(rec.ok, rec.text).toBe(true);
      expect(rec.json.result).toMatchObject({ workItemId: 501, status: "not_applied_safe_to_retry" });
      expect(patches()).toBe(2); // reconciliar solo lee

      const r = await w.cli("azure", "hours", "--apply", "--approve", `--snapshot=${hash}`);
      expect(r.ok, r.text).toBe(true);
      expect(r.json.resultados.map((x: { ok: boolean }) => x.ok)).toEqual([true, true]);
      expect(patches()).toBe(3);
      expect(w.azure.items.get(501)!.fields["Microsoft.VSTS.Scheduling.CompletedWork"]).toBe(5.75);
      expect(w.azure.items.get(502)!.fields["Microsoft.VSTS.Scheduling.CompletedWork"]).toBe(2.75);
      expect(w.azure.hoursOn(DAY)).toBe(8.5);
    },
    TIMEOUT,
  );

  let riporHash = "";

  it(
    "Ripor: el guardado queda incierto, no se repite y reconciliar con el reporte ausente permite repetirlo",
    async () => {
      const p = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      expect(p.ok, p.text).toBe(true);
      riporHash = p.json.snapshotHash;
      w.ripor.fault.next = "before";
      const r = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${riporHash}`);
      expect(r.ok).toBe(false);
      expect(w.ripor.posts).toHaveLength(1);
      expect(w.ripor.reports).toHaveLength(0);

      const otra = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${riporHash}`);
      expect(otra.ok).toBe(false);
      expect(w.ripor.posts).toHaveLength(1); // no se repitió el guardado

      const rec = await w.cli("ripor", "reconcile");
      expect(rec.json.open).toHaveLength(1);
      expect(rec.json.liveReportsByDate[DAY]).toEqual([]);
      const marcar = await w.cli("ripor", "reconcile", "--id", rec.json.open[0].id, "--status", "failed");
      expect(marcar.ok, marcar.text).toBe(true);

      const nuevo = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      const ok = await w.cli("ripor", "apply", "--approve", "--by", "persona", `--snapshot=${nuevo.json.snapshotHash}`);
      expect(ok.ok, ok.text).toBe(true);
      expect(w.ripor.posts).toHaveLength(2);
      expect(w.ripor.reports).toHaveLength(1);
      expect(w.ripor.hoursOn(DAY)).toBe(8.5);
    },
    TIMEOUT,
  );

  it(
    "el día termina cuadrado: ni horas de más ni reportes duplicados",
    async () => {
      const r = await w.cli("report", "hours", "--sprint", "Sprint 11");
      expect(r.json.dias.find((d: { fecha: string }) => d.fecha === DAY)).toMatchObject({ estado: "ok", azure: 8.5, ripor: 8.5 });
      const d = await w.cli("doctor", "--no-browser");
      expect(JSON.stringify(d.json)).not.toMatch(/pending\/unknown/);
    },
    TIMEOUT,
  );
});
