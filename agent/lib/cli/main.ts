#!/usr/bin/env node
/**
 * CLI determinista de Linky (sin IA pagada). stdout lleva JSON; los errores van por stderr con código de salida 1.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyPreview, reconcileClientKey } from "../apply/apply.js";
import { previewDayChanges } from "../apply/preview.js";
import { createHttpAzureClient, createMockAzureClient } from "../azure/client.js";
import { createMockRiporUiAdapter } from "../browser/adapter.js";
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
import { evaluatePatReminder } from "../security/patLifecycle.js";
import { linkyDataDir } from "../security/paths.js";
import { safeErrorText } from "../security/redact.js";
import { patStatusLabel, readAzurePat } from "../security/secrets.js";
import { createSessionSecretStore } from "../security/secretStore.js";
import { parseJsonText, readJsonFile, writePrivateJson } from "../storage/jsonFile.js";
import type { ApplyPreview } from "../types.js";
import type { DeliveryIntent } from "../azure/states.js";
import { runAlerts } from "./alertsCmd.js";
import { argvHelpers, dataDirFrom } from "./args.js";
import { resolveAzureAccess, runAzureCommand } from "./azureCmd.js";
import { renderBanner } from "./banner.js";
import { runCalendarCommand } from "./calendarCmd.js";
import { runChatCommand } from "./chatCmd.js";
import { runDay } from "./dayCmd.js";
import { runDevCommand } from "./devCmd.js";
import { runDoctor } from "./doctorCmd.js";
import { runGoogleCommand } from "./googleCmd.js";
import { runMailCommand } from "./mailCmd.js";
import { printJson } from "./output.js";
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
  if (!profile) throw new Error("No hay perfil. Ejecuta onboarding primero.");
  return profile;
}

/** Backend explícito de secretos para el onboarding (sin él, el llavero del sistema). */
function secretBackendArg(): "env" | "session" | undefined {
  const raw = arg("--secret-backend") || process.env.LINKY_SECRET_BACKEND || undefined;
  if (raw === undefined || raw === "env" || raw === "session") return raw;
  throw new Error(`--secret-backend inválido: ${raw} (usa env o session).`);
}

