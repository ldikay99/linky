import { describe, expect, it } from "vitest";
import { daysBetweenYmd, ymdInTimeZone } from "../agent/lib/planning/dates.js";
import { planLocalOsReminder } from "../agent/lib/security/localReminder.js";
import {
  evaluatePatReminder,
  type Clock,
} from "../agent/lib/security/patLifecycle.js";

function clockAt(isoUtc: string): Clock {
  return { nowMs: () => Date.parse(isoUtc) };
}

describe("pat lifecycle", () => {
  it("reminder expired / <=7 / ok con fake clock; sin token en mensajes", () => {
    const life = {
      dateSource: "user_reported" as const,
      expiresOn: "2026-11-10",
      deviceTimeZone: "America/Bogota",
      reminderDaysBefore: 7 as const,
    };
    const token = "synthetic-pat-must-not-appear";
    const expired = evaluatePatReminder(life, clockAt("2026-11-12T15:00:00.000Z"));
    expect(expired.level).toBe("expired");
    expect(JSON.stringify(expired)).not.toContain(token);

    const warn = evaluatePatReminder(life, clockAt("2026-11-05T15:00:00.000Z"));
    expect(warn.level).toBe("warn_7_days");
    expect(warn.daysRemaining).toBe(daysBetweenYmd("2026-11-05", "2026-11-10"));
    expect(warn.message).not.toContain(token);

    const ok = evaluatePatReminder(
      { ...life, expiresOn: "2026-12-31" },
      clockAt("2026-11-05T15:00:00.000Z"),
    );
    expect(ok.level).toBe("ok");
  });

  it("el recordatorio del sistema operativo programa alerts (no status)", () => {
    const plan = planLocalOsReminder();
    const text = [...plan.sampleCommands, ...plan.methods, plan.warning].join("\n");
    expect(plan.sampleCommands).toContain('schtasks /Create /TN "LinkyPatReminder" /TR "npm run linky -- alerts" /SC DAILY /ST 09:00');
    expect(text).not.toMatch(/linky -- status/);
  });

  it("misma civil date en tz distintas al servidor UTC", () => {
    // Server-ish UTC noon vs Bogota morning same calendar day
    const ms = Date.parse("2026-03-08T12:00:00.000Z"); // around DST US; Bogota no DST
    expect(ymdInTimeZone(ms, "UTC")).toBe("2026-03-08");
    expect(ymdInTimeZone(ms, "America/Bogota")).toBe("2026-03-08");
    expect(ymdInTimeZone(ms, "Pacific/Auckland")).toBe("2026-03-09");
  });
});
