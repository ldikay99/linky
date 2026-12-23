/**
 * Tasks de Azure con aprobación: crear una Task bajo una HU existente con los campos que llena el equipo, y avanzar
 * su estado (planeación → en curso → entregado) con horas completadas, fecha de entrega real y evidencias.
 *
 * Preview con huella (snapshotHash) → la persona lo ve y aprueba → apply revalida la huella, la revisión del item y
 * los bytes de cada imagen, y escribe con journal fail-closed. Si algo cambió desde el preview, no escribe nada.
 */
import { readFile } from "node:fs/promises";
import { reconcileClientKey } from "../apply/apply.js";
import { beginPending, buildClientKey, getJournal, isUncertainError, markCompleted, markFailed, markUnknown } from "../apply/idempotency.js";
import { validateLinks } from "../evidence/attachments.js";
import { isYmd } from "../planning/dates.js";
import { noDatesError } from "../planning/noDates.js";
import { sha256Hex } from "../security/hash.js";
import { errorLine } from "../security/redact.js";
import type { EvidencePolicy, FieldMeta, LinkyProfile, ProcessMeta } from "../types.js";
import { attachmentKind, attachmentRelationPatch, isDocumentType, isImageType, isVideoType, linkyClientKeyMarker, prepareLocalAttachment } from "./attachments.js";
import { childWorkItemIds, createHttpAzureClient, type AzureClient, type JsonPatch, type WorkItem } from "./client.js";
import { commonlyFilledButMissing, fieldUsage } from "./fieldUsage.js";
import { fieldsToJsonPatch, pickWritableFields } from "./fields.js";
import { escapeHtml, htmlToText } from "./html.js";
import { createAzureReader, type AzureCredentials } from "./http.js";
import { leaderTagsOf, withHuLeaderTag } from "./huArea.js";
import { assigneeOf, canClose, outOfScope, samePerson, writeScope, type Identity } from "./scope.js";
import { CLOSE_BY_LEADER, isClosedLikeState, resolveTargetState, stateBaseName, type DeliveryIntent } from "./states.js";
import type { ItemStyle } from "./style.js";
import { sprintForPath } from "./sprint.js";
import { FIX_SAME_DAY } from "./sprintRules.js";
import { fieldYmd, nonBusinessDayNote, startDateAt, TARGET_DATE_REF, targetDateAt } from "./targetDate.js";
import { deliveryField, huParentNote, outsideSprint, readIterations, ruleNote, targetSprintBlocker } from "./taskRules.js";

const REF = {
  title: "System.Title",
  description: "System.Description",
  state: "System.State",
  history: "System.History",
  tags: "System.Tags",
  assigned: "System.AssignedTo",
  iteration: "System.IterationPath",
  area: "System.AreaPath",
  activity: "Microsoft.VSTS.Common.Activity",
  estimate: "Microsoft.VSTS.Scheduling.OriginalEstimate",
  completed: "Microsoft.VSTS.Scheduling.CompletedWork",
  start: "Microsoft.VSTS.Scheduling.StartDate",
} as const;

const HU_TYPE = /user story|historia|product backlog item|requirement|requerimiento/i;
const TASK_TYPE = /task|tarea/i;
const PLACEHOLDER = /\{\{adjunto:(\d+)\}\}/g;

export type TaskEvidence = { text?: string; links?: string[]; commits?: string[]; images?: string[] };

export type TaskCreateRequest = {
  parentId: number;
  title: string;
  description: string;
  activity?: string;
  subActivity?: string;
  estimate?: number;
  completed?: number;
  /** Inicio YYYY-MM-DD; por defecto el de la entrega planeada o el día del trabajo. */
  startDate?: string;
  /** Entrega planeada (Target Date) YYYY-MM-DD; por defecto el día de inicio. Regla del área: el mismo día del inicio. */
  targetDate?: string;
  tags?: string[];
  assignedTo?: string;
  /** Otros campos del equipo por nombre de referencia (p. ej. Custom.TicketAsociado). */
  fields?: Record<string, unknown>;
  /** Items de referencia además de las Tasks hermanas. */
  like?: number[];
  evidence?: TaskEvidence;
  mention?: string;
  /** Estado al que pasa después de crearla: planeado | en_curso | entregado o el nombre exacto. */
  state?: string;
  deliveryDate?: string;
};

export type TaskUpdateRequest = {
  id: number;
  state?: string;
  /** Horas completadas en total. */
  completed?: number;
  /** Horas a sumar a las completadas. */
  addHours?: number;
  deliveryDate?: string;
  /**
   * Entrega planeada (Target Date) YYYY-MM-DD; se completa sola si la Task no la tiene al avanzar de estado.
   * El inicio se mueve al mismo día (regla del área).
   */
  targetDate?: string;
  evidence?: TaskEvidence;
  comment?: string;
  fields?: Record<string, unknown>;
};

export type TaskContext = {
  organizationUrl: string;
  auth: AzureCredentials;
  fetchImpl?: typeof fetch;
  /** Estilo de Task aprobado por la persona (azure style). */
  style?: ItemStyle;
  profile?: LinkyProfile | null;
  evidencePolicy: EvidencePolicy;
  /** Festivos extra de la persona (además de los de Colombia), para avisar si una fecha no es día hábil. */
  extraHolidays?: string[];
  /** Día del trabajo (YYYY-MM-DD): fecha de inicio y de entrega por defecto. */
  dateYmd: string;
  /** Hoy en la zona de la jornada: no se registra una entrega en el futuro. */
  todayYmd: string;
};

export type PlannedAttachment = { localPath: string; fileName: string; contentType: string; byteLength: number; sha256: string };
export type FieldRow = { campo: string; referencia: string; valor: string; origen: string };

export type TaskPreview = {
  version: 1;
  kind: "create" | "update";
  organizationUrl: string;
  project: string;
  parentId?: number;
  workItemId?: number;
  /** Revisión leída en el preview (update): si cambia, el apply no escribe. */
  expectedRev?: number;
  /** Campos a escribir; la descripción lleva {{adjunto:N}} donde va cada imagen subida. */
  fields: Record<string, unknown>;
  relations: Array<{ rel: string; url: string }>;
  attachments: PlannedAttachment[];
  /** Create: estado al que pasa justo después de crearla. */
  transition?: { to: string; fields: Record<string, unknown> };
  before?: Record<string, unknown>;
  clientKey: string;
  mostrarAlUsuario: string[];
  campos: FieldRow[];
  avisos: string[];
  blockers: string[];
  createdAt: string;
  snapshotHash: string;
};

export type TaskApplyResult = { ok: boolean; accion: "create" | "update"; workItemId?: number; url?: string; detalle: string[] };

// ---------- utilidades ----------

export function hashTaskPreview(p: TaskPreview): string {
  const { snapshotHash: _omit, ...rest } = p;
  return sha256Hex(JSON.stringify(rest));
}

