#!/usr/bin/env node
/**
 * CLI determinista de Linky (sin IA pagada). stdout lleva un objeto JSON, también en los errores (código de salida 1);
 * contrato en output.ts.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyPreview, reconcileClientKey } from "../apply/apply.js";
import { previewDayChanges } from "../apply/preview.js";
import { createHttpAzureClient, createMockAzureClient } from "../azure/client.js";
import { defaultBrowserCapabilities } from "../browser/capabilities.js";
import { cleanupLinkyBrowsers } from "../browser/cleanup.js";
import { riporBrowserProfileDir } from "../browser/paths.js";
import { browserSetupStatus, writeBrowserSetup } from "../browser/setup.js";
import { writeDayMessageDrafts } from "../messaging/drafts.js";
import { buildDayPlan, type DayInput } from "../planning/day.js";
import { ensureProfile, patReminderOf, profileOrNull } from "../profile/auto.js";
import { profileExistsSummary, projectOf } from "../profile/store.js";
import { applyRiporMutation, previewRiporMutation } from "../ripor/apply.js";
import { describeRiporSession, loadRiporSession, resolveRiporSecretStore } from "../ripor/http/index.js";
import { applyRiporDay, previewRiporDay, type RiporDayPreview } from "../ripor/day.js";
import { resolveFormIds } from "../ripor/http/adapter.js";
import { loadRiporJournal, riporJournalBlocksMutations } from "../ripor/journal.js";
import { loadOrEmptyRiporProfile, loadRiporProfile, saveRiporProfile } from "../ripor/profileStore.js";
import { buildRiporProfileFromSetup, type RiporSetupInput } from "../ripor/setup.js";
import { RIPOR_PUBLIC_URL, type RiporApproval, type RiporDraftFields, type RiporPreview, type RiporProfile } from "../ripor/types.js";
import { checkObservedRipor, gateObservedRipor, type UiCheckInput } from "../ripor/uiCheck.js";
import { planLocalOsReminder } from "../security/localReminder.js";
import { linkyDataDir } from "../security/paths.js";
import { patStatusLabel, readAzurePat } from "../security/secrets.js";
import { loadAzureOrgs, normalizeOrgArgv } from "../azure/orgs.js";
import { parseJsonText, readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import type { ApplyPreview } from "../types.js";
import { DEFAULT_SAFE_INTENTS, rejectCloseIntents, type DeliveryIntent } from "../azure/states.js";
import { canClose, writeScope } from "../azure/scope.js";
import { runAlerts } from "./alertsCmd.js";
import { runReminders } from "./remindersCmd.js";
import { argvHelpers, dataDirFrom, dateArg } from "./args.js";
import { todayYmd } from "../planning/dates.js";
import { resolveAzureAccess, runAzureCommand } from "./azureCmd.js";
import { renderBanner } from "./banner.js";
import { runCalendarCommand } from "./calendarCmd.js";
import { runChatCommand } from "./chatCmd.js";
import { runDay } from "./dayCmd.js";
import { runDevCommand } from "./devCmd.js";
import { runGitHubCommand } from "./githubCmd.js";
import { DOCTOR_PARTS, runDoctor, type DoctorPart } from "./doctorCmd.js";
import { runGoogleCommand } from "./googleCmd.js";
import { runMailCommand } from "./mailCmd.js";
import { runProfile } from "./profileCmd.js";
import { runReportCommand } from "./reportCmd.js";
import { LinkyError, printError, printJson, printUsage } from "./output.js";
import {
  autoDraftPayload,
  cmdRiporCatalog,
  cmdRiporList,
  cmdRiporLogin,
  cmdRiporLogout,
  cmdRiporMonth,
  cmdRiporReconcile,
  cmdRiporSession,
  currentRiporProfile,
  draftPayloadFromFlags,
  fillDraftDefaults,
  fillEvidence,
  fitToLimit,
  reportEvidence,
  futureDateBlocker,
  requireRiporSetup,
  mockRiporAdapter,
  profileForReport,
  riporAdapterFor,
  riporAssignments,
  riporParts,
  riporExtras,
  riporSuggestion,
  type RiporDraftPayload,
} from "./riporHttp.js";
import { runSecretsCommand } from "./secretsCmd.js";

const a = argvHelpers();
const { arg, has } = a;
const dataDir = dataDirFrom(a);

function requiredArg(flag: string, usage: string): string {
  const v = arg(flag);
  if (!v) throw new Error(`Falta ${flag} ${usage}`);
  return v;
}

const azureMock = () => has("--mock") || process.env.LINKY_AZURE_MODE === "mock";
const riporMock = () => has("--mock") || process.env.LINKY_RIPOR_MODE === "mock";

/** El perfil de la persona; si no lo hay, se arma ahora desde Azure (sin token, el error es ese). */
const requireProfile = () => ensureProfile(dataDir, { mock: azureMock() });

