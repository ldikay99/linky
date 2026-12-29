/**
 * `linky alerts`: avisos proactivos (al empezar o terminar el día). Solo lectura; cada fuente falla por separado.
 */
import { buildAlerts } from "../alerts/alerts.js";
import { loadAzureOrgs } from "../azure/orgs.js";
import { checkHuCeco, type HuCecoFinding } from "../azure/cecoHus.js";
import { resolveLeaderTags } from "./reportCmd.js";
import { checkSprintRules, type SprintFinding } from "../azure/sprintRules.js";
import { findOrphanBrowsers } from "../browser/cleanup.js";
import { browserForbidden, openSharedBrowser } from "../browser/shared.js";
import { readCalendarDay, readCalendarDayNoBrowser, type CalendarDay } from "../calendar/export.js";
import { loadIcalAddress } from "../calendar/ical.js";
import { loadMeetingRules } from "../calendar/meetings.js";
import { hasGoogleSession } from "../chat/browser.js";
import { myOpenTasks } from "../chat/dayMessages.js";
import { profileOrNull } from "../profile/auto.js";
import { describeRiporSession, loadRiporSession, resolveRiporSecretStore } from "../ripor/http/session.js";
import { holidayName } from "../ripor/holidays.js";
import { loadRiporJournal, riporJournalBlocksMutations } from "../ripor/journal.js";
import { classifyMonth, monthDays } from "../ripor/month.js";
import { workTimeZone } from "../planning/schedule.js";
import { expectedHoursForDate, isWorkday } from "../ripor/schedule.js";
import { resolveAzureAccess, whoAmI } from "./azureCmd.js";
import { applyPatExpiriesFromMail } from "./patMailCmd.js";
import { currentRiporProfile, openRiporHttpFresh } from "./riporHttp.js";
import type { Argv } from "./args.js";
import { printJson } from "./output.js";
import { errorLine } from "../security/redact.js";
import { todayYmd } from "../planning/dates.js";

