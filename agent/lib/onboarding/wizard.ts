import type { AzureClient } from "../azure/client.js";
import { detectProcessMeta, summarizeFieldAvailability } from "../azure/fields.js";
import {
  createEmptyProfile as buildProfile,
  defaultSchedule,
  defaultEvidence,
  defaultDescription,
  defaultEstimate,
  saveProfile as persist,
} from "../profile/store.js";
import { saveAzurePat, patStatusLabel } from "../security/secrets.js";
import type { SecretStore } from "../security/secretStore.js";
import { validateOrganizationUrl } from "../security/orgUrl.js";
import {
  detectDeviceTimeZone,
  FULL_ACCESS_WARNING,
  isValidIanaTimeZone,
  systemClock,
  validatePatLifecycleInput,
  type PatScopeChoice,
  type Clock,
} from "../security/patLifecycle.js";
import { loadAzureOrgs, orgKey } from "../azure/orgs.js";
import { ymdInTimeZone } from "../planning/dates.js";
import { interpretAmbiguousWorkweekText } from "../planning/scheduleParse.js";
import type { ClosePolicy, HuCreationPolicy, LinkyProfile } from "../types.js";

export type OnboardingAnswers = {
  organizationUrl: string;
  /** Obligatorio — nunca inferir. */
  project: string;
  team?: string;
  pat: string;
  defaultTags?: string[];
  /** Asignado (Assigned To) */
  assignedDisplayName?: string;
  assignedEmail?: string;
  /** Responsable separado */
  responsibleDisplayName?: string;
  responsibleTag?: string;
  responsibleMention?: string;
  occupation: string;
  projectContext: string;
  titleConvention?: string;
  huCreation: HuCreationPolicy;
  huRefine?: HuCreationPolicy;
  taskDelivery: ClosePolicy;
  taskClose: ClosePolicy;
  huClose: ClosePolicy;
  mondayToThursday?: { start: string; end: string };
  friday?: { start: string; end: string };
  /** Obligatorio preguntar */
  lunchMinutes: number;
  lunchStart?: string;
  lunchEnd?: string;
  /** Debe ser true tras mostrar interpretación lun-jue/vie */
  confirmScheduleInterpretation: boolean;
  ambiguousScheduleText?: string;
  holidays?: string[];
  absences?: string[];
  patCreatedOn?: string;
  /**
   * No se le pregunta a la persona. Sin él se usa el que registró `azure connect` / `azure expires --from-mail` para
   * la organización; si tampoco hay, se sigue sin fecha (Linky detecta el token vencido al fallar).
   */
  patExpiresOn?: string;
  deviceTimeZone?: string;
  confirmDeviceTimeZone?: boolean;
  scopeChoice?: PatScopeChoice;
  fullAccessAcknowledged?: boolean;
  localOsReminderOptIn?: boolean;
  planningMarginPercent?: number;
};

export const ONBOARDING_QUESTIONS: Array<{ id: string; prompt: string; once: true }> = [
  { id: "organizationUrl", prompt: "URL org Azure (https://dev.azure.com/{org} o https://{org}.visualstudio.com)", once: true },
  { id: "project", prompt: "Nombre EXACTO del proyecto Azure (obligatorio; no se infiere)", once: true },
  { id: "pat", prompt: "PAT Azure (entrada oculta → keyring). Necesario para trabajar.", once: true },
  { id: "occupation", prompt: "¿A qué te dedicas / rol? (para redactar HU y Tasks contextualizadas)", once: true },
  { id: "projectContext", prompt: "¿De qué trata el proyecto? (contexto de dominio, obligatorio)", once: true },
  { id: "assignedDisplayName", prompt: "Persona asignada (System.AssignedTo)", once: true },
  { id: "responsibleTag", prompt: "Tag del responsable (System.Tags) — separado de Assigned To", once: true },
  { id: "responsibleMention", prompt: "Mención del responsable en descripción (opcional, distinta del tag)", once: true },
  { id: "huCreation", prompt: "¿Quién CREA las HU? user_or_ai_with_approval | leader_or_third_party_only", once: true },
  { id: "huRefine", prompt: "¿Quién REFINA las HU? (misma o distinta política)", once: true },
  { id: "schedule", prompt: "Confirmar horario: lun–jue 08:30–18:00 y viernes 08:00–17:00 (interpretación del texto ambiguo)", once: true },
  { id: "lunchMinutes", prompt: "¿Cuánto dura el almuerzo (minutos)? Obligatorio; no inventar.", once: true },
  { id: "scopeChoice", prompt: "Scopes del PAT: full_access (recomendado, a 90 días; ack requerido) | work_items_rw (mínimo)", once: true },
];

