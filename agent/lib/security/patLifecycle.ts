/**
 * Ciclo de vida del PAT: fechas USER-REPORTED + reloj del dispositivo.
 * Nunca deriva expiry del string del token ni afirma inspeccionar scopes vía PAT.
 */
import { daysBetweenYmd, ymdInTimeZone } from "../planning/dates.js";

/** Lo que hace falta para avisar que un token vence. */
export type PatLifecycleProfile = {
  /** Fecha del correo de Azure o la que dijo la persona: el token no la expone. */
  dateSource: "user_reported";
  /** YYYY-MM-DD. Sin ella no hay recordatorio por fecha: el token vencido se detecta cuando deja de funcionar. */
  expiresOn?: string;
  /** Zona IANA del dispositivo. */
  deviceTimeZone: string;
  reminderDaysBefore: 7;
};

export type Clock = {
  /** Instant UTC ms. */
  nowMs: () => number;
};

export const systemClock: Clock = {
  nowMs: () => Date.now(),
};

export function detectDeviceTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && typeof tz === "string") return tz;
  } catch {
    /* ignore */
  }
  return "UTC";
}

export type PatReminderStatus = {
  dateSource: "user_reported";
  deviceTimeZone: string;
  expiresOn: string;
  todayLocal: string;
  daysRemaining: number;
  level: "ok" | "warn_7_days" | "expired";
  message: string;
  /** Nunca incluye token. */
};

export function evaluatePatReminder(
  life: Pick<PatLifecycleProfile, "deviceTimeZone" | "reminderDaysBefore" | "dateSource"> & { expiresOn: string },
  clock: Clock = systemClock,
): PatReminderStatus {
  const todayLocal = ymdInTimeZone(clock.nowMs(), life.deviceTimeZone);
  const daysRemaining = daysBetweenYmd(todayLocal, life.expiresOn);
  const window = life.reminderDaysBefore ?? 7;
  if (daysRemaining < 0) {
    return {
      dateSource: "user_reported",
      deviceTimeZone: life.deviceTimeZone,
      expiresOn: life.expiresOn,
      todayLocal,
      daysRemaining,
      level: "expired",
      message: `PAT (fecha user-reported) venció hace ${Math.abs(daysRemaining)} día(s) en ${life.deviceTimeZone}. Renueva el token y actualiza expiresOn.`,
    };
  }
  if (daysRemaining <= window) {
    return {
      dateSource: "user_reported",
      deviceTimeZone: life.deviceTimeZone,
      expiresOn: life.expiresOn,
      todayLocal,
      daysRemaining,
      level: "warn_7_days",
      message: `Faltan ${daysRemaining} día(s) para el vencimiento user-reported (${life.expiresOn}, tz=${life.deviceTimeZone}). Renueva el PAT a tiempo.`,
    };
  }
  return {
    dateSource: "user_reported",
    deviceTimeZone: life.deviceTimeZone,
    expiresOn: life.expiresOn,
    todayLocal,
    daysRemaining,
    level: "ok",
    message: `Vencimiento user-reported en ${daysRemaining} día(s) (${life.expiresOn}).`,
  };
}

/** Recordatorio de vencimiento; null sin fecha de vencimiento (el token vencido se detecta al fallar). */
export function patReminderFor(life: PatLifecycleProfile | undefined, clock: Clock = systemClock): PatReminderStatus | null {
  return life?.expiresOn ? evaluatePatReminder({ ...life, expiresOn: life.expiresOn }, clock) : null;
}

/**
 * Documentación de recordatorio OS opt-in. No instala nada.
 * No promete notificar si Linky/el scheduler no está corriendo.
 */
export function describeLocalOsReminderMethods(): string[] {
  return [
    "Opt-in únicamente: Linky NO instala schedulers por su cuenta.",
    "Windows: Task Scheduler (schtasks) apuntando a `npm run linky -- alerts` desde la carpeta del repo.",
    "macOS: launchd LaunchAgent con StartCalendarInterval que ejecute `npm run linky -- alerts`.",
    "Linux: systemd --user timer o cron del usuario que ejecute `npm run linky -- alerts`.",
    "Sin scheduler instalado/activo, NO hay garantía de aviso mientras la app no corre; `alerts` y `doctor` avisan al ejecutarse.",
  ];
}
