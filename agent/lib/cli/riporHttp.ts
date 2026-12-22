/**
 * Comandos Ripor en modo HTTP: login (una vez), sesión, catálogo, listado, reconcile
 * y construcción de draft por flags. Las mutaciones siguen pasando por preview+apply del núcleo.
 */
import path from "node:path";
import type { RiporUiAdapter } from "../browser/adapter.js";
import { browserForbidden } from "../browser/shared.js";
import { createMockRiporUiAdapter } from "../browser/adapter.js";
import { todayYmd } from "../planning/dates.js";
import { linkyDataDir } from "../security/paths.js";
import { loadOrEmptyRiporProfile, loadRiporProfile, saveRiporProfile } from "../ripor/profileStore.js";
import { EXTRA } from "../ripor/policy.js";
import { expectedHoursForDate, isWorkday, riporDayLimit } from "../ripor/schedule.js";
import { assignedOn, projectOfReport, resolveProject, type RiporProjectReader } from "../ripor/projects.js";
import { loadRiporJournal, reconcileRiporJournalEntry } from "../ripor/journal.js";
import { readHiddenPrompt } from "../security/hiddenInput.js";
import { errorLine } from "../security/redact.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import { argvHelpers, dateArg, type Argv } from "./args.js";
import { LinkyError, printJson } from "./output.js";
import type { RiporDayPart } from "../ripor/day.js";
import type { DayTask } from "../ripor/suggest.js";
import { buildRiporProfileFromSetup, emptyRiporProfile, type RiporSetupInput } from "../ripor/setup.js";
import type {
  RiporAreaProject,
  RiporCoverageProof,
  RiporDraftFields,
  RiporProfile,
  RiporTaskOption,
  RiporTransportOption,
} from "../ripor/types.js";
import {
  clearRiporSession,
  createRiporHttpClient,
  describeRiporSession,
  extractAuthCookiesFromPaste,
  KNOWN_RIPOR_TRANSPORTS,
  loadRiporSession,
  openRiporHttp,
  resolveRiporSecretStore,
  RIPOR_EXPECT_EMAIL_ENV,
  RIPOR_SESSION_INPUT_ENV,
  saveRiporSession,
  RiporSessionExpiredError,
  type RiporCatalog,
  type RiporSession,
} from "../ripor/http/index.js";

export type RiporDraftPayload = {
  op?: "create" | "update" | "delete";
  dateYmd: string;
  draft?: RiporDraftFields;
  reportId?: string;
  activitiesCoverFullDay?: boolean;
  sustainedActivityHours?: number;
  coverageProof?: RiporCoverageProof;
};

/** Perfil de Ripor listo para reportar (ver currentRiporProfile). */
export function requireRiporSetup(profile: RiporProfile | null): RiporProfile {
  if (!profile?.setupComplete) {
    throw new LinkyError("Falta el proyecto de área de Ripor: Linky lo toma, con la tarea y el transporte, de tu último día reportado al conectar Ripor; si no tienes reportes, los eliges tú.", "npm run linky -- ripor login");
  }
  return profile;
}

export function futureDateBlocker(dateYmd: string, now = new Date()): string | undefined {
  const today = todayYmd(now);
  return dateYmd > today ? `Fecha futura ${dateYmd} (hoy en la zona de la jornada: ${today}): no se reportan horas por adelantado.` : undefined;
}

type MockReports = Record<string, Array<{ id: string; hours: number; summary?: string }>>;
type MockRiporState = { existing?: MockReports; nextId?: number; applyError?: string; projects?: RiporCatalog["areaProjects"] };

/**
 * Ripor simulado (`--mock` o LINKY_RIPOR_MODE=mock): nunca toca Ripor real. Con LINKY_RIPOR_MOCK_STATE=<archivo.json>
 * sus reportes viven en ese archivo de un proceso a otro (preview y apply de punta a punta) y `applyError` simula un
 * guardado incierto; sin él, cada proceso parte de `seed`.
 */
export async function mockRiporAdapter(seed?: { existing?: MockReports }): Promise<RiporUiAdapter> {
  const file = process.env.LINKY_RIPOR_MOCK_STATE;
  if (!file) return createMockRiporUiAdapter(seed);
  const state = await readJsonFileOr<MockRiporState>(file, {});
  const existing = state.existing ?? {};
  let nextId = state.nextId ?? 1;
  const adapter = createMockRiporUiAdapter({ existing: structuredClone(existing), nextId });
  return {
    ...adapter,
    async applyUiAction(action) {
      if (state.applyError) throw new Error(state.applyError);
      const r = await adapter.applyUiAction(action);
      if (r.ok) {
        existing[action.dateYmd] = (await adapter.listReportsForDate(action.dateYmd)).map(({ id, hours, summary }) => ({ id, hours, summary }));
        if (action.op === "create") nextId++;
        await writePrivateJson(file, { ...state, existing, nextId });
      }
      return r;
    },
  };
}