/**
 * Vencimiento que registró `azure connect` / `azure expires --from-mail` para la organización. Una fecha pasada o
 * inválida no sirve de recordatorio: se sigue sin ella (el token vencido se detecta al fallar).
 */
async function registeredExpiry(organizationUrl: string, tz: string, deps: { dataDir?: string; clock?: Clock; nowMs?: number }): Promise<string | undefined> {
  const entry = (await loadAzureOrgs(deps.dataDir)).orgs.find((o) => orgKey(o.organizationUrl) === orgKey(organizationUrl));
  const v = entry?.expiresOn;
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const today = ymdInTimeZone(deps.nowMs ?? (deps.clock ?? systemClock).nowMs(), isValidIanaTimeZone(tz) ? tz : "UTC");
  return v > today ? v : undefined;
}

/** Azure no contestó (tiempo agotado o sin red): no es una negativa, así que no impide guardar el perfil. */
export function isNoAnswer(e: unknown): boolean {
  const err = e as { name?: string; message?: string; cause?: { code?: string } } | null;
  if (!err) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  return err.name === "TypeError" && /fetch failed|network|socket|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/i.test(`${err.message ?? ""} ${err.cause?.code ?? ""}`);
}
const NO_ANSWER_NOTE = "Azure no respondió a tiempo al guardar el perfil: el acceso se comprueba la próxima vez que se use.";