export function textToHtml(s: string): string {
  return s
    .trim()
    .split(/\r?\n/)
    .map((l) => `<div>${escapeHtml(l) || "<br>"}</div>`)
    .join("");
}

export function plainText(v: unknown): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z?$/.test(v)) return v.slice(0, 10);
  return htmlToText(typeof v === "object" && v ? String((v as { displayName?: string }).displayName ?? JSON.stringify(v)) : String(v ?? ""));
}

const clip = (s: string, n = 220) => (s.length > n ? `${s.slice(0, n)}…` : s);
const mentionsLinky = (s: string) => /\blinky\b/i.test(s);
const isOptionalYmd = (s: string | undefined) => !s || isYmd(s);
const hours = (n: number) => `${Number(n.toFixed(2))} h`;

const subActivityField = (meta: ProcessMeta) => meta.fields.find((f) => /sub\s*-?\s*actividad/i.test(f.name) || /subactividad/i.test(f.referenceName));

export function coerce(meta: ProcessMeta, ref: string, v: unknown): unknown {
  const f = meta.fields.find((x) => x.referenceName === ref);
  if (f && /double|integer/i.test(f.type) && typeof v === "string" && v.trim() && !Number.isNaN(Number(v.replace(",", ".")))) return Number(v.replace(",", "."));
  return v;
}

export function mostCommon(refs: WorkItem[], ref: string): { value: unknown; n: number } | undefined {
  const by = new Map<string, { value: unknown; n: number }>();
  for (const r of refs) {
    const v = r.fields[ref];
    if (v === undefined || v === null || v === "") continue;
    const k = JSON.stringify(v);
    by.set(k, { value: v, n: (by.get(k)?.n ?? 0) + 1 });
  }
  return [...by.values()].sort((a, b) => b.n - a.n)[0];
}

const reader = (ctx: Pick<TaskContext, "organizationUrl" | "auth" | "fetchImpl">) => createAzureReader(ctx);

const readItem = (ctx: TaskContext, id: number) => reader(ctx).get<WorkItem>(`/_apis/wit/workitems/${id}?$expand=relations&api-version=7.1`);

/** Usuario de la credencial (para el alcance del rol de área). */
async function identity(ctx: TaskContext): Promise<Identity> {
  const u = (await reader(ctx).connectionData(1)).authenticatedUser;
  return { id: u?.id || undefined, uniqueName: u?.properties?.Account?.$value || undefined, displayName: u?.providerDisplayName || undefined };
}

/** Usuario de la credencial: a quien se asigna la Task si la persona no indica otra cosa. */
async function currentUser(ctx: TaskContext): Promise<{ user?: string; error?: string }> {
  try {
    const d = await reader(ctx).connectionData(1);
    return { user: d.authenticatedUser?.properties?.Account?.$value || d.authenticatedUser?.providerDisplayName || undefined };
  } catch (e) {
    return { error: errorLine(e) };
  }
}

function vsspsBase(organizationUrl: string): string | undefined {
  const u = new URL(organizationUrl);
  if (u.hostname === "dev.azure.com") return `https://vssps.dev.azure.com${u.pathname.replace(/\/$/, "")}`;
  const m = /^([^.]+)\.visualstudio\.com$/i.exec(u.hostname);
  return m ? `https://${m[1]}.vssps.visualstudio.com` : undefined;
}

/**
 * Mención en la descripción. Si la identidad existe en la organización, es una mención real de Azure (notifica);
 * si no, queda como texto "@nombre" y el preview lo dice.
 */
export async function mentionHtml(ctx: TaskContext, who: string): Promise<{ html: string; real: boolean; nombre: string }> {
  const query = who.trim().replace(/^@/, "");
  const base = vsspsBase(ctx.organizationUrl);
  if (base) {
    try {
      const r = await reader(ctx).get<{ value?: Array<{ id: string; providerDisplayName?: string; customDisplayName?: string }> }>(
        `${base}/_apis/identities?searchFilter=General&filterValue=${encodeURIComponent(query)}&queryMembership=None&api-version=7.1`,
        1,
      );
      if (r.value?.length === 1) {
        const name = r.value[0].customDisplayName || r.value[0].providerDisplayName || query;
        return { html: `<a href="#" data-vss-mention="version:2.0,${escapeHtml(r.value[0].id)}">@${escapeHtml(name)}</a>`, real: true, nombre: name };
      }
    } catch {
      /* sin acceso a identidades: queda como texto */
    }
  }
  return { html: escapeHtml(`@${query}`), real: false, nombre: query };
}

function commitLabel(url: string): string {
  const m = /\/commits?\/([0-9a-f]{7,40})/i.exec(url);
  return m ? `Commit ${m[1].slice(0, 8)}` : url;
}

/** Bloque de evidencia (HTML): texto, enlaces, commits, imágenes, videos y documentos ({{adjunto:N}} se reemplaza al subirlos). Azure no reproduce videos ni documentos en la descripción: van como enlace. */
function evidenceHtml(ev: TaskEvidence, images: PlannedAttachment[]): string {
  const links = (ev.links ?? []).map((l) => `<li><a href="${escapeHtml(l)}">${escapeHtml(l)}</a></li>`);
  const commits = (ev.commits ?? []).map((c) => `<li><a href="${escapeHtml(c)}">${escapeHtml(commitLabel(c))}</a></li>`);
  const parts = [
    ev.text?.trim() ? `<div><b>Evidencia:</b> ${escapeHtml(ev.text.trim())}</div>` : links.length || commits.length || images.length ? "<div><b>Evidencia:</b></div>" : "",
    links.length || commits.length ? `<ul>${[...links, ...commits].join("")}</ul>` : "",
    ...images.map((img, i) =>
      isImageType(img.contentType)
        ? `<div><img src="{{adjunto:${i}}}" alt="${escapeHtml(img.fileName)}"></div>`
        : `<div><a href="{{adjunto:${i}}}">${isVideoType(img.contentType) ? "Video" : "Documento"}: ${escapeHtml(img.fileName)}</a></div>`,
    ),
  ];
  return parts.join("");
}

const hasEvidence = (ev?: TaskEvidence) => Boolean(ev && (ev.text?.trim() || ev.links?.length || ev.commits?.length || ev.images?.length));

async function planImages(paths: string[], policy: EvidencePolicy, blockers: string[]): Promise<PlannedAttachment[]> {
  const out: PlannedAttachment[] = [];
  for (const p of paths) {
    try {
      const prepared = await prepareLocalAttachment(p, policy);
      out.push({ localPath: prepared.localPath, fileName: prepared.fileName, contentType: prepared.contentType, byteLength: prepared.byteLength, sha256: sha256Hex(prepared.bytes) });
    } catch (e) {
      blockers.push(`${attachmentKind(p)} ${p}: ${(e as Error).message}`);
    }
  }
  return out;
}

