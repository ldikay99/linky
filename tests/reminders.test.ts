/**
 * Recordatorios del registro diario: la regla de "día pendiente" (Ripor y Azure, laborables del mes, festivos de
 * Colombia), el texto y el comando `reminders` de solo lectura. Sin servicios reales: lectores en memoria.
 */
import { describe, expect, it } from "vitest";
import { runCli } from "../agent/lib/mcp/server.js";
import { collectReminders } from "../agent/lib/reminders/collect.js";
import { dayLabel, findPendingDays, reminderPrompt, reminderText } from "../agent/lib/reminders/pending.js";
import { tempDir } from "./support/tempDir.js";

// Noviembre de 2026: el 2 es festivo (lunes), 7 y 8 son fin de semana, el 6 es viernes (8 h).
const RIPOR = { "2026-11-03": 8.5, "2026-11-04": 4, "2026-11-05": 8.5, "2026-11-06": 8 };
const AZURE = { "2026-11-03": 8.5, "2026-11-04": 8.5, "2026-11-05": 6.25, "2026-11-06": 8 };

describe("findPendingDays", () => {
  it("Ripor incompleto o Azure sin cuadrar; festivos y fines de semana no se exigen", () => {
    const r = findPendingDays({ todayYmd: "2026-11-09", includeToday: false, ripor: RIPOR, azure: AZURE });
    expect(r.map((d) => [d.fecha, d.motivos])).toEqual([
      ["2026-11-04", ["ripor"]],
      ["2026-11-05", ["azure"]],
    ]);
    expect(r[0]).toMatchObject({ dia: "mié", esperado: 8.5, ripor: 4, azure: 8.5 });
  });

  it("hoy solo cuenta cuando termina la jornada; el viernes se exigen 8 h", () => {
    const base = { todayYmd: "2026-11-10", ripor: { ...RIPOR, "2026-11-09": 8.5 }, azure: { ...AZURE, "2026-11-09": 8.5 } };
    expect(findPendingDays({ ...base, includeToday: false }).map((d) => d.fecha)).toEqual(["2026-11-04", "2026-11-05"]);
    expect(findPendingDays({ ...base, includeToday: true }).map((d) => d.fecha)).toEqual(["2026-11-04", "2026-11-05", "2026-11-10"]);
    expect(findPendingDays({ todayYmd: "2026-11-13", includeToday: true, ripor: { "2026-11-13": 8 } }).map((d) => d.fecha)).not.toContain("2026-11-13");
  });

  it("solo el mes en curso; una fuente sin leer no cuenta ni da por completo", () => {
    expect(findPendingDays({ todayYmd: "2026-12-01", includeToday: false, ripor: {} })).toEqual([]);
    const soloAzure = findPendingDays({ todayYmd: "2026-11-09", includeToday: false, azure: AZURE });
    expect(soloAzure.map((d) => [d.fecha, d.motivos])).toEqual([["2026-11-05", ["azure"]]]);
    expect(soloAzure[0].ripor).toBeUndefined();
  });

  it("horas con decimales de Azure no generan falsos pendientes; festivos extra del perfil se respetan", () => {
    const azure = { "2026-11-03": 8.499999999, "2026-11-04": 8.5, "2026-11-05": 8.5, "2026-11-06": 8 };
    expect(findPendingDays({ todayYmd: "2026-11-09", includeToday: false, azure })).toEqual([]);
    const r = findPendingDays({ todayYmd: "2026-11-09", includeToday: false, ripor: RIPOR, extraHolidays: ["2026-11-04"] });
    expect(r).toEqual([]);
  });
});

describe("texto del recordatorio", () => {
  it("nombra el día y la fuente, sin contenido de los registros", () => {
    expect(dayLabel("2026-11-04")).toBe("miércoles 4 de noviembre");
    const uno = reminderText([{ fecha: "2026-11-04", motivos: ["ripor", "azure"] }]);
    expect(uno).toContain("miércoles 4 de noviembre (Ripor y Azure)");
    expect(reminderText([{ fecha: "2026-11-04", motivos: ["ripor"] }, { fecha: "2026-11-05", motivos: ["azure"] }])).toMatch(/2 días de este mes/);
    expect(reminderText([])).toBe("Tu registro del mes está al día.");
    expect(reminderPrompt({ fecha: "2026-11-04", motivos: ["azure"] })).toBe(
      "Registra mi jornada del miércoles 4 de noviembre (2026-11-04) en Azure: revisa lo que hice ese día y prepara el registro para que lo apruebe.",
    );
  });
});

describe("collectReminders", () => {
  const reader = (hours: Record<string, number>) => async (days: string[]) => Object.fromEntries(days.map((d) => [d, hours[d] ?? 0]));

  it("lee solo los días laborables del mes hasta el corte", async () => {
    const asked: string[][] = [];
    const r = await collectReminders({
      todayYmd: "2026-11-09",
      includeToday: false,
      ripor: async (days) => (asked.push(days), reader(RIPOR)(days)),
      azure: reader(AZURE),
    });
    expect(asked[0]).toEqual(["2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]);
    expect(r.fuentes).toEqual({ ripor: "ok", azure: "ok" });
    expect(r.diasPendientes.map((d) => d.fecha)).toEqual(["2026-11-04", "2026-11-05"]);
    expect(r.texto).toMatch(/2 días de este mes/);
  });

  it("una fuente caída se informa por separado y la otra sigue", async () => {
    const r = await collectReminders({
      todayYmd: "2026-11-09",
      includeToday: false,
      ripor: async () => {
        throw new Error("Ripor no responde");
      },
      azure: reader(AZURE),
    });
    expect(r.fuentes).toEqual({ ripor: "error", azure: "ok" });
    expect(r.errores).toEqual({ ripor: "Ripor no responde" });
    expect(r.diasPendientes.map((d) => d.fecha)).toEqual(["2026-11-05"]);
  });

  it("sin ninguna fuente no se dice que el registro está al día", async () => {
    const r = await collectReminders({ todayYmd: "2026-11-09", includeToday: true, ripor: null, azure: null });
    expect(r.fuentes).toEqual({ ripor: "sin_conectar", azure: "sin_conectar" });
    expect(r.diasPendientes).toEqual([]);
    expect(r.texto).toMatch(/No se pudo revisar/);
  });
});

describe("comando reminders", () => {
  it("sin nada conectado responde JSON de solo lectura, sin servicios", async () => {
    const env = { LINKY_DATA_DIR: await tempDir("linky-reminders-"), LINKY_SECRET_BACKEND: "session", LINKY_SECRET_ACTOR: "cli" };
    const r = await runCli(["reminders", "--date=2026-11-09"], 60_000, { env });
    expect(r.code).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json).toMatchObject({ fecha: "2026-11-09", incluyeHoy: false, fuentes: { ripor: "sin_conectar", azure: "sin_conectar" }, diasPendientes: [] });
  }, 90_000);
});