export async function runOnboarding(
  answers: OnboardingAnswers,
  deps: {
    createClient: (org: string, project: string, pat: string) => AzureClient;
    dataDir?: string;
    workItemTypes?: string[];
    secretStore?: SecretStore;
    secretFallbackBackend?: "env" | "session";
    /** El PAT ya está guardado para su organización (`azure connect`), en este almacén: no se guarda otra copia. */
    patStoredIn?: SecretStore["backend"];
    clock?: Clock;
    nowMs?: number;
  },
): Promise<{
  profile: LinkyProfile;
  profilePath: string;
  permissionNotes: string[];
  fieldNotes: string[];
  secretBackend: string;
  fullAccessWarning?: string;
  scheduleSummary: string;
}> {
  if (!answers.project?.trim()) throw new Error("project es obligatorio en setup; no hay default.");
  if (!answers.occupation?.trim()) throw new Error("occupation es obligatorio.");
  if (!answers.projectContext?.trim()) throw new Error("projectContext es obligatorio.");
  if (answers.lunchMinutes == null || answers.lunchMinutes < 0) {
    throw new Error("lunchMinutes es obligatorio (pregunta de almuerzo; no inventar).");
  }
  if (answers.confirmScheduleInterpretation !== true) {
    throw new Error(
      "Debes confirmar la interpretación del horario (lun–jue 08:30–18:00 / viernes 08:00–17:00) con confirmScheduleInterpretation=true.",
    );
  }

  const org = validateOrganizationUrl(answers.organizationUrl);
  if (!answers.pat.trim()) throw new Error("PAT requerido.");

  const ambiguous = interpretAmbiguousWorkweekText(
    answers.ambiguousScheduleText ??
      "lunes a viernes 8:30–18 y viernes 8–17",
  );
  const mondayToThursday = answers.mondayToThursday ?? ambiguous.interpretation.mondayToThursday;
  const friday = answers.friday ?? ambiguous.interpretation.friday;

  const detectedTz = detectDeviceTimeZone();
  const tz = answers.deviceTimeZone?.trim() || detectedTz;
  if (answers.deviceTimeZone && answers.deviceTimeZone !== detectedTz && answers.confirmDeviceTimeZone !== true) {
    throw new Error(
      `deviceTimeZone (${answers.deviceTimeZone}) difiere de la detectada (${detectedTz}). Confirma confirmDeviceTimeZone=true.`,
    );
  }

  const scopeChoice: PatScopeChoice = answers.scopeChoice ?? "work_items_rw";
  const expiresOn = answers.patExpiresOn?.trim() || (await registeredExpiry(org.organizationUrl, tz, deps));
  const life = validatePatLifecycleInput({
    createdOn: answers.patCreatedOn,
    expiresOn,
    deviceTimeZone: tz,
    scopeChoice,
    fullAccessAcknowledged: answers.fullAccessAcknowledged,
    clock: deps.clock,
    nowMs: deps.nowMs,
  });
  if (!life.ok) throw new Error(life.errors.join(" | "));

  const saved = deps.patStoredIn
    ? { backend: deps.patStoredIn }
    : await saveAzurePat(answers.pat, {
        store: deps.secretStore,
        fallbackBackend: deps.secretFallbackBackend,
        dataDir: deps.dataDir,
      });

  // Azure ya validó el token al conectarlo: si ahora no responde a tiempo, el perfil se guarda igual y se comprueba al usarlo.
  // Solo una respuesta de Azure que niega el acceso (proyecto o token) detiene el guardado.
  const client = deps.createClient(org.organizationUrl, answers.project, answers.pat);
  const probe = await client.probePermissions().catch((e: unknown) => {
    if (!isNoAnswer(e)) throw e;
    return { canRead: true, canCreateWorkItems: false, canUpdateWorkItems: false, canChangeState: false, notes: [NO_ANSWER_NOTE] };
  });
  if (!probe.canRead) throw new Error(`Sin acceso de lectura: ${probe.notes.join(" ")}`);

  const types = deps.workItemTypes ?? ["Task", "User Story"];
  const processCache: LinkyProfile["processCache"] = {};
  const fieldNotes: string[] = [];
  // Los campos de cada tipo se leen a la vez; el que falte se lee de Azure cuando haga falta (apply/preview.ts).
  const metas = await Promise.allSettled(types.map((tName) => detectProcessMeta(client, tName)));
  types.forEach((tName, i) => {
    const m = metas[i];
    if (m.status === "fulfilled") {
      processCache[tName] = m.value;
      fieldNotes.push(`--- ${tName} ---`, ...summarizeFieldAvailability(m.value.fields));
    } else {
      fieldNotes.push(`No se pudo detectar metadata de ${tName}: ${(m.reason as Error)?.message ?? String(m.reason)}`);
    }
  });

  const schedule = defaultSchedule();
  schedule.timezone = tz === "America/Bogota" || !answers.deviceTimeZone ? "America/Bogota" : tz;
  schedule.mondayToThursday = mondayToThursday;
  schedule.friday = friday;
  schedule.lunchAsked = true;
  schedule.lunchMinutes = answers.lunchMinutes;
  schedule.lunchStart = answers.lunchStart;
  schedule.lunchEnd = answers.lunchEnd;
  schedule.scheduleInterpretationConfirmed = true;
  schedule.holidays = answers.holidays ?? [];
  schedule.absences = answers.absences ?? [];

  const tags = [
    ...(answers.defaultTags ?? []),
    ...(answers.responsibleTag ? [answers.responsibleTag] : []),
  ].filter(Boolean);

  const profile = buildProfile({
    azure: {
      organizationUrl: org.organizationUrl,
      project: answers.project.trim(),
      team: answers.team,
      identityDisplayName: answers.assignedDisplayName,
      identityEmail: answers.assignedEmail,
      defaultTags: tags,
    },
    responsibility: {
      assignedDisplayName: answers.assignedDisplayName,
      assignedEmail: answers.assignedEmail,
      responsibleDisplayName: answers.responsibleDisplayName,
      responsibleTag: answers.responsibleTag,
      responsibleMention: answers.responsibleMention,
    },
    workContext: {
      occupation: answers.occupation.trim(),
      projectContext: answers.projectContext.trim(),
      titleConvention: answers.titleConvention,
    },
    huCreation: answers.huCreation,
    huRefine: answers.huRefine ?? answers.huCreation,
    taskDelivery: answers.taskDelivery,
    taskClose: answers.taskClose,
    huClose: answers.huClose,
    schedule,
    estimate: {
      ...defaultEstimate(),
      planningMarginPercent: answers.planningMarginPercent ?? 10,
    },
    evidence: defaultEvidence(),
    description: defaultDescription(),
    lastPermissionProbe: {
      ...probe,
      canCreateWorkItems: false,
      canUpdateWorkItems: false,
      canChangeState: false,
      notes: [
        ...probe.notes,
        `${patStatusLabel(true)} vía ${saved.backend}.`,
        "Estados: planeación / en curso / entregado. Linky no cierra work items: el cierre lo hace el líder del equipo.",
      ],
    },
    processCache,
    secretBackend: saved.backend,
    patLifecycle: {
      ...life.value,
      localOsReminderOptIn: answers.localOsReminderOptIn === true,
    },
  });

  const path = await persist(profile, deps.dataDir);
  return {
    profile,
    profilePath: path,
    permissionNotes: probe.notes,
    fieldNotes,
    secretBackend: saved.backend,
    fullAccessWarning: scopeChoice === "full_access" ? FULL_ACCESS_WARNING : undefined,
    scheduleSummary: ambiguous.summary,
  };
}