/** Lo que hace falta para saber en qué proyecto va un reporte (en las pruebas, `projects` del archivo de estado). */
async function projectReader(adapter: RiporUiAdapter): Promise<RiporProjectReader> {
  if ("catalog" in adapter && "reportsForDate" in adapter) return adapter as unknown as RiporProjectReader;
  const file = process.env.LINKY_RIPOR_MOCK_STATE;
  const state = file ? await readJsonFileOr<MockRiporState>(file, {}) : {};
  return { catalog: async () => ({ areaProjects: state.projects ?? [] }), reportsForDate: async () => [] };
}

const recentDays = (dateYmd: string, n = 42) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${dateYmd}T12:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10));

/**
 * El perfil con el proyecto de este reporte: el que pidió la persona, el del reporte que se edita o el de siempre.
 */
export async function profileForReport(adapter: RiporUiAdapter, profile: RiporProfile, opts: { project?: string; dateYmd: string; reportId?: string }): Promise<{ profile: RiporProfile; error?: string }> {
  const reader = await projectReader(adapter);
  if (opts.project) {
    const r = await resolveProject(opts.project, profile, reader, opts.dateYmd, recentDays(opts.dateYmd));
    return "error" in r ? { profile, error: r.error } : { profile: { ...profile, areaProject: r.project } };
  }
  const editing = opts.reportId ? (await reader.reportsForDate(opts.dateYmd)).find((r) => r.id === opts.reportId) : undefined;
  const own = editing && projectOfReport(editing);
  return { profile: own ? { ...profile, areaProject: own } : profile };
}

/** Los proyectos de Ripor que la persona tiene asignados ese día y qué parte de la jornada le toca en cada uno. */
export async function riporAssignments(adapter: RiporUiAdapter, profile: RiporProfile, dateYmd: string): Promise<Array<{ proyecto: string; dedicacion: number; horas: number; habitual?: true }>> {
  const list = assignedOn((await (await projectReader(adapter)).catalog()).areaProjects, dateYmd);
  const day = expectedHoursForDate(dateYmd, profile.schedule);
  return list.map((p) => ({ proyecto: p.label, dedicacion: Math.round(p.dedication! * 100), horas: Math.round(day * p.dedication! * 100) / 100, ...(p.label === profile.areaProject?.label ? { habitual: true as const } : {}) }));
}

export type RiporPartInput = { proyecto?: string; horas?: number; notas?: string; evidencia?: string | string[]; tarea?: string; transporte?: string };

/** `--partes`: el día repartido en varios reportes, cada uno en su proyecto. */
export async function riporParts(raw: unknown, a: Argv, adapter: RiporUiAdapter, profile: RiporProfile, dateYmd: string): Promise<{ parts: RiporDayPart[]; errors: string[] }> {
  if (!Array.isArray(raw) || !raw.length || raw.length > 10) throw new LinkyError("partes es una lista de 1 a 10 reportes: [{proyecto, horas, notas, evidencia}].");
  const errors: string[] = [];
  const parts: RiporDayPart[] = [];
  for (const [i, p] of (raw as RiporPartInput[]).entries()) {
    const { profile: own, error } = await profileForReport(adapter, profile, { project: p?.proyecto?.trim(), dateYmd });
    if (error) errors.push(error);
    if (!Number.isFinite(Number(p?.horas)) || Number(p?.horas) <= 0) errors.push(`Reporte ${i + 1}: faltan sus horas.`);
    parts.push({
      areaProject: own.areaProject!,
      fields: fillDraftDefaults(
        {
          dateYmd,
          areaProjectLabel: "",
          taskLabel: p?.tarea ?? "",
          hours: Number(p?.horas),
          description: p?.notas ?? "",
          evidenceUrls: [p?.evidencia ?? []].flat().filter(Boolean),
          transportLabel: p?.transporte ?? a.arg("--transporte") ?? "",
          transportIsDailyOverride: Boolean(p?.transporte ?? a.arg("--transporte")),
        },
        own,
      ),
    });
  }
  // Con un solo enlace para el día, sustenta todos los reportes: la vista previa lo muestra en cada uno.
  const shared = [...new Set([...a.all("--evidence"), ...parts.flatMap((p) => p.fields.evidenceUrls)])];
  if (shared.length === 1) for (const p of parts) if (!p.fields.evidenceUrls.length) p.fields.evidenceUrls = shared;
  return { parts, errors };
}

export async function riporAdapterFor(profile: RiporProfile, mock: boolean): Promise<RiporUiAdapter> {
  if (mock) return mockRiporAdapter();
  return (await openRiporHttpFresh(profile)).adapter;
}

/**
 * Abre Ripor por HTTP y, si la sesión venció, la renueva SIN ventana con la sesión de Google
 * del perfil compartido de Linky; si eso no alcanza, pide `ripor login`.
 */
export async function openRiporHttpFresh(profile: RiporProfile) {
  const store = await resolveRiporSecretStore();
  try {
    const h = await openRiporHttp(profile, { store });
    await h.client.getPageData();
    return h;
  } catch (e) {
    const expired = e instanceof RiporSessionExpiredError || /No hay sesión Ripor/.test(String((e as Error).message));
    if (!expired || process.env.LINKY_RIPOR_COOKIE) throw e;
    if (browserForbidden()) throw new LinkyError(e instanceof RiporSessionExpiredError ? "Tu sesión de Ripor venció: vuelve a conectarla en Conectores › Ripor." : "Ripor no está conectado: conéctalo en Conectores › Ripor.");
    process.stderr.write("Sesión de Ripor vencida: renovando sin ventana con tu sesión de Google…\n");
    const { loginRiporWithBrowser } = await import("../ripor/http/login.js");
    const cookies = await loginRiporWithBrowser({ headlessOnly: true });
    await saveRiporSession({ cookies, savedAt: new Date().toISOString(), source: "refresh" }, store);
    return openRiporHttp(profile, { store });
  }
}

