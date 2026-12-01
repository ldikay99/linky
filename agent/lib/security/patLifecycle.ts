/**
 * Ciclo de vida del PAT: fechas USER-REPORTED + reloj del dispositivo.
 * Nunca deriva expiry del string del token ni afirma inspeccionar scopes vía PAT.
 */
import { daysBetweenYmd, parseYmd, ymdInTimeZone } from "../planning/dates.js";

export type PatScopeChoice = "work_items_rw" | "full_access";

export type PatLifecycleProfile = {
  /** Siempre user_reported para fechas; no hay verificación oficial vía PAT simple. */
  dateSource: "user_reported";
  /** YYYY-MM-DD opcional (fecha de creación informada por el usuario). */
  createdOn?: string;
  /**
   * YYYY-MM-DD del correo de Azure o el que indicó la persona. Sin él no hay recordatorio por fecha: el token vencido
   * se detecta cuando deja de funcionar (`alerts`, `doctor`).
   */
  expiresOn?: string;
  /** IANA tz del dispositivo (confirmada). */
  deviceTimeZone: string;
  scopeChoice: PatScopeChoice;
  /** Usuario reconoció amplitud de Full access. */
  fullAccessAcknowledged?: boolean;
  /**
   * Opt-in para instalar recordatorio en el SO.
   * false por defecto; no se activa al instalar Linky.
   */
  localOsReminderOptIn: false | true;
  reminderDaysBefore: 7;
  notes?: string[];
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

export function isValidIanaTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function validatePatLifecycleInput(input: {
  createdOn?: string;
  expiresOn?: string;
  deviceTimeZone: string;
  scopeChoice: PatScopeChoice;
  fullAccessAcknowledged?: boolean;
  nowMs?: number;
  clock?: Clock;
}): { ok: true; value: Omit<PatLifecycleProfile, "localOsReminderOptIn" | "reminderDaysBefore"> & { localOsReminderOptIn: false; reminderDaysBefore: 7 } } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isValidIanaTimeZone(input.deviceTimeZone)) {
    errors.push(`Zona IANA inválida: ${input.deviceTimeZone}`);
  }
  if (input.expiresOn) {
    try {
      parseYmd(input.expiresOn);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (input.createdOn) {
    try {
      parseYmd(input.createdOn);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  if (input.scopeChoice === "full_access" && input.fullAccessAcknowledged !== true) {
    errors.push(
      "Full access requiere fullAccessAcknowledged=true (confirmar una vez la amplitud del token).",
    );
  }
  if (input.scopeChoice !== "work_items_rw" && input.scopeChoice !== "full_access") {
    errors.push("scopeChoice debe ser full_access (recomendado) o work_items_rw (mínimo).");
  }

  if (!errors.length && input.createdOn && input.expiresOn) {
    if (input.createdOn >= input.expiresOn) {
      errors.push("createdOn debe ser anterior a expiresOn.");
    }
  }

  const clock = input.clock ?? systemClock;
  const nowMs = input.nowMs ?? clock.nowMs();
  if (!errors.length && input.expiresOn && isValidIanaTimeZone(input.deviceTimeZone)) {
    const today = ymdInTimeZone(nowMs, input.deviceTimeZone);
    if (input.expiresOn <= today) {
      errors.push(`expiresOn debe ser una fecha futura en ${input.deviceTimeZone} (hoy local=${today}).`);
    }
  }

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    value: {
      dateSource: "user_reported",
      createdOn: input.createdOn,
      expiresOn: input.expiresOn,
      deviceTimeZone: input.deviceTimeZone,
      scopeChoice: input.scopeChoice,
      fullAccessAcknowledged: input.scopeChoice === "full_access" ? true : undefined,
      localOsReminderOptIn: false,
      reminderDaysBefore: 7,
      notes: [
        input.expiresOn
          ? "Vencimiento del correo de Azure o indicado por la persona: el token no expone su fecha ni sus scopes."
          : "Sin fecha de vencimiento: Linky detecta el token vencido cuando deja de funcionar.",
        input.scopeChoice === "full_access"
          ? "Scope: Full access a 90 días (el recomendado)."
          : "Scope: Work Items (Read & Write), el mínimo. El recomendado es Full access a 90 días.",
      ],
    },
  };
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

/** Recordatorio del perfil; null sin fecha de vencimiento (el token vencido se detecta al fallar). */
export function patReminderFor(life: PatLifecycleProfile | undefined, clock: Clock = systemClock): PatReminderStatus | null {
  return life?.expiresOn ? evaluatePatReminder({ ...life, expiresOn: life.expiresOn }, clock) : null;
}

export const FULL_ACCESS_WARNING =
  "Full access permite todo el flujo de Linky pero da acceso amplio a tu cuenta: guárdalo solo en el llavero (azure connect) y nunca en archivos ni repositorios.";

/**
 * Documentación de recordatorio OS opt-in. No instala nada.
 * No promete notificar si Linky/el scheduler no está corriendo.
 */
export function describeLocalOsReminderMethods(): string[] {
  return [
    "Opt-in únicamente: Linky NO instala schedulers al hacer npm install ni onboarding.",
    "Windows: Task Scheduler (schtasks) apuntando a `npm run linky -- alerts` desde la carpeta del repo.",
    "macOS: launchd LaunchAgent con StartCalendarInterval que ejecute `npm run linky -- alerts`.",
    "Linux: systemd --user timer o cron del usuario que ejecute `npm run linky -- alerts`.",
    "Sin scheduler instalado/activo, NO hay garantía de aviso mientras la app no corre; `alerts` y `doctor` avisan al ejecutarse.",
  ];
}
