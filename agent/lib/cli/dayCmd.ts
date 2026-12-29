/**
 * `linky day`: todo lo del día en UNA llamada para la IA (rápido y con menos errores):
 * jornada (laborable, horas Ripor, festivos), actividad Azure, Tasks abiertas, reuniones,
 * reportes Ripor existentes, borradores de inicio/cierre y siguientes pasos sugeridos.
 * Solo lectura. Cada sección falla por separado (`errores`) sin tumbar las demás: el día se arma con lo que sí
 * cargó y `fuentes` dice qué faltó.
 */
import { readDayActivity, type DayActivityReport } from "../azure/activity.js";
import { loadAzureOrgs } from "../azure/orgs.js";
import { googleFailureMessage, GoogleReadError } from "../browser/googleRead.js";
import { loadBridge } from "../google/bridge.js";
import { browserForbidden } from "../browser/shared.js";
import { readCalendarDay, type CalendarDay } from "../calendar/export.js";
import { mailDay, type AccountMail } from "../mail/accounts.js";
import { holidayName } from "../ripor/holidays.js";
import { loadMeetingRules } from "../calendar/meetings.js";
import { devDay, devView } from "./devCmd.js";
import { loadChatConfig } from "../chat/config.js";
import { deliveredOn, myOpenTasks, renderDayMessage, type TaskLine } from "../chat/dayMessages.js";
import { expectedHoursForDate, isWorkday } from "../ripor/schedule.js";
import { resolveAzureAccess } from "./azureCmd.js";
import { currentRiporProfile, futureDateBlocker, openRiporHttpFresh, requireRiporSetup } from "./riporHttp.js";
import { dateArg, type Argv } from "./args.js";
import { printJson } from "./output.js";
import { errorLine } from "../security/redact.js";
import { workTimeZone } from "../planning/schedule.js";

