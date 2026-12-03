/**
 * Informes de solo lectura del sprint:
 *   `report hours`: horas por día, Azure DevOps contra Ripor y contra la jornada. Si Ripor no carga, sale con Azure
 *   y `errores` dice por qué.
 *   `report rules`: cumplimiento de cada regla del área (E5, A4, E8, A7, MISMO_DIA, TARGET_SPRINT, ENTREGA_REAL, CECO)
 *   con lo afectado y el arreglo. Cada fuente falla por separado.
 */
import { checkHuCeco, type HuCecoFinding } from "../azure/cecoHus.js";
import { createFakeAzure, DEMO_ORG } from "../azure/fakeHttp.js";
import { readSprintHours } from "../azure/sprintHours.js";
import { checkSprintRules, type SprintRulesReport } from "../azure/sprintRules.js";
import { buildHoursReport, daysInRange } from "../report/hours.js";
import { buildRulesReport } from "../report/rules.js";
import { assertYmd, todayYmd } from "../planning/dates.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import { DEFAULT_RIPOR_SCHEDULE } from "../ripor/types.js";
import { errorLine } from "../security/redact.js";
import { resolveAzureAccess } from "./azureCmd.js";
import type { Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";
import { openRiporHttpFresh, requireRiporSetup } from "./riporHttp.js";

const USAGE = `linky report <hours|rules>
  hours [--sprint <nombre o ruta>] [--org <url>]   horas del sprint por día: Azure, Ripor, jornada y diferencias (por defecto, el sprint actual)
  rules [--sprint <nombre o ruta>] [--org <url>]   cumplimiento de cada regla del área (cumple / no cumple), lo afectado y el arreglo
        --mock [--today YYYY-MM-DD]: Azure simulado (sin red)`;

/** `report rules`: cada regla del área con su estado sobre el sprint (por defecto el actual). Solo lectura. */
async function runRulesReport(a: Argv, dataDir?: string): Promise<void> {
  const mock = a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock";
  const access = mock ? { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: createFakeAzure().fetch } : await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  // --today solo en --mock: fija "hoy" para probar sin depender del calendario real.
  const today = mock && a.arg("--today") ? assertYmd(a.arg("--today")!, "--today") : todayYmd();
  const extraHolidays = (await loadRiporProfile(dataDir))?.extraHolidays;
  const base = { organizationUrl: access.organizationUrl, auth: access.auth, fetchImpl: "fetchImpl" in access ? access.fetchImpl : undefined };
  const errores: Record<string, string> = {};

  let sprintRules: SprintRulesReport | null = null;
  let ceco: HuCecoFinding[] | null = null;
  await Promise.all([
    checkSprintRules({ ...base, todayYmd: today, sprint: a.arg("--sprint"), extraHolidays })
      .then((r) => (sprintRules = r))
      .catch((e: unknown) => (errores.sprint = errorLine(e, 200))),
    checkHuCeco(base)
      .then((r) => (ceco = r))
      .catch((e: unknown) => (errores.ceco = errorLine(e, 200))),
  ]);
  const sr = sprintRules as SprintRulesReport | null;
  const report = buildRulesReport({ hallazgos: sr?.hallazgos ?? [], sprints: sr ? sr.sprints : null, ceco, errores });
  const pendientes = report.reglas.filter((r) => r.estado === "no cumple");
  printJson({
    ...(mock ? { modo: "mock" } : {}),
    organizacion: access.organizationUrl,
    hoy: today,
    sprints: sr?.sprints.map(({ entregaReal: _e, ...s }) => s) ?? [],
    cumpleTodo: report.cumpleTodo,
    resumen: report.resumen,
    reglas: report.reglas,
    avisos: sr?.avisos ?? [],
    ...(Object.keys(errores).length ? { errores } : {}),
    ...(pendientes.length ? { siguiente: `Reglas por corregir: ${pendientes.map((r) => r.codigo).join(", ")}. Cada una trae su arreglo; toda escritura va con vista previa y aprobación.` } : {}),
  });
}

/** Horas reportadas en Ripor por día, de `days` (lecturas de a 6). */
async function riporHoursByDay(days: string[], dataDir?: string): Promise<Record<string, number>> {
  const profile = requireRiporSetup(await loadRiporProfile(dataDir));
  const { adapter } = await openRiporHttpFresh(profile);
  const out: Record<string, number> = {};
  for (let i = 0; i < days.length; i += 6) {
    const chunk = days.slice(i, i + 6);
    const res = await Promise.all(chunk.map((d) => adapter.reportsForDate(d)));
    chunk.forEach((d, k) => (out[d] = res[k].reduce((s, r) => s + (Number.isFinite(r.hours) ? r.hours : 0), 0)));
  }
  return out;
}

export async function runReportCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "rules") return runRulesReport(a, dataDir);
  if (sub !== "hours") return printUsage(USAGE, sub);
  const today = todayYmd();
  const sprintArg = a.arg("--sprint");
  const access = await resolveAzureAccess({ org: a.arg("--org"), dataDir });

  let azure;
  try {
    azure = await readSprintHours({ organizationUrl: access.organizationUrl, auth: access.auth, todayYmd: today, sprint: sprintArg });
  } catch (e) {
    throw new LinkyError(`No se pudo leer el sprint en Azure: ${errorLine(e, 200)}`, "npm run linky -- doctor");
  }

  const { start, finish } = azure.sprint;
  const errores: Record<string, string> = {};
  const riporProfile = await loadRiporProfile(dataDir);
  const riporByDay = await riporHoursByDay(daysInRange(start, finish < today ? finish : today), dataDir).catch((e: unknown) => {
    errores.ripor = errorLine(e, 200);
    return null;
  });

  const core = buildHoursReport({
    start,
    finish,
    todayYmd: today,
    azureByDay: azure.azureByDay,
    riporByDay,
    schedule: riporProfile?.schedule,
    extraHolidays: riporProfile?.extraHolidays,
  });
  const avisos = [...azure.avisos];
  if (errores.ripor) avisos.push(`Sin Ripor no se puede comparar con Azure: ${errores.ripor}`);
  const schedule = riporProfile?.schedule ?? DEFAULT_RIPOR_SCHEDULE;

  printJson({
    persona: azure.user,
    organizacion: access.organizationUrl,
    sprint: { nombre: azure.sprint.name, proyecto: azure.sprint.project, inicio: start, fin: finish },
    hoy: today,
    jornada: { lunesAJueves: schedule.expectedHoursMonThu, viernes: schedule.expectedHoursFriday },
    ...core,
    tasks: azure.tasks,
    sprintsDisponibles: azure.sprintsDisponibles,
    fuentes: { azure: true, ripor: riporByDay !== null },
    ...(Object.keys(errores).length ? { errores } : {}),
    avisos,
    ...(core.diasConDiferencias.length ? { siguiente: `Días por revisar: ${core.diasConDiferencias.join(", ")}. Para Ripor: npm run linky -- ripor preview --auto --date <día>` } : {}),
  });
}
