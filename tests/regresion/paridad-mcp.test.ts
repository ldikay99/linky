/**
 * Regresión: el mismo registro del día por MCP que por CLI (paridad). Un viernes completo con el servidor MCP real:
 * lecturas idénticas a las del CLI, escrituras solo con approved=true y el hash vigente, y el día cuadrado en 8 h.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { crearMundo, dia, expectSinFugas, type McpCliente, type Mundo } from "./mundo.js";

const TIMEOUT = 600_000;
const DAY = "2026-11-20"; // viernes: jornada de 8 h

let w: Mundo;
let mcp: McpCliente;
beforeAll(async () => {
  w = await crearMundo({ day: DAY, previousDay: "2026-11-19" });
  mcp = await w.mcp();
}, TIMEOUT);
afterAll(() => w?.close());

describe("paridad CLI ↔ MCP (viernes)", () => {
  let hash = "";
  let riporHash = "";

  it(
    "el servidor MCP expone cada paso del registro del día",
    async () => {
      const tools = await mcp.tools();
      for (const t of ["linky_day", "azure_hours", "azure_hours_apply", "azure_day_reconcile", "ripor_preview", "ripor_apply", "ripor_reconcile", "report_hours"]) expect(tools).toContain(t);
    },
    TIMEOUT,
  );

  it(
    "las lecturas del día y de la propuesta de horas son idénticas por CLI y por MCP",
    async () => {
      const [cDia, mDia] = [await w.cli("day", "--date", DAY), await mcp.tool("linky_day", { date: DAY })];
      expect(mDia.ok, mDia.text).toBe(true);
      expect(mDia.json.jornada).toEqual(cDia.json.jornada);
      expect(mDia.json.azure).toEqual(cDia.json.azure);
      expect(mDia.json.jornada).toMatchObject({ laborable: true, horasRipor: 8 });

      const [cH, mH] = [await w.cli("azure", "hours", "--date", DAY), await mcp.tool("azure_hours", { date: DAY })];
      expect(mH.ok, mH.text).toBe(true);
      expect(mH.json).toEqual(cH.json);
      expect(mH.json.jornada).toBe(8);
      expect(mH.json.tareas.reduce((s: number, t: { propuesta: number }) => s + t.propuesta, 0)).toBe(8);
      hash = mH.json.snapshotHash;
      expect(w.azure.writes()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "por MCP, escribir sin aprobación o con un hash que no es el vigente se rechaza sin tocar Azure",
    async () => {
      const sinSi = await mcp.tool("azure_hours_apply", { snapshot: hash, approved: false });
      expect(sinSi.ok).toBe(false);
      expect(sinSi.text).toMatch(/sin aprobación/);
      const viejo = await mcp.tool("azure_hours_apply", { snapshot: "0".repeat(32), approved: true });
      expect(viejo.ok).toBe(false);
      expect(viejo.text).toMatch(/snapshot no coincide/i);
      expect(w.azure.writes()).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "aprobado por MCP: Azure queda en 8 h una sola vez, y reaplicar no duplica",
    async () => {
      const r = await mcp.tool("azure_hours_apply", { snapshot: hash, approved: true });
      expect(r.ok, r.text).toBe(true);
      expect(w.azure.writes()).toHaveLength(2);
      expect(w.azure.hoursOn(DAY)).toBe(8);
      const otra = await mcp.tool("azure_hours_apply", { snapshot: hash, approved: true });
      expect(otra.ok, otra.text).toBe(true);
      expect(otra.json.resultados.every((x: { detalle: string }) => /ya aplicado/.test(x.detalle))).toBe(true);
      expect(w.azure.writes()).toHaveLength(2);
      expect(w.azure.hoursOn(DAY)).toBe(8);
    },
    TIMEOUT,
  );

  it(
    "Ripor por MCP: el preview coincide con el del CLI y, aprobado, escribe 8 h una sola vez",
    async () => {
      const cP = await w.cli("ripor", "preview", "--auto", "--date", DAY);
      const mP = await mcp.tool("ripor_preview", { date: DAY, auto: true });
      expect(mP.ok, mP.text).toBe(true);
      expect(mP.json.mostrarAlUsuario).toEqual(cP.json.mostrarAlUsuario);
      expect(mP.json).toMatchObject({ blockers: [], proposedTotalHours: 8, expectedHoursForDay: 8 });
      riporHash = mP.json.snapshotHash;

      const sinSi = await mcp.tool("ripor_apply", { snapshot: riporHash, approved_by: "persona", approved: false });
      expect(sinSi.ok).toBe(false);
      expect(w.ripor.posts).toEqual([]);

      const r = await mcp.tool("ripor_apply", { snapshot: riporHash, approved_by: "persona", approved: true });
      expect(r.ok, r.text).toBe(true);
      expect(w.ripor.posts).toHaveLength(1);
      expect(Number(w.ripor.posts[0].form.get("hours"))).toBe(8);
      expect(w.ripor.hoursOn(DAY)).toBe(8);

      const otra = await mcp.tool("ripor_apply", { snapshot: riporHash, approved_by: "persona", approved: true });
      expect(otra.ok).toBe(false);
      expect(w.ripor.posts).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "report_hours por MCP y por CLI coinciden y el viernes queda cuadrado (Azure = Ripor = 8 h)",
    async () => {
      const [c, m] = [await w.cli("report", "hours", "--sprint", "Sprint 11"), await mcp.tool("report_hours", { sprint: "Sprint 11" })];
      expect(m.ok, m.text).toBe(true);
      expect(m.json.dias).toEqual(c.json.dias);
      expect(m.json.totales).toEqual(c.json.totales);
      expect(dia(m.json, DAY)).toMatchObject({ estado: "ok", esperado: 8, azure: 8, ripor: 8, diferencia: 0 });
      expectSinFugas(w);
    },
    TIMEOUT,
  );
});