/** El perfil de Ripor; sin él, sale de su último día reportado. */
const riporProfile = async () => requireRiporSetup(riporMock() ? await loadRiporProfile(dataDir) : await currentRiporProfile(dataDir));

async function loadClientForProfile() {
  const profile = await requireProfile();
  if (azureMock()) return { profile, client: createMockAzureClient().client, mode: "mock" as const };
  // PAT (preferido) o sesión web de `azure login`.
  const access = await resolveAzureAccess({ org: profile.azure.organizationUrl, dataDir });
  const client = createHttpAzureClient({ organizationUrl: profile.azure.organizationUrl, project: projectOf(profile), ...access.auth });
  return { profile, client, mode: "http" as const };
}

/**
 * Entrada JSON de un comando: `--<nombre> <archivo>` o `--<nombre>-json '<json>'` (en línea; la usa el MCP).
 * Debe ser un objeto.
 */
async function jsonInput<T>(name: string, usage: string): Promise<T> {
  const inline = arg(`--${name}-json`);
  const value = inline !== undefined ? parseJsonText<unknown>(inline, `--${name}-json`) : await readJsonFile<unknown>(requiredArg(`--${name}`, usage));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`--${name} debe ser un objeto JSON.`);
  return value as T;
}

const readDayInput = () => jsonInput<DayInput>("day", "<json> (o --day-json '<json>'): {date, partialDay?, activities[]}");

async function readDayPlan() {
  const input = await readDayInput();
  const profile = await requireProfile();
  return { profile, plan: buildDayPlan(profile, input) };
}

const lastDayPreview = () => path.join(linkyDataDir(dataDir), "last-preview.json");

const INTENTS: readonly DeliveryIntent[] = DEFAULT_SAFE_INTENTS;

/**
 * --intents '{"<actividad>":"entregado"}' validado. `cerrado` se rechaza (Linky no cierra work items) salvo con rol de
 * líder, admin u owner (LINKY_ACCESS, ver azure/scope.ts).
 */
function intentsArg(): Record<string, DeliveryIntent> | undefined {
  const raw = arg("--intents");
  if (!raw) return undefined;
  const parsed = parseJsonText<unknown>(raw, "--intents");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error('--intents debe ser un objeto JSON: {"<actividad>":"entregado"}.');
  const allowClose = canClose(writeScope());
  rejectCloseIntents(parsed, allowClose);
  const allowed: readonly DeliveryIntent[] = allowClose ? [...INTENTS, "cerrado"] : INTENTS;
  for (const [k, v] of Object.entries(parsed)) {
    if (!allowed.includes(v as DeliveryIntent)) throw new Error(`--intents: "${k}" tiene "${String(v)}" (usa ${allowed.join(", ")}).`);
  }
  return parsed as Record<string, DeliveryIntent>;
}

async function cmdPreview() {
  // Lo que envió quien llama se valida antes de cargar el perfil y las credenciales.
  const input = await readDayInput();
  const intents = intentsArg();
  const { profile, client, mode } = await loadClientForProfile();
  const plan = buildDayPlan(profile, input);
  const preview = await previewDayChanges(profile, plan, client, { intents, allowHuCreate: has("--allow-hu-create") });
  const out = arg("--out") ?? lastDayPreview();
  await writePrivateJson(out, preview);
  printJson({
    mode,
    out,
    snapshotHash: preview.snapshotHash,
    humanSummary: preview.humanSummary,
    changes: preview.changes.length,
    siguiente: preview.changes.length
      ? `Mostrar humanSummary a la persona y, solo con su sí: npm run linky -- apply --approve --by <quien-aprueba> --snapshot ${preview.snapshotHash}`
      : "Nada que escribir en Azure.",
  });
}

