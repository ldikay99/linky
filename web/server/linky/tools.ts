/**
 * Herramientas de Linky para el chat: las mismas del servidor MCP más las propias de la web.
 * Las escrituras NO tienen ejecución directa: el modelo solo las solicita y la interfaz le muestra a la
 * persona el preview con Permitir / No permitir (o las aplica sin preguntar según su modo, ver permissions.ts). El modelo
 * nunca ve ni puede fijar "approved".
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { jsonSchema, tool, type ToolSet } from "ai";
import { DEFAULT_SAFE_INTENTS, rejectCloseIntents } from "../../../agent/lib/azure/states.js";
import { errorOutput } from "../../../agent/lib/cli/output.js";
import { TOOLS, jsonSchema as linkySchema, type ToolDef } from "../../../agent/lib/mcp/tools.js";
import type { ApprovalCard } from "../../shared/protocol.js";
import { TEAM_TOOLS, areaCan, type AreaRole } from "../../shared/roles.js";
import { expected, isExpected } from "../errors.js";
import type { Files } from "../files/files.js";
import type { Memory } from "../memory/memory.js";
import type { StoredHistory, TaskCard, UserRow } from "../store/db.js";
import type { Backing } from "./permissions.js";
import { RIPOR_PREVIEWS, applyRipor, riporApprovalCard, runRiporPreview, type RiporPreviewTool } from "./ripor.js";
import { cli, serializedFor, withTempJson, type Workspace } from "./workspace.js";

export const LABELS: Record<string, string> = {
  linky_welcome: "Bienvenida",
  linky_doctor: "Revisando conexiones",
  linky_day: "Revisando tu día",
  linky_alerts: "Buscando avisos",
  linky_cleanup: "Cerrando navegadores huérfanos",
  ripor_month: "Revisando el mes en Ripor",
  ripor_list: "Leyendo reportes de Ripor",
  ripor_suggest: "Armando sugerencia para Ripor",
  ripor_preview: "Preparando el reporte de Ripor",
  ripor_apply: "Registrando en Ripor",
  ripor_delete_preview: "Preparando borrado en Ripor",
  ripor_reconcile: "Reconciliando Ripor",
  azure_orgs: "Leyendo organizaciones de Azure",
  azure_activity: "Leyendo tu actividad en Azure",
  azure_hus: "Buscando HU abiertas",
  azure_ceco: "Buscando el código de proyecto",
  azure_fields: "Leyendo campos del equipo",
  azure_style: "Leyendo tu estilo de HU y Tasks",
  azure_hours: "Calculando horas por Task",
  azure_hours_apply: "Registrando horas en Azure",
  report_hours: "Armando el informe de horas del sprint",
  report_rules: "Revisando las reglas del área en el sprint",
  azure_task_preview: "Preparando la Task en Azure",
  azure_task_apply: "Registrando la Task en Azure",
  azure_task_target: "Revisando la entrega planeada de tus Tasks",
  azure_task_target_apply: "Poniendo la entrega planeada en Azure",
  azure_task_reconcile: "Verificando la Task en Azure",
  azure_delete: "Preparando borrado en Azure",
  azure_delete_confirm: "Enviando a la papelera de Azure",
  azure_day_preview: "Preparando cambios en Azure",
  azure_day_apply: "Aplicando cambios en Azure",
  calendar_day: "Leyendo reuniones",
  calendar_meetings: "Leyendo eventos del calendario",
  calendar_confirm: "Marcando reunión de trabajo",
  calendar_ignore: "Marcando evento general",
  calendar_download: "Descargando adjuntos de reuniones",
  mail_day: "Leyendo correos",
  dev_day: "Leyendo commits y PRs",
  dev_repos: "Leyendo repositorios",
  dev_azure: "Buscando tus repositorios en Azure",
  dev_add: "Vinculando el repositorio",
  chat_read: "Leyendo el chat de reporte",
  chat_draft: "Redactando mensaje",
  chat_send: "Enviando a Google Chat",
  chat_reconcile: "Conciliando envíos a Google Chat",
  attachment_path: "Preparando evidencia adjunta",
  equipo_horas: "Leyendo las horas de tu equipo",
  memoria_guardar: "Guardando en la memoria",
  memoria_buscar: "Buscando en la memoria",
  permiso_retirar: "Retirando un permiso pendiente",
};

/** Escrituras que esperan aprobación y el preview que la persona debe haber visto. */
export const APPROVALS: Record<string, { previews: string[]; title: string }> = {
  ripor_apply: { previews: [...RIPOR_PREVIEWS], title: "Registrar en Ripor" },
  azure_hours_apply: { previews: ["azure_hours"], title: "Registrar horas en Azure" },
  azure_task_apply: { previews: ["azure_task_preview"], title: "Registrar la Task en Azure" },
  azure_task_target_apply: { previews: ["azure_task_target"], title: "Poner la entrega planeada (Target Date) en Azure" },
  azure_day_apply: { previews: ["azure_day_preview"], title: "Crear y actualizar en Azure" },
  azure_delete_confirm: { previews: ["azure_delete"], title: "Enviar a la papelera de Azure" },
  chat_send: { previews: ["chat_draft"], title: "Enviar mensaje a Google Chat" },
};

