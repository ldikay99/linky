/**
 * Regresión de punta a punta en la web (misma suite que tests/regresion del núcleo, ahora desde el chat): la persona
 * registra su día, el informe de horas lo ve cuadrado, y una aprobación vieja, un festivo o una escritura incierta no
 * escriben de más. Azure DevOps y Ripor simulados; nada real.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { guardarPerfil } from "../../tests/regresion/perfil.js";
import type { HoursPerson } from "../shared/hours.js";
import { cli } from "../server/linky/workspace.js";
import { askToRegister, assertNoRealNetwork, expectAzureWrites, expectRiporWrite, registerWholeDay, runCleanup, textOf, world, type World } from "./e2e/day.js";
import { ME } from "./e2e/fakes.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

const TIMEOUT = 360_000;
const DAY = "2026-11-25";
const SPRINT = { name: "Sprint 11", start: "2026-11-16", finish: "2026-11-27" };

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

async function workspaceOf(w: World) {
  return w.a.workspaces.forUser((await w.a.store.userByEmail(ME.mail))!);
}

const patches = (w: World) => w.azure.hits.filter((h) => h.method === "PATCH").length;

describe("regresión del registro del día desde la web", () => {
  it(
    "día completo desde el chat: el informe de horas lo muestra cuadrado (Azure = Ripor = 8,5 h) y repetir no duplica",
    async () => {
      const w = await world(DAY, "2026-11-24", { sprints: [SPRINT] });
      const { conversationId, azureApproval, riporApproval, prop } = await registerWholeDay(w);
      expectAzureWrites(w, prop);
      expectRiporWrite(w, 8.5);

      const r = await w.person.req("GET", "/api/reports/hours?sprint=Sprint%2011");
      expect(r.status, r.raw.slice(0, 500)).toBe(200);
      const rep = (r.body as unknown as HoursPerson).report!;
      expect(rep.dias.find((d) => d.fecha === DAY)).toMatchObject({ estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5, diferencia: 0 });
      expect(rep.diasConDiferencias).not.toContain(DAY);

      for (const approvalId of [azureApproval.id, riporApproval.id]) {
        const otra = await w.person.req("POST", "/api/chat", { kind: "approval", conversationId, approvalId, approve: true });
        expect(otra.events).toContainEqual({ type: "error", message: expect.stringMatching(/ya se resolvió/) });
      }
      expect(w.azure.writes()).toHaveLength(2);
      expect(w.ripor.posts).toHaveLength(1);
      expect(w.azure.hoursOn(DAY)).toBe(8.5);
      expect(w.ripor.hoursOn(DAY)).toBe(8.5);

      // Festivo y fin de semana del mismo sprint: jornada 0 h, nada que proponer ni escribir.
      const ws = await workspaceOf(w);
      const festivo = await cli(ws, ["azure", "hours", "--date", "2026-11-16"]);
      expect(festivo.ok, festivo.text).toBe(true);
      expect(festivo.json).toMatchObject({ jornada: 0, pendiente: 0, tareas: [] });
      expect(rep.dias.find((d) => d.fecha === "2026-11-16")).toMatchObject({ estado: "festivo", esperado: 0 });
      expect(rep.dias.find((d) => d.fecha === "2026-11-21")).toMatchObject({ estado: "fin de semana", esperado: 0 });
      expect(w.azure.writes()).toHaveLength(2);
      expect(w.ripor.posts).toHaveLength(1);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "una tarjeta vieja no escribe nada y una escritura incierta en Azure no se repite a ciegas: se concilia y recién entonces se completa",
    async () => {
      const w = await world(DAY, "2026-11-24");
      const ws = await workspaceOf(w);
      await guardarPerfil(ws.linkyDir);

      // Tarjeta vieja: mientras espera, otra propuesta reemplaza el preview guardado y su hash deja de ser el vigente.
      const vieja = await askToRegister(w);
      const otra = await cli(ws, ["azure", "hours", "--date", DAY, "--set", "501=1"]);
      expect(otra.ok, otra.text).toBe(true);
      const t0 = await w.person.req("POST", "/api/chat", { kind: "approval", conversationId: vieja.conversationId, approvalId: vieja.approval.id, approve: true });
      expect(t0.status).toBe(200);
      expect(textOf(t0.events)).toMatch(/No pude seguir: azure_hours_apply falló/);
      expect(w.azure.writes()).toEqual([]);
      expect(w.ripor.posts).toEqual([]);

      // Escritura incierta: la conexión se corta antes de que Azure escriba la primera Task.
      const t1 = await askToRegister(w);
      w.azure.fault.next = "before";
      const t2 = await w.person.req("POST", "/api/chat", { kind: "approval", conversationId: t1.conversationId, approvalId: t1.approval.id, approve: true });
      expect(textOf(t2.events)).toMatch(/No pude seguir: azure_hours_apply falló/);
      expect(patches(w)).toBe(2);
      expect(w.ripor.posts).toEqual([]);
      expect(w.azure.hoursOn(DAY)).toBe(2.75);

      // Reaplicar por el CLI no repite el pedido incierto.
      const card = (await w.a.store.conversation((await w.a.store.userByEmail(ME.mail))!.id, t1.conversationId))!.history.previews.azure_hours!;
      const again = await cli(ws, ["azure", "hours", "--apply", "--approve", `--snapshot=${(JSON.parse(card) as { snapshotHash: string }).snapshotHash}`]);
      expect(again.ok).toBe(false);
      expect(patches(w)).toBe(2);

      const rec = await cli(ws, ["reconcile", "--key", `hours::${DAY}::501::5.75`]);
      expect(rec.ok, rec.text).toBe(true);
      expect((rec.json as { result: { status: string } }).result.status).toBe("not_applied_safe_to_retry");
      expect(patches(w)).toBe(2);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );
});
