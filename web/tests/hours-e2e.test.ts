/**
 * Informe de horas del sprint de punta a punta: la web real, el CLI real de la persona (`report hours`) y Azure
 * DevOps y Ripor simulados (tests/e2e/fakes.ts) a los que el CLI llega por tests/e2e/net-guard.mjs. Nunca se toca nada
 * real y no se escribe nada: se verifica que las horas de cada día salen de los cambios de la persona en Azure y de
 * sus reportes en Ripor, que el festivo y los fines de semana no se exigen, que los descuadres se marcan, que el área
 * (admin) ve a la persona y que el CSV sale con los mismos números.
 * Un sprint pasado y fijo (16 al 27 de noviembre de 2026; el 16 es festivo) hace el resultado independiente del día en
 * que corra la prueba; el sprint por defecto se prueba con uno que contiene hoy.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { shiftYmd, todayYmd } from "../../agent/lib/planning/dates.js";
import type { HoursPerson, TeamHours } from "../shared/hours.js";
import { assertNoRealNetwork, runCleanup } from "./e2e/day.js";
import { ME } from "./e2e/fakes.js";
import { sprintWorld } from "./e2e/hours.js";
import { Browser, GOOD } from "./harness.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

const TIMEOUT = 240_000;

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

describe("informe de horas del sprint con el CLI real y Azure y Ripor simulados", () => {
  it(
    "una persona ve sus horas por día: festivo, descuadre, día sin horas, falta en Ripor y falta en Azure; no se escribe nada",
    async () => {
      const w = await sprintWorld();
      const r = await w.person.req("GET", "/api/reports/hours?sprint=Sprint%2011");
      expect(r.status, r.raw.slice(0, 600)).toBe(200);
      const mine = r.body as unknown as HoursPerson;
      expect(mine.status).toBe("ok");
      const rep = mine.report!;
      expect(rep.sprint).toMatchObject({ nombre: "Sprint 11", proyecto: "Proyecto Datos", inicio: "2026-11-16", fin: "2026-11-27" });
      expect(rep.fuentes).toEqual({ azure: true, ripor: true });
      const by = Object.fromEntries(rep.dias.map((d) => [d.fecha, d]));
      expect(by["2026-11-16"]).toMatchObject({ estado: "festivo", esperado: 0, azure: 0, ripor: 0 });
      expect(by["2026-11-17"]).toMatchObject({ estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5 });
      expect(by["2026-11-18"]).toMatchObject({ estado: "ok", azure: 8.5, ripor: 8.5 }); // 6 + 2,5 de dos Tasks
      expect(by["2026-11-20"]).toMatchObject({ estado: "ok", esperado: 8, azure: 8, ripor: 8 }); // viernes
      expect(by["2026-11-21"].estado).toBe("fin de semana");
      expect(by["2026-11-23"]).toMatchObject({ estado: "descuadre", azure: 2.5, ripor: 8.5, diferencia: -6 });
      expect(by["2026-11-24"]).toMatchObject({ estado: "falta", azure: 0, ripor: 0 }); // el cambio de otra persona no cuenta
      expect(by["2026-11-25"]).toMatchObject({ estado: "sin_ripor", azure: 8.5, ripor: 0 });
      expect(by["2026-11-26"]).toMatchObject({ estado: "sin_azure", azure: 0, ripor: 8.5 });
      expect(by["2026-11-27"]).toMatchObject({ estado: "ok", esperado: 8, azure: 8, ripor: 8 });
      expect(rep.totales).toMatchObject({ esperado: 75.5, azure: 52.5, ripor: 58.5, diferencia: -6 });
      expect(rep.diasConDiferencias).toEqual(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]);
      expect(rep.tasks!.map((t) => [t.id, t.horas])).toEqual([
        [502, 27],
        [501, 25.5],
      ]);
      expect(rep.sprintsDisponibles.map((s) => s.nombre)).toEqual(["Sprint 12", "Sprint 11"]);
      expect(rep.avisos).toEqual([]);
      // Solo lecturas: ni Azure ni Ripor recibieron una escritura, y nada salió hacia servicios reales.
      expect(w.azure.writes()).toEqual([]);
      expect(w.ripor.posts).toEqual([]);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "sin sprint pedido lee el actual; un sprint que no existe es un error que lo dice",
    async () => {
      const w = await sprintWorld();
      const current = (await w.person.req("GET", "/api/reports/hours")).body as unknown as HoursPerson;
      expect(current.status).toBe("ok");
      expect(current.report!.sprint.nombre).toBe("Sprint 12");
      expect(current.report!.dias[0].fecha).toBe(shiftYmd(todayYmd(), -3));
      const missing = (await w.person.req("GET", "/api/reports/hours?sprint=Sprint%2099")).body as unknown as HoursPerson;
      expect(missing.status).toBe("error");
      expect(missing.error).toMatch(/no tiene un sprint llamado Sprint 99/);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "sin perfil de Ripor se arma con el último día reportado; si no hay ninguno, el informe sale con Azure, dice por qué y no inventa diferencias",
    async () => {
      const w = await sprintWorld();
      const { rm } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const user = (await w.a.store.userByEmail(ME.mail))!;
      const forget = () => rm(join(w.a.workspaces.forUser(user).linkyDir, "ripor-profile.json"), { force: true });
      await forget();
      const alone = (await w.person.req("GET", "/api/reports/hours?sprint=Sprint%2011&force=1")).body as unknown as HoursPerson;
      expect(alone.report!.fuentes).toEqual({ azure: true, ripor: true });
      await forget();
      w.ripor.reports.length = 0;
      const r = (await w.person.req("GET", "/api/reports/hours?sprint=Sprint%2011&force=1")).body as unknown as HoursPerson;
      expect(r.status).toBe("ok");
      expect(r.report!.fuentes).toEqual({ azure: true, ripor: false });
      expect(r.report!.errores!.ripor).toMatch(/Falta el proyecto de área de Ripor/);
      expect(r.report!.totales.azure).toBe(52.5);
      expect(r.report!.dias.find((d) => d.fecha === "2026-11-23")).toMatchObject({ estado: "sin_lectura", ripor: null, diferencia: null });
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "el área: el admin ve a la persona con los mismos números, quien no conectó Azure aparece sin conectar, y el CSV coincide",
    async () => {
      const w = await sprintWorld();
      const admin = new Browser(w.a, "198.51.100.77");
      expect((await admin.login("admin@empresa.co", GOOD)).status).toBe(200);
      expect((await admin.session()).status).toBe(200);
      const r = await admin.req("GET", "/api/admin/reports/hours?sprint=Sprint%2011");
      expect(r.status, r.raw.slice(0, 600)).toBe(200);
      const team = r.body as unknown as TeamHours;
      const me = team.people.find((p) => p.email === ME.mail)!;
      expect(me.status).toBe("ok");
      expect(me.report!.totales).toMatchObject({ esperado: 75.5, azure: 52.5, ripor: 58.5 });
      expect(me.report!.tasks).toBeUndefined(); // el área no trae las Tasks de nadie
      expect(team.people.find((p) => p.email === "admin@empresa.co")!.status).toBe("sin_conectar");
      expect(team.fechas[0]).toBe("2026-11-16");
      expect(team.fechas.at(-1)).toBe("2026-11-27");

      const csv = await admin.req("GET", "/api/admin/reports/hours.csv?sprint=Sprint%2011");
      expect(csv.status).toBe(200);
      const lines = csv.raw.slice(1).trimEnd().split("\r\n");
      expect(lines).toContain(`${ME.displayName};${ME.mail};Sprint 11;2026-11-23;lun;Descuadre;8,5;2,5;8,5;-6`);
      expect(lines).toContain(`${ME.displayName};${ME.mail};Sprint 11;2026-11-16;lun;Festivo;0;0;0;0`);
      expect(lines).toContain(`${ME.displayName};${ME.mail};Sprint 11;Total hasta hoy;;;75,5;52,5;58,5;-6`);
      // La persona no puede pedir el área.
      expect((await w.person.req("GET", "/api/admin/reports/hours")).status).toBe(403);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );
});