const PREVIEW_TOOLS = new Set(Object.values(APPROVALS).flatMap((a) => a.previews));
const HIDDEN_PROPS = new Set(["approved", "approved_by"]);
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export type ToolContext = {
  user: UserRow;
  /**
   * Rol de área que rige (modo multi, lo asigna el admin). null o ausente: sin rol de área (modo single), rige el perfil
   * de la persona como en el CLI.
   */
  areaRole?: AreaRole | null;
  /** Equipo del scrum o líder (solo con ese rol): horas por persona del sprint. */
  teamHours?: (sprint?: string) => Promise<unknown>;
  conversationId: string;
  ws: Workspace;
  files: Files;
  memory: Memory;
  history: StoredHistory;
  signal?: AbortSignal;
  /** Retira un permiso pendiente de esta conversación (no escribe nada). false: no existe o ya se resolvió. */
  withdraw?: (approvalId: string) => Promise<boolean>;
};

/** `outcome`: el resultado en palabras para la tarjeta; `uncertain`: no se sabe si la escritura quedó. */
export type ToolOutcome = { ok: boolean; text: string; outcome?: string[]; uncertain?: boolean };

const clip = (s: string, n = 60_000) => (s.length > n ? `${s.slice(0, n)}\n…(recortado)` : s);

/**
 * En el chat las respuestas deben llegar rápido: los avisos no abren el navegador (Calendar por iCal si está
 * conectada; la sesión de Google se ve en Conectores) y así tampoco esperan la cola del navegador.
 */
const WEB_EXTRA_ARGS: Record<string, string[]> = { linky_alerts: ["--no-browser"], linky_doctor: ["--no-browser"] };

/**
 * Herramientas que usan el navegador de principio a fin: van de a una por persona. Las demás que lo necesitan para una
 * parte (Calendar dentro del día, renovar Ripor) no esperan aquí: el núcleo da el turno del navegador solo a esa parte.
 */
const WHOLE_BROWSER = new Set(["chat_read", "chat_send", "chat_reconcile", "mail_day", "calendar_download", "google_status"]);

async function runDef(def: ToolDef, input: Record<string, unknown>, ctx: ToolContext, more: string[] = []): Promise<ToolOutcome> {
  const extra = [...(WEB_EXTRA_ARGS[def.name] ?? []), ...more];
  const args = [...def.toArgs(input), ...extra];
  const exec = () => cli(ctx.ws, args, { timeoutMs: def.timeoutMs, signal: ctx.signal });
  const r = await (WHOLE_BROWSER.has(def.name) ? serializedFor(ctx.user.id, exec) : exec());
  return { ok: r.ok, text: r.text };
}

