/**
 * El perfil se arma solo: con el token de Azure de la persona se deduce quién es, en qué proyecto trabaja, qué etiqueta
 * llevan sus Tasks y de qué trata su trabajo (deduce.ts), y queda guardado. Lo pide quien lo necesita, en ese momento
 * (`ensureProfile`), así que una cuenta sin perfil se completa al usarla. Nadie llena un cuestionario.
 *
 * - Solo se llena lo que está vacío. Lo que la persona puso a mano (`setProfile`) nunca se cambia, tampoco si lo dejó sin valor.
 * - Lo que Azure no dice queda sin valor y no impide lo demás; se vuelve a mirar cada cierto tiempo.
 * - Cada organización tiene su proyecto, su etiqueta y su identidad: al cambiar la principal se guardan los de la anterior.
 * - Quién es en Azure (`azure.identity`) solo lo dice el token; el nombre que ponga la persona es cómo se le habla.
 * - Sin token, o con uno que Azure rechaza, falla con ese error: es lo único que de verdad falta.
 */
import { rm } from "node:fs/promises";
import path from "node:path";
import { resolveAzureAccess } from "../azure/access.js";
import { resolveProjectName } from "../azure/explore.js";
import { DEMO_ORG, mockAzure } from "../azure/fakeHttp.js";
import type { AzureCredentials } from "../azure/http.js";
import { loadAzureOrgs, orgKey, type AzureOrgRegistry } from "../azure/orgs.js";
import { LinkyError } from "../cli/output.js";
import { parseHm } from "../planning/scheduleParse.js";
import { loadRiporProfile, saveRiporProfile } from "../ripor/profileStore.js";
import { profilePath } from "../security/paths.js";
import { readJsonFileOr, writePrivateJson } from "../storage/jsonFile.js";
import { detectDeviceTimeZone, patReminderFor, type PatReminderStatus } from "../security/patLifecycle.js";
import type { LinkyProfile, ProfileField, WorkdayHours } from "../types.js";
import { deduceFromAzure, type AzureDeduction } from "./deduce.js";
import { createEmptyProfile, loadProfile, saveProfile } from "./store.js";

type Access = { organizationUrl: string; auth: AzureCredentials; fetchImpl?: typeof fetch };

/** Cada cuánto se vuelve a mirar en Azure lo que falta: el proyecto hace falta para trabajar; lo demás puede esperar. */
const RETRY_PROJECT_MS = 10 * 60_000;
const RETRY_REST_MS = 24 * 3_600_000;

/** Un perfil guardado antes de que se anotara lo puesto a mano lo confirmó la persona entero. */
const HAND_ALL: ProfileField[] = ["nombre", "etiqueta", "ocupacion", "contexto", "horario", "creaHu"];
/** Lo que es de una organización y no sirve en otra. */
const OF_ORG: ProfileField[] = ["proyecto", "nombre", "etiqueta"];
const byHand = (p: LinkyProfile) => new Set(p.manual ?? HAND_ALL);

const sameOrg = (p: LinkyProfile, reg: AzureOrgRegistry) => !reg.primary || orgKey(p.azure.organizationUrl) === orgKey(reg.primary);

function blanks(p: LinkyProfile): ProfileField[] {
  const hand = byHand(p);
  const empty: Array<[ProfileField, boolean]> = [
    ["proyecto", !p.azure.project],
    ["nombre", !p.responsibility.assignedDisplayName],
    ["etiqueta", !p.responsibility.responsibleTag],
    ["contexto", !p.workContext.projectContext],
  ];
  return empty.filter(([f, none]) => none && !hand.has(f)).map(([f]) => f);
}
/** Falta algo por leer de Azure: un dato sin valor o quién es la dueña del token. */
const incomplete = (p: LinkyProfile) => !p.azure.identity || blanks(p).length > 0;

/** El perfil sirve tal cual: es de la organización principal y tiene proyecto. No llama a Azure. */
export async function profileReady(dataDir?: string): Promise<boolean> {
  const [reg, p] = await Promise.all([loadAzureOrgs(dataDir), loadProfile(dataDir)]);
  return Boolean(p?.azure.project && sameOrg(p, reg));
}

