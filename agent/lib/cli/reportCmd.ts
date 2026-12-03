/**
 * `report hours`: horas del sprint por día, Azure DevOps contra Ripor y contra la jornada (solo lectura).
 * Si Ripor no carga, el informe sale con Azure y `errores` dice por qué.
 */
import { readSprintHours } from "../azure/sprintHours.js";
import { buildHoursReport, daysInRange } from "../report/hours.js";
import { todayYmd } from "../planning/dates.js";
import { loadRiporProfile } from "../ripor/profileStore.js";
import { DEFAULT_RIPOR_SCHEDULE } from "../ripor/types.js";
import { errorLine } from "../security/redact.js";
import { resolveAzureAccess } from "./azureCmd.js";
import type { Argv } from "./args.js";
import { LinkyError, printJson, printUsage } from "./output.js";
import { openRiporHttpFresh, requireRiporSetup } from "./riporHttp.js";

const USAGE = `linky report <hours>
  hours [--sprint <nombre o ruta>] [--org <url>]   horas del sprint por día: Azure, Ripor, jornada y diferencias (por defecto, el sprint actual)`;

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