/** Completa labels faltantes del draft con los defaults del perfil (proyecto área, tarea, transporte). */
export function fillDraftDefaults(draft: RiporDraftFields, profile: RiporProfile): RiporDraftFields {
  return {
    ...draft,
    areaProjectLabel: draft.areaProjectLabel || profile.areaProject?.label || "",
    taskLabel: draft.taskLabel || profile.defaultTaskLabel,
    transportLabel: draft.transportLabel || profile.defaultTransport?.label || "",
    transportIsDailyOverride:
      draft.transportIsDailyOverride ?? (Boolean(draft.transportLabel) && draft.transportLabel !== profile.defaultTransport?.label),
  };
}

/**
 * Draft por flags (sin JSON) para que la IA sea rápida:
 *   --date --notes --evidence (repetible) --hours --sustained --under-hours "motivo" --transporte --task --update <id>
 */
export function draftPayloadFromFlags(a: Argv, profile: RiporProfile, now = new Date()): RiporDraftPayload {
  const dateYmd = dateArg(a, now);
  const expected = expectedHoursForDate(dateYmd, profile.schedule);
  const hours = a.arg("--hours") !== undefined ? Number(a.arg("--hours")) : expected;
  const underReason = a.arg("--under-hours");
  if (underReason !== undefined && a.arg("--hours") === undefined) {
    throw new Error("--under-hours requiere --hours explícito (petición limitada a fecha + cantidad).");
  }
  const transport = a.arg("--transporte");
  const draft = fillDraftDefaults(
    {
      dateYmd,
      areaProjectLabel: "",
      taskLabel: a.arg("--task") ?? "",
      hours,
      description: a.arg("--notes") ?? "",
      evidenceUrls: a.all("--evidence"),
      transportLabel: transport ?? "",
      transportIsDailyOverride: Boolean(transport) && transport !== profile.defaultTransport?.label,
      explicitUnderHoursRequest:
        underReason !== undefined ? { dateYmd, hours, reason: underReason || undefined } : undefined,
    },
    profile,
  );
  const sustained = a.arg("--sustained");
  return {
    op: a.arg("--update") ? "update" : "create",
    dateYmd,
    draft,
    reportId: a.arg("--update"),
    coverageProof:
      sustained !== undefined
        ? { sustainedActivityHours: Number(sustained), coversDraftDedication: true, source: "azure_confirmed" }
        : undefined,
  };
}

/** Solo se guarda una sesión que Ripor acepta; si al leerla la renovó, queda la renovada. */
async function verifiedSession(session: RiporSession): Promise<RiporSession> {
  const expected = process.env[RIPOR_EXPECT_EMAIL_ENV]?.trim().toLowerCase();
  const email = describeRiporSession(session).email?.toLowerCase();
  if (expected && email !== expected) throw new LinkyError(`Esa sesión de Ripor es de ${email ?? "otra cuenta"}, y tu cuenta de Linky es ${expected}. Entra a Ripor con tu cuenta y repítelo.`);
  if (process.env.LINKY_RIPOR_MODE === "mock") return session;
  let cookies = session.cookies;
  const client = createRiporHttpClient({ cookies: () => cookies, onRefresh: async (jar) => void (cookies = jar) });
  try {
    await client.getPageData();
  } catch (e) {
    if (e instanceof RiporSessionExpiredError) throw new LinkyError("Ripor no aceptó esa sesión: ya venció o se cerró. Entra a ripor.co, copia la petición de nuevo y pégala.", "npm run linky -- ripor login");
    throw new LinkyError(`Ripor no respondió y la sesión no se guardó: ${errorLine(e, 120)}. Intenta de nuevo en unos minutos.`);
  }
  return { ...session, cookies };
}

export async function cmdRiporLogin(a: Argv, dataDir?: string) {
  const store = await resolveRiporSecretStore();
  let cookies;
  let source: "browser" | "paste";
  if (a.has("--paste")) {
    // Entrada oculta; sin TTY (la web), la variable de un solo uso LINKY_RIPOR_SESSION_INPUT (no se persiste en disco).
    const fromEnv = process.env[RIPOR_SESSION_INPUT_ENV]?.trim();
    delete process.env[RIPOR_SESSION_INPUT_ENV];
    const raw =
      fromEnv ||
      (await readHiddenPrompt("Pega el valor del header 'cookie' de una petición a ripor.co (una sola línea) y Enter. No se mostrará: "));
    cookies = extractAuthCookiesFromPaste(raw);
    source = "paste";
  } else {
    const { loginRiporWithBrowser } = await import("../ripor/http/login.js");
    cookies = await loginRiporWithBrowser({ channel: a.arg("--channel") });
    source = "browser";
  }
  const session = await verifiedSession({ cookies, savedAt: new Date().toISOString(), source });
  await saveRiporSession(session, store);
  // Con --no-profile lo hace después quien llama (la web, con `ripor setup --auto`, sin hacer esperar a la persona).
  const profile = a.has("--no-profile") ? null : await currentRiporProfile(dataDir, { force: true });
  printJson({ ok: true, backend: store.backend, session: describeRiporSession(session), ...(profile?.setupComplete ? { proyectoArea: profile.areaProject?.label, tarea: profile.defaultTaskLabel, transporte: profile.defaultTransport?.label } : {}) });
}