/** El mismo perfil, ahora en `organizationUrl`: guarda lo de la organización anterior y recupera lo que ya tenía de esta. */
function moveTo(p: LinkyProfile, organizationUrl: string): LinkyProfile {
  const hand = byHand(p);
  const before = p.azure.organizationUrl;
  const saved = p.otherOrgs?.[orgKey(organizationUrl)];
  const { [orgKey(organizationUrl)]: _now, ...rest } = p.otherOrgs ?? {};
  return {
    ...p,
    azure: saved?.azure ?? { organizationUrl, defaultTags: [] },
    responsibility: saved?.responsibility ?? {},
    // El contexto que puso la persona se queda; el deducido era del proyecto anterior.
    workContext: hand.has("contexto") ? p.workContext : { ...p.workContext, projectContext: undefined },
    manual: [...[...hand].filter((f) => !OF_ORG.includes(f)), ...(saved?.manual ?? [])],
    otherOrgs: { ...rest, [orgKey(before)]: { azure: p.azure, responsibility: p.responsibility, manual: [...hand].filter((f) => OF_ORG.includes(f)) } },
    // Campos del proceso y vencimiento del token: eran de la otra organización.
    processCache: undefined,
    patLifecycle: undefined,
    deducedAt: undefined,
  };
}

/** Llena solo lo vacío que la persona no puso a mano. */
function fill(p: LinkyProfile, d: AzureDeduction, nowMs: number): LinkyProfile {
  const empty = new Set(blanks(p));
  // La etiqueta y el contexto son del proyecto que se leyó.
  const project = p.azure.project ?? d.proyecto;
  const same = project === d.proyecto;
  const tag = empty.has("etiqueta") && same ? d.etiqueta : undefined;
  return {
    ...p,
    azure: { ...p.azure, project, ...(tag ? { defaultTags: [...new Set([...p.azure.defaultTags, tag])] } : {}), identity: d.identidad ?? p.azure.identity },
    responsibility: { ...p.responsibility, ...(empty.has("nombre") && d.nombre ? { assignedDisplayName: d.nombre } : {}), ...(tag ? { responsibleTag: tag } : {}) },
    workContext: { ...p.workContext, ...(empty.has("contexto") && same && d.contexto ? { projectContext: d.contexto } : {}) },
    manual: [...byHand(p)],
    deducedAt: new Date(nowMs).toISOString(),
  };
}

function fresh(organizationUrl: string): LinkyProfile {
  // Quién crea las HU no se deduce: lo dicen el rol, «Puedo crear HU» y Azure (ver azure/scope.ts).
  return { ...createEmptyProfile({ azure: { organizationUrl, defaultTags: [] }, workContext: {} }), huCreation: undefined, huRefine: undefined, manual: [] };
}

/** Lo que la persona pidió cambiar antes de conectar Azure: se guarda y queda en su perfil apenas lo haya. */
const pendingPath = (dataDir?: string) => path.join(path.dirname(profilePath(dataDir)), "perfil-pendiente.json");
const loadPending = (dataDir?: string) => readJsonFileOr<ProfilePatch | null>(pendingPath(dataDir), null);

/** Sin Azure todavía: el perfil con lo que la persona ya pidió, o null. */
export async function pendingProfile(dataDir?: string): Promise<LinkyProfile | null> {
  const pending = await loadPending(dataDir);
  return pending && withPatch(fresh(""), pending);
}

/** Con proyecto ya se puede trabajar: completar lo demás no hace esperar por un Azure lento. */
const BRIEF_MS = 8_000;

export type EnsureOptions = {
  /** Mirar ya, aunque se haya mirado hace poco. */
  force?: boolean;
  /** Doble de Azure del modo --mock: se usa sin guardarlo. */
  mock?: boolean;
  /** Lo pide la persona en su terminal: solo ahí se acepta `creaHu`. */
  terminal?: boolean;
  /** Para pruebas. */
  fetchImpl?: typeof fetch;
  nowMs?: number;
};