export function checkTexts(texts: Array<[string, string | undefined]>, blockers: string[]) {
  for (const [label, text] of texts) {
    if (!text) continue;
    const dated = noDatesError(text);
    if (dated) blockers.push(dated.replace("La descripción", label));
    // El frente al final del título («… - Linky») es el formato del área: se permite solo ahí.
    if (mentionsLinky(/t[ií]tulo/i.test(label) ? text.replace(/\s+-\s*linky\s*$/i, "") : text)) blockers.push(`${label}: lo que se escribe en Azure no menciona a Linky.`);
  }
}

function checkEvidence(ev: TaskEvidence | undefined, policy: EvidencePolicy, blockers: string[]) {
  const urls = [...(ev?.links ?? []), ...(ev?.commits ?? [])];
  if (urls.length) blockers.push(...validateLinks(urls, policy).errors);
}

type ResolvedState = { state?: string; delivered: boolean; error?: string };

/**
 * Estado pedido (intención o nombre exacto) → estado del proceso. Cerrar solo con `allowClose` (rol líder, admin u owner, ver
 * scope.ts); Removido nunca: eso es la papelera.
 */
export function resolveTaskState(meta: ProcessMeta, requested: string, allowClose = false): ResolvedState {
  const names = meta.states.map((s) => s.name).join(" / ");
  const closeMsg = `${CLOSE_BY_LEADER} Aquí solo planeación, en curso o entregado (estados: ${names}).`;
  const exact = meta.states.find((s) => s.name.trim().toLowerCase() === requested.trim().toLowerCase());
  if (exact) {
    const removed = /removed|removid/i.test(exact.name) || /removed/i.test(exact.category ?? "");
    const closing = isClosedLikeState(exact) || /cerrad|closed/i.test(exact.name) || /completed/i.test(exact.category ?? "");
    if (removed || (closing && !allowClose)) return { delivered: false, error: closeMsg };
    return { state: exact.name, delivered: stateBaseName(exact.name) === "entregado" || /resolved/i.test(exact.category ?? "") };
  }
  const key = requested.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/[\s-]+/g, "_");
  if (/cerr|close|complet|done|termin/.test(key)) {
    if (!allowClose) return { delivered: false, error: closeMsg };
    const r = resolveTargetState(meta, "cerrado");
    return r.state && !r.needsConfirmation ? { state: r.state, delivered: false } : { delivered: false, error: `${r.reason} Estados del proceso: ${names}.` };
  }
  const intent: DeliveryIntent | undefined = /plane|to_?do|nuev|new/.test(key) ? "planeado" : /curso|progress|activ|doing/.test(key) ? "en_curso" : /entreg|resolv/.test(key) ? "entregado" : undefined;
  if (!intent) return { delivered: false, error: `Estado "${requested}" no reconocido. Estados del proceso: ${names}.` };
  const r = resolveTargetState(meta, intent);
  if (!r.state || r.isCloseLike) return { delivered: false, error: `${r.reason} Estados del proceso: ${names}.` };
  if (r.needsConfirmation) return { delivered: false, error: `${r.reason} Indica el nombre exacto con --state (estados: ${names}).` };
  return { state: r.state, delivered: intent === "entregado" };
}

function deliveryPolicyBlocker(profile: LinkyProfile | null | undefined): string | undefined {
  return profile?.taskDelivery === "leader_or_third_party" ? "Su política (taskDelivery) dice que las Tasks las marca como entregadas el líder o un tercero." : undefined;
}

function finish(p: Omit<TaskPreview, "snapshotHash">): TaskPreview {
  const preview = { ...p, snapshotHash: "" } as TaskPreview;
  preview.snapshotHash = hashTaskPreview(preview);
  return preview;
}

function fieldName(meta: ProcessMeta, ref: string): string {
  return meta.fields.find((f) => f.referenceName === ref)?.name ?? ref;
}

// ---------- crear ----------