/** Evidencias: solo archivos que la persona adjuntó en la web (nunca rutas arbitrarias del servidor). */
function assertImagesInside(paths: unknown, root: string) {
  for (const p of Array.isArray(paths) ? paths : []) {
    const rel = path.relative(root, path.resolve(String(p)));
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw expected("Las fotos de evidencia deben venir de adjuntos (usa attachment_path).", 400);
  }
}

function assertEvidenceInside(day: unknown, root: string) {
  const acts = (day as { activities?: Array<{ evidenceImages?: unknown }> })?.activities ?? [];
  for (const a of acts) assertImagesInside(a.evidenceImages, root);
}

// ---- Tasks: cada vista previa en su archivo y cada permiso con la suya. Así un permiso pendiente sigue sirviendo aunque
// después (o en otro chat) se prepare otra Task; solo lo deja sin efecto otra vista previa de la misma Task.
const MAX_TASK_CARDS = 30;
const taskKey = (input: Record<string, unknown>) => (input.id != null ? `id:${Number(input.id)}` : `nueva:${Number(input.parent)}:${String(input.title ?? "").trim().toLowerCase()}`);

async function dropTaskCards(history: StoredHistory, gone: (c: TaskCard) => boolean) {
  for (const [hash, c] of Object.entries(history.taskCards ?? {})) {
    if (!gone(c)) continue;
    delete history.taskCards![hash];
    await rm(c.file, { force: true }).catch(() => undefined);
  }
}

async function runTaskPreview(def: ToolDef, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const file = path.join(ctx.ws.scratchDir, `task-preview-${randomUUID()}.json`);
  const out = await runDef(def, input, ctx, ["--out", file]);
  const key = taskKey(input);
  await dropTaskCards(ctx.history, (c) => c.key === key);
  const hash = out.ok ? snapshotOf(out.text) : null;
  if (!hash) {
    await rm(file, { force: true }).catch(() => undefined);
    return out;
  }
  const cards = (ctx.history.taskCards ??= {});
  const oldest = Object.values(cards)[0];
  if (oldest && Object.keys(cards).length >= MAX_TASK_CARDS) await dropTaskCards(ctx.history, (c) => c === oldest);
  cards[hash] = { text: out.text, file, key, assigned: typeof input.assigned_to === "string" && Boolean(input.assigned_to.trim()) };
  return out;
}

const evidenceRoot = (ctx: ToolContext) => path.join(ctx.ws.scratchDir, "evidence");