export async function cmdRiporLogout() {
  const store = await resolveRiporSecretStore();
  await clearRiporSession(store);
  printJson({ ok: true, mensaje: "Sesión Ripor eliminada del almacén local. Para invalidarla del todo, cierra sesión en ripor.co." });
}

export async function cmdRiporSession(a: Argv, dataDir?: string) {
  const store = await resolveRiporSecretStore();
  const session = await loadRiporSession(store);
  if (a.has("--renew")) {
    // Mantenerla viva: una petición basta para que Ripor cambie los tokens si hace falta. No abre el navegador.
    if (!session) return printJson({ estado: "sin_sesion" });
    if (process.env.LINKY_RIPOR_MODE === "mock") return printJson({ estado: "viva" });
    try {
      const h = await openRiporHttp(await loadOrEmptyRiporProfile(dataDir), { store, dataDir });
      await h.client.getPageData();
      return printJson({ estado: "viva", venceElAcceso: describeRiporSession(h.session()).accessTokenExpiresAt });
    } catch (e) {
      return printJson({ estado: e instanceof RiporSessionExpiredError ? "vencida" : "sin_respuesta" });
    }
  }
  const status = describeRiporSession(session);
  let live: string | undefined;
  if (session && a.has("--check")) {
    const profile = await loadOrEmptyRiporProfile(dataDir);
    const { adapter } = await openRiporHttpFresh(profile);
    live = (await adapter.ensureSession({ allowHeadedLogin: false })).status;
  }
  printJson({ backend: store.backend, ...status, live: live ?? "(usa --check para validar contra Ripor)" });
}

function mergeTransports(observed: string[]): RiporTransportOption[] {
  const out = KNOWN_RIPOR_TRANSPORTS.map((t) => ({ ...t, verifiedFromUi: t.verifiedFromUi || observed.includes(t.formValue!) }));
  for (const v of observed) {
    if (!out.some((t) => t.formValue === v)) out.push({ label: v, formValue: v, verifiedFromUi: true });
  }
  return out;
}

/** Último día con reporte en los últimos 45 (de a una semana hacia atrás). */
async function lastReportedDay(adapter: { reportsForDate(d: string): Promise<unknown[]> }): Promise<string | undefined> {
  const today = Date.parse(`${todayYmd()}T12:00:00Z`);
  const days = Array.from({ length: 45 }, (_, i) => new Date(today - i * 86_400_000).toISOString().slice(0, 10));
  for (let i = 0; i < days.length; i += 7) {
    const week = days.slice(i, i + 7);
    const found = await Promise.all(week.map((d) => adapter.reportsForDate(d)));
    const at = found.findIndex((r) => r.length > 0);
    if (at >= 0) return week[at];
  }
  return undefined;
}

type RiporReader = Awaited<ReturnType<typeof openRiporHttp>>["adapter"];

/** Lo que Ripor le ofrece a la persona y lo que usó en un día ya reportado (`fromDate`, o el último con `recent`). */
async function riporChoices(adapter: RiporReader, opts: { fromDate?: string; recent?: boolean; azureProjectHints: string[] }) {
  const warnings: string[] = [];
  let catalog: RiporCatalog | undefined;
  try {
    catalog = await adapter.catalog();
  } catch (e) {
    warnings.push(`No se pudo leer __data.json: ${(e as Error).message}`);
  }

  const areaProjects: RiporAreaProject[] = (catalog?.areaProjects ?? []).map((p) => ({
    label: p.label,
    projectId: p.projectId,
    analyticAccountId: p.analyticAccountId,
    code: p.code,
    verifiedFromUi: p.projectId !== undefined && p.analyticAccountId !== undefined && Boolean(p.code),
  }));
  const tasks: RiporTaskOption[] = (catalog?.tasks ?? []).map((t) => ({ label: t.label, uiValue: String(t.id), verifiedFromUi: true }));
  const observedTransports = [...(catalog?.transports ?? [])];
  let chosenProject = "";
  let chosenTask = "";
  let chosenTransport = "";

  const fromDate = opts.fromDate ?? (opts.recent ? await lastReportedDay(adapter) : undefined);
  if (opts.recent && !fromDate) warnings.push("No hay reportes en los últimos 45 días: el proyecto, la tarea y el transporte los elige la persona.");
  if (fromDate) {
    // Reporte real ya registrado en la web → IDs exactos y verificados.
    const reports = await adapter.reportsForDate(fromDate);
    if (!reports.length) warnings.push(`No hay reportes el ${fromDate}; elige una fecha que ya tenga uno.`);
    for (const r of reports) {
      if (r.projectName && r.projectId !== undefined && r.analyticAccountId !== undefined && r.code) {
        const existing = areaProjects.find((p) => p.label === r.projectName);
        const entry = { label: r.projectName, projectId: r.projectId, analyticAccountId: r.analyticAccountId, code: r.code, verifiedFromUi: true };
        if (existing) Object.assign(existing, entry);
        else areaProjects.push(entry);
        chosenProject ||= r.projectName;
      }
      if (r.taskLabel) chosenTask ||= r.taskLabel;
      if (r.taskLabel && r.taskId !== undefined && !tasks.some((t) => t.uiValue === String(r.taskId))) {
        tasks.push({ label: r.taskLabel, uiValue: String(r.taskId), verifiedFromUi: true });
      }
      if (r.transport) {
        observedTransports.push(r.transport);
        chosenTransport ||= r.transport;
      }
    }
  }

  const transports = mergeTransports(observedTransports);
  const chosenTransportLabel = transports.find((t) => t.formValue === chosenTransport)?.label ?? "";
  const answers: RiporSetupInput = {
    uiObserved: true,
    uiAreaProjects: areaProjects,
    chosenAreaProjectLabel: areaProjects.length === 1 ? areaProjects[0].label : chosenProject,
    uiTaskOptions: tasks,
    chosenTaskLabel: (tasks.find((t) => t.label === chosenTask) ?? tasks.find((t) => /tarea personalizada/i.test(t.label)) ?? tasks[0])?.label,
    uiTransportOptions: transports,
    chosenTransportLabel,
    azureProjectHints: opts.azureProjectHints,
  };
  return { answers, catalog, fromDate, warnings };
}