export async function previewTaskCreate(req: TaskCreateRequest, ctx: TaskContext): Promise<TaskPreview> {
  const blockers: string[] = [];
  const avisos: string[] = [];
  const parent = await readItem(ctx, req.parentId);
  const project = String(parent.fields["System.TeamProject"] ?? "");
  const parentType = String(parent.fields["System.WorkItemType"] ?? "");
  const client = createHttpAzureClient({ organizationUrl: ctx.organizationUrl, project, ...ctx.auth }, ctx.fetchImpl);
  if (!HU_TYPE.test(parentType)) blockers.push(`#${req.parentId} es ${parentType || "otro tipo"}, no una HU: una Task siempre va bajo una HU (azure hus).`);
  else {
    const states = await client.getWorkItemTypeStates(parentType).catch(() => []);
    const st = states.find((s) => s.name === parent.fields["System.State"]);
    if (st && /completed|removed/i.test(st.category ?? "")) blockers.push(`La HU #${req.parentId} está ${st.name}: elegir una HU abierta (azure hus).`);
    const ceco = huParentNote({ id: req.parentId, title: String(parent.fields[REF.title] ?? ""), project });
    if (ceco) avisos.push(ceco);
  }
  if (!ctx.style?.title && !ctx.style?.description) {
    avisos.push("Aún no tiene un formato de Task guardado: si aprueba esta, se puede guardar como el suyo (azure style --kind task …).");
  }
  if (!req.title?.trim()) blockers.push("Falta el título.");
  if (!req.description?.trim()) blockers.push("Falta la descripción.");
  if (!isOptionalYmd(req.startDate) || !isOptionalYmd(req.deliveryDate) || !isOptionalYmd(req.targetDate)) blockers.push("Las fechas van en formato YYYY-MM-DD.");

  const meta = await client.getProcessMeta("Task");
  const has = (ref: string) => meta.fields.some((f) => f.referenceName === ref);

  // Referencias: las indicadas y las Tasks hermanas más recientes de la misma HU.
  const refIds = [...new Set([...(req.like ?? []), ...childWorkItemIds(parent).slice(0, 8)])];
  const refs: WorkItem[] = [];
  for (const id of refIds) {
    try {
      const wi = await client.getWorkItem(id);
      if (TASK_TYPE.test(String(wi.fields["System.WorkItemType"] ?? ""))) refs.push(wi);
    } catch {
      /* referencia ilegible: se ignora */
    }
  }
  const usage = fieldUsage(meta, refs);

  const values = new Map<string, { value: unknown; origen: string }>();
  const set = (ref: string, value: unknown, origen: string) => {
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) return;
    values.set(ref, { value: coerce(meta, ref, value), origen });
  };
  // De menor a mayor prioridad: HU padre → perfil → hermanas → lo indicado.
  set(REF.iteration, parent.fields[REF.iteration], `HU #${req.parentId}`);
  set(REF.area, parent.fields[REF.area], `HU #${req.parentId}`);
  for (const [k, v] of Object.entries(ctx.profile?.azure.taskFieldDefaults ?? {})) set(k, v, "perfil");
  const profileTags = [...new Set([...(ctx.profile?.azure.defaultTags ?? []), ctx.profile?.responsibility.responsibleTag].filter((t): t is string => Boolean(t?.trim())))];
  const huTags = String(parent.fields[REF.tags] ?? "").split(";").map((t) => t.trim()).filter(Boolean);
  const known = [...(writeScope()?.leaderTags ?? []), ...(writeScope()?.tags ?? []), ctx.profile?.responsibility.responsibleTag].filter((t): t is string => Boolean(t?.trim()));
  let tags = withHuLeaderTag(profileTags, huTags, known);
  if (tags.length === profileTags.length && huTags.length && !profileTags.some((t) => known.includes(t))) {
    // La etiqueta de líder de la HU nombra a quien la creó o a quien lleva su Feature.
    const featureId = Number(parent.fields["System.Parent"]) || 0;
    const feature = featureId ? await client.getWorkItem(featureId).catch(() => null) : null;
    const hu = { id: req.parentId, title: "", iteration: "", tags: huTags, assigned: null, createdBy: assigneeOf(parent.fields["System.CreatedBy"]) };
    tags = withHuLeaderTag(profileTags, huTags, leaderTagsOf([hu], feature ? [{ id: featureId, title: "", owner: assigneeOf(feature.fields[REF.assigned]) }] : [], known));
  }
  set(REF.tags, tags.join("; "), tags.length > profileTags.length ? `HU #${req.parentId}` : "perfil");
  for (const u of usage) {
    if (values.has(u.referenceName) || !u.allowedValues) continue;
    if (!u.required && !(u.of > 0 && u.filled / u.of >= 0.5)) continue;
    const common = mostCommon(refs, u.referenceName);
    if (common) set(u.referenceName, common.value, `Tasks hermanas (${common.n}/${refs.length})`);
  }
  // Regla del área: la Task es de un día; inicio y entrega planeada van juntos. Con solo --target, empieza ese día.
  const startYmd = req.startDate ?? req.targetDate ?? ctx.dateYmd;
  if (has(REF.start)) set(REF.start, startDateAt(startYmd), req.startDate ? "indicado" : req.targetDate ? "mismo día de la entrega planeada" : "día del trabajo");
  // Entrega planeada: sin ella el área no puede cerrar la Task. Por defecto, el día de inicio al cierre de la jornada.
  let plannedTarget: string | undefined;
  if (has(TARGET_DATE_REF)) {
    const target = req.targetDate ?? startYmd;
    if (isYmd(target)) {
      plannedTarget = target;
      set(TARGET_DATE_REF, targetDateAt(target), req.targetDate ? "indicado" : "mismo día de inicio, 17:00");
      if (has(REF.start) && req.startDate && isYmd(req.startDate) && target !== req.startDate) {
        blockers.push(
          ruleNote(
            "MISMO_DIA",
            `el inicio (${req.startDate}) y la entrega planeada (${target}) quedarían en días distintos.`,
            `el mismo día en los dos: --start-date ${target} --target ${target}, o --start-date ${req.startDate} sin --target.`,
          ),
        );
      }
      const note = nonBusinessDayNote(target, "La entrega planeada", ctx.extraHolidays);
      if (note) avisos.push(note);
    }
  } else avisos.push("El proceso no tiene el campo Target Date (entrega planeada): el área no podrá cerrar la Task.");
  if (isYmd(startYmd)) {
    const note = nonBusinessDayNote(startYmd, "La fecha de inicio", ctx.extraHolidays);
    if (note) avisos.push(note);
  }
  const assignee = req.assignedTo ?? ctx.profile?.azure.identity?.uniqueName ?? ctx.profile?.azure.identity?.displayName;
  const scope = writeScope();
  if (scope?.role === "usuario") {
    // Rol usuario: sus Tasks van asignadas a su usuario de Azure (el de la credencial), nunca a otra persona.
    const me = await identity(ctx);
    if (req.assignedTo && !samePerson(assigneeOf(req.assignedTo), me)) blockers.push(`Fuera de tu alcance: una Task tuya va asignada a ti, no a ${req.assignedTo}.`);
    set(REF.assigned, me.uniqueName ?? me.displayName, "tu usuario en Azure");
  } else if (assignee) set(REF.assigned, assignee, req.assignedTo ? "indicado" : "perfil");
  else {
    const me = await currentUser(ctx);
    set(REF.assigned, me.user, "tu usuario en Azure");
    if (!me.user) avisos.push(`No se pudo leer tu usuario en Azure${me.error ? ` (${me.error})` : ""}: la Task queda sin asignar; indica --assigned-to.`);
  }

  const explicit: Record<string, unknown> = { ...(req.fields ?? {}) };
  if (req.activity) explicit[REF.activity] = req.activity;
  if (req.subActivity) {
    const f = subActivityField(meta);
    if (f) explicit[f.referenceName] = req.subActivity;
    else blockers.push("El proceso no tiene campo SubActividad: quitar --subactivity.");
  }
  if (req.tags?.length) explicit[REF.tags] = req.tags.join("; ");
  if (req.estimate !== undefined) explicit[REF.estimate] = req.estimate;
  if (req.completed !== undefined) explicit[REF.completed] = req.completed;
  for (const [k, v] of Object.entries(explicit)) set(k, v, "indicado");
  if (req.estimate === undefined && req.completed !== undefined && !values.has(REF.estimate) && has(REF.estimate)) {
    set(REF.estimate, req.completed, "horas reales (ya hecha)");
  }
  for (const n of [req.estimate, req.completed]) if (n !== undefined && (!Number.isFinite(n) || n < 0)) blockers.push("Las horas deben ser un número mayor o igual a 0.");

  // Estado después de crear y fecha de entrega real.
  let transition: TaskPreview["transition"];
  if (req.state) {
    const r = resolveTaskState(meta, req.state);
    if (r.error) blockers.push(r.error);
    else if (r.state) {
      const tf: Record<string, unknown> = {};
      if (r.delivered) {
        const pol = deliveryPolicyBlocker(ctx.profile);
        if (pol) blockers.push(pol);
        const df = deliveryField(meta);
        const when = req.deliveryDate ?? ctx.dateYmd;
        if (when > ctx.todayYmd) blockers.push(`La fecha de entrega real (${when}) no puede ser futura.`);
        if (df) tf[df.referenceName] = targetDateAt(when);
        else avisos.push("El proceso no tiene campo de fecha de entrega real: solo cambia el estado.");
        if (req.completed === undefined) avisos.push("Se entrega sin horas completadas: preguntar a la persona cuántas horas reales le dedicó.");
      }
      transition = { to: r.state, fields: tf };
    }
  } else if (req.deliveryDate) blockers.push("--delivery-date va con --state entregado.");

  // Regla del área: la entrega planeada cae en el sprint de la Task (el que hereda de la HU o el indicado).
  if (plannedTarget) {
    const iterations = await readIterations(reader(ctx), project);
    const sprint = sprintForPath(iterations, values.get(REF.iteration)?.value);
    if (sprint && outsideSprint(plannedTarget, sprint)) {
      blockers.push(
        targetSprintBlocker({
          label: "La Task",
          target: plannedTarget,
          sprint,
          iterations,
          fix: (d) => `--target ${d}`,
          iterationFix: (path) => `--field "System.IterationPath=${path}", o elige una HU de ese sprint con azure hus`,
        }),
      );
    }
  }

  // Descripción: texto de la persona + evidencia + mención aprobada + marcador neutro para reconciliar.
  const attachments = await planImages(req.evidence?.images ?? [], ctx.evidencePolicy, blockers);
  checkEvidence(req.evidence, ctx.evidencePolicy, blockers);
  const who = req.mention ?? ctx.style?.mention ?? ctx.profile?.responsibility.responsibleMention;
  const mention = who?.trim() ? await mentionHtml(ctx, who) : undefined;
  // El día cuenta: la misma Task en otro día es otra Task, no una repetida.
  const clientKey = buildClientKey(["task-create", `${ctx.organizationUrl}/${project}`, req.parentId, sha256Hex(`${req.title}\n${req.description}\n${startYmd}`, 12)]);
  set(REF.title, req.title?.trim(), "indicado");
  const descriptionHtml = `${textToHtml(req.description ?? "")}${evidenceHtml(req.evidence ?? {}, attachments)}${mention ? `<div>${mention.html}</div>` : ""}${linkyClientKeyMarker(clientKey)}`;
  set(REF.description, descriptionHtml, "indicado");

  checkTexts(
    [
      ["El título", req.title],
      ["La descripción", req.description],
      ["La evidencia", req.evidence?.text],
      ["La mención", who],
      ...[...values.entries()]
        // Textos que escribe la persona o su perfil (no los heredados de la HU ni las fechas, que van en su campo).
        .filter(([ref, v]) => ref !== REF.title && ref !== REF.description && (v.origen === "indicado" || v.origen === "perfil") && typeof v.value === "string" && !/date/i.test(meta.fields.find((f) => f.referenceName === ref)?.type ?? ""))
        .map(([ref, v]) => [fieldName(meta, ref), String(v.value)] as [string, string]),
    ],
    blockers,
  );

  const desired = Object.fromEntries([...values.entries()].map(([k, v]) => [k, v.value]));
  const picked = pickWritableFields(meta, desired);
  for (const s of picked.skipped) {
    const ref = s.split(/[ =]/)[0];
    (values.get(ref)?.origen === "indicado" ? blockers : avisos).push(`Campo omitido: ${s}`);
  }
  for (const ref of picked.missingRequired) blockers.push(`Falta ${fieldName(meta, ref)} (${ref}), obligatorio en su proceso: preguntarlo a la persona.`);
  for (const u of commonlyFilledButMissing(usage, picked.applied)) {
    if (picked.missingRequired.includes(u.referenceName)) continue;
    avisos.push(`Sus Tasks hermanas suelen llenar ${u.name} (${u.filled}/${u.of}) y aquí queda vacío: preguntar a la persona.`);
  }
  if (!hasEvidence(req.evidence)) avisos.push("Sin evidencia: si hay un entregable (enlace, commit, captura), agregarlo.");
  if (mention && !mention.real) avisos.push(`"${mention.nombre}" no se encontró como usuario de la organización: la mención queda como texto y no notifica.`);

  const campos: FieldRow[] = Object.keys(picked.applied)
    .filter((ref) => ref !== REF.description)
    .sort((a, b) => Number(b === REF.title) - Number(a === REF.title))
    .map((ref) => ({ campo: fieldName(meta, ref), referencia: ref, valor: clip(plainText(picked.applied[ref])), origen: values.get(ref)?.origen ?? "indicado" }));

  const resumen = [
    `Crear Task bajo la HU #${req.parentId} «${plainText(parent.fields[REF.title])}» (${project}).`,
    `Título: ${req.title?.trim() ?? ""}`,
    `Descripción: ${clip(plainText(textToHtml(req.description ?? "")), 400)}`,
    ...campos.filter((c) => c.referencia !== REF.title).map((c) => `${c.campo}: ${c.valor} (${c.origen})`),
    ...(hasEvidence(req.evidence) ? [`Evidencia: ${evidenceSummary(req.evidence!, attachments)}`] : []),
    ...(mention ? [`Mención: @${mention.nombre}${mention.real ? "" : " (texto, no notifica)"}`] : []),
    ...(transition ? [`Después de crearla pasa a: ${transition.to}${Object.keys(transition.fields).length ? ` (${Object.entries(transition.fields).map(([k, v]) => `${fieldName(meta, k)} ${plainText(v).slice(0, 10)}`).join(", ")})` : ""}`] : []),
    ...(ctx.style?.title ? [`Estilo aprobado de título: ${ctx.style.title}`] : []),
  ];

  return finish({
    version: 1,
    kind: "create",
    organizationUrl: ctx.organizationUrl,
    project,
    parentId: req.parentId,
    fields: picked.applied,
    relations: [{ rel: "System.LinkTypes.Hierarchy-Reverse", url: `${ctx.organizationUrl}/${encodeURIComponent(project)}/_apis/wit/workItems/${req.parentId}` }],
    attachments,
    transition,
    clientKey,
    mostrarAlUsuario: resumen,
    campos,
    avisos,
    blockers,
    createdAt: new Date().toISOString(),
  });
}