async function cmdApply() {
  if (!has("--approve")) throw new Error("Apply requiere --approve (autorización explícita).");
  const by = requiredArg("--by", "<quien-aprueba>");
  // Sin --preview: el último preview del día. Es seguro porque el hash aprobado debe coincidir.
  const preview = await readJsonFile<ApplyPreview>(arg("--preview") ?? lastDayPreview());
  // El hash que la persona aprobó es obligatorio: sin él se aplicaría lo que haya en el archivo en ese momento.
  const hash = requiredArg("--snapshot", "<hash del preview que la persona aprobó>.");
  const { client, mode, profile } = await loadClientForProfile();
  const result = await applyPreview(client, preview, { approved: true, approvedBy: by, approvedSnapshotHash: hash, note: arg("--note") }, { dataDir, profile });
  if (result.permisoHuRetirado) await (await import("../azure/huPermission.js")).revokeHu({ organizationUrl: result.permisoHuRetirado.organizacion, project: result.permisoHuRetirado.proyecto }, dataDir);
  printJson({ mode, result });
}

async function cmdReconcile() {
  const key = requiredArg("--key", "<clientKey>");
  const { client, mode } = await loadClientForProfile();
  printJson({ mode, result: await reconcileClientKey(client, key, dataDir) });
}

async function cmdStatus() {
  const [profile, reg] = await Promise.all([profileOrNull(dataDir, { mock: azureMock() }), loadAzureOrgs(dataDir)]);
  if (!profile) {
    printJson({ configured: false, dataDir: linkyDataDir(dataDir) });
    return;
  }
  const pat = await readAzurePat({ dataDir });
  printJson({
    configured: true,
    dataDir: linkyDataDir(dataDir),
    summary: profileExistsSummary(profile),
    pat: patStatusLabel(Boolean(pat)),
    schedulingEnabled: profile.messaging.schedulingEnabled,
    patReminder: patReminderOf(profile, reg),
    localOsReminderPlan: planLocalOsReminder(),
  });
}

async function cmdRiporSetup() {
  if (has("--auto")) {
    const auto = await currentRiporProfile(dataDir, { force: true });
    if (!auto?.setupComplete) throw new LinkyError("No hay un día reportado reciente de dónde tomar el proyecto de área, la tarea y el transporte: elígelos.", "npm run linky -- ripor catalog");
    printJson({ ok: true, areaProject: auto.areaProject, defaultTaskLabel: auto.defaultTaskLabel, defaultTransport: auto.defaultTransport });
    return;
  }
  const answers = await readJsonFile<RiporSetupInput>(requiredArg("--answers", "<ripor-setup.json>"));
  // Overrides del usuario sobre las respuestas del catálogo.
  answers.chosenAreaProjectLabel = arg("--project") ?? answers.chosenAreaProjectLabel;
  answers.chosenTaskLabel = arg("--task") ?? answers.chosenTaskLabel;
  answers.chosenTransportLabel = arg("--transporte") ?? answers.chosenTransportLabel;
  const result = buildRiporProfileFromSetup(answers);
  if (!result.ok || !result.profile) {
    printJson({ ok: false, error: result.errors.join(" | "), errores: result.errors, avisos: result.warnings, siguiente: "npm run linky -- ripor catalog --from-date <día ya reportado>" });
    process.exitCode = 1;
    return;
  }
  const p = await saveRiporProfile({ ...result.profile, ...riporExtras(await loadRiporProfile(dataDir)) }, dataDir);
  printJson({
    ok: true,
    path: p,
    publicUrl: RIPOR_PUBLIC_URL,
    areaProject: result.profile.areaProject,
    defaultTaskLabel: result.profile.defaultTaskLabel,
    defaultTransport: result.profile.defaultTransport,
    azureProjectHints: result.profile.azureProjectHints,
    schedule: result.profile.schedule,
    avisos: result.warnings,
    browserProfileDir: riporBrowserProfileDir(dataDir),
    capabilities: defaultBrowserCapabilities(),
  });
}