export async function runDay(a: Argv, dataDir?: string): Promise<void> {
  const dateYmd = dateArg(a);
  const errores: Record<string, string> = {};
  const [riporProfile, chatCfg, reg] = await Promise.all([currentRiporProfile(dataDir), loadChatConfig(dataDir), loadAzureOrgs(dataDir)]);
  const orgs = a.has("--all") ? reg.orgs.map((o) => o.organizationUrl) : [a.arg("--org") ?? reg.primary];

  // Azure, Ripor y Calendar en paralelo: el total ≈ la parte más lenta.
  const azureJob = (async () => {
    let open: TaskLine[] = [];
    let delivered: TaskLine[] = [];
    // Todas las organizaciones a la vez, y las Tasks abiertas sin esperar a la actividad del día.
    const reports = await Promise.all(
      orgs.map(async (org): Promise<(DayActivityReport & { organizationUrl: string }) | null> => {
        try {
          const { organizationUrl, auth } = await resolveAzureAccess({ org, dataDir });
          const main = organizationUrl === (reg.primary ?? organizationUrl) || orgs.length === 1;
          const [day, mine] = await Promise.all([readDayActivity({ organizationUrl, auth, dateYmd }), main ? myOpenTasks({ organizationUrl, auth }) : []]);
          if (main) {
            open = mine;
            delivered = await deliveredOn({ organizationUrl, auth, dateYmd, day });
          }
          return { organizationUrl, ...day };
        } catch (e) {
          errores[`azure ${org ?? ""}`.trim()] = errorLine(e, 200);
          return null;
        }
      }),
    );
    return { reports: reports.filter((r) => r !== null), open, delivered };
  })();

  const riporJob = (async () => {
    try {
      const { adapter } = await openRiporHttpFresh(requireRiporSetup(riporProfile));
      return await adapter.reportsForDate(dateYmd);
    } catch (e) {
      errores.ripor = errorLine(e, 200);
      return undefined;
    }
  })();

  // Calendar y correos comparten el perfil de navegador: van en secuencia dentro de este trabajo.
  // `null` = se intentó y faltó (distinto de "no hubo reuniones/correos").
  let mail: AccountMail[] | null | undefined;
  // De una cuenta adicional: lo demás sí cargó, así que la fuente queda parcial y se dice cuál faltó.
  let mailPartial = false;
  let googleSessionExpired = false;
  const calendarJob = (async () => {
    let cal: CalendarDay | null | undefined;
    if (!a.has("--no-calendar")) {
      try {
        cal = await readCalendarDay({ dateYmd, dataDir, rules: await loadMeetingRules(dataDir) });
        for (const c of cal.cuentas ?? []) if (!c.ok) errores[`calendar ${c.cuenta}`] = `${c.cuenta}: ${c.motivo ?? "no se pudo leer"}`;
      } catch (e) {
        errores.calendar = errorLine(e, 200);
        googleSessionExpired = e instanceof GoogleReadError && e.kind === "sesion";
        cal = null;
      }
    }
    if (a.has("--mail")) {
      if (googleSessionExpired && !(await loadBridge())) {
        // Misma sesión de Google: no gastar otra espera para saber lo mismo.
        errores.correos = googleFailureMessage("sesion", "Gmail");
        mail = null;
      } else {
        try {
          const r = await mailDay({ dateYmd, box: "sent", dataDir });
          mail = r.items;
          mailPartial = r.fallas.length > 0;
          for (const f of r.fallas) errores[`correos ${f.cuenta}`] = `${f.cuenta}: ${f.motivo}`;
        } catch (e) {
          errores.correos = errorLine(e, 200);
          googleSessionExpired ||= e instanceof GoogleReadError && e.kind === "sesion";
          mail = null;
        }
      }
    }
    return cal;
  })();

  const devJob = devDay(dateYmd, dataDir).catch((e) => {
    errores.desarrollo = errorLine(e, 200);
    return undefined;
  });

  const [azure, riporReports, calendar, dev] = await Promise.all([azureJob, riporJob, calendarJob, devJob]);

  const expected = expectedHoursForDate(dateYmd, riporProfile?.schedule);
  const reported = riporReports?.reduce((s, r) => s + (Number.isFinite(r.hours) ? r.hours : 0), 0);
  // Festivos: los del calendario de la persona y, si no se pudo leer, la lista de Colombia.
  const fallbackHoliday = holidayName(dateYmd, riporProfile?.extraHolidays);
  const holidays = calendar?.holidays.length ? calendar.holidays : fallbackHoliday ? [fallbackHoliday] : [];
  const workday = isWorkday(dateYmd) && !holidays.length;
  const tz = workTimeZone();

  // Qué fuentes alimentaron el día y cuáles faltaron.
  const azureFailed = Object.keys(errores).some((k) => k.startsWith("azure"));
  const fuentes: Record<string, string> = {
    azure: azureFailed ? (azure.reports.length ? "parcial" : "faltó") : "ok",
    ripor: errores.ripor ? "faltó" : "ok",
    calendar: calendar === undefined ? "omitida" : calendar === null ? "faltó" : calendar.cuentas?.some((c) => !c.ok) ? "parcial" : calendar.fuente === "vista del día" ? "vista del día (sin adjuntos ni Meet)" : "ok",
    desarrollo: errores.desarrollo ? "faltó" : "ok",
  };
  if (a.has("--mail")) fuentes.correos = mail === null ? "faltó" : mailPartial ? "parcial" : "ok";
  const faltaron = Object.entries(fuentes)
    .filter(([, v]) => v === "faltó" || v === "parcial")
    .map(([k]) => k);

  const pasos: string[] = [];
  if (googleSessionExpired) pasos.push(browserForbidden() ? "Google: conéctalo otra vez en Conectores › Google y vuelve a pedir el día." : "Google: la sesión venció. Ejecuta `npm run linky -- google login` y vuelve a pedir el día.");
  if (faltaron.length) pasos.push(`Día parcial: falta ${faltaron.join(", ")} (detalle en errores). Lo demás sí cargó.`);
  if (calendar?.aviso) pasos.push(calendar.aviso);
  const sinConectar = [...(reg.orgs.length ? [] : ["Azure"]), ...(riporProfile?.setupComplete ? [] : ["Ripor"])];
  if (sinConectar.length) pasos.push(`Falta conectar ${sinConectar.join(" y ")}: \`npm run linky -- doctor\` dice cómo.`);
  const future = futureDateBlocker(dateYmd);
  if (future) pasos.push(future);
  else if (!workday) pasos.push(holidays.length ? `Festivo (${holidays.join(", ")}): no reportar Ripor.` : "Fin de semana: no reportar Ripor.");
  else if (riporReports && reported !== undefined && reported < expected) {
    pasos.push(
      `Ripor: faltan ${expected - reported} h. Redactar descripción breve (50–500) desde azure.actividad y preguntar evidencia (preferir la HU padre). ` +
        `Luego: ripor preview --date ${dateYmd} --notes "…" --evidence <url> --sustained <horas sustentadas>`,
    );
  } else if (riporReports) pasos.push("Ripor: el día ya está completo.");
  if (chatCfg) pasos.push("Chat: mostrar borrador de inicio o cierre y enviar solo con aprobación (chat draft --inicio|--cierre → chat send).");

  const out = {
    fecha: dateYmd,
    zonaHoraria: tz,
    jornada: { laborable: workday, horasRipor: expected, festivos: holidays },
    azure: {
      organizaciones: azure.reports.map((r) => ({
        organizacion: r.organizationUrl,
        horasCompletadas: r.completedWorkHours,
        actividad: r.items.map((i) => ({
          id: i.id,
          titulo: i.title,
          tipo: i.type,
          proyecto: i.project,
          estado: i.state,
          cambiosDeEstado: i.stateChanges,
          horas: i.completedWorkDelta,
          creadaEseDia: i.createdToday,
          url: i.url,
        })),
      })),
      tareasAbiertas: azure.open.map((t) => ({ id: t.id, titulo: t.title, estado: t.state, url: t.url })),
      entregadas: azure.delivered.map((t) => ({ id: t.id, titulo: t.title, estado: t.state })),
    },
    fuentes,
    // Solo confirmadas cuentan como reuniones de trabajo; las sin confirmar se preguntan. null = Calendar faltó.
    reuniones: calendar === null ? null : (calendar?.events ?? []).filter((e) => e.reunion !== false).map((e) => ({
      hora: e.allDay ? "todo el día" : `${e.start}-${e.end}`,
      titulo: e.title,
      confirmada: e.reunion === true,
      minutos: e.minutes,
      respuesta: e.myResponse,
      meet: e.meetUrl,
      cuentas: e.cuentas,
      evidencias: e.attachments.map((x) => ({ tipo: x.mime, titulo: x.title, url: x.url })),
    })),
    desarrollo: dev ? devView(dev, azure.reports.flatMap((r) => r.items.map((i) => i.id))) : undefined,
    correosEnviados: mail ? mail.map((m) => ({ hora: m.time, asunto: m.subject, para: m.people, enlace: m.url, cuenta: m.cuenta })) : mail,
    ripor: riporReports
      ? {
          reportado: reported,
          esperado: expected,
          reportes: riporReports.map((r) => ({ id: r.id, horas: r.hours, descripcion: r.description, evidencia: r.evidence })),
        }
      : null,
    chat: chatCfg
      ? {
          destino: chatCfg.target.title ?? chatCfg.target.url,
          borradorInicio: renderDayMessage("inicio", { dateYmd, tareas: azure.open }, chatCfg.templates, chatCfg.maxChars),
          borradorCierre: renderDayMessage(
            "cierre",
            { dateYmd, entregadas: azure.delivered, en_curso: azure.open.filter((t) => t.category === "InProgress") },
            chatCfg.templates,
            chatCfg.maxChars,
          ),
        }
      : null,
    siguientesPasos: pasos,
    errores,
  };
  printJson(out);
}