/** Lo que quedó adjunto, en una línea. */
function attachedLine(files: PlannedAttachment[]): string {
  const n = (k: (ct: string) => boolean) => files.filter((f) => k(f.contentType)).length;
  const parts = [[n(isImageType), "imagen(es)"], [n(isVideoType), "video(s)"], [n(isDocumentType), "documento(s)"]].filter(([c]) => c).map(([c, w]) => `${c} ${w}`);
  return `${parts.join(", ")} adjunto(s) en la Task y en su descripción.`;
}

function evidenceSummary(ev: TaskEvidence, images: PlannedAttachment[]): string {
  const videos = images.filter((i) => isVideoType(i.contentType));
  const pictures = images.filter((i) => isImageType(i.contentType));
  const documents = images.filter((i) => isDocumentType(i.contentType));
  const list = (files: PlannedAttachment[]) => files.map((i) => `${i.fileName}, ${Math.ceil(i.byteLength / 1024)} KB`).join("; ");
  return [
    ev.text?.trim() ? `"${clip(ev.text.trim(), 160)}"` : "",
    ev.links?.length ? `${ev.links.length} enlace(s)` : "",
    ev.commits?.length ? `${ev.commits.length} commit(s)` : "",
    pictures.length ? `${pictures.length} imagen(es) (${list(pictures)}) que se suben como adjunto y se ven en la descripción` : "",
    videos.length ? `${videos.length} video(s) (${list(videos)}) que se suben como adjunto, con su enlace en la descripción` : "",
    documents.length ? `${documents.length} documento(s) (${list(documents)}) que se suben como adjunto, con su enlace en la descripción` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

// ---------- estado, horas y evidencias ----------

export async function previewTaskUpdate(req: TaskUpdateRequest, ctx: TaskContext): Promise<TaskPreview> {
  const blockers: string[] = [];
  const avisos: string[] = [];
  const item = await readItem(ctx, req.id);
  const project = String(item.fields["System.TeamProject"] ?? "");
  const type = String(item.fields["System.WorkItemType"] ?? "");
  const client = createHttpAzureClient({ organizationUrl: ctx.organizationUrl, project, ...ctx.auth }, ctx.fetchImpl);
  // Con rol: solo lo suyo (un líder, también lo de su equipo; admin, lo de todos). Desde líder cierran también HU.
  const scope = writeScope();
  const closer = canClose(scope);
  const outside = scope ? outOfScope(scope, await identity(ctx), req.id, item.fields) : null;
  if (outside) blockers.push(`Fuera de tu alcance: ${outside}`);
  if (!TASK_TYPE.test(type) && !(closer && HU_TYPE.test(type))) blockers.push(`#${req.id} es ${type || "otro tipo"}: azure task solo actualiza Tasks.`);
  const meta = await client.getProcessMeta(type || "Task");
  const has = (ref: string) => meta.fields.some((f) => f.referenceName === ref);
  if (!isOptionalYmd(req.deliveryDate)) blockers.push("La fecha de entrega va en formato YYYY-MM-DD.");

  const changes = new Map<string, { value: unknown; origen: string }>();
  const currentState = String(item.fields[REF.state] ?? "");
  let delivered = false;
  if (req.state) {
    const r = resolveTaskState(meta, req.state, closer);
    if (r.error) blockers.push(r.error);
    else if (r.state === currentState) avisos.push(`#${req.id} ya está en ${currentState}: el estado no cambia.`);
    else if (r.state) {
      changes.set(REF.state, { value: r.state, origen: "indicado" });
      delivered = r.delivered;
    }
  }
  if (delivered) {
    const pol = deliveryPolicyBlocker(ctx.profile);
    if (pol) blockers.push(pol);
  }
  const df = deliveryField(meta);
  if (delivered || req.deliveryDate) {
    const when = req.deliveryDate ?? ctx.dateYmd;
    if (when > ctx.todayYmd) blockers.push(`La fecha de entrega real (${when}) no puede ser futura.`);
    if (df) changes.set(df.referenceName, { value: targetDateAt(when), origen: req.deliveryDate ? "indicado" : "día del trabajo" });
    else if (req.deliveryDate) blockers.push("El proceso no tiene campo de fecha de entrega real.");
    else avisos.push("El proceso no tiene campo de fecha de entrega real: solo cambia el estado.");
  }

  // Entrega planeada (Target Date): sin ella el área no puede cerrar la Task. Al avanzar de estado se completa.
  // Regla del área: el inicio va el mismo día; si la entrega planeada se escribe, el inicio se mueve con ella.
  const currentStart = fieldYmd(item.fields[REF.start]);
  if (!isOptionalYmd(req.targetDate)) blockers.push("La entrega planeada va en formato YYYY-MM-DD.");
  else if (has(TARGET_DATE_REF)) {
    const current = fieldYmd(item.fields[TARGET_DATE_REF]);
    const startYmd = currentStart ?? ctx.dateYmd;
    let written: string | undefined;
    if (req.targetDate) {
      if (req.targetDate !== current) {
        changes.set(TARGET_DATE_REF, { value: targetDateAt(req.targetDate), origen: "indicado" });
        written = req.targetDate;
      }
      const note = nonBusinessDayNote(req.targetDate, "La entrega planeada", ctx.extraHolidays);
      if (note) avisos.push(note);
    } else if (!current) {
      if (changes.has(REF.state)) {
        changes.set(TARGET_DATE_REF, { value: targetDateAt(startYmd), origen: "día de inicio, 17:00" });
        written = startYmd;
        avisos.push(`La Task #${req.id} no tiene Target Date (entrega planeada): sin ella el área no puede cerrarla. Se completa con ${startYmd} (día de su inicio, 17:00); usa --target para otra fecha.`);
      } else avisos.push(`La Task #${req.id} no tiene Target Date (entrega planeada): el área no puede cerrarla ni planearla. Indica --target <YYYY-MM-DD> o usa azure task target --sprint.`);
    }
    const target = written ?? current;
    // Con --target (aunque la entrega no cambie) o con la entrega que se completa, el inicio va ese día.
    const plannedDay = req.targetDate ?? written;
    if (plannedDay && has(REF.start) && currentStart !== plannedDay) {
      changes.set(REF.start, { value: startDateAt(plannedDay), origen: "mismo día de la entrega planeada (regla del área)" });
    } else if (target && currentStart && currentStart !== target) {
      avisos.push(
        ruleNote("MISMO_DIA", `#${req.id} tiene el inicio (${currentStart}) y la entrega planeada (${target}) en días distintos.`, `--target ${target} en este preview (el inicio se mueve a ese día) o ${FIX_SAME_DAY}`),
      );
    }
    // Regla del área: la entrega planeada que se escribe cae en el sprint de la Task.
    if (written) {
      const iterations = await readIterations(reader(ctx), project);
      const sprint = sprintForPath(iterations, item.fields[REF.iteration]);
      if (sprint && outsideSprint(written, sprint)) blockers.push(targetSprintBlocker({ label: `#${req.id}`, target: written, sprint, iterations, fix: (d) => `--target ${d}` }));
    }
  } else if (changes.has(REF.state)) avisos.push("El proceso no tiene el campo Target Date (entrega planeada): el área no podrá cerrar la Task.");

  // Regla del área: una Task entregada lleva su fecha de entrega real (si el proceso tiene el campo).
  if (df && !changes.has(REF.state) && !req.deliveryDate && !fieldYmd(item.fields[df.referenceName])) {
    const category = meta.states.find((st) => st.name === currentState)?.category ?? "";
    if (/resolved/i.test(category)) {
      avisos.push(ruleNote("E2", `#${req.id} está ${currentState} sin ${df.name}: el área no la deja cerrar y no cuenta esa entrega (E8).`, `--delivery-date <YYYY-MM-DD> en este preview, con el día real de la entrega (si no se sabe, preguntarlo).`));
    }
  }

  const before = Number(item.fields[REF.completed] ?? 0) || 0;
  if (req.completed !== undefined && req.addHours !== undefined) blockers.push("Usa --completed (total) o --hours (sumar), no los dos.");
  for (const n of [req.completed, req.addHours]) if (n !== undefined && (!Number.isFinite(n) || n < 0)) blockers.push("Las horas deben ser un número mayor o igual a 0.");
  const total = req.completed ?? (req.addHours !== undefined ? Number((before + req.addHours).toFixed(2)) : undefined);
  if (total !== undefined) {
    if (!has(REF.completed)) blockers.push("El proceso no tiene CompletedWork.");
    else if (total !== before) changes.set(REF.completed, { value: total, origen: req.addHours !== undefined ? `${before} + ${req.addHours}` : "indicado" });
    if (total < before) avisos.push(`Las horas completadas bajan de ${before} a ${total}: confirmar con la persona.`);
  } else if (delivered && !before) avisos.push("Se entrega sin horas completadas: preguntar a la persona cuántas horas reales le dedicó.");

  for (const [k, v] of Object.entries(req.fields ?? {})) changes.set(k, { value: coerce(meta, k, v), origen: "indicado" });

  const attachments = await planImages(req.evidence?.images ?? [], ctx.evidencePolicy, blockers);
  checkEvidence(req.evidence, ctx.evidencePolicy, blockers);
  if (hasEvidence(req.evidence)) {
    const current = String(item.fields[REF.description] ?? "");
    changes.set(REF.description, { value: `${current}${evidenceHtml(req.evidence!, attachments)}`, origen: "se agrega la evidencia al final" });
  }
  if (req.comment?.trim()) changes.set(REF.history, { value: textToHtml(req.comment), origen: "comentario" });
  checkTexts(
    [
      ["La evidencia", req.evidence?.text],
      ["El comentario", req.comment],
      ...Object.entries(req.fields ?? {})
        .filter(([, v]) => typeof v === "string")
        .map(([k, v]) => [fieldName(meta, k), String(v)] as [string, string]),
    ],
    blockers,
  );
  if (!changes.size) blockers.push("Nada que cambiar: indica --state, --completed/--hours, --delivery-date, --target, evidencia o --comment.");

  const desired = Object.fromEntries([...changes.entries()].map(([k, v]) => [k, v.value]));
  const picked = pickWritableFields({ ...meta, fields: meta.fields.map((f) => ({ ...f, required: false })) as FieldMeta[] }, desired);
  for (const s of picked.skipped) blockers.push(`Campo no válido: ${s}`);

  const beforeValues = Object.fromEntries(Object.keys(picked.applied).map((k) => [k, item.fields[k] ?? null]));
  const campos: FieldRow[] = Object.keys(picked.applied)
    .filter((ref) => ref !== REF.description && ref !== REF.history)
    .map((ref) => ({ campo: fieldName(meta, ref), referencia: ref, valor: `${clip(plainText(beforeValues[ref] ?? "(vacío)"), 60) || "(vacío)"} → ${clip(plainText(picked.applied[ref]))}`, origen: changes.get(ref)?.origen ?? "indicado" }));
  const resumen = [
    `Actualizar Task #${req.id} «${plainText(item.fields[REF.title])}» (${project}, hoy ${currentState || "sin estado"}).`,
    ...campos.map((c) => `${c.campo}: ${c.valor}`),
    ...(hasEvidence(req.evidence) ? [`Evidencia que se agrega a la descripción: ${evidenceSummary(req.evidence!, attachments)}`] : []),
    ...(req.comment?.trim() ? [`Comentario: ${clip(req.comment.trim(), 300)}`] : []),
  ];
  const contentKey = sha256Hex(JSON.stringify(picked.applied) + attachments.map((a) => a.sha256).join(), 12);

  return finish({
    version: 1,
    kind: "update",
    organizationUrl: ctx.organizationUrl,
    project,
    workItemId: req.id,
    expectedRev: item.rev,
    fields: picked.applied,
    relations: [],
    attachments,
    before: beforeValues,
    clientKey: buildClientKey(["task-update", ctx.organizationUrl, req.id, `rev${item.rev}`, contentKey]),
    mostrarAlUsuario: resumen,
    campos,
    avisos,
    blockers,
    createdAt: new Date().toISOString(),
  });
}

// ---------- aplicar ----------

/** Verifica que lo que se va a escribir sea exactamente lo que la persona aprobó. Lanza si no. */
export async function verifyApprovedPreview(preview: TaskPreview, approval: { approved: boolean; snapshot?: string }): Promise<Uint8Array[]> {
  if (approval.approved !== true) throw new Error("Escritura sin aprobación: muestra el preview a la persona y aplica solo con su sí.");
  if (!approval.snapshot) throw new Error("Falta --snapshot (huella del preview aprobado).");
  if (hashTaskPreview(preview) !== preview.snapshotHash) throw new Error("El preview cambió después de generarse: genera uno nuevo y muéstralo de nuevo.");
  if (approval.snapshot !== preview.snapshotHash) throw new Error("La huella aprobada no coincide con este preview: genera uno nuevo y muéstralo de nuevo.");
  if (preview.blockers.length) throw new Error(`El preview tiene bloqueos: ${preview.blockers.join(" | ")}`);
  const bytes: Uint8Array[] = [];
  for (const a of preview.attachments) {
    const b = new Uint8Array(await readFile(a.localPath).catch(() => Buffer.alloc(0)));
    if (sha256Hex(b) !== a.sha256) throw new Error(`La evidencia ${a.fileName} cambió o ya no está desde el preview: genera uno nuevo.`);
    bytes.push(b);
  }
  return bytes;
}

async function uploadAll(client: AzureClient, preview: TaskPreview, bytes: Uint8Array[]): Promise<{ fields: Record<string, unknown>; relations: JsonPatch }> {
  const urls: string[] = [];
  const relations: JsonPatch = [];
  for (const [i, a] of preview.attachments.entries()) {
    const up = await client.uploadAttachment(a.fileName, a.contentType, bytes[i]);
    urls.push(up.url);
    relations.push(attachmentRelationPatch(up.url, "Evidencia"));
  }
  const fields = { ...preview.fields };
  const desc = fields[REF.description];
  if (typeof desc === "string") fields[REF.description] = desc.replace(PLACEHOLDER, (_, i) => escapeHtml(urls[Number(i)] ?? ""));
  return { fields, relations };
}

const editUrl = (p: TaskPreview, id: number) => `${p.organizationUrl}/${encodeURIComponent(p.project)}/_workitems/edit/${id}`;

/** Campos comparables al reconciliar (sin descripción, comentario ni fechas, que Azure devuelve con otro formato). */
function reconcileTarget(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([k, v]) => k !== REF.description && k !== REF.history && !(typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v))));
}

