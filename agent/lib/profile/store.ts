import type { LinkyProfile } from "../types.js";
import { profilePath } from "../security/paths.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import { assertNoSecretInObject } from "../security/secrets.js";
import { LinkyError } from "../cli/output.js";
import { defaultProposedSchedule } from "../planning/scheduleParse.js";

export function defaultSchedule(): LinkyProfile["schedule"] {
  const base = defaultProposedSchedule("America/Bogota");
  return {
    ...base,
    lunchMinutes: 60,
  };
}

export function defaultEvidence(): LinkyProfile["evidence"] {
  return {
    allowLinks: true,
    allowImages: true,
    maxImageBytes: 5 * 1024 * 1024,
    allowedImageMime: ["image/png", "image/jpeg", "image/webp", "image/gif"],
    requireAccessNote: true,
  };
}

export function defaultDescription(): LinkyProfile["description"] {
  return {
    planningTense: "future",
    executionTense: "past",
    maxChars: 500,
    requireShortDirect: true,
  };
}

export function defaultEstimate(): LinkyProfile["estimate"] {
  return { planningMarginPercent: 10, requireMarginApproval: true };
}

/** Nombres anteriores de las políticas: un perfil guardado o unas respuestas con ellos siguen sirviendo. */
const OLD_POLICY: Record<string, string> = { scrum_or_third_party_only: "leader_or_third_party_only", scrum_or_third_party: "leader_or_third_party" };
const POLICY_FIELDS = ["huCreation", "huRefine", "taskDelivery", "taskClose", "huClose"] as const;

export function withCurrentPolicies<T extends object>(value: T): T {
  const out = { ...value } as Record<string, unknown>;
  for (const k of POLICY_FIELDS) {
    const now = OLD_POLICY[String(out[k])];
    if (now) out[k] = now;
  }
  return out as T;
}

export async function loadProfile(dataDir?: string): Promise<LinkyProfile | null> {
  const p = await readJsonFileOr<LinkyProfile | null>(profilePath(dataDir), null);
  return p && { ...withCurrentPolicies(p), azure: { ...p.azure, project: p.azure.project?.trim() || undefined } };
}

/** El proyecto, para lo que no puede trabajar sin uno. */
export function projectOf(profile: LinkyProfile): string {
  if (profile.azure.project) return profile.azure.project;
  throw new LinkyError("Tu cuenta aún no tiene actividad en Azure que diga en qué proyecto trabajas: indica el proyecto.", `npm run linky -- profile --set '{"proyecto":"<nombre>"}'`);
}

export async function saveProfile(profile: LinkyProfile, dataDir?: string): Promise<string> {
  assertNoSecretInObject(profile);
  const p = profilePath(dataDir);
  await writePrivateJson(p, { ...profile, updatedAt: new Date().toISOString() });
  return p;
}

export function createEmptyProfile(
  given: Partial<LinkyProfile> & {
    azure: LinkyProfile["azure"];
    workContext: LinkyProfile["workContext"];
    responsibility?: LinkyProfile["responsibility"];
  },
): LinkyProfile {
  const partial = withCurrentPolicies(given);
  const now = new Date().toISOString();
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    azure: partial.azure,
    responsibility: partial.responsibility ?? {},
    workContext: partial.workContext,
    huCreation: partial.huCreation ?? "leader_or_third_party_only",
    huRefine: partial.huRefine ?? partial.huCreation ?? "leader_or_third_party_only",
    taskDelivery: partial.taskDelivery ?? "same_user",
    taskClose: partial.taskClose ?? "leader_or_third_party",
    huClose: partial.huClose ?? "leader_or_third_party",
    closeRequiresExplicitUserIntent: true,
    schedule: partial.schedule ?? defaultSchedule(),
    estimate: partial.estimate ?? defaultEstimate(),
    evidence: partial.evidence ?? defaultEvidence(),
    description: partial.description ?? defaultDescription(),
    processCache: partial.processCache,
    patLifecycle: partial.patLifecycle,
    messaging: partial.messaging ?? {
      mode: "draft_only",
      sendStartOfDay: true,
      sendEndOfDay: true,
      schedulingEnabled: false,
    },
  };
}

export function profileExistsSummary(profile: LinkyProfile): string[] {
  return [
    `Org: ${profile.azure.organizationUrl}`,
    `Proyecto: ${profile.azure.project ?? "(aún sin actividad en Azure)"}`,
    ...(profile.workContext.occupation ? [`Ocupación: ${profile.workContext.occupation}`] : []),
    ...(profile.workContext.projectContext ? [`Trabajo: ${profile.workContext.projectContext.slice(0, 80)}…`] : []),
    `Asignado: ${profile.azure.identity?.displayName ?? profile.responsibility.assignedDisplayName ?? "(n/d)"}`,
    `Responsable tag/mención: ${profile.responsibility.responsibleTag ?? ""} / ${profile.responsibility.responsibleMention ?? ""}`,
    `HU crea/refina: ${profile.huCreation ?? "según su rol y Azure"} / ${profile.huRefine ?? "según su rol y Azure"}`,
    `Cierre solo con intención explícita: ${profile.closeRequiresExplicitUserIntent}`,
    `TZ jornada: ${profile.schedule.timezone} lun-jue ${profile.schedule.mondayToThursday.start}-${profile.schedule.mondayToThursday.end} vie ${profile.schedule.friday.start}-${profile.schedule.friday.end}`,
    `Almuerzo: ${profile.schedule.lunchMinutes} min`,
  ];
}