/**
 * El perfil de la persona, completado con lo que diga Azure si le falta algo. Con proyecto nunca falla: si Azure no
 * contesta se sigue con lo que hay. Sin él, el error es el del token (falta, venció) o el de Azure caído.
 */
export async function ensureProfile(dataDir?: string, opts: EnsureOptions = {}): Promise<LinkyProfile> {
  return (await completeProfile(dataDir, opts)).profile;
}

/** Lo mismo, con lo que se leyó de Azure (proyectos y etiquetas para elegir) y lo que quedó completado. */
export async function completeProfile(dataDir?: string, opts: EnsureOptions & { /** Leer Azure aunque no falte nada. */ options?: boolean } = {}): Promise<{ profile: LinkyProfile; azure?: AzureDeduction; filled: ProfileField[] }> {
  const now = opts.nowMs ?? Date.now();
  const mock = opts.mock || process.env.LINKY_AZURE_MODE === "mock";
  const [reg, stored] = await Promise.all([loadAzureOrgs(dataDir), loadProfile(dataDir)]);
  const right = stored && (mock || sameOrg(stored, reg)) ? stored : null;
  if (right && !opts.options) {
    const missing = blanks(right);
    const since = now - Date.parse(right.deducedAt ?? "1970-01-01");
    if (!incomplete(right) || (!opts.force && since < (missing.includes("proyecto") ? RETRY_PROJECT_MS : RETRY_REST_MS))) return { profile: right, filled: [] };
  }
  let d: AzureDeduction;
  try {
    const access: Access = mock ? { organizationUrl: DEMO_ORG, auth: { pat: "doble-de-pruebas" }, fetchImpl: mockAzure().fetch } : await resolveAzureAccess({ dataDir });
    d = await deduceFromAzure({ ...access, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), project: right?.azure.project, ...(right?.azure.project && !opts.options ? { timeoutMs: BRIEF_MS } : {}) });
  } catch (e) {
    if (!right?.azure.project || opts.options) throw e;
    // Con lo que hay se trabaja; lo demás se vuelve a mirar más tarde, no en cada comando.
    const latest0 = await loadProfile(dataDir);
    if (latest0 && !mock) await saveProfile({ ...latest0, manual: [...byHand(latest0)], deducedAt: new Date(now).toISOString() }, dataDir);
    return { profile: latest0 ?? right, filled: [] };
  }
  // Se lee otra vez: mientras Azure contestaba, la persona pudo cambiar algo a mano.
  const latest = await loadProfile(dataDir);
  const pending = latest ? null : await loadPending(dataDir);
  const base = !latest ? withPatch(fresh(d.organizacion), pending ?? {}) : mock || orgKey(latest.azure.organizationUrl) === orgKey(d.organizacion) ? latest : moveTo(latest, d.organizacion);
  const before = blanks(base);
  const profile = fill(base, d, now);
  if (!mock) await saveProfile(profile, dataDir);
  if (pending && !mock) await rm(pendingPath(dataDir), { force: true });
  const after = new Set(blanks(profile));
  return { profile, azure: d, filled: before.filter((f) => !after.has(f)) };
}

/** Para lo que puede seguir sin perfil: null si no hay y Azure no deja armarlo. */
export const profileOrNull = (dataDir?: string, opts?: EnsureOptions): Promise<LinkyProfile | null> => ensureProfile(dataDir, opts).catch(() => loadProfile(dataDir).catch(() => null));

export type ProfilePatch = {
  /** Vacío: vuelve a salir de Azure. */
  proyecto?: string;
  nombre?: string;
  contexto?: string;
  /** Vacío: sus Tasks van sin etiqueta. */
  etiqueta?: string;
  ocupacion?: string;
  /** Solo la parte que cambia. */
  horario?: { lunesAJueves?: WorkdayHours; viernes?: WorkdayHours; almuerzo?: WorkdayHours; zona?: string };
  /** Solo con `terminal`: un asistente o la web lo activan con `azure hu-permission --on`, que lo comprueba en Azure. */
  creaHu?: boolean;
};
const PATCH_FIELDS: ProfileField[] = ["proyecto", "nombre", "contexto", "etiqueta", "ocupacion", "horario", "creaHu"];
/** Vacíos, vuelven a deducirse. */
const BACK_TO_AUTO: ProfileField[] = ["proyecto", "nombre", "contexto"];