async function guardJournal(key: string, dataDir?: string): Promise<"done" | "free"> {
  const prev = await getJournal(key, dataDir);
  if (prev?.status === "completed" || prev?.status === "reconciled") return "done";
  if (prev?.status === "pending" || prev?.status === "unknown") {
    throw new Error(`Una escritura anterior de este preview quedó incierta (${prev.status}): ejecuta azure task reconcile antes de repetir.`);
  }
  return "free";
}

async function guarded<T>(key: string, dataDir: string | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = errorLine(e);
    if (isUncertainError(e)) {
      await markUnknown(key, msg, dataDir);
      throw new Error(`Respuesta incierta de Azure (${msg}). No se reintenta: ejecuta azure task reconcile.`);
    }
    await markFailed(key, msg, dataDir);
    throw new Error(msg);
  }
}

export async function applyTaskPreview(
  preview: TaskPreview,
  approval: { approved: boolean; snapshot?: string },
  ctx: { auth: AzureCredentials; fetchImpl?: typeof fetch; dataDir?: string },
): Promise<TaskApplyResult> {
  const bytes = await verifyApprovedPreview(preview, approval);
  const client = createHttpAzureClient({ organizationUrl: preview.organizationUrl, project: preview.project, ...ctx.auth }, ctx.fetchImpl);
  const detalle: string[] = [];

  if (preview.kind === "update") {
    const id = preview.workItemId!;
    if ((await guardJournal(preview.clientKey, ctx.dataDir)) === "done") return { ok: true, accion: "update", workItemId: id, url: editUrl(preview, id), detalle: ["Ya aplicado: no se repite."] };
    const current = await client.getWorkItem(id);
    if (current.rev !== preview.expectedRev) {
      throw new Error(`La Task #${id} cambió desde el preview (revisión ${preview.expectedRev} → ${current.rev}): no se escribió nada; genera un preview nuevo.`);
    }
    await beginPending({ key: preview.clientKey, action: "task-update", previewSnapshotHash: preview.snapshotHash, target: { workItemId: id, fields: reconcileTarget(preview.fields) }, dataDir: ctx.dataDir });
    const item = await guarded(preview.clientKey, ctx.dataDir, async () => {
      const up = await uploadAll(client, preview, bytes);
      return client.updateWorkItem(id, [...fieldsToJsonPatch(up.fields), ...up.relations], { ifMatchRev: preview.expectedRev });
    });
    await markCompleted(preview.clientKey, item.id, ctx.dataDir);
    detalle.push(...preview.campos.map((c) => `${c.campo}: ${c.valor}`));
    if (preview.attachments.length) detalle.push(attachedLine(preview.attachments));
    return { ok: true, accion: "update", workItemId: id, url: editUrl(preview, id), detalle };
  }

  // create (+ estado posterior)
  let id: number | undefined;
  let rev = 0;
  if ((await guardJournal(preview.clientKey, ctx.dataDir)) === "done") {
    id = (await getJournal(preview.clientKey, ctx.dataDir))?.workItemId;
    detalle.push("La Task ya estaba creada: no se duplica.");
  } else {
    await client.getWorkItem(preview.parentId!); // la HU sigue existiendo
    await beginPending({ key: preview.clientKey, action: "task-create", previewSnapshotHash: preview.snapshotHash, dataDir: ctx.dataDir });
    const created = await guarded(preview.clientKey, ctx.dataDir, async () => {
      const up = await uploadAll(client, preview, bytes);
      const patch: JsonPatch = [...fieldsToJsonPatch(up.fields), ...preview.relations.map((r) => ({ op: "add", path: "/relations/-", value: { rel: r.rel, url: r.url } })), ...up.relations];
      return client.createWorkItem("Task", patch);
    });
    await markCompleted(preview.clientKey, created.id, ctx.dataDir);
    id = created.id;
    rev = created.rev;
    detalle.push(`Task #${id} creada bajo la HU #${preview.parentId}.`);
    if (preview.attachments.length) detalle.push(attachedLine(preview.attachments));
  }
  if (id && preview.transition) {
    const key = `${preview.clientKey}::estado::${preview.transition.to}`;
    if ((await guardJournal(key, ctx.dataDir)) === "free") {
      const now = await client.getWorkItem(id);
      rev = now.rev;
      if (now.fields[REF.state] !== preview.transition.to) {
        const fields = { [REF.state]: preview.transition.to, ...preview.transition.fields };
        await beginPending({ key, action: "task-state", previewSnapshotHash: preview.snapshotHash, target: { workItemId: id, fields: reconcileTarget(fields) }, dataDir: ctx.dataDir });
        await guarded(key, ctx.dataDir, () => client.updateWorkItem(id!, fieldsToJsonPatch(fields), { ifMatchRev: rev }));
        await markCompleted(key, id, ctx.dataDir);
      }
      detalle.push(`Estado: ${preview.transition.to}.`);
    }
  }
  return { ok: true, accion: "create", workItemId: id, url: id ? editUrl(preview, id) : undefined, detalle };
}

