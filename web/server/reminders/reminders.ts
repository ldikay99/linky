/**
 * Recordatorios del registro diario en la web. A la hora elegida por cada persona (por defecto 18:00, hora de Colombia,
 * solo días laborables) el servidor revisa su día con el comando `reminders` del núcleo y sus propios conectores, y deja
 * un recordatorio por cada día pendiente. Cuando el día queda completo, desaparece solo en la siguiente revisión.
 * Solo lectura: nada escribe en Azure ni en Ripor, y no se envía nada fuera de la web (Google Chat exigiría la
 * aprobación de la persona en cada mensaje, así que no se automatiza).
 * El planificador usa un reloj inyectable y se detiene con el servidor (sin temporizadores huérfanos).
 */
import { ymdInTimeZone } from "../../../agent/lib/planning/dates.js";
import { workTimeZone } from "../../../agent/lib/planning/schedule.js";
import { holidayName } from "../../../agent/lib/ripor/holidays.js";
import { isWorkday } from "../../../agent/lib/ripor/schedule.js";
import { dayLabel, reminderPrompt, reminderText, type PendingSource } from "../../../agent/lib/reminders/pending.js";
import type { RemindersResult } from "../../../agent/lib/reminders/collect.js";
import type { ReminderView } from "../../shared/protocol.js";
import { cli, type Workspace } from "../linky/workspace.js";
import type { Store, UserRow } from "../store/db.js";

export const MINUTE = 60_000;
/** Tras una revisión sin resultado (fuentes caídas o sin conectar) no se reintenta antes de esto. */
export const RETRY_MS = 30 * MINUTE;
/** Mientras haya recordatorios abiertos, se vuelven a revisar con esta frecuencia para que desaparezcan solos. */
export const REFRESH_MS = 15 * MINUTE;
/** Si la persona mira sus recordatorios y la última revisión es más vieja que esto, se revisa en segundo plano. */
export const STALE_VIEW_MS = 5 * MINUTE;

/** Revisión de una persona: el resultado del comando `reminders`, o null si no se pudo ejecutar. */
export type RunCheck = (user: UserRow, input: { date: string; includeToday: boolean }) => Promise<RemindersResult | null>;

export type RemindersDeps = {
  store: Store;
  /** Espacio de Linky de la persona (sus conectores); solo se usa con el revisor por defecto. */
  workspaceFor?: (user: UserRow) => Workspace;
  runCheck?: RunCheck;
  /** Llegó la hora y falta registrar algo: se avisa una vez al día. */
  onPending?: (user: UserRow, text: string) => Promise<void>;
  /** Cambió lo pendiente de la persona. */
  onChange?: (user: UserRow) => void;
  now?: () => number;
  /** Cada cuánto despierta el planificador. */
  tickMs?: number;
  log?: { warn(o: unknown, msg: string): void };
};

/** Fecha y hora (HH:MM) de la jornada en un instante. */
export function localClock(at: number): { day: string; hhmm: string } {
  const tz = workTimeZone();
  const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return { day: ymdInTimeZone(at, tz), hhmm };
}

/** ¿Es un día que se exige registrar? (lunes a viernes, sin festivos de Colombia). */
export const isRequiredDay = (ymd: string) => isWorkday(ymd) && !holidayName(ymd);

function defaultRunCheck(workspaceFor: (user: UserRow) => Workspace): RunCheck {
  return async (user, { date, includeToday }) => {
    const r = await cli(workspaceFor(user), ["reminders", `--date=${date}`, ...(includeToday ? ["--include-today"] : [])], { timeoutMs: 270_000 });
    const json = r.json as RemindersResult | null;
    return r.ok && json && Array.isArray(json.diasPendientes) ? json : null;
  };
}

export type Reminders = ReturnType<typeof createReminders>;

