/**
 * `linky reminders`: días pendientes del registro (Ripor y Azure) y el texto del recordatorio. Solo lectura, para
 * programarlo con el programador de tareas del sistema o para que la web lo consulte por persona. La regla está
 * en reminders/pending.ts; los lectores de Ripor y Azure se arman aquí con la conexión de la persona.
 */
import { readDayActivity } from "../azure/activity.js";
import { loadAzureOrgs } from "../azure/orgs.js";
import { collectReminders, type HoursReader } from "../reminders/collect.js";
import { reminderPrompt } from "../reminders/pending.js";
import { workTimeZone } from "../planning/schedule.js";
import { ymdInTimeZone } from "../planning/dates.js";
import { describeRiporSession, loadRiporSession, resolveRiporSecretStore } from "../ripor/http/session.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import { errorLine } from "../security/redact.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { openRiporHttpFresh } from "./riporHttp.js";
import { dateArg, type Argv } from "./args.js";
import { printJson } from "./output.js";

/** Fin de jornada por defecto cuando no hay perfil de Ripor. */
const DEFAULT_END = "18:00";

/** Lee de a pocos días a la vez para no saturar a Ripor ni a Azure. */
async function byDay(days: string[], width: number, one: (d: string) => Promise<number>): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let i = 0; i < days.length; i += width) {
    const chunk = days.slice(i, i + width);
    const res = await Promise.all(chunk.map(one));
    chunk.forEach((d, k) => (out[d] = res[k]));
  }
  return out;
}

export async function runReminders(a: Argv, dataDir?: string): Promise<void> {
  const now = new Date();
  const today = dateArg(a, now);
  const rp = await loadRiporProfile(dataDir);

  // Hoy cuenta desde el fin de la jornada (o siempre con --include-today).
  const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: workTimeZone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  const end = rp ? (wd === 5 ? rp.schedule.friEnd : rp.schedule.monThuEnd) : DEFAULT_END;
  const isRealToday = today === ymdInTimeZone(now, workTimeZone());
  const includeToday = a.has("--include-today") || (isRealToday && hhmm >= end);

  let ripor: HoursReader = null;
  if (rp?.setupComplete && describeRiporSession(await loadRiporSession(await resolveRiporSecretStore())).present) {
    ripor = async (days) => {
      const { adapter } = await openRiporHttpFresh(rp);
      return byDay(days, 6, async (d) => (await adapter.reportsForDate(d)).reduce((s, r) => s + (Number.isFinite(r.hours) ? r.hours : 0), 0));
    };
  }

  // La jornada es del día completo: las horas de todas las organizaciones conectadas se suman.
  const orgs = (await loadAzureOrgs(dataDir)).orgs;
  const azure: HoursReader = orgs.length
    ? async (days) => {
        const accesses = await Promise.all(orgs.map((o) => resolveAzureAccess({ org: o.organizationUrl, dataDir })));
        const perOrg = await Promise.all(
          accesses.map((acc) => byDay(days, 3, async (d) => (await readDayActivity({ organizationUrl: acc.organizationUrl, auth: acc.auth, dateYmd: d })).completedWorkHours)),
        );
        return Object.fromEntries(days.map((d) => [d, perOrg.reduce((s, h) => s + (h[d] ?? 0), 0)]));
      }
    : null;

  const r = await collectReminders({ todayYmd: today, includeToday, ripor, azure, schedule: rp?.schedule, extraHolidays: rp?.extraHolidays, describeError: (e) => errorLine(e, 160) });
  printJson({
    ...r,
    hora: hhmm,
    siguientes: r.diasPendientes.map((d) => reminderPrompt(d)),
  });
}