/** Corrige el perfil a mano: solo lo indicado, y queda marcado para que Linky no lo vuelva a cambiar. */
export async function setProfile(patch: ProfilePatch, dataDir?: string, opts: EnsureOptions = {}): Promise<LinkyProfile> {
  const unknown = Object.keys(patch).filter((k) => !PATCH_FIELDS.includes(k as ProfileField));
  if (unknown.length || !Object.keys(patch).length) throw new LinkyError(`profile --set: ${unknown.length ? `no conozco ${unknown.join(", ")}` : "falta qué cambiar"} (usa ${PATCH_FIELDS.join(", ")}).`);
  for (const f of ["proyecto", "nombre", "contexto", "etiqueta", "ocupacion"] as const) {
    if (patch[f] !== undefined && typeof patch[f] !== "string") throw new LinkyError(`profile --set: ${f} va como texto.`);
  }
  if ("creaHu" in patch && !opts.terminal) throw new LinkyError("creaHu no se cambia desde aquí: el permiso de crear HU se activa con azure hu-permission --on, que lo comprueba en Azure.", "npm run linky -- azure hu-permission --on");
  if (patch.creaHu !== undefined && typeof patch.creaHu !== "boolean") throw new LinkyError("profile --set: creaHu es true o false.");
  if (patch.horario) checkSchedule(patch.horario);

  let project = text(patch.proyecto);
  if (project) {
    const access: Access | null = await resolveAzureAccess({ dataDir }).catch(() => null);
    // Azure caído no impide guardarlo: queda como se escribió.
    if (access) project = await resolveProjectName({ ...access, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) }, project);
  }
  await profileOrNull(dataDir, opts);
  const reg = await loadAzureOrgs(dataDir);
  const stored = await loadProfile(dataDir);
  if (patch.horario) await riporSchedule(patch.horario, dataDir);
  if (!stored && !reg.primary) {
    const pending = { ...(await loadPending(dataDir)) };
    Object.assign(pending, patch, patch.horario ? { horario: { ...pending.horario, ...patch.horario } } : {});
    await writePrivateJson(pendingPath(dataDir), pending);
    return withPatch(fresh(""), pending);
  }
  const p = !stored ? fresh(reg.primary!) : sameOrg(stored, reg) ? stored : moveTo(stored, reg.primary!);
  const next = withPatch(p, patch.proyecto === undefined ? patch : { ...patch, proyecto: project ?? "" });
  await saveProfile(next, dataDir);
  return incomplete(next) ? ((await profileOrNull(dataDir, { ...opts, force: true })) ?? next) : next;
}

const text = (v: string | undefined) => v?.trim() || undefined;

/** El perfil con lo que la persona cambió, marcado como puesto a mano. */
function withPatch(p: LinkyProfile, patch: ProfilePatch): LinkyProfile {
  const hand = byHand(p);
  const project = text(patch.proyecto);
  for (const f of Object.keys(patch) as ProfileField[]) {
    if (BACK_TO_AUTO.includes(f) && !text(patch[f as "proyecto"])) hand.delete(f);
    else hand.add(f);
  }
  const next: LinkyProfile = { ...p, azure: { ...p.azure }, responsibility: { ...p.responsibility }, workContext: { ...p.workContext }, schedule: { ...p.schedule }, manual: [...hand] };
  const setTag = (tag: string | undefined) => {
    next.azure.defaultTags = [...new Set([...next.azure.defaultTags.filter((t) => t !== next.responsibility.responsibleTag), ...(tag ? [tag] : [])])];
    next.responsibility.responsibleTag = tag;
  };
  if (patch.proyecto !== undefined && project !== p.azure.project) {
    next.azure.project = project;
    next.processCache = undefined;
    // Lo deducido era del proyecto anterior: se vuelve a leer del nuevo.
    if (!hand.has("contexto")) next.workContext.projectContext = undefined;
    if (!hand.has("etiqueta")) setTag(undefined);
  }
  if (patch.nombre !== undefined) next.responsibility.assignedDisplayName = text(patch.nombre);
  if (patch.contexto !== undefined) next.workContext.projectContext = text(patch.contexto);
  if (patch.ocupacion !== undefined) next.workContext.occupation = text(patch.ocupacion);
  if (patch.etiqueta !== undefined) setTag(text(patch.etiqueta));
  if (patch.creaHu !== undefined) next.huCreation = next.huRefine = patch.creaHu ? "user_or_ai_with_approval" : "leader_or_third_party_only";
  if (patch.horario) {
    const { lunesAJueves, viernes, almuerzo, zona } = patch.horario;
    Object.assign(next.schedule, {
      ...(lunesAJueves ? { mondayToThursday: lunesAJueves } : {}),
      ...(viernes ? { friday: viernes } : {}),
      ...(almuerzo ? { lunchStart: almuerzo.start, lunchEnd: almuerzo.end, lunchMinutes: parseHm(almuerzo.end) - parseHm(almuerzo.start) } : {}),
      ...(zona ? { timezone: zona } : {}),
    });
  }
  return next;
}