/** Lo del perfil que no sale del catálogo: elegir otro proyecto no lo borra. */
export const riporExtras = (p: RiporProfile | null) => ({ ...(p?.extraHolidays ? { extraHolidays: p.extraHolidays } : {}), ...(p?.descriptionMaxChars ? { descriptionMaxChars: p.descriptionMaxChars } : {}) });

/** Cada cuánto se vuelve a buscar un día reportado a quien aún no tiene ninguno. */
const RIPOR_RETRY_MS = 10 * 60_000;

/**
 * El perfil de Ripor. Si no está completo y hay sesión, sale del último día reportado: su proyecto de área, su tarea y
 * su transporte. Lo que ya se eligió no cambia. Nunca falla: sin sesión, sin reportes o con Ripor caído, devuelve lo
 * guardado (`requireRiporSetup` dice qué falta).
 */
export async function currentRiporProfile(dataDir?: string, opts: { force?: boolean } = {}): Promise<RiporProfile | null> {
  const saved = await loadRiporProfile(dataDir);
  if (saved?.setupComplete || process.env.LINKY_RIPOR_MODE === "mock") return saved;
  if (!opts.force && Date.now() - Date.parse(saved?.autoTriedAt ?? "1970-01-01") < RIPOR_RETRY_MS) return saved;
  const store = await resolveRiporSecretStore();
  if (!(await loadRiporSession(store).catch(() => null))) return saved;
  const base = saved ?? emptyRiporProfile();
  const built = await openRiporHttp(base, { store })
    .then(({ adapter }) => riporChoices(adapter, { recent: true, azureProjectHints: base.azureProjectHints }))
    .then((c) => (c.fromDate ? buildRiporProfileFromSetup(c.answers).profile : undefined))
    .catch(() => undefined);
  // Se lee otra vez: mientras Ripor contestaba, la persona pudo elegirlo.
  const latest = await loadRiporProfile(dataDir);
  if (latest?.setupComplete) return latest;
  const next: RiporProfile = built
    ? { ...built, ...riporExtras(latest) }
    : { ...(latest ?? emptyRiporProfile()), autoTriedAt: new Date().toISOString() };
  await saveRiporProfile(next, dataDir);
  return next;
}

