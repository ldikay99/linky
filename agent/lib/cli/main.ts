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
import { runOnboarding, type OnboardingAnswers } from "../onboarding/wizard.js";
import { buildDayPlan, type DayInput } from "../planning/day.js";
import { loadProfile, profileExistsSummary } from "../profile/store.js";
import { applyRiporMutation, previewRiporMutation } from "../ripor/apply.js";
import { describeRiporSession, loadRiporSession, resolveRiporSecretStore } from "../ripor/http/index.js";
import { loadRiporJournal, riporJournalBlocksMutations } from "../ripor/journal.js";
import { loadOrEmptyRiporProfile, loadRiporProfile, saveRiporProfile } from "../ripor/profileStore.js";
import { buildRiporProfileFromSetup, type RiporSetupInput } from "../ripor/setup.js";
import { RIPOR_PUBLIC_URL, type RiporApproval } from "../ripor/types.js";
import { checkObservedRipor, gateObservedRipor, type UiCheckInput } from "../ripor/uiCheck.js";
import { planLocalOsReminder } from "../security/localReminder.js";
import { patReminderFor } from "../security/patLifecycle.js";
import { linkyDataDir } from "../security/paths.js";
import { patStatusLabel, readAzurePat } from "../security/secrets.js";
import { createSessionSecretStore, type SecretStore } from "../security/secretStore.js";
import { normalizeOrgArgv, readOrgPat } from "../azure/orgs.js";
import { parseVaultKey } from "../security/vaultStore.js";
import { parseJsonText, readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import type { ApplyPreview } from "../types.js";
import { DEFAULT_SAFE_INTENTS, rejectCloseIntents, type DeliveryIntent } from "../azure/states.js";
import { canClose, writeScope } from "../azure/scope.js";
import { runAlerts } from "./alertsCmd.js";
import { runReminders } from "./remindersCmd.js";
import { argvHelpers, dataDirFrom } from "./args.js";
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
  draftPayloadFromFlags,
  fillDraftDefaults,
  futureDateBlocker,
  requireRiporSetup,
  mockRiporAdapter,
  riporAdapterFor,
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

async function requireProfile() {
  const profile = await loadProfile(dataDir);
  if (!profile) throw new LinkyError("No hay perfil de Linky: falta el onboarding.", "npm run linky -- onboarding --answers <respuestas.json>");
  return profile;
}

/**
 * Backend explícito de secretos para el onboarding. Sin él, o con keyring o vault, el almacén por defecto: la bóveda
 * de la persona si hay LINKY_VAULT_KEY (la web), si no el llavero del sistema.
 */
function secretBackendArg(): "env" | "session" | undefined {
  const raw = arg("--secret-backend") || process.env.LINKY_SECRET_BACKEND || undefined;
  if (raw === "vault" && !parseVaultKey(process.env.LINKY_VAULT_KEY)) throw new Error("--secret-backend vault necesita LINKY_VAULT_KEY.");
  if (raw === undefined || raw === "keyring" || raw === "vault") return undefined;
  if (raw === "env" || raw === "session") return raw;
  throw new Error(`--secret-backend inválido: ${raw} (usa env, session, keyring o vault).`);
}

/** Lo que se puede saber de la persona sin preguntarle, y su perfil actual si ya lo tiene. */
async function cmdOnboardingDeduce() {
  const { deduceFromAzure } = await import("../onboarding/deduce.js");
  const access = await resolveAzureAccess({ org: arg("--org"), dataDir });
  const [azure, profile] = await Promise.all([deduceFromAzure(access), loadProfile(dataDir)]);
  printJson({
    azure,
    perfil: profile
      ? {
          organizacion: profile.azure.organizationUrl,
          proyecto: profile.azure.project,
          ocupacion: profile.workContext.occupation,
          contexto: profile.workContext.projectContext,
          etiqueta: profile.responsibility.responsibleTag,
          lunesAJueves: profile.schedule.mondayToThursday,
          viernes: profile.schedule.friday,
          almuerzo: profile.schedule.lunchStart && profile.schedule.lunchEnd ? { start: profile.schedule.lunchStart, end: profile.schedule.lunchEnd } : undefined,
          creaHu: profile.huCreation,
          cierraTask: profile.taskClose,
          cierraHu: profile.huClose,
        }
      : null,
    nota: "Propuestas para confirmar con la persona: nada queda guardado. Pregunta solo lo que falte.",
  });
}

/** Al guardar el perfil, cada lectura de Azure tiene poco tiempo: si no contesta, el perfil se guarda igual (ver wizard.ts). */
const ONBOARDING_AZURE_MS = 15_000;
const briefFetch: typeof fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.any([...(init?.signal ? [init.signal] : []), AbortSignal.timeout(ONBOARDING_AZURE_MS)]) });