/** Ejecuta cualquier herramienta de lectura o preview (también la usa el modo sin IA). */
export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  let out: ToolOutcome;
  const role = ctx.areaRole ?? null;
  if (!toolAllowed(name, role)) return { ok: false, text: "Esta herramienta no está disponible con tu rol de área." };
  if (name === "azure_day_preview") {
    // Misma regla y mismo JSON de error que el CLI (con el comando que sigue), sin lanzar el proceso.
    try {
      rejectCloseIntents(input.intents, role ? areaCan(role).close : false);
    } catch (e) {
      return { ok: false, text: JSON.stringify(errorOutput(e)) };
    }
    assertEvidenceInside(input.day, evidenceRoot(ctx));
    const outFile = path.join(ctx.ws.scratchDir, `preview-${randomUUID()}.json`);
    out = await withTempJson(ctx.ws, input.day, async (dayFile) => {
      const args = ["preview", "--day", dayFile, "--out", outFile];
      if (input.intents && typeof input.intents === "object") args.push("--intents", JSON.stringify(input.intents));
      // Con rol de área, crear HU lo decide el rol (scrum y líder), no el modelo; sin rol, lo pide el modelo y decide el perfil.
      if (role ? areaCan(role).createHu : input.allow_hu_create === true) args.push("--allow-hu-create");
      const r = await cli(ctx.ws, args, { timeoutMs: 300_000, signal: ctx.signal });
      return { ok: r.ok, text: r.text };
    });
    if (out.ok) ctx.history.dayPreviewFile = outFile;
  } else if (name === "memoria_guardar") {
    const r = await ctx.memory.remember(ctx.user.id, String(input.texto ?? ""));
    out = r.ok
      ? { ok: true, text: r.duplicate ? "Ya lo tenía guardado." : "Guardado en la memoria de la persona." }
      : { ok: false, text: r.reason === "secreto" ? "No se guardó: parece un secreto (token, clave)." : "No se guardó: texto vacío." };
  } else if (name === "memoria_buscar") {
    const hits = await ctx.memory.search(ctx.user.id, String(input.consulta ?? ""), { k: 8, excludeConversation: ctx.conversationId });
    out = {
      ok: true,
      text: hits.length
        ? hits.map((h) => `- [${h.kind === "fact" ? "recuerdo" : "conversación anterior"} · ${new Date(h.createdAt).toISOString().slice(0, 10)}] ${h.text}`).join("\n")
        : "Sin resultados en la memoria.",
    };
  } else if (name === "permiso_retirar") {
    const done = await ctx.withdraw?.(String(input.id ?? ""));
    out = done ? { ok: true, text: "Permiso retirado: esa escritura ya no se puede aplicar." } : { ok: false, text: "Ese permiso no existe en esta conversación o ya se resolvió." };
  } else if (name === "equipo_horas") {
    if (!ctx.teamHours) return { ok: false, text: "Solo scrum y líder consultan las horas de su equipo." };
    out = { ok: true, text: JSON.stringify(await ctx.teamHours(typeof input.sprint === "string" && input.sprint.trim() ? input.sprint.trim().slice(0, 120) : undefined)) };
  } else if (name === "attachment_path") {
    const f = await ctx.files.read(ctx.user.id, String(input.id ?? ""));
    if (!f) return { ok: false, text: "Adjunto no encontrado." };
    const dir = path.join(evidenceRoot(ctx), f.row.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, f.row.name);
    await writeFile(file, f.bytes, { mode: 0o600 });
    out = { ok: true, text: JSON.stringify({ path: file, name: f.row.name, mediaType: f.row.mediaType }) };
  } else {
    const def = BY_NAME.get(name);
    if (!def) return { ok: false, text: `Herramienta desconocida: ${name}` };
    if (APPROVALS[name]) return { ok: false, text: "Esta escritura requiere la aprobación de la persona." };
    if (name === "azure_task_preview") assertImagesInside(input.images, evidenceRoot(ctx));
    // Ripor: archivo de preview propio de la conversación (ver ripor.ts).
    if ((RIPOR_PREVIEWS as readonly string[]).includes(name)) return runRiporPreview(name as RiporPreviewTool, def.toArgs(input), ctx.ws, ctx.history, ctx.signal);
    if (name === "azure_task_preview") out = await runTaskPreview(def, input, ctx);
    else if (name === "azure_task_reconcile" && ctx.history.taskUncertain) out = await runDef(def, input, ctx, ["--preview", ctx.history.taskUncertain]);
    else out = await runDef(def, input, ctx);
  }
  if (PREVIEW_TOOLS.has(name)) {
    // Lo último que la persona vio manda: un preview nuevo deja sin efecto a los otros de la misma escritura, y uno
    // que falla deja sin efecto también el anterior del mismo tipo.
    for (const sibling of siblingsOf(name)) delete ctx.history.previews[sibling];
    if (out.ok) ctx.history.previews[name] = out.text;
  }
  return out;
}

/** Previews que respaldan la misma escritura que `name` (él incluido). */
function siblingsOf(name: string): string[] {
  return Object.values(APPROVALS)
    .filter((a) => a.previews.includes(name))
    .flatMap((a) => a.previews);
}

