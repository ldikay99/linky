/**
 * Horas de un día ya pasado: el mismo cambio que las registra fija el inicio en ese día, para que el informe las cuente
 * para el día trabajado y no para el día en que se escribieron. Sin red.
 */
import { describe, expect, it } from "vitest";
import { workDayOf } from "../agent/lib/azure/activity.js";
import { startDateForPastDay } from "../agent/lib/cli/hoursCmd.js";

const TZ = "America/Bogota";
const HOY = "2026-12-05";

describe("startDateForPastDay", () => {
  it("hoy o un día futuro: no toca el inicio", () => {
    expect(startDateForPastDay(HOY, "2026-12-05T13:00:00Z", HOY, TZ)).toBeUndefined();
    expect(startDateForPastDay("2026-12-07", undefined, HOY, TZ)).toBeUndefined();
  });

  it("día pasado con inicio ese día: lo corre un minuto (Azure solo registra un campo que cambia)", () => {
    expect(startDateForPastDay("2026-12-04", "2026-12-04T13:00:00Z", HOY, TZ)).toBe("2026-12-04T13:01:00Z");
    expect(startDateForPastDay("2026-12-04", "2026-12-04T13:00:00.000Z", HOY, TZ)).toBe("2026-12-04T13:01:00Z");
  });

  it("al final del día corre el minuto hacia atrás para no pasar al día siguiente", () => {
    // 23:59 en Bogotá es 04:59Z del día siguiente.
    expect(startDateForPastDay("2026-12-04", "2026-12-05T04:59:30Z", HOY, TZ)).toBe("2026-12-05T04:58:30Z");
  });

  it("día pasado sin inicio: lo pone ese día", () => {
    const s = startDateForPastDay("2026-12-04", undefined, HOY, TZ)!;
    expect(s).toBe("2026-12-04T12:00:00Z");
    expect(startDateForPastDay("2026-12-04", "", HOY, TZ)).toBe(s);
  });

  it("día pasado con inicio en otro día: no lo toca", () => {
    expect(startDateForPastDay("2026-12-04", "2026-12-03T13:00:00Z", HOY, TZ)).toBeUndefined();
    expect(startDateForPastDay("2026-12-04", "no es fecha", HOY, TZ)).toBeUndefined();
  });

  it("con ese inicio en el mismo cambio, las horas cuentan para el día trabajado", () => {
    const start = startDateForPastDay("2026-12-04", "2026-12-04T13:00:00Z", HOY, TZ)!;
    const update = {
      id: 3,
      fields: {
        "System.ChangedDate": { newValue: "2026-12-05T15:00:00Z" },
        "Microsoft.VSTS.Scheduling.StartDate": { newValue: start },
        "Microsoft.VSTS.Scheduling.CompletedWork": { oldValue: 0, newValue: 2 },
      },
    };
    expect(workDayOf(update, TZ)).toBe("2026-12-04");
    const sinInicio = { id: 4, fields: { "System.ChangedDate": { newValue: "2026-12-05T15:00:00Z" } } };
    expect(workDayOf(sinInicio, TZ)).toBe("2026-12-05");
  });
});