/** Lo que el formulario no aceptaría (proyecto sin datos, tarea o transporte desconocidos) se dice antes de pedir el permiso. */
const formBlockers = (kind: string, profile: RiporProfile, f?: RiporDraftFields) => {
  const r = kind === "http" && f ? resolveFormIds(profile, { project: f.areaProjectLabel, task: f.taskLabel, transport: f.transportLabel }) : undefined;
  return r && !r.ok ? r.errors : [];
};

async function cmdRiporDayPreview(raw: string) {
  const profile = await riporProfile();
  const adapter = await riporAdapterFor(profile, riporMock());
  const dateYmd = dateArg(a);
  const { parts, errors } = await riporParts(parseJsonText<unknown>(raw, "--partes"), a, adapter, profile, dateYmd);
  const avisosEvidencia = await fillEvidence(parts.map((p) => p.fields), { a, dateYmd, dataDir });
  const preview = await previewRiporDay({ adapter, profile, dateYmd, parts });
  const future = futureDateBlocker(dateYmd);
  preview.blockers = [...new Set([...errors, ...preview.blockers, ...parts.flatMap((p) => formBlockers(adapter.kind, { ...profile, areaProject: p.areaProject }, p.fields)), ...(future ? [future] : [])])];
  const out = arg("--out") ?? path.join(linkyDataDir(dataDir), "last-ripor-preview.json");
  await writePrivateJson(out, preview);
  printJson({
    out,
    snapshotHash: preview.snapshotHash,
    op: preview.op,
    mostrarAlUsuario: {
      fecha: dateYmd,
      reportes: preview.parts.map((p) => ({ proyectoArea: p.areaProject.label, horas: p.fields.hours, descripcion: p.fields.description, evidencia: p.fields.evidenceUrls, tarea: p.fields.taskLabel, transporte: p.fields.transportLabel })),
    },
    existingHoursSameDay: preview.existingHoursSameDay,
    proposedTotalHours: preview.proposedTotalHours,
    expectedHoursForDay: preview.expectedHoursForDay,
    blockers: preview.blockers,
    avisos: [...avisosEvidencia, ...preview.avisos],
    adapterKind: adapter.kind,
    siguiente: preview.blockers.length ? "Corregir blockers y repetir preview." : `Tras aprobación del usuario: npm run linky -- ripor apply --preview "${out}" --approve --by <usuario> --snapshot ${preview.snapshotHash}`,
  });
  if (preview.blockers.length) process.exitCode = 1;
}

async function cmdRiporPreview() {
  const split = arg("--partes");
  if (split) return cmdRiporDayPreview(split);
  const usual = await riporProfile();
  const adapter = await riporAdapterFor(usual, riporMock());
  const { profile, error: projectError } = await profileForReport(adapter, usual, { project: arg("--project"), dateYmd: dateArg(a), reportId: arg("--update") });
  const draftFile = arg("--draft");
  const auto = !draftFile && has("--auto") ? await autoDraftPayload(a, profile, dataDir) : undefined;
  const payload: RiporDraftPayload = draftFile ? await readJsonFile<RiporDraftPayload>(draftFile) : (auto ?? draftPayloadFromFlags(a, profile));
  if (payload.draft) payload.draft = fillDraftDefaults(payload.draft, profile);
  const editing = payload.reportId && payload.draft && !payload.draft.evidenceUrls.length ? await reportEvidence(adapter, payload.dateYmd, payload.reportId) : undefined;
  const avisosEvidencia = payload.draft ? await fillEvidence([payload.draft], { a, dateYmd: payload.dateYmd, dataDir, editing }) : [];
  const avisosTope = payload.draft ? await fitToLimit(payload.draft, { adapter, dateYmd: payload.dateYmd, reportId: payload.reportId }) : [];
  const preview = await previewRiporMutation({
    adapter,
    profile,
    op: payload.op ?? "create",
    dateYmd: payload.dateYmd,
    draft: payload.draft,
    reportId: payload.reportId ?? arg("--id"),
    activitiesCoverFullDay: payload.activitiesCoverFullDay,
    sustainedActivityHours: payload.sustainedActivityHours,
    coverageProof: payload.coverageProof,
  });
  const future = futureDateBlocker(preview.dateYmd);
  if (future) preview.blockers.push(future);
  if (projectError) preview.blockers.unshift(projectError);
  else preview.blockers.push(...formBlockers(adapter.kind, profile, preview.fields));
  const out = arg("--out") ?? path.join(linkyDataDir(dataDir), "last-ripor-preview.json");
  await writePrivateJson(out, preview);
  printJson({
    out,
    snapshotHash: preview.snapshotHash,
    op: preview.op,
    mostrarAlUsuario: {
      fecha: preview.dateYmd,
      proyectoArea: preview.fields?.areaProjectLabel,
      tarea: preview.fields?.taskLabel,
      horas: preview.fields?.hours,
      descripcion: preview.fields?.description,
      evidencia: preview.fields?.evidenceUrls,
      transporte: preview.fields?.transportLabel,
      antes: preview.before ?? null,
    },
    existingHoursSameDay: preview.existingHoursSameDay,
    proposedTotalHours: preview.proposedTotalHours,
    expectedHoursForDay: preview.expectedHoursForDay,
    blockers: preview.blockers,
    avisos: [...new Set([...(auto?.avisos ?? []), ...avisosTope, ...avisosEvidencia, ...preview.avisos, ...(preview.faltante ? [preview.faltante] : [])])],
    adapterKind: adapter.kind,
    siguiente: preview.blockers.length
      ? "Corregir blockers y repetir preview."
      : `Tras aprobación del usuario: npm run linky -- ripor apply --preview "${out}" --approve --by <usuario> --snapshot ${preview.snapshotHash}`,
  });
  if (preview.blockers.length) process.exitCode = 1;
}