/** Líneas del preview para la tarjeta de aprobación. */
export function summaryLines(text?: string): string[] {
  if (!text) return ["No hay preview para mostrar."];
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const pick = j.mostrarAlUsuario ?? j.humanSummary ?? j.resumen ?? j.texto ?? j.text;
    if (Array.isArray(pick)) return pick.map(String);
    if (typeof pick === "string") return pick.split("\n");
    return JSON.stringify(j, null, 2).split("\n").slice(0, 60);
  } catch {
    return text.split("\n").slice(0, 60);
  }
}

function snapshotOf(previewText: string | undefined): string | null {
  if (!previewText) return null;
  try {
    const j = JSON.parse(previewText) as Record<string, unknown>;
    const s = j.snapshotHash ?? j.snapshot ?? (j.preview as Record<string, unknown> | undefined)?.snapshotHash;
    return typeof s === "string" ? s : null;
  } catch {
    return /"snapshotHash"\s*:\s*"([^"]+)"/.exec(previewText)?.[1] ?? null;
  }
}

/** Preview que respalda una aprobación (lo último que la persona vio de ese tipo). */
export function approvalPreview(name: string, history: StoredHistory): string | undefined {
  for (const p of APPROVALS[name]?.previews ?? []) if (history.previews[p]) return history.previews[p];
  return undefined;
}

/** `key`: qué se escribe; otro permiso con la misma llave reemplaza al pendiente. `backing`: con qué se decide si se pregunta. */
export type ApprovalRequest = ApprovalCard & { shown?: string; key: string; backing: Backing };

/**
 * Lo que muestra la tarjeta de permiso y la huella del preview que respalda (`shown`): al permitir, si el preview
 * vigente ya no es ese, no se escribe nada.
 */
export function approvalCard(name: string, history: StoredHistory, input: Record<string, unknown> = {}): ApprovalRequest {
  const base = { key: name, backing: {} };
  if (name === "ripor_apply") return { ...riporApprovalCard(history), ...base };
  const title = APPROVALS[name]?.title ?? name;
  if (name === "azure_task_apply" && history.taskCards) {
    const hash = typeof input.snapshot === "string" && input.snapshot ? input.snapshot : snapshotOf(history.previews.azure_task_preview);
    const card = hash ? history.taskCards[hash] : undefined;
    if (hash && card) return { title, summary: summaryLines(card.text), shown: hash, key: card.key, backing: { file: card.file, assigned: card.assigned } };
  }
  const preview = approvalPreview(name, history);
  if (!preview) return { title, summary: [], blocked: "No hay una vista previa vigente de esta escritura. Pide una nueva antes de permitirla.", ...base };
  return { title, summary: summaryLines(preview), shown: snapshotOf(preview) ?? undefined, ...base };
}

/**
 * Ejecuta una escritura YA permitida por la persona (clic en Permitir, o su modo de permiso). Corre hasta el final aunque se cierre la
 * pestaña: cortarla a mitad dejaría la escritura incierta (hecha en Azure o Ripor pero sin confirmar en Linky).
 */