export function createReminders(deps: RemindersDeps) {
  const { store } = deps;
  const now = deps.now ?? Date.now;
  const runCheck = deps.runCheck ?? defaultRunCheck(deps.workspaceFor ?? (() => { throw new Error("Falta el espacio de Linky de la persona."); }));
  const running = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  let ticking = false;
  let stopped = false;

  /** Revisa a una persona y sincroniza sus recordatorios. Devuelve false si ya había una revisión en curso. */
  async function check(user: UserRow): Promise<boolean> {
    if (running.has(user.id) || stopped) return false;
    running.add(user.id);
    try {
      const prefs = await store.reminderPrefs(user.id);
      if (!prefs.enabled) return true;
      const t = now();
      const clock = localClock(t);
      const open = await store.reminders(user.id);
      // Hoy cuenta cuando llegó la hora elegida (o si ya hay un recordatorio de hoy, para que pueda resolverse).
      const includeToday = clock.hhmm >= prefs.hour || open.some((r) => r.day === clock.day);
      const r = await runCheck(user, { date: clock.day, includeToday }).catch(() => null);
      const read = r ? [r.fuentes.ripor, r.fuentes.azure] : [];
      const failed = !r || read.includes("error");
      // Revisión del día completada: ninguna fuente falló (sin conectar no es un fallo: no hay nada que revisar).
      const runDay = !failed && isRequiredDay(clock.day) && clock.hhmm >= prefs.hour ? clock.day : null;
      if (!r || !read.includes("ok")) {
        // Sin lectura no se avisa ni se da nada por completo; solo se anota para no reintentar de inmediato.
        await store.syncReminders(user.id, { pending: [], resolve: false, runDay, checkedAt: t });
        return true;
      }
      const { created, resolved } = await store.syncReminders(user.id, {
        pending: r.diasPendientes.map((d) => ({ day: d.fecha, reasons: d.motivos as PendingSource[] })),
        // Si una fuente falló, lo que se ve es parcial: se agregan días pero no se da ninguno por resuelto.
        resolve: !failed,
        runDay,
        checkedAt: t,
      });
      if (created || resolved) deps.onChange?.(user);
      // El aviso sale con la revisión de la hora elegida; si una fuente falló, apenas aparezca el pendiente.
      const first = runDay ? prefs.lastRunDay !== runDay : created > 0 && clock.hhmm >= prefs.hour;
      if (first && r.diasPendientes.length) await deps.onPending?.(user, reminderText(r.diasPendientes.map((d) => ({ fecha: d.fecha, motivos: d.motivos as PendingSource[] }))));
      return true;
    } finally {
      running.delete(user.id);
    }
  }

  /** ¿Toca revisar a esta persona ahora? (la revisión del día a su hora, o refrescar lo que sigue abierto). */
  async function due(user: UserRow): Promise<boolean> {
    if (user.disabledAt) return false;
    const prefs = await store.reminderPrefs(user.id);
    if (!prefs.enabled) return false;
    const t = now();
    const clock = localClock(t);
    const sinceLast = prefs.lastCheckedAt === null ? Infinity : t - prefs.lastCheckedAt;
    if (isRequiredDay(clock.day) && clock.hhmm >= prefs.hour && prefs.lastRunDay !== clock.day) {
      // La revisión de la hora elegida no espera: el plazo entre intentos cuenta solo desde uno hecho después de esa hora.
      const last = prefs.lastCheckedAt === null ? null : localClock(prefs.lastCheckedAt);
      const tried = last !== null && last.day === clock.day && last.hhmm >= prefs.hour;
      return !tried || sinceLast >= RETRY_MS;
    }
    if (sinceLast >= REFRESH_MS && (await store.reminders(user.id)).length) return true;
    return false;
  }

  /** Una pasada del planificador: revisa, de a una, a las personas a las que les toca. */
  async function tick(): Promise<number> {
    if (ticking || stopped) return 0;
    ticking = true;
    let checked = 0;
    try {
      for (const user of await store.listUsers()) {
        if (stopped) break;
        try {
          if (await due(user)) {
            await check(user);
            checked++;
          }
        } catch (e) {
          deps.log?.warn({ err: (e as Error).message }, "no se pudo revisar los recordatorios de una persona");
        }
      }
    } finally {
      ticking = false;
    }
    return checked;
  }

  /** Lo que ve la persona: preferencias y recordatorios con su texto y el pedido para el chat. */
  async function view(user: UserRow): Promise<ReminderView> {
    const prefs = await store.reminderPrefs(user.id);
    const rows = prefs.enabled ? await store.reminders(user.id) : [];
    // Un aviso abierto puede haber quedado resuelto (la persona ya registró): se revisa sin hacerla esperar y la
    // siguiente consulta de la página ya lo ve al día.
    if (rows.length && (prefs.lastCheckedAt === null || now() - prefs.lastCheckedAt >= STALE_VIEW_MS)) {
      void check(user).catch((e: unknown) => deps.log?.warn({ err: (e as Error).message }, "no se pudo refrescar los recordatorios"));
    }
    const days = rows.map((r) => ({ fecha: r.day, motivos: r.reasons }));
    return {
      enabled: prefs.enabled,
      hour: prefs.hour,
      timezone: workTimeZone(),
      checkedAt: prefs.lastCheckedAt,
      summary: reminderText(days),
      reminders: rows.map((r) => ({ id: r.id, day: r.day, label: dayLabel(r.day), reasons: r.reasons, text: reminderText([{ fecha: r.day, motivos: r.reasons }]), prompt: reminderPrompt({ fecha: r.day, motivos: r.reasons }) })),
    };
  }

  return {
    check,
    due,
    tick,
    view,
    /** Arranca el planificador (una pasada por minuto por defecto). Se detiene con `stop`. */
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => void tick(), deps.tickMs ?? MINUTE);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