/** Ripor muestra el mismo horario. */
async function riporSchedule({ lunesAJueves, viernes }: NonNullable<ProfilePatch["horario"]>, dataDir?: string): Promise<void> {
  const ripor = await loadRiporProfile(dataDir);
  if (ripor) await saveRiporProfile({ ...ripor, schedule: { ...ripor.schedule, ...(lunesAJueves ? { monThuStart: lunesAJueves.start, monThuEnd: lunesAJueves.end } : {}), ...(viernes ? { friStart: viernes.start, friEnd: viernes.end } : {}) } }, dataDir);
}

function checkSchedule(h: NonNullable<ProfilePatch["horario"]>): void {
  for (const [name, s] of [["lunesAJueves", h.lunesAJueves], ["viernes", h.viernes], ["almuerzo", h.almuerzo]] as const) {
    if (s === undefined) continue;
    if (!s?.start || !s.end || parseHm(s.end) <= parseHm(s.start)) throw new LinkyError(`profile --set: horario.${name} va como {"start":"HH:mm","end":"HH:mm"}, con el fin después del inicio.`);
  }
}

/** Lo que muestra `profile`: en palabras del usuario, con lo que puso a mano y lo que sigue sin saberse. */
export function profileView(p: LinkyProfile) {
  const s = p.schedule;
  return {
    organizacion: p.azure.organizationUrl || null,
    proyecto: p.azure.project ?? null,
    nombre: p.responsibility.assignedDisplayName ?? p.azure.identity?.displayName ?? null,
    /** La cuenta de Azure de su token: no se edita. */
    cuenta: p.azure.identity?.uniqueName ?? null,
    etiqueta: p.responsibility.responsibleTag ?? null,
    ocupacion: p.workContext.occupation ?? null,
    contexto: p.workContext.projectContext ?? null,
    horario: { lunesAJueves: s.mondayToThursday, viernes: s.friday, almuerzo: s.lunchStart && s.lunchEnd ? { start: s.lunchStart, end: s.lunchEnd } : null, minutosDeAlmuerzo: s.lunchMinutes, zona: s.timezone },
    creaHu: p.huCreation === undefined ? null : p.huCreation === "user_or_ai_with_approval",
    aMano: p.manual ?? [...HAND_ALL],
    sinSaber: blanks(p),
  };
}

/** Recordatorio de vencimiento del token de la organización principal: la fecha registrada al conectarlo o leída del correo. */
export function patReminderOf(profile: LinkyProfile | null, reg: AzureOrgRegistry): PatReminderStatus | null {
  const primary = reg.orgs.find((o) => reg.primary && orgKey(o.organizationUrl) === orgKey(reg.primary));
  const expiresOn = primary ? primary.expiresOn : profile?.patLifecycle?.expiresOn;
  if (!expiresOn) return null;
  return patReminderFor({ dateSource: "user_reported", expiresOn, deviceTimeZone: profile?.patLifecycle?.deviceTimeZone ?? detectDeviceTimeZone(), reminderDaysBefore: 7 });
}