async function cmdRiporApply() {
  if (!has("--approve")) throw new Error("Ripor apply requiere --approve.");
  const by = requiredArg("--by", "<quien-aprueba>");
  // Sin --preview: el último preview (o el de borrado). Es seguro porque el hash aprobado debe coincidir.
  const previewFile =
    arg("--preview") ?? path.join(linkyDataDir(dataDir), has("--delete-confirmed") ? "last-ripor-delete-preview.json" : "last-ripor-preview.json");
  const saved = await readJsonFile<RiporPreview | RiporDayPreview>(previewFile);
  const hash = requiredArg("--snapshot", "<hash del preview que la persona aprobó>.");
  const usual = await riporProfile();
  if ("parts" in saved) {
    const future = futureDateBlocker(saved.dateYmd);
    if (future) throw new Error(future);
    const adapterFor = (p: RiporProfile) => (riporMock() ? mockRiporAdapter() : riporAdapterFor(p, false));
    const result = await applyRiporDay({ adapterFor, profile: usual, preview: saved, snapshot: hash, dataDir, dryRun: has("--dry-run") });
    printJson({ approvedBy: by, mode: riporMock() ? "mock" : "http", result });
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const preview = saved;
  // El proyecto de este reporte puede no ser el de siempre.
  const profile = preview.areaProject ? { ...usual, areaProject: preview.areaProject } : usual;
  const approval: RiporApproval = {
    op: preview.op,
    dateYmd: preview.dateYmd,
    snapshotHash: hash,
    reportId: preview.reportId,
    deleteConfirmed: has("--delete-confirmed"),
  };
  const future = futureDateBlocker(preview.dateYmd);
  if (future) throw new Error(future);

  const before = preview.before && preview.reportId ? { [preview.dateYmd]: [{ id: preview.reportId, hours: preview.before.hours, summary: preview.before.description }] } : undefined;
  const adapter = riporMock() ? await mockRiporAdapter({ existing: before }) : await riporAdapterFor(profile, false);
  const result = await applyRiporMutation({
    adapter,
    profile,
    op: preview.op,
    dateYmd: preview.dateYmd,
    draft: preview.fields,
    reportId: preview.reportId,
    approval,
    activitiesCoverFullDay: preview.activitiesCoverFullDay,
    sustainedActivityHours: preview.coverageProof?.sustainedActivityHours,
    coverageProof: preview.coverageProof,
    dataDir,
    dryRun: has("--dry-run"),
  });
  printJson({ approvedBy: by, mode: adapter.kind, result });
  if (!result.ok) process.exitCode = 1;
}

async function cmdRiporDeletePreview() {
  const dateYmd = arg("--date");
  const id = arg("--id");
  if (!dateYmd || !id) throw new Error("Delete preview requiere --date YYYY-MM-DD y --id <reportId>");
  const profile = await riporProfile();
  const adapter = riporMock()
    ? await mockRiporAdapter({ existing: { [dateYmd]: [{ id, hours: Number(arg("--hours") ?? 8.5) }] } })
    : await riporAdapterFor(profile, false);
  const preview = await previewRiporMutation({ adapter, profile, op: "delete", dateYmd, reportId: id });
  const out = arg("--out") ?? path.join(linkyDataDir(dataDir), "last-ripor-delete-preview.json");
  await writePrivateJson(out, preview);
  printJson({ out, snapshotHash: preview.snapshotHash, nota: "Borrar requiere aprobación separada: ripor apply --approve --delete-confirmed --by <quien-aprueba> --snapshot <hash>", siguiente: `npm run linky -- ripor apply --approve --delete-confirmed --by <quien-aprueba> --snapshot ${preview.snapshotHash}`, antes: preview.before ?? null, blockers: preview.blockers });
}

async function cmdRiporUiCheck(gate: boolean) {
  const input = await jsonInput<UiCheckInput>("input", "<observación-local-de-la-UI.json> (o --input-json '<json>'; nunca mock ni cookies).");
  const profile = await riporProfile();
  if (gate) {
    const snapshotHash = arg("--snapshot");
    if (!has("--approve") || !arg("--by") || !snapshotHash) throw new Error("gate requiere --approve --by --snapshot (aprobación específica de la persona).");
    const result = gateObservedRipor(input, profile, { op: input.op, dateYmd: input.dateYmd, reportId: input.reportId, snapshotHash, deleteConfirmed: has("--delete-confirmed") });
    printJson(result);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  const preview = checkObservedRipor(input, profile);
  const out = path.join(linkyDataDir(dataDir), "last-ripor-ui-preview.json");
  await writePrivateJson(out, preview);
  printJson({ out, ...preview });
  if (preview.blockers.length) process.exitCode = 1;
}

async function cmdRiporStatus() {
  const profile = await loadOrEmptyRiporProfile(dataDir);
  const today = todayYmd();
  const proyectos = profile.setupComplete ? await riporAdapterFor(profile, riporMock()).then((x) => riporAssignments(x, profile, today)).catch(() => undefined) : undefined;
  const journal = await loadRiporJournal(dataDir);
  printJson({
    publicUrl: RIPOR_PUBLIC_URL,
    setupComplete: profile.setupComplete,
    areaProject: profile.areaProject ?? null,
    ...(proyectos?.length ? { proyectosAsignados: proyectos } : {}),
    defaultTaskLabel: profile.defaultTaskLabel,
    defaultTransport: profile.defaultTransport ?? null,
    azureProjectHints: profile.azureProjectHints,
    schedule: profile.schedule,
    browserProfileDir: riporBrowserProfileDir(dataDir),
    capabilities: defaultBrowserCapabilities(),
    journalOpen: riporJournalBlocksMutations(journal),
    journalEntries: journal.length,
    session: describeRiporSession(await loadRiporSession(await resolveRiporSecretStore())),
    adapterNote: "Modo HTTP por defecto (sesión en keyring). --mock para pruebas offline.",
  });
}

async function cmdRiporSuggest() {
  const profile = await riporProfile();
  const s = await riporSuggestion(a, profile, dataDir);
  printJson({ ...s, siguiente: `npm run linky -- ripor preview --auto --date ${s.dateYmd}  (o con --notes/--evidence propios)` });
}

const RIPOR_COMMANDS: Record<string, () => Promise<void>> = {
  setup: cmdRiporSetup,
  preview: cmdRiporPreview,
  apply: cmdRiporApply,
  "delete-preview": cmdRiporDeletePreview,
  status: cmdRiporStatus,
  login: () => cmdRiporLogin(a, dataDir),
  logout: cmdRiporLogout,
  session: () => cmdRiporSession(a, dataDir),
  catalog: () => cmdRiporCatalog(a, dataDir),
  list: () => cmdRiporList(a, dataDir),
  month: () => cmdRiporMonth(a, dataDir),
  suggest: cmdRiporSuggest,
  reconcile: () => cmdRiporReconcile(a, dataDir),
  check: () => cmdRiporUiCheck(false),
  gate: () => cmdRiporUiCheck(true),
};

const RIPOR_USAGE = `linky ripor <${Object.keys(RIPOR_COMMANDS).join("|")}>   (${RIPOR_PUBLIC_URL}; HTTP con la sesión de la persona)
  login [--paste] [--channel chrome|msedge] [--no-profile]   inicia sesión (navegador visible una vez; --paste: header cookie oculto) y toma el proyecto de tu último día reportado
  logout | session [--check | --renew] | status   cerrar sesión local, estado de la sesión, estado del perfil y journal
  catalog [--from-date YYYY-MM-DD | --recent] [--raw-out f]   proyectos, tareas y transportes (con un día ya reportado: IDs exactos; --recent busca el último)
  setup --auto | --answers <json> [--project …] [--task …] [--transporte …]   proyecto de ÁREA, tarea y transporte: de tu último día reportado, o los que elijas
  list [--date]                                    reportes de un día
  month [--month YYYY-MM] [--suggest] [--solo-ripor]  días laborables pendientes del mes (y lo que falta en Azure)
  suggest [--date] [--org …]                       descripción, evidencia y horas sustentadas desde Azure
  preview [--date] (--auto | --notes … --evidence …) [--hours h] [--sustained h] [--transporte …] [--task …]
          [--project "<proyecto>"] [--partes '[{"proyecto","horas","notas","evidencia"}]'] [--update <id>] [--under-hours "<motivo>"] [--draft <json>] [--out f]
  apply --approve --by <quien> --snapshot <hash> [--preview f] [--delete-confirmed] [--dry-run]
  delete-preview --date YYYY-MM-DD --id <reporte>  preview de borrado (apply con --delete-confirmed)
  reconcile [--id <journal> --status ok|failed]    operaciones inciertas: revisar antes de repetir
  check | gate --input <observación.json>          verificación de una observación local de la UI (o --input-json)
  --mock: adaptador en memoria (sin Ripor)`;

const MAIN_USAGE = `linky <comando> [--data-dir <ruta>]   (salida JSON; npm run linky -- <comando>)
  welcome                     logo y créditos (texto, para mostrar tal cual)
  doctor [--no-browser] [--only azure,google,ripor,chat,dev,avisos]   estado de todo y el arreglo exacto de cada problema
  day [--date] [--all] [--mail]   el día completo: Azure, Ripor, reuniones, desarrollo, borradores de chat
  alerts [--no-browser]       avisos proactivos (Ripor pendiente, PAT por vencer, Tasks estancadas…)
  reminders [--date] [--include-today]   días pendientes del registro (Ripor y Azure) y el texto del recordatorio; solo lectura
  cleanup                     cierra navegadores huérfanos de Linky
  report hours [--sprint] [--org]   horas del sprint por día: Azure, Ripor, jornada y diferencias
  report rules [--sprint] [--org]   cumplimiento de cada regla del área sobre el sprint, con lo afectado y el arreglo
  azure | ripor | calendar | mail | chat | dev | google | secrets <subcomando>   (--help en cada uno)
  profile [--deduce] [--set '<json>']   tu perfil, que Linky arma solo desde Azure; --set lo corrige: proyecto, nombre, etiqueta, ocupacion, contexto, horario
  plan --day <json>           plan del día sin escribir (--day-json '<json>' en lugar del archivo)
  preview --day <json> [--intents <json>] [--allow-hu-create] [--out f]   HU y Tasks del día en Azure (preview)
  apply --approve --by <quien> --snapshot <hash> [--preview f]   escribe el preview aprobado (por defecto el último)
  reconcile --key <clientKey>  verifica una escritura incierta del preview del día
  drafts --day <json>          borradores de mensajes del día | status | browser setup|status | mcp | mcp-config
Escrituras: preview → la persona aprueba → apply con --approve y el hash (--snapshot). Nunca sin preview.`;

/** Comandos con subcomandos: con --help o sin subcomando muestran su uso. */
const GROUPS: Record<string, (sub: string | undefined) => Promise<void>> = {
  azure: (sub) => runAzureCommand(sub, a, dataDir),
  calendar: (sub) => runCalendarCommand(sub, a, dataDir),
  chat: (sub) => runChatCommand(sub, a, dataDir),
  dev: (sub) => runDevCommand(sub, a, dataDir),
  github: (sub) => runGitHubCommand(sub, a, dataDir),
  google: (sub) => runGoogleCommand(sub, a, dataDir),
  mail: (sub) => runMailCommand(sub, a, dataDir),
  secrets: (sub) => runSecretsCommand(sub, a, dataDir),
  report: (sub) => runReportCommand(sub, a, dataDir),
  ripor: async (sub) => {
    const run = sub ? RIPOR_COMMANDS[sub] : undefined;
    if (run) return run();
    printUsage(RIPOR_USAGE, sub);
  },
};

async function main() {
  // La organización puede llegar por su nombre o su etiqueta (así la suele nombrar el asistente): se resuelve una vez aquí.
  await normalizeOrgArgv(process.argv, dataDir);
  const cmd = process.argv[2];
  // «Puedo crear HU» de la persona en este equipo (CLI y MCP locales; en la web llega en LINKY_ACCESS).
  if (cmd === "azure" || cmd === "preview" || cmd === "apply") await (await import("../azure/huPermission.js")).loadHuGrants(dataDir).catch(() => []);
  const sub = has("--help") ? undefined : process.argv[3];
  const group = cmd ? GROUPS[cmd] : undefined;
  if (group) return group(sub);
  if (has("--help") || cmd === "help") return printUsage(MAIN_USAGE);
  switch (cmd) {
    case "profile":
      return runProfile(a, dataDir);
    case "plan":
      return printJson((await readDayPlan()).plan);
    case "preview":
      return cmdPreview();
    case "apply":
      return cmdApply();
    case "reconcile":
      return cmdReconcile();
    case "drafts": {
      const { profile, plan } = await readDayPlan();
      return printJson(await writeDayMessageDrafts(profile, plan, dataDir));
    }
    case "status":
      return cmdStatus();
    case "browser":
      if (sub === "setup") return printJson(await writeBrowserSetup(dataDir));
      if (sub === "status") return printJson(await browserSetupStatus(dataDir));
      throw new Error("browser setup|status: solo genera la configuración MCP local; no instala ni conecta nada.");
    case "welcome":
      return console.log(renderBanner());
    case "doctor": {
      const only = a.arg("--only")?.split(",").map((p) => p.trim());
      const unknown = only?.find((p) => !DOCTOR_PARTS.includes(p as DoctorPart));
      if (unknown !== undefined) throw new LinkyError(`--only inválido: ${unknown} (${DOCTOR_PARTS.join(", ")})`, "npm run linky -- doctor");
      const r = await runDoctor({ dataDir, skipBrowser: has("--no-browser"), only: only as DoctorPart[] | undefined });
      printJson(r);
      if (!r.ok) process.exitCode = 1;
      return;
    }
    case "day":
      return runDay(a, dataDir);
    case "mcp": {
      const { startServer } = await import("../mcp/server.js");
      return startServer();
    }
    case "mcp-config": {
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
      const args = [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "agent", "lib", "mcp", "server.ts")];
      return printJson({
        nota: "Pega esto en la configuración MCP de tu asistente (clave mcpServers; en VS Code la clave es servers).",
        mcpServers: { linky: { command: "node", args } },
      });
    }
    case "alerts":
      return runAlerts(a, dataDir);
    case "reminders":
      return runReminders(a, dataDir);
    case "cleanup": {
      const r = await cleanupLinkyBrowsers(dataDir);
      return printJson({ ...r, mensaje: r.killed.length ? `Cerrados ${r.killed.length} proceso(s) huérfanos de Linky.` : "Sin navegadores huérfanos de Linky." });
    }
    default:
      return printUsage(MAIN_USAGE, cmd);
  }
}

/** Fin de la llamada (lo espera el proceso caliente, ver mcp/warmHost.ts). */
export const done = main().catch((e) => {
  // JSON en stdout, sin cookies ni cabeceras de autenticación; exitCode (no process.exit): en Windows salir con
  // handles de red abiertos dispara una aserción de libuv.
  printError(e);
});