export async function runApproved(name: string, approval: Record<string, unknown>, turnCtx: ToolContext): Promise<ToolOutcome> {
  const ctx: ToolContext = { ...turnCtx, signal: undefined };
  // El rol se revisa otra vez antes de escribir (además, el CLI lo exige con LINKY_ACCESS).
  const denied = await roleDenies(name, ctx, approval);
  if (denied) return { ok: false, text: `No se escribió nada: ${denied}` };
  if (name === "ripor_apply") return applyRipor(approval, ctx.ws, ctx.history, ctx.user.name);
  const { shownPreview, ...input } = approval;
  if (name === "azure_task_apply" && typeof shownPreview === "string" && ctx.history.taskCards) return applyTask(shownPreview, input, ctx);
  const preview = approvalPreview(name, ctx.history);
  if (!preview) return { ok: false, text: "No hay un preview previo de esta escritura; primero hay que mostrarlo." };
  const expected = snapshotOf(preview);
  if (expected && typeof shownPreview === "string" && shownPreview !== expected) {
    return { ok: false, text: "La vista previa cambió desde que se mostró esta tarjeta; se canceló por seguridad. Pide una nueva vista previa." };
  }
  if (expected && input.snapshot !== undefined && input.snapshot !== expected) {
    return { ok: false, text: "El snapshot no coincide con el preview mostrado; se canceló por seguridad." };
  }
  const snapshot = String(input.snapshot ?? expected ?? "");
  const by = ctx.user.name;
  if (name === "azure_day_apply") {
    if (!ctx.history.dayPreviewFile) return { ok: false, text: "Falta el preview de Azure." };
    const r = await cli(ctx.ws, ["apply", "--preview", ctx.history.dayPreviewFile, "--approve", "--by", by, "--snapshot", snapshot], { timeoutMs: 300_000 });
    return { ok: r.ok, text: r.text };
  }
  if (name === "azure_delete_confirm") {
    // Solo el work item del preview que la persona vio, con su huella; el CLI la vuelve a comparar con Azure.
    const shownId = (() => {
      try {
        return (JSON.parse(preview) as { preview?: { id?: unknown } }).preview?.id;
      } catch {
        return undefined;
      }
    })();
    if (!expected || input.snapshot !== expected) return { ok: false, text: "El snapshot no coincide con el preview mostrado; se canceló por seguridad." };
    if (shownId === undefined || String(input.id) !== String(shownId)) return { ok: false, text: "El work item no es el del preview mostrado; se canceló por seguridad." };
    return runDef(BY_NAME.get("azure_delete")!, { id: shownId, snapshot: expected, approved: true }, ctx);
  }
  const def = BY_NAME.get(name);
  if (!def) return { ok: false, text: `Herramienta desconocida: ${name}` };
  return runDef(def, { ...input, snapshot, approved: true, approved_by: by }, ctx);
}

/** Aplica la Task de la tarjeta, con su propio archivo de preview: el núcleo compara su huella y la revisión en Azure. */
async function applyTask(shown: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome> {
  const card = ctx.history.taskCards?.[shown];
  if (!card || (input.snapshot !== undefined && input.snapshot !== shown)) {
    return { ok: false, text: "La vista previa cambió desde que se mostró esta tarjeta; se canceló por seguridad. Pide una nueva vista previa." };
  }
  const r = await runDef(BY_NAME.get("azure_task_apply")!, { snapshot: shown, approved: true }, ctx, ["--preview", card.file]);
  if (r.ok) await dropTaskCards(ctx.history, (c) => c === card);
  else {
    // Puede haber quedado a medias: se conserva para conciliarla (azure_task_reconcile), sin poder aplicarla otra vez.
    ctx.history.taskUncertain = card.file;
    delete ctx.history.taskCards![shown];
  }
  return r;
}

/** Herramientas que no tiene un rol de área (las de equipo, solo scrum y líder). Sin rol de área: todas menos las de equipo. */
export function toolAllowed(name: string, role: AreaRole | null): boolean {
  if ((TEAM_TOOLS as readonly string[]).includes(name)) return Boolean(role && areaCan(role).teamView);
  return true;
}

const HU_TYPE = /user story|historia|product backlog item|requirement|requerimiento/i;
const CLOSE_STATE = /^(?:\S{1,2}\s*[.)-]\s+)?(closed|done|completed|complete|cerrad[oa]|finalizad[oa])$/i;