async function cmdOnboarding() {
  const answers = await readJsonFile<OnboardingAnswers>(requiredArg("--answers", "<json>"));
  const useMock = azureMock();
  // Bienvenida por stderr: stdout queda como JSON para la IA.
  process.stderr.write(`${renderBanner({ color: Boolean(process.stderr.isTTY) && !process.env.NO_COLOR })}\n`);
  // Sin "pat" en el JSON: usar el que `azure connect` ya guardó en el llavero (nunca escribir el token a archivos).
  if (!answers.pat?.trim() && !useMock) {
    const access = await resolveAzureAccess({ org: answers.organizationUrl, dataDir });
    if (!access.auth.pat) throw new Error("Falta PAT: ejecuta primero npm run linky -- azure connect --org <url>.");
    answers.pat = access.auth.pat;
  }
  const fallback = secretBackendArg();
  const result = await runOnboarding(answers, {
    dataDir,
    secretFallbackBackend: fallback ?? (useMock ? "session" : undefined),
    secretStore: useMock && !fallback ? createSessionSecretStore() : undefined,
    createClient: (org, project, pat) => (useMock ? createMockAzureClient().client : createHttpAzureClient({ organizationUrl: org, project, pat })),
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

async function readDayPlan() {
  const profile = await requireProfile();
  const input = await readJsonFile<DayInput>(requiredArg("--day", "<json>"));
  return { profile, plan: buildDayPlan(profile, input) };
}

const INTENTS: readonly DeliveryIntent[] = ["planeado", "en_curso", "entregado", "cerrado"];

/** --intents '{"<actividad>":"entregado"}' validado. */
function intentsArg(): Record<string, DeliveryIntent> | undefined {
  const raw = arg("--intents");
  if (!raw) return undefined;
  const parsed = parseJsonText<unknown>(raw, "--intents");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error('--intents debe ser un objeto JSON: {"<actividad>":"entregado"}.');
  for (const [k, v] of Object.entries(parsed)) {
    if (!INTENTS.includes(v as DeliveryIntent)) throw new Error(`--intents: "${k}" tiene "${String(v)}" (usa ${INTENTS.join(", ")}).`);
  }
  return parsed as Record<string, DeliveryIntent>;
}

async function cmdPreview() {
  const { profile, client, mode } = await loadClientForProfile();
  const plan = buildDayPlan(profile, await readJsonFile<DayInput>(requiredArg("--day", "<json>")));
  const preview = await previewDayChanges(profile, plan, client, { intents: intentsArg(), allowHuCreate: has("--allow-hu-create") });
  const out = arg("--out") ?? path.join(linkyDataDir(dataDir), "last-preview.json");
  await writePrivateJson(out, preview);
  printJson({ mode, out, snapshotHash: preview.snapshotHash, humanSummary: preview.humanSummary, changes: preview.changes.length });
}

async function cmdApply() {
  if (!has("--approve")) throw new Error("Apply requiere --approve (autorización explícita).");
  const by = requiredArg("--by", "<quien-aprueba>");
  const preview = await readJsonFile<ApplyPreview>(requiredArg("--preview", "<json>"));
  // El hash que la persona aprobó es obligatorio: sin él se aplicaría lo que haya en el archivo en ese momento.
  const hash = requiredArg("--snapshot", "<hash del preview que la persona aprobó>.");
  const { client, mode, profile } = await loadClientForProfile();
  const result = await applyPreview(client, preview, { approved: true, approvedBy: by, approvedSnapshotHash: hash, note: arg("--note") }, { dataDir, profile });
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
    patReminder: profile.patLifecycle ? evaluatePatReminder(profile.patLifecycle) : null,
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
    printJson({ ok: false, errors: result.errors, warnings: result.warnings });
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
    warnings: result.warnings,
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
    avisos: auto?.warnings ?? [],
    adapterKind: adapter.kind,
    next: preview.blockers.length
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
  const adapter = riporMock() ? createMockRiporUiAdapter({ existing: before }) : await riporAdapterFor(profile, false);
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
    ? createMockRiporUiAdapter({ existing: { [dateYmd]: [{ id, hours: Number(arg("--hours") ?? 8.5) }] } })
    : await riporAdapterFor(profile, false);
  const preview = await previewRiporMutation({ adapter, profile, op: "delete", dateYmd, reportId: id });
  const out = arg("--out") ?? path.join(linkyDataDir(dataDir), "last-ripor-delete-preview.json");
  await writePrivateJson(out, preview);
  printJson({ out, snapshotHash: preview.snapshotHash, note: "Apply delete requiere --approve --delete-confirmed --by …", antes: preview.before ?? null, blockers: preview.blockers });
}

async function cmdRiporUiCheck(gate: boolean) {
  const input = await readJsonFile<UiCheckInput>(requiredArg("--input", "<observación-local-de-la-UI.json> (nunca mock ni cookies)."));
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

/** Ayuda: sin subcomando sale bien; con uno desconocido, código 1. */
function usage(text: string, unknown: boolean): void {
  console.log(text);
  if (unknown) process.exitCode = 1;
}

async function main() {
  const [cmd, sub] = [process.argv[2], process.argv[3]];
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
      const r = await runDoctor({ dataDir, skipBrowser: has("--no-browser") });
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
    case "cleanup": {
      const r = await cleanupLinkyBrowsers(dataDir);
      return printJson({ ...r, message: r.killed.length ? `Cerrados ${r.killed.length} proceso(s) huérfanos de Linky.` : "Sin navegadores huérfanos de Linky." });
    }
    case "google":
      return runGoogleCommand(sub, a, dataDir);
    case "dev":
      return runDevCommand(sub, a, dataDir);
    case "mail":
      return runMailCommand(sub, a, dataDir);
    case "calendar":
      return runCalendarCommand(sub, a, dataDir);
    case "chat":
      return runChatCommand(sub, a, dataDir);
    case "azure":
      return runAzureCommand(sub, a, dataDir);
    case "secrets":
      return runSecretsCommand(sub, a, dataDir);
    case "ripor": {
      const run = sub ? RIPOR_COMMANDS[sub] : undefined;
      if (run) return run();
      return usage(
        `linky ripor <${Object.keys(RIPOR_COMMANDS).join("|")}>
URL: ${RIPOR_PUBLIC_URL}
HTTP con la sesión del usuario (keyring); navegador solo en "ripor login". --mock offline.`,
        Boolean(sub),
      );
    }
    default:
      console.log(renderBanner());
      return usage(
        `Linky CLI
Comandos: welcome | doctor | day | alerts | cleanup | mcp | mcp-config | onboarding | plan | preview | apply | reconcile | drafts | status | azure | ripor | google | chat | calendar | mail | dev | browser | secrets
Flags: --data-dir --mock --secret-backend env|session --approve --by --snapshot --key
Ripor: ripor login|catalog|setup|list|preview|apply|delete-preview|reconcile|status (URL https://ripor.co/u/horas)
PAT: keyring OS; alternativa explícita env/session. Nunca archivo plaintext. Accesos a secretos: secrets audit.
Expiry/scopes: user-reported (no se leen del string PAT). Recordatorio OS solo opt-in.
Scheduling no se activa al instalar.`,
        Boolean(cmd),
      );
  }
}

main().catch((e) => {
  // Sin cookies ni cabeceras de autenticación (los errores de red de Playwright las incluyen).
  console.error(safeErrorText(e));
  // exitCode (no process.exit): en Windows salir con handles de red abiertos dispara una aserción de libuv.
  process.exitCode = 1;
});
