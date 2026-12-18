/**
 * Informes de solo lectura del sprint:
 *   `report hours`: horas por día, Azure DevOps contra Ripor y contra la jornada. Si Ripor no carga, sale con Azure
 *   y `errores` dice por qué.
 *   `report rules`: cumplimiento de cada regla del área (AREA_RULES) con lo afectado y el arreglo. Cada fuente falla
 *   por separado.
 *   `report team-review`: la «Revisión Azure» de todo el equipo (líder y admin), con el texto de cada mensaje listo
 *   para Chat. No publica nada.
 */
import { checkHuCeco, type HuCecoFinding } from "../azure/cecoHus.js";
import { createFakeAzure, DEMO_ORG, DEMO_TODAY } from "../azure/fakeHttp.js";
import { mapLimited } from "../azure/http.js";
import { readSprintHours } from "../azure/sprintHours.js";
import { writeScope, type WriteScope } from "../azure/scope.js";
import { checkSprintRules, type SprintRulesReport } from "../azure/sprintRules.js";
import { cachedTeamReview, reviewMessages } from "../azure/teamReview.js";
import { workTimeZone } from "../planning/schedule.js";
import { loadProfile } from "../profile/store.js";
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

const USAGE = `linky report <hours|rules|team-review>
  hours [--sprint <nombre o ruta>] [--org <url>]   horas del sprint por día: Azure, Ripor, jornada y diferencias (por defecto, el sprint actual)
  rules [--sprint <nombre o ruta>] [--org <url>] [--leader-tags "A,B"]   cumplimiento de cada regla del área (cumple / no cumple), lo afectado y el arreglo
        --mock [--today YYYY-MM-DD]: Azure simulado (sin red)
  team-review [--leader-tags "A,B"] [--project <proyecto del área>] [--sprint <nombre>] [--tag <etiqueta>] [--people a@x,b@x]
        [--exclude a@x,…] [--no-azure-team] [--date YYYY-MM-DD | --as-of YYYY-MM-DDTHH:mm] [--fresh] [--org <url>] [--mock]
        Con un día pasado, Azure como estaba ese día a las 11:00 de Colombia (--as-of: a otra hora)
        «Revisión Azure» de todo el equipo (líder y admin): por persona y proyecto, «Listas para cerrar» por líder y el
        texto de cada mensaje listo para Chat. Solo lectura; no publica nada`;

const list = (v: string | undefined) =>
  (v ?? "")
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * Etiquetas de líder válidas del área (regla E7): --leader-tags, la lista del administrador (web, en LINKY_ACCESS), las
 * etiquetas de líder que conoce el rol o, sin nada de eso, la etiqueta del líder del perfil de la persona.
 */
export async function resolveLeaderTags(a: Argv | null, dataDir?: string, scope: WriteScope | null = writeScope()): Promise<string[]> {
  const asked = list(a?.arg("--leader-tags"));
  if (asked.length) return asked;
  if (scope?.leaderTags?.length) return scope.leaderTags;
  const known = [...(scope?.teamTag ? [scope.teamTag] : []), ...(scope?.tags ?? [])];
  if (known.length) return [...new Set(known)];
  const tag = (await loadProfile(dataDir).catch(() => null))?.responsibility?.responsibleTag?.trim();
  return tag ? [tag] : [];
}

/** Hora a la que el área publica la revisión del día: el corte de una revisión de un día pasado. */
const REVIEW_HOUR = "11:00";