/** Por qué el rol de área no permite esta escritura ya aprobada (null: la permite). */
async function roleDenies(name: string, ctx: ToolContext, approval: Record<string, unknown>): Promise<string | null> {
  const role = ctx.areaRole ?? null;
  if (!role) return null;
  if (!toolAllowed(name, role)) return "esta herramienta no está disponible con tu rol de área.";
  const can = areaCan(role);
  if (name === "azure_day_apply" && ctx.history.dayPreviewFile) {
    let changes: Array<{ op?: string; workItemType?: string; toState?: string; intent?: string }> = [];
    try {
      changes = (JSON.parse(await readFile(ctx.history.dayPreviewFile, "utf8")) as { changes?: typeof changes }).changes ?? [];
    } catch {
      return null; // sin archivo legible, el CLI rechaza el apply por su cuenta
    }
    if (!can.createHu && changes.some((c) => c.op === "create" && HU_TYPE.test(String(c.workItemType ?? "")))) return "las HU las crea el scrum o el líder del equipo.";
    if (!can.close && changes.some((c) => c.op === "transition" && (c.intent === "cerrado" || CLOSE_STATE.test(String(c.toState ?? ""))))) return "cerrar lo hace el scrum o el líder del equipo.";
  }
  if (name === "azure_task_apply" && !can.close) {
    const preview = ctx.history.taskCards?.[String(approval.shownPreview ?? "")]?.text ?? approvalPreview(name, ctx.history);
    try {
      const campos = (JSON.parse(preview ?? "{}") as { campos?: Array<{ referencia?: string; valor?: string }> }).campos ?? [];
      if (campos.some((c) => c.referencia === "System.State" && CLOSE_STATE.test(String(c.valor ?? "").split("→").pop()!.trim()))) return "cerrar lo hace el scrum o el líder del equipo.";
    } catch {
      /* preview ilegible: el CLI lo revisa al aplicar */
    }
  }
  return null;
}

function modelSchema(def: Pick<ToolDef, "properties" | "required">) {
  const base = linkySchema(def as ToolDef);
  const properties = Object.fromEntries(Object.entries(base.properties).filter(([k]) => !HIDDEN_PROPS.has(k)));
  return { ...base, properties, required: (base.required ?? []).filter((k) => !HIDDEN_PROPS.has(k)) };
}

/**
 * Preview del día según el rol de área: usuario no crea HU ni cierra; scrum y líder crean HU (el servidor lo decide, el
 * modelo no) y cierran. Sin rol de área, el modelo pide crear HU y decide el perfil, como en el CLI.
 */
function dayPreviewTool(role: AreaRole | null) {
  const can = role ? areaCan(role) : null;
  const intents = can?.close ? [...DEFAULT_SAFE_INTENTS, "cerrado"] : [...DEFAULT_SAFE_INTENTS];
  const properties: Record<string, unknown> = {
    day: { type: "object", description: "Plan del día: {date, partialDay?, activities[]}.", additionalProperties: true },
    intents: {
      type: "object",
      description: can?.close
        ? "Estado por id de actividad: planeado | en_curso | entregado | cerrado. Cerrar solo lo tuyo o lo de tu equipo."
        : "Estado por id de actividad: planeado | en_curso | entregado. Linky no cierra work items: el cierre lo hace el scrum o el líder del equipo.",
      additionalProperties: { type: "string", enum: intents },
    },
  };
  if (!role) properties.allow_hu_create = { type: "boolean", description: "Permitir crear HU (solo si su política lo permite)." };
  const hu = !role ? "" : can?.createHu ? " Puedes proponer HU nuevas de tu equipo." : " No crees HU: elige una HU existente (azure_hus); si falta, pídesela al scrum o al líder.";
  return {
    name: "azure_day_preview",
    description:
      "Preview de crear/actualizar HU y Tasks del día en Azure (mismo JSON de día que `linky preview --day`: {date, partialDay?, activities:[...]}). " +
      "Las fotos de evidencia (evidenceImages) deben ser rutas devueltas por attachment_path. Muestra humanSummary a la persona." +
      hu,
    schema: { type: "object", properties, required: ["day"], additionalProperties: false },
  };
}