/** Escrituras inciertas de un preview: las verifica en Azure (marcador en la descripción o valores del item). */
export async function reconcileTaskPreview(
  preview: TaskPreview,
  ctx: { auth: AzureCredentials; fetchImpl?: typeof fetch; dataDir?: string },
): Promise<Array<{ clave: string; estado: string; workItemId: number | null }>> {
  const client = createHttpAzureClient({ organizationUrl: preview.organizationUrl, project: preview.project, ...ctx.auth }, ctx.fetchImpl);
  const keys = [preview.clientKey, ...(preview.transition ? [`${preview.clientKey}::estado::${preview.transition.to}`] : [])];
  const out: Array<{ clave: string; estado: string; workItemId: number | null }> = [];
  for (const key of keys) {
    const j = await getJournal(key, ctx.dataDir);
    if (!j) {
      out.push({ clave: key, estado: "sin escritura", workItemId: null });
      continue;
    }
    if (j.status !== "pending" && j.status !== "unknown") {
      out.push({ clave: key, estado: j.status, workItemId: j.workItemId ?? null });
      continue;
    }
    const r = await reconcileClientKey(client, key, ctx.dataDir);
    if (key === preview.clientKey && preview.kind === "create" && r.status === "not_found_still_uncertain") {
      // Doble verificación antes de liberar: ninguna hija de la HU tiene ese título.
      const title = String(preview.fields[REF.title] ?? "");
      const parent = await client.getWorkItem(preview.parentId!);
      let found = false;
      const unread: number[] = [];
      for (const id of childWorkItemIds(parent).slice(0, 50)) {
        const wi = await client.getWorkItem(id).catch(() => undefined);
        if (!wi) unread.push(id);
        else if (String(wi.fields[REF.title] ?? "").trim() === title.trim()) found = true;
      }
      // Una hija sin leer podría ser la Task creada: no se libera (repetir crearía un duplicado).
      if (!found && unread.length) {
        out.push({ clave: key, estado: `sigue incierto: no se pudieron leer las Tasks #${unread.join(", #")} de la HU; repite azure task reconcile`, workItemId: null });
      } else if (!found) {
        await markFailed(key, "Verificado: la Task no existe en la HU; se puede aplicar de nuevo.", ctx.dataDir);
        out.push({ clave: key, estado: "no se creó: se puede aplicar de nuevo", workItemId: null });
      } else out.push({ clave: key, estado: "hay una Task con ese título sin marcador: revisar en Azure", workItemId: null });
      continue;
    }
    out.push({ clave: key, estado: r.status, workItemId: r.workItemId });
  }
  return out;
}