async function cmdOnboarding() {
  if (has("--deduce")) return cmdOnboardingDeduce();
  const answers = await readJsonFile<OnboardingAnswers>(requiredArg("--answers", "<json>"));
  const useMock = azureMock();
  // Bienvenida por stderr: stdout queda como JSON para la IA.
  process.stderr.write(`${renderBanner({ color: Boolean(process.stderr.isTTY) && !process.env.NO_COLOR })}\n`);
  // Sin "pat" en el JSON: usar el que `azure connect` ya guardó en el llavero (nunca escribir el token a archivos).
  let patStoredIn: SecretStore["backend"] | undefined;
  if (!answers.pat?.trim() && !useMock) {
    const access = await resolveAzureAccess({ org: answers.organizationUrl, dataDir });
    if (!access.auth.pat) throw new Error("Falta PAT: ejecuta primero npm run linky -- azure connect --org <url>.");
    answers.pat = access.auth.pat;
    const store = await resolveRiporSecretStore();
    if (await readOrgPat(store, access.organizationUrl)) patStoredIn = store.backend;
  }
  const fallback = secretBackendArg();
  const result = await runOnboarding(answers, {
    dataDir,
    secretFallbackBackend: fallback ?? (useMock ? "session" : undefined),
    patStoredIn,
    secretStore: useMock && !fallback ? createSessionSecretStore() : undefined,
    createClient: (org, project, pat) => (useMock ? createMockAzureClient().client : createHttpAzureClient({ organizationUrl: org, project, pat }, briefFetch)),
  });
  const life = result.profile.patLifecycle;
  printJson({
    profilePath: result.profilePath,
    summary: profileExistsSummary(result.profile),
    permissionNotes: result.permissionNotes,
    fieldNotes: result.fieldNotes,
    secretBackend: result.secretBackend,
    pat: patStatusLabel(true),
    fullAccessWarning: result.fullAccessWarning ?? null,
    patLifecycle: life ? { dateSource: life.dateSource, expiresOn: life.expiresOn, scopeChoice: life.scopeChoice, deviceTimeZone: life.deviceTimeZone } : null,
    mode: useMock ? "mock" : "http",
  });
}

async function loadClientForProfile() {
  const profile = await requireProfile();
  if (azureMock()) return { profile, client: createMockAzureClient().client, mode: "mock" as const };
  // PAT (preferido) o sesión web de `azure login`.
  const access = await resolveAzureAccess({ org: profile.azure.organizationUrl, dataDir });
  const client = createHttpAzureClient({ organizationUrl: profile.azure.organizationUrl, project: profile.azure.project, ...access.auth });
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
  const profile = await loadProfile(dataDir);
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
    secretBackend: profile.secretBackend ?? null,
    schedulingEnabled: profile.messaging.schedulingEnabled,
    patReminder: patReminderFor(profile.patLifecycle),
    localOsReminderPlan: profile.patLifecycle ? planLocalOsReminder(profile.patLifecycle) : null,
  });
}

async function cmdRiporSetup() {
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
  const p = await saveRiporProfile(result.profile, dataDir);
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

async function cmdRiporPreview() {
  const profile = requireRiporSetup(await loadRiporProfile(dataDir));
  const draftFile = arg("--draft");
  const auto = !draftFile && has("--auto") ? await autoDraftPayload(a, profile, dataDir) : undefined;
  const payload: RiporDraftPayload = draftFile ? await readJsonFile<RiporDraftPayload>(draftFile) : (auto ?? draftPayloadFromFlags(a, profile));
  if (payload.draft) payload.draft = fillDraftDefaults(payload.draft, profile);
  const adapter = await riporAdapterFor(profile, riporMock());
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
    avisos: auto?.avisos ?? [],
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
  const preview = await readJsonFile<Awaited<ReturnType<typeof previewRiporMutation>>>(previewFile);
  const hash = requiredArg("--snapshot", "<hash del preview que la persona aprobó>.");
  const profile = requireRiporSetup(await loadRiporProfile(dataDir));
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
  const profile = requireRiporSetup(await loadRiporProfile(dataDir));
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
  const profile = await loadRiporProfile(dataDir);
  if (!profile) throw new Error("Falta ripor setup: npm run linky -- ripor setup.");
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
  const journal = await loadRiporJournal(dataDir);
  printJson({
    publicUrl: RIPOR_PUBLIC_URL,
    setupComplete: profile.setupComplete,
    areaProject: profile.areaProject ?? null,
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
  const profile = requireRiporSetup(await loadRiporProfile(dataDir));
  const s = await riporSuggestion(a, profile, dataDir);
  printJson({ ...s, siguiente: `npm run linky -- ripor preview --auto --date ${s.dateYmd}  (o con --notes/--evidence propios)` });
}

const RIPOR_COMMANDS: Record<string, () => Promise<void>> = {
  setup: cmdRiporSetup,
  preview: cmdRiporPreview,
  apply: cmdRiporApply,
  "delete-preview": cmdRiporDeletePreview,
  status: cmdRiporStatus,
  login: () => cmdRiporLogin(a),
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
  login [--paste] [--channel chrome|msedge]        inicia sesión (navegador visible una vez; --paste: header cookie oculto)
  logout | session [--check | --renew] | status   cerrar sesión local, estado de la sesión, estado del perfil y journal
  catalog [--from-date YYYY-MM-DD | --recent] [--raw-out f]   proyectos, tareas y transportes (con un día ya reportado: IDs exactos; --recent busca el último)
  setup --answers <json> [--project …] [--task …] [--transporte …]   guarda el proyecto de ÁREA y los valores por defecto
  list [--date]                                    reportes de un día
  month [--month YYYY-MM] [--suggest] [--solo-ripor]  días laborables pendientes del mes (y lo que falta en Azure)
  suggest [--date] [--org …]                       descripción, evidencia y horas sustentadas desde Azure
  preview [--date] (--auto | --notes … --evidence …) [--hours h] [--sustained h] [--transporte …] [--task …]
          [--update <id>] [--under-hours "<motivo>"] [--trabajo-extra] [--draft <json>] [--out f]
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
  onboarding --answers <json> [--mock] [--secret-backend env|session|keyring|vault]   perfil de la persona
  onboarding --deduce [--org …]   lo que se puede saber sin preguntar: nombre, proyecto, etiqueta y HU desde Azure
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
    case "onboarding":
      return cmdOnboarding();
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