export async function cmdRiporCatalog(a: Argv, dataDir?: string) {
  const profile = await loadOrEmptyRiporProfile(dataDir);
  const { adapter } = await openRiporHttpFresh(profile);
  const { answers, catalog, fromDate, warnings } = await riporChoices(adapter, { fromDate: a.arg("--from-date"), recent: a.has("--recent"), azureProjectHints: profile.azureProjectHints });
  const { uiAreaProjects: areaProjects, uiTaskOptions: tasks = [], uiTransportOptions: transports } = answers;

  const answersPath = path.join(linkyDataDir(dataDir), "ripor-setup-answers.json");
  await writePrivateJson(answersPath, answers);
  const rawOut = a.arg("--raw-out");
  if (rawOut) {
    const { client } = await openRiporHttp(profile);
    // La página incluye la sesión (tokens): se redacta antes de escribir.
    const redacted: unknown = JSON.parse(
      JSON.stringify(await client.getPageData(), (k, v) =>
        /^(session|access_token|refresh_token|provider_token|provider_refresh_token|token)$/i.test(k) ? "[REDACTADO]" : v,
      ),
    );
    await writePrivateJson(rawOut, redacted);
    warnings.push(`Datos crudos en ${rawOut}: contienen datos personales; no los subas al repo.`);
  }

  if (!answers.chosenAreaProjectLabel) warnings.push("Elige el proyecto de ÁREA (no el de Azure) y pásalo con: ripor setup --answers <file> --project \"<label>\".");
  if (!answers.chosenTransportLabel) warnings.push("Elige el transporte por defecto con --transporte \"<label>\".");
  if (!fromDate) warnings.push("Tip: ripor catalog --from-date <YYYY-MM-DD de un reporte ya hecho> da IDs exactos y verificados.");
  printJson({
    answersPath,
    fecha: fromDate,
    opciones: { proyectos: areaProjects.map((p) => p.label), tareas: tasks.map((t) => t.label), transportes: transports.filter((t) => t.verifiedFromUi).map((t) => t.label) },
    areaProjects: areaProjects.map((p) => `${p.label}${p.code ? ` [${p.code}]` : ""}${p.verifiedFromUi ? " ✓" : ""}`),
    tasks: tasks.map((t) => t.label),
    transports: transports.map((t) => `${t.label}${t.verifiedFromUi ? " ✓" : " (no verificado)"}`),
    chosen: { project: answers.chosenAreaProjectLabel, task: answers.chosenTaskLabel, transport: answers.chosenTransportLabel },
    ...(profile.setupComplete ? { actual: { project: profile.areaProject?.label, task: profile.defaultTaskLabel, transport: profile.defaultTransport?.label } } : {}),
    topLevelKeys: catalog?.topLevelKeys ?? [],
    avisos: warnings,
    siguiente: `npm run linky -- ripor setup --answers "${answersPath}"`,
  });
}

export async function cmdRiporList(a: Argv, dataDir?: string) {
  const profile = await loadOrEmptyRiporProfile(dataDir);
  const { adapter } = await openRiporHttpFresh(profile);
  const dateYmd = dateArg(a);
  const reports = await adapter.reportsForDate(dateYmd);
  const total = reports.reduce((s, r) => s + r.hours, 0);
  printJson({
    dateYmd,
    expectedHours: expectedHoursForDate(dateYmd, profile.schedule),
    totalHours: total,
    reports: reports.map(({ raw: _raw, userId: _u, ...r }) => r),
    avisos: reports
      .filter((r) => r.evidenceDisplayed && r.evidence && r.evidenceDisplayed !== r.evidence)
      .map(
        (r) =>
          `Reporte ${r.id}: la web muestra la evidencia de creación (${r.evidenceDisplayed}); la editada (${r.evidence}) solo queda en 'evidence'. Para cambiar la visible: borrar y crear (con aprobación).`,
      ),
  });
}

export async function cmdRiporReconcile(a: Argv, dataDir?: string) {
  const id = a.arg("--id");
  const status = a.arg("--status") as "ok" | "failed" | undefined;
  if (id) {
    if (status !== "ok" && status !== "failed") throw new Error("reconcile --id requiere --status ok|failed (tras revisar con ripor list).");
    const row = await reconcileRiporJournalEntry(id, status, `reconciliado manualmente (${status})`, dataDir);
    if (!row) throw new Error(`Entrada de journal ${id} no encontrada.`);
    printJson({ ok: true, entry: row });
    return;
  }
  const journal = await loadRiporJournal(dataDir);
  const open = journal.filter((e) => e.status === "pending" || e.status === "unknown");
  const profile = await loadOrEmptyRiporProfile(dataDir);
  const live: Record<string, unknown> = {};
  if (open.length && !a.has("--mock")) {
    const { adapter } = await openRiporHttpFresh(profile);
    for (const d of new Set(open.map((e) => e.dateYmd))) {
      live[d] = (await adapter.reportsForDate(d)).map((r) => ({ id: r.id, hours: r.hours, description: r.description }));
    }
  }
  printJson({
    open,
    liveReportsByDate: live,
    siguiente: open.length
      ? "Compara y marca cada entrada: ripor reconcile --id <journalId> --status ok|failed"
      : "Sin entradas abiertas.",
  });
}