export async function runAlerts(a: Argv, dataDir?: string): Promise<void> {
  const today = todayYmd();
  const now = new Intl.DateTimeFormat("en-GB", { timeZone: workTimeZone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const errores: Record<string, string> = {};
  const rp = await currentRiporProfile(dataDir);
  const laborableHoy = isWorkday(today) && !holidayName(today, rp?.extraHolidays);
  const wd = new Date(`${today}T12:00:00Z`).getUTCDay();
  const finJornada = rp ? (wd === 5 ? rp.schedule.friEnd : rp.schedule.monThuEnd) : undefined;
  // Avisar desde media hora antes del fin de la jornada.
  const finMenos30 = finJornada
    ? new Date(Date.UTC(2000, 0, 1, Number(finJornada.slice(0, 2)), Number(finJornada.slice(3)) - 30)).toISOString().slice(11, 16)
    : undefined;

  const riporJob = (async () => {
    if (!rp?.setupComplete) return undefined;
    const sesion = describeRiporSession(await loadRiporSession(await resolveRiporSecretStore())).present;
    const journal = riporJournalBlocksMutations(await loadRiporJournal(dataDir));
    if (!sesion) return { sesion, esperadoHoy: 0, diasPendientesMes: [], journalBloqueado: journal.reason };
    try {
      const { adapter } = await openRiporHttpFresh(rp);
      const days = monthDays(today.slice(0, 7)).filter((d) => d <= today);
      const reportedByDay: Record<string, number> = {};
      for (let i = 0; i < days.length; i += 6) {
        const chunk = days.slice(i, i + 6);
        const res = await Promise.all(chunk.map((d) => adapter.reportsForDate(d)));
        chunk.forEach((d, k) => (reportedByDay[d] = res[k].reduce((s, r) => s + (Number.isFinite(r.hours) ? r.hours : 0), 0)));
      }
      const month = classifyMonth({ monthYm: today.slice(0, 7), todayYmd: today, reportedByDay, schedule: rp.schedule, extraHolidays: rp.extraHolidays });
      return {
        sesion,
        reportadoHoy: reportedByDay[today] ?? 0,
        esperadoHoy: laborableHoy ? expectedHoursForDate(today, rp.schedule) : 0,
        diasPendientesMes: month.totales.diasPendientes,
        journalBloqueado: journal.reason,
      };
    } catch (e) {
      errores.ripor = errorLine(e, 160);
      return undefined;
    }
  })();

  const azureJob = (async () => {
    const reg = await loadAzureOrgs(dataDir);
    const profile = await profileOrNull(dataDir);
    // Cada token se prueba de verdad (connectionData): si falla, aviso alto.
    const pats = await Promise.all(
      reg.orgs.map(async (o) => {
        let funciona: boolean | undefined;
        try {
          const access = await resolveAzureAccess({ org: o.organizationUrl, dataDir });
          await whoAmI(access.organizationUrl, access.auth);
          funciona = true;
        } catch (e) {
          funciona = /AZURE_AUTH_INVALID|no válida|401/i.test(String((e as Error).message)) ? false : undefined;
        }
        return {
          organizacion: o.organizationUrl,
          vence: o.expiresOn ?? (reg.primary === o.organizationUrl ? profile?.patLifecycle?.expiresOn : undefined),
          funciona,
        };
      }),
    );
    let tareas: Array<{ id: number; titulo: string; desde?: string }> = [];
    let reglasSprint: Array<SprintFinding | HuCecoFinding> = [];
    try {
      const { organizationUrl, auth } = await resolveAzureAccess({ dataDir });
      // A la vez. Las reglas del área (sprint y Tasks sin sprint; HU: centro de costo) fallan por separado de las Tasks.
      const failed = (source: string) => (e: unknown) => {
        errores[source] = errorLine(e, 160);
        return [];
      };
      const [open, sprint, ceco] = await Promise.all([
        myOpenTasks({ organizationUrl, auth }),
        checkSprintRules({ organizationUrl, auth, todayYmd: today, extraHolidays: rp?.extraHolidays, leaderTags: await resolveLeaderTags(null, dataDir) }).then((r) => r.hallazgos, failed("sprint")),
        checkHuCeco({ organizationUrl, auth }).catch(failed("ceco")),
      ]);
      tareas = open.filter((t) => t.category === "InProgress").map((t) => ({ id: t.id, titulo: t.title, desde: t.stateChangedAt }));
      reglasSprint = [...sprint, ...ceco];
    } catch (e) {
      errores.azure = errorLine(e, 160);
    }
    return { pats, tareas, reglasSprint, conectada: reg.orgs.length > 0 };
  })();

  // Navegador: una sola sesión para Google + Calendar (en secuencia, mismo perfil). Espera a Ripor, que puede
  // abrir ese mismo perfil para renovar su sesión: dos procesos no pueden usarlo a la vez.
  const browserJob = riporJob.then(async () => {
    let google: boolean | undefined;
    let sinClasificar: number | undefined;
    let avisosAzure: Array<{ organization: string; expiresOn: string }> | undefined;
    // Una cuenta adicional que no se leyó: se dice cuál, y lo contado es de las demás.
    const count = (cal: CalendarDay) => {
      sinClasificar = cal.events.filter((e) => e.reunion === null && !e.allDay).length;
      for (const c of cal.cuentas ?? []) if (!c.ok) errores[`calendar ${c.cuenta}`] = `${c.cuenta}: ${c.motivo ?? "no se pudo leer"}`;
    };
    // Sin navegador (el chat de la web, que debe responder rápido): Calendar solo por iCal, si está conectada.
    if (a.has("--no-browser") || browserForbidden()) {
      try {
        const cal = await readCalendarDayNoBrowser({ dateYmd: today, dataDir, rules: await loadMeetingRules(dataDir) });
        if (cal) count(cal);
      } catch (e) {
        errores.calendar = errorLine(e, 160);
      }
      return { google, sinClasificar };
    }
    try {
      // Con la dirección iCal, Calendar no necesita el navegador: sin sesión de Google no hay aviso.
      const ical = await loadIcalAddress(await resolveRiporSecretStore()).catch(() => null);
      try {
        const ctx = await openSharedBrowser({ headless: true, dataDir });
        try {
          google = await hasGoogleSession(ctx);
        } finally {
          await ctx.close().catch(() => undefined);
        }
      } catch (e) {
        if (!ical) throw e;
      }
      if (google || ical) {
        const cal = await readCalendarDay({ dateYmd: today, dataDir, rules: await loadMeetingRules(dataDir) });
        count(cal);
      }
      if (ical && !google) google = undefined;
      if (google) {
        // Correos de Azure: completar vencimientos desconocidos y traer avisos "nearing expiration".
        const mail = await applyPatExpiriesFromMail(dataDir, undefined, { days: 14, max: 5 }).catch(() => undefined);
        avisosAzure = mail?.avisosDeAzure;
      }
    } catch (e) {
      errores.google = errorLine(e, 160);
    }
    return { google, sinClasificar, avisosAzure };
  });

  const [ripor, azure, browser] = await Promise.all([riporJob, azureJob, browserJob]);
  // Después de lo demás: un navegador que abrió este mismo comando no es huérfano.
  let huerfanos = 0;
  try {
    huerfanos = (await findOrphanBrowsers(dataDir)).length;
  } catch (e) {
    errores.procesos = errorLine(e, 160);
  }
  const alertas = buildAlerts({
    todayYmd: today,
    nowHHmm: now,
    laborableHoy,
    finJornadaHHmm: finMenos30,
    ripor,
    pats: azure.pats,
    avisosAzure: browser.avisosAzure,
    tareasEnCurso: azure.tareas,
    reglasSprint: azure.reglasSprint,
    diasEstancada: Number(a.arg("--stale-days") ?? 7),
    eventosSinClasificar: browser.sinClasificar,
    huerfanos,
    google: browser.google,
    sinConfigurar: [...(azure.conectada ? [] : (["azure"] as const)), ...(rp?.setupComplete ? [] : (["ripor"] as const))],
  });
  printJson({ fecha: today, hora: now, alertas, errores });
}