/** Instante (ISO) de una fecha y hora de la zona de la jornada, al final de ese minuto. */
function zonedIso(ymd: string, hhmm: string): string {
  const guess = Date.parse(`${ymd}T${hhmm}:59Z`);
  const wall = new Intl.DateTimeFormat("sv-SE", { timeZone: workTimeZone(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(guess);
  return new Date(guess - (Date.parse(`${wall.replace(" ", "T")}Z`) - guess)).toISOString();
}

/** `report team-review`: la revisión de todo el equipo, sin publicar. */
async function runTeamReview(a: Argv, dataDir?: string): Promise<void> {
  const scope = writeScope();
  if (scope?.role === "usuario") throw new LinkyError("La revisión del equipo es de los roles líder y admin.");
  const mock = a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock";
  // Una revisión de un día pasado ve Azure como estaba a la hora en que el área la publica (11:00 de Colombia) o a la de
  // --as-of: sin hechos posteriores.
  const asOfArg = a.arg("--as-of");
  if (asOfArg && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(asOfArg)) throw new LinkyError(`--as-of inválido: ${asOfArg} (formato YYYY-MM-DD o YYYY-MM-DDTHH:mm, hora de Colombia).`);
  const today = assertYmd(asOfArg?.slice(0, 10) ?? a.arg("--date") ?? a.arg("--today") ?? (mock ? DEMO_TODAY : todayYmd()), "--date");
  const asOf = mock ? undefined : asOfArg ? zonedIso(today, asOfArg.slice(11) || REVIEW_HOUR) : today < todayYmd() ? zonedIso(today, REVIEW_HOUR) : undefined;
  let onlyTag = a.arg("--tag")?.trim();
  let people = list(a.arg("--people"));
  if (scope?.role === "lider") {
    // Un líder revisa su equipo: quienes llevan su etiqueta y las personas a su cargo.
    if (!scope.teamTag) throw new LinkyError("No tienes etiqueta de equipo: pídele al admin que te la ponga en Personas.");
    if (onlyTag && onlyTag.toLowerCase() !== scope.teamTag.toLowerCase()) throw new LinkyError(`Solo revisas tu equipo (${scope.teamTag}).`);
    onlyTag = scope.teamTag;
    people = [...new Set([...people, ...scope.team])];
  }
  const leaderTags = mock && !a.arg("--leader-tags") ? ["Equipo Datos"] : await resolveLeaderTags(a, dataDir, scope);
  if (!leaderTags.length) throw new LinkyError("Falta la lista de etiquetas de líder del área.", 'npm run linky -- report team-review --leader-tags "NOMBRE LÍDER,OTRO LÍDER"');
  const access = mock ? { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: createFakeAzure().fetch } : await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  const extraHolidays = (await loadRiporProfile(dataDir))?.extraHolidays;
  const review = await cachedTeamReview({
    organizationUrl: access.organizationUrl,
    auth: access.auth,
    fetchImpl: "fetchImpl" in access ? access.fetchImpl : undefined,
    todayYmd: today,
    leaderTags,
    extraHolidays,
    areaProject: a.arg("--project") ?? scope?.review?.project,
    sprint: a.arg("--sprint"),
    onlyTag,
    people,
    exclude: a.has("--exclude") ? list(a.arg("--exclude")) : (scope?.review?.exclude ?? []),
    azureTeam: !a.has("--no-azure-team"),
    ...(asOf ? { asOf } : {}),
    dataDir,
    force: a.has("--fresh"),
  });
  const mensajes = reviewMessages(review);
  printJson({
    ...(mock ? { modo: "mock" } : {}),
    organizacion: access.organizationUrl,
    ...(asOf ? { corte: asOf } : {}),
    ...review,
    mensajes,
    publicacion: "Vista previa: Linky no la publica todavía. Cada mensaje trae su texto exacto para Chat.",
  });
}

/** `report rules`: cada regla del área con su estado sobre el sprint (por defecto el actual). Solo lectura. */
async function runRulesReport(a: Argv, dataDir?: string): Promise<void> {
  const mock = a.has("--mock") || process.env.LINKY_AZURE_MODE === "mock";
  const access = mock ? { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: createFakeAzure().fetch } : await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  // --today solo en --mock: fija "hoy" para probar sin depender del calendario real.
  const today = mock && a.arg("--today") ? assertYmd(a.arg("--today")!, "--today") : todayYmd();
  const extraHolidays = (await loadRiporProfile(dataDir))?.extraHolidays;
  const leaderTags = await resolveLeaderTags(a, dataDir);
  const base = { organizationUrl: access.organizationUrl, auth: access.auth, fetchImpl: "fetchImpl" in access ? access.fetchImpl : undefined };
  const errores: Record<string, string> = {};

  let sprintRules: SprintRulesReport | null = null;
  let ceco: HuCecoFinding[] | null = null;
  await Promise.all([
    checkSprintRules({ ...base, todayYmd: today, sprint: a.arg("--sprint"), extraHolidays, leaderTags })
      .then((r) => (sprintRules = r))
      .catch((e: unknown) => (errores.sprint = errorLine(e, 200))),
    checkHuCeco(base)
      .then((r) => (ceco = r))
      .catch((e: unknown) => (errores.ceco = errorLine(e, 200))),
  ]);
  const sr = sprintRules as SprintRulesReport | null;
  const report = buildRulesReport({ hallazgos: sr?.hallazgos ?? [], sprints: sr ? sr.sprints : null, ceco, errores, sinEvaluar: sr?.sinEvaluar });
  const pendientes = report.reglas.filter((r) => r.estado === "no cumple" && r.nivel !== "info");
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

/** Días de Ripor que se leen a la vez. */
const RIPOR_PARALLEL = 6;

type RiporAdapter = Awaited<ReturnType<typeof openRiporHttpFresh>>["adapter"];

/** Abre Ripor (sesión comprobada o renovada); va a la par con la lectura de Azure. */
async function openRipor(dataDir?: string): Promise<RiporAdapter> {
  const profile = requireRiporSetup(await loadRiporProfile(dataDir));
  return (await openRiporHttpFresh(profile)).adapter;
}

/** Horas reportadas en Ripor por día, de `days` (de a RIPOR_PARALLEL). */
async function riporHoursByDay(adapter: RiporAdapter, days: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const res = await mapLimited(days, (d) => adapter.reportsForDate(d), RIPOR_PARALLEL);
  days.forEach((d, k) => (out[d] = res[k].reduce((s, r) => s + (Number.isFinite(r.hours) ? r.hours : 0), 0)));
  return out;
}

export async function runReportCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "rules") return runRulesReport(a, dataDir);
  if (sub === "team-review") return runTeamReview(a, dataDir);
  if (sub !== "hours") return printUsage(USAGE, sub);
  const today = todayYmd();
  const sprintArg = a.arg("--sprint");
  const access = await resolveAzureAccess({ org: a.arg("--org"), dataDir });

  // Ripor se abre ya y sus días se leen apenas Azure dice las fechas del sprint, mientras Azure lee el historial de las Tasks.
  const errores: Record<string, string> = {};
  const ripor = openRipor(dataDir);
  ripor.catch(() => undefined);
  let riporJob: Promise<Record<string, number> | null> | undefined;
  const readRipor = (start: string, finish: string) =>
    ripor
      .then((adapter) => riporHoursByDay(adapter, daysInRange(start, finish < today ? finish : today)))
      .catch((e: unknown) => {
        errores.ripor = errorLine(e, 200);
        return null;
      });

  let azure;
  try {
    azure = await readSprintHours({ organizationUrl: access.organizationUrl, auth: access.auth, todayYmd: today, sprint: sprintArg, onSprint: (s) => (riporJob = readRipor(s.start, s.finish)) });
  } catch (e) {
    await Promise.allSettled([ripor, riporJob]); // nada de Ripor queda a medias al salir
    throw new LinkyError(`No se pudo leer el sprint en Azure: ${errorLine(e, 200)}`, "npm run linky -- doctor");
  }

  const { start, finish } = azure.sprint;
  const riporProfile = await loadRiporProfile(dataDir);
  const riporByDay = await (riporJob ?? readRipor(start, finish));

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