/** Sugerencia de reporte Ripor desde la actividad Azure del día (organización principal o --org). */
export async function riporSuggestion(a: Argv, profile: RiporProfile, dataDir?: string) {
  const { resolveAzureAccess } = await import("./azureCmd.js");
  const { readDayActivity } = await import("../azure/activity.js");
  const { buildRiporNotes, parentEvidence, suggestionWarnings } = await import("../ripor/suggest.js");
  const dateYmd = dateArg(a);
  const access = await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  const activity = await readDayActivity({ organizationUrl: access.organizationUrl, auth: access.auth, dateYmd });
  const expectedHours = expectedHoursForDate(dateYmd, profile.schedule);
  const base = {
    notes: buildRiporNotes(activity, profile.descriptionMaxChars),
    evidence: await parentEvidence({ organizationUrl: access.organizationUrl, auth: access.auth, activity }),
    sustainedHours: activity.completedWorkHours,
    expectedHours,
  };
  // Para quien desarrolla: los PRs del día son evidencia alternativa (más concreta que la HU).
  const { devDay } = await import("./devCmd.js");
  const warnings = suggestionWarnings(base);
  const dev = await devDay(dateYmd, dataDir).catch((e: unknown) => {
    warnings.push(`Desarrollo no leído (PRs como evidencia): ${errorLine(e)}`);
    return undefined;
  });
  for (const err of dev?.errores ?? []) warnings.push(`PRs no leídos de ${err}`);
  const evidenciasAlternativas = dev?.prs.map((p) => ({ url: p.url, titulo: p.title, motivo: `PR ${p.event} ese día${p.privado ? " (repositorio privado: solo lo abre quien tenga acceso)" : ""}` })) ?? [];
  // En varios proyectos de Ripor, el día se reparte: con sus Tasks (HU, etiquetas y horas) se sabe cuál va en cada uno.
  const proyectos = await riporAdapterFor(profile, process.env.LINKY_RIPOR_MODE === "mock" || a.has("--mock")).then((x) => riporAssignments(x, profile, dateYmd)).catch(() => []);
  if (proyectos.length < 2) return { dateYmd, ...base, evidenciasAlternativas, avisos: warnings };
  const { dayTasks } = await import("../ripor/suggest.js");
  const tareas = await dayTasks({ organizationUrl: access.organizationUrl, auth: access.auth, activity }).catch(() => undefined);
  if (!a.arg("--project")) warnings.push(`En Ripor tiene ${proyectos.length} proyectos: ${proyectos.map((p) => `${p.proyecto} (${p.dedicacion} %)`).join(", ")}. Si el día fue de varios, va repartido, un reporte por proyecto.`);
  return { dateYmd, ...base, evidenciasAlternativas, proyectos, ...(tareas?.length ? { tareas } : {}), avisos: warnings };
}

/**
 * Un reporte con más horas que el tope de Ripor queda en el tope y lo dice, en vez de frenar a la persona. Si ese día ya tiene otros
 * reportes no se ajusta: puede ser una corrección, y lo decide ella.
 */
export async function fitToLimit(draft: RiporDraftFields, o: { adapter: RiporUiAdapter; dateYmd: string; reportId?: string }): Promise<string[]> {
  const limit = riporDayLimit(o.dateYmd);
  if (!(draft.hours > limit) || !isWorkday(o.dateYmd)) return [];
  const others = await o.adapter.listReportsForDate(o.dateYmd).catch(() => undefined);
  if (!others || others.some((r) => r.id !== o.reportId)) return [];
  const h = (n: number) => `${String(Math.round(n * 100) / 100).replace(".", ",")} h`;
  const aviso = `De ${h(draft.hours)}, en Ripor van ${h(limit)}: es su tope por día. ${EXTRA}`;
  draft.hours = limit;
  return [aviso];
}

/** El enlace vigente de un reporte ya guardado. */
export async function reportEvidence(adapter: RiporUiAdapter, dateYmd: string, id: string): Promise<string | undefined> {
  return (await (await projectReader(adapter)).reportsForDate(dateYmd)).find((r) => r.id === id)?.evidence;
}

type EvidenceSource = { main?: { url: string; title: string }; tasks: DayTask[] };

async function azureEvidence(a: Argv, dateYmd: string, split: boolean, dataDir?: string): Promise<EvidenceSource> {
  const { resolveAzureAccess } = await import("./azureCmd.js");
  const { readDayActivity } = await import("../azure/activity.js");
  const { dayTasks, parentEvidence } = await import("../ripor/suggest.js");
  const { organizationUrl, auth } = await resolveAzureAccess({ org: a.arg("--org"), dataDir });
  const input = { organizationUrl, auth, activity: await readDayActivity({ organizationUrl, auth, dateYmd }) };
  const [main, tasks] = await Promise.all([parentEvidence(input), split ? dayTasks(input) : []]);
  return { main, tasks };
}

/**
 * Ripor no guarda un reporte sin enlace de evidencia. Si la persona no dio uno, va el que ya tenía el reporte que edita o el de su
 * trabajo en Azure ese día (repartido, el de la Task de cada proyecto). Devuelve qué enlace se puso, para que lo vea antes de aprobar.
 */
export async function fillEvidence(
  drafts: Array<Pick<RiporDraftFields, "areaProjectLabel" | "evidenceUrls">>,
  o: { a: Argv; dateYmd: string; dataDir?: string; editing?: string; read?: (split: boolean) => Promise<EvidenceSource> },
): Promise<string[]> {
  const missing = drafts.filter((d) => !d.evidenceUrls.length);
  if (!missing.length) return [];
  const kept = (o.editing ?? "").split(/[\s,]+/).filter((u) => /^https?:/i.test(u));
  if (kept.length) {
    for (const d of missing) d.evidenceUrls = kept;
    return [];
  }
  const { taskForProject } = await import("../ripor/suggest.js");
  const src = await (o.read ?? ((split) => azureEvidence(o.a, o.dateYmd, split, o.dataDir)))(drafts.length > 1).catch(() => undefined);
  const avisos: string[] = [];
  for (const d of missing) {
    const t = src && taskForProject(d.areaProjectLabel, src.tasks);
    const found = t ? { url: t.url, title: t.titulo } : src?.main;
    if (!found) continue;
    d.evidenceUrls = [found.url];
    avisos.push(`Sin enlace de la persona: como evidencia${drafts.length > 1 ? ` de ${d.areaProjectLabel}` : ""} va «${found.title}», de su Azure de ese día.`);
  }
  return avisos;
}