const WEB_TOOLS: Array<{ name: string; description: string; schema: Record<string, unknown> }> = [
  {
    name: "equipo_horas",
    description:
      "Solo scrum y líder: horas del sprint por día de cada persona de su equipo (Azure contra Ripor y la jornada). " +
      "Solo su equipo; sin conversaciones ni credenciales de nadie.",
    schema: { type: "object", properties: { sprint: { type: "string", description: "Sprint por nombre o ruta (vacío = el actual)." } }, additionalProperties: false },
  },
  {
    name: "azure_day_apply",
    description: "Aplica el último preview de azure_day_preview. La interfaz le pide la aprobación a la persona; tú solo lo solicitas.",
    schema: { type: "object", properties: { snapshot: { type: "string", description: "snapshotHash del preview." } }, required: ["snapshot"], additionalProperties: false },
  },
  {
    name: "azure_delete_confirm",
    description:
      "Envía a la papelera el work item mostrado con azure_delete (mismo id y su snapshotHash). La interfaz pide la aprobación a la persona; si el id o el snapshot no son los del preview, se cancela.",
    schema: {
      type: "object",
      properties: { id: { type: "string", description: "ID del work item del preview." }, snapshot: { type: "string", description: "snapshotHash del preview de azure_delete." } },
      required: ["id", "snapshot"],
      additionalProperties: false,
    },
  },
  {
    name: "memoria_guardar",
    description:
      "Guarda algo estable sobre cómo trabajar para esta persona (preferencia, etiqueta, a quién mencionar, corrección que te hizo). " +
      "Una frase clara. Nunca secretos ni datos que ya viven en Azure o Ripor.",
    schema: { type: "object", properties: { texto: { type: "string", description: "Lo que hay que recordar (máx. 1000 caracteres)." } }, required: ["texto"], additionalProperties: false },
  },
  {
    name: "memoria_buscar",
    description: "Busca en los recuerdos de la persona y en sus conversaciones anteriores (p. ej. 'lo que hicimos con PQRD', 'qué etiqueta uso').",
    schema: { type: "object", properties: { consulta: { type: "string", description: "Qué buscar." } }, required: ["consulta"], additionalProperties: false },
  },
  {
    name: "permiso_retirar",
    description:
      "Retira un permiso pendiente de esta conversación que ya no aplica (la persona pidió un cambio o dijo que no). No escribe nada. " +
      "Los ids están en «Permisos pendientes».",
    schema: { type: "object", properties: { id: { type: "string", description: "ID del permiso pendiente." } }, required: ["id"], additionalProperties: false },
  },
  {
    name: "attachment_path",
    description: "Ruta local de un adjunto de la conversación (por id) para usarlo como evidencia (p. ej. evidenceImages de una Task).",
    schema: { type: "object", properties: { id: { type: "string", description: "ID del adjunto." } }, required: ["id"], additionalProperties: false },
  },
];

/** Set de herramientas para el modelo. Las de aprobación no tienen execute: cortan el turno y esperan a la persona. */
export function buildToolSet(ctx: ToolContext): ToolSet {
  const set: ToolSet = {};
  const add = (name: string, description: string, schema: Record<string, unknown>) => {
    const needsApproval = Boolean(APPROVALS[name]);
    set[name] = needsApproval
      ? tool({ description, inputSchema: jsonSchema(schema as never) })
      : tool({
          description,
          inputSchema: jsonSchema(schema as never),
          execute: async (input) => {
            try {
              const r = await runTool(name, (input ?? {}) as Record<string, unknown>, ctx);
              return r.ok ? clip(r.text) : `ERROR: ${clip(r.text, 8000)}`;
            } catch (e) {
              // Una regla de la web (p. ej. evidencias solo de adjuntos): el modelo la lee y corrige. Lo demás sigue
              // como error de la herramienta (la interfaz no lo muestra, ver chat/engine.ts).
              if (isExpected(e)) return `ERROR: ${e.message}`;
              throw e;
            }
          },
        });
  };
  // Cada rol recibe solo sus herramientas (y runTool y runApproved lo revisan otra vez).
  const role = ctx.areaRole ?? null;
  for (const def of TOOLS) if (toolAllowed(def.name, role)) add(def.name, def.description, modelSchema(def));
  for (const w of [dayPreviewTool(role), ...WEB_TOOLS]) if (toolAllowed(w.name, role)) add(w.name, w.description, w.schema);
  return set;
}
