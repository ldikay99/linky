import type { ScheduleProfile } from "../types.js";

/** Jornada del área, mientras la persona no ponga otra. */
export function defaultProposedSchedule(timezone = "America/Bogota"): Omit<ScheduleProfile, "lunchMinutes"> {
  return {
    timezone,
    mondayToThursday: { start: "08:30", end: "18:00" },
    friday: { start: "08:00", end: "17:00" },
    holidays: [],
    absences: [],
  };
}

export function parseHm(hm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) throw new Error(`Hora inválida HH:mm: ${hm}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new Error(`Hora inválida: ${hm}`);
  return h * 60 + min;
}

export function formatHm(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