/** `ripor preview --auto`: completa notas/evidencia/horas sustentadas con la sugerencia (lo explícito gana). */
export async function autoDraftPayload(a: Argv, profile: RiporProfile, dataDir?: string): Promise<RiporDraftPayload & { avisos: string[] }> {
  const s = await riporSuggestion(a, profile, dataDir);
  const argv = [...process.argv];
  if (!a.arg("--date")) argv.push("--date", s.dateYmd);
  if (!a.arg("--notes")) argv.push("--notes", s.notes);
  if (!a.all("--evidence").length && s.evidence) argv.push("--evidence", s.evidence.url);
  if (!a.arg("--sustained")) argv.push("--sustained", String(Math.min(s.sustainedHours, s.expectedHours)));
  return { ...draftPayloadFromFlags(argvHelpers(argv), profile), avisos: s.avisos };
}

/**
 * `ripor month`: días laborables del mes que faltan o están incompletos en Ripor (festivos y fines de semana no se exigen).
 * También dice qué falta en Azure con la misma regla que `reminders`: quien pregunta por Ripor se entera de lo que no
 * cuadra en Azure y ninguna de las dos respuestas contradice a la otra. Azure no se lee con `--solo-ripor`.
 */
export async function cmdRiporMonth(a: Argv, dataDir?: string) {
  const profile = requireRiporSetup(await currentRiporProfile(dataDir));
  const { classifyMonth, monthDays } = await import("../ripor/month.js");
  const today = todayYmd();
  const monthYm = a.arg("--month") ?? today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthYm)) throw new Error(`--month inválido: ${monthYm} (formato YYYY-MM).`);
  const { adapter } = await openRiporHttpFresh(profile);
  const days = monthDays(monthYm).filter((d) => d <= today);
  const azureSide = a.has("--solo-ripor") ? Promise.resolve(null) : azureMonth(days, monthYm, today, profile, dataDir);
  const reportedByDay: Record<string, number> = {};
  for (let i = 0; i < days.length; i += 6) {
    const chunk = days.slice(i, i + 6);
    const res = await Promise.all(chunk.map((d) => adapter.reportsForDate(d)));
    chunk.forEach((d, k) => {
      reportedByDay[d] = res[k].reduce((s, r) => s + (Number.isFinite(r.hours) ? r.hours : 0), 0);
    });
  }
  const month = classifyMonth({ monthYm, todayYmd: today, reportedByDay, schedule: profile.schedule, extraHolidays: profile.extraHolidays });
  const azure = await azureSide;

  let sugerencias: Array<Record<string, unknown>> | undefined;
  if (a.has("--suggest") && month.totales.diasPendientes.length) {
    sugerencias = [];
    for (const d of month.totales.diasPendientes) {
      try {
        const s = await riporSuggestion(argvHelpers(["", "", "--date", d]), profile, dataDir);
        sugerencias.push({ fecha: d, descripcion: s.notes, evidencia: s.evidence?.url, horasAzure: s.sustainedHours, avisos: s.avisos });
      } catch (e) {
        sugerencias.push({ fecha: d, error: errorLine(e) });
      }
    }
  }
  printJson({
    mes: monthYm,
    alcance: azure ? "Ripor (los días de arriba); Azure va aparte, en `azure`" : "Solo Ripor",
    resumen: month.totales,
    ...(azure ? { azure } : {}),
    dias: month.dias.filter((d) => d.estado !== "futuro"),
    sugerencias,
    siguientes: month.totales.diasPendientes.map((d) => `npm run linky -- ripor preview --auto --date ${d}`),
  });
}

/** Lo que falta en Azure del mes, con la regla de `reminders`. Nunca falla: si Azure no responde, lo dice. */
async function azureMonth(days: string[], monthYm: string, today: string, profile: RiporProfile, dataDir?: string) {
  const { classifyMonth } = await import("../ripor/month.js");
  const { azureHoursReader } = await import("./hoursReaders.js");
  try {
    const reader = await azureHoursReader(dataDir);
    if (!reader) return { estado: "sin_conectar", nota: "Azure no está conectado: no se pudo ver qué falta ahí." };
    const hours = await reader(days);
    const month = classifyMonth({ monthYm, todayYmd: today, reportedByDay: hours, schedule: profile.schedule, extraHolidays: profile.extraHolidays });
    const pendientes = month.dias.filter((d) => d.estado === "falta" || d.estado === "incompleto").map((d) => ({ fecha: d.fecha, esperado: d.esperado, reportado: d.reportado }));
    return {
      estado: "ok",
      diasPendientes: pendientes,
      nota: pendientes.length ? `En Azure faltan horas completadas en ${pendientes.length} día(s): ${pendientes.map((d) => d.fecha).join(", ")}. Cuéntalo aunque Ripor esté completo.` : "En Azure las horas completadas cuadran con la jornada.",
    };
  } catch (e) {
    return { estado: "error", nota: `No se pudo leer Azure: ${errorLine(e, 160)}. Lo de Ripor sigue siendo válido.` };
  }
}
