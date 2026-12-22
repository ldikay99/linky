/**
 * Registro del día en Ripor desde el chat, con las mismas reglas del CLI y el MCP (el núcleo las aplica: sin fechas en
 * la descripción, la jornada como máximo, festivos y fines de semana). Lo que falte para la jornada va como aviso. Un
 * día de varios proyectos son varios reportes en una sola tarjeta.
 *
 * - La vista previa se guarda en un archivo propio de la conversación: lo que se aplica es exactamente lo que la
 *   tarjeta mostró, aunque otra conversación o el CLI hagan su propio preview.
 * - Una vista previa con bloqueos, o que falla, deja sin efecto la anterior: no queda nada viejo por aprobar.
 * - Al aprobar se aplica con el hash de esa vista previa; el núcleo la recalcula contra Ripor y, si algo cambió, no
 *   escribe. Aplicada (o incierta), se consume: otra aprobación de la misma vista previa no escribe dos veces.
 * - Incertidumbre = parar: si no se sabe si Ripor guardó, no se repite; se concilia (ripor_reconcile).
 */
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ApprovalCard } from "../../shared/protocol.js";
import type { StoredHistory } from "../store/db.js";
import { uncertainWrites } from "./uncertain.js";
import { cli, serializedFor, type Workspace } from "./workspace.js";

export const RIPOR_PREVIEWS = ["ripor_preview", "ripor_delete_preview"] as const;
export type RiporPreviewTool = (typeof RIPOR_PREVIEWS)[number];

/**
 * Vista previa vigente de Ripor en la conversación. `id` la distingue de otra con el mismo contenido (mismo hash): la
 * tarjeta se ata a ese id y, aplicada, no se vuelve a aplicar.
 */
export type RiporShown = { id: string; tool: RiporPreviewTool; file: string; snapshot: string; op: "create" | "update" | "delete"; dateYmd: string; card: ApprovalCard };

export type RiporOutcome = { ok: boolean; text: string; outcome: string[]; uncertain: boolean };

/** Lo que el núcleo guarda en el archivo del preview (agent/lib/ripor/types.ts, RiporPreview; con `parts`, day.ts). */
type PreviewFile = {
  parts?: Array<{ fields: { hours: number; description: string; evidenceUrls: string[]; transportLabel: string }; areaProject: { label: string } }>;
  op: "create" | "update" | "delete";
  dateYmd: string;
  reportId?: string;
  fields?: {
    hours: number;
    description: string;
    evidenceUrls: string[];
    areaProjectLabel: string;
    taskLabel: string;
    transportLabel: string;
    explicitUnderHoursRequest?: { hours: number; reason?: string };
    nonWorkdayConfirmed?: boolean;
  };
  before?: { id: string; hours: number; description?: string };
  existingHoursSameDay: number;
  proposedTotalHours: number;
  expectedHoursForDay: number;
  snapshotHash: string;
  blockers: string[];
};

const MAX_APPLIED = 50;

export const hoursText = (h: number) => `${String(Math.round(h * 100) / 100).replace(".", ",")} h`;

/** "martes, 24 de noviembre de 2026": la fecha va aparte, nunca en la descripción. */
export function dayText(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Tarjeta de aprobación a partir del preview del núcleo: fecha, horas, notas y evidencias, sin JSON crudo. */
export function riporCard(p: PreviewFile, avisos: string[] = []): ApprovalCard {
  const fecha = { label: "Fecha", value: dayText(p.dateYmd) };
  if (p.op === "delete") {
    return {
      title: "Borrar en Ripor",
      summary: [p.reportId ? `Se borrará el reporte ${p.reportId} de este día.` : "Se borrará el reporte de este día."],
      fields: [fecha, { label: "Horas que se quitan", value: hoursText(p.before?.hours ?? 0) }, ...(p.before?.description ? [{ label: "Notas", value: p.before.description }] : [])],
      warnings: avisos,
    };
  }
  if (p.parts) {
    const already = p.existingHoursSameDay > 0 ? ` (ya hay ${hoursText(p.existingHoursSameDay)} ese día)` : "";
    return {
      title: "Registrar en Ripor",
      summary: [p.parts.length === 1 ? "Se creará este reporte del día." : `Se crearán ${p.parts.length} reportes ese día, uno por proyecto.`],
      fields: [
        fecha,
        { label: "Total del día", value: `${hoursText(p.proposedTotalHours)} de una jornada de ${hoursText(p.expectedHoursForDay)}${already}` },
        ...p.parts.map((x, i) => ({ label: `Reporte ${i + 1}`, value: [`${x.areaProject.label} · ${hoursText(x.fields.hours)}`, x.fields.description, ...x.fields.evidenceUrls].join("\n") })),
        { label: "Transporte", value: [...new Set(p.parts.map((x) => x.fields.transportLabel))].join(", ") },
      ].filter((x) => x.value),
      warnings: avisos,
    };
  }
  const f = p.fields;
  const others = p.existingHoursSameDay > 0 && p.op === "create" ? ` (ya hay ${hoursText(p.existingHoursSameDay)} ese día; total ${hoursText(p.proposedTotalHours)})` : "";
  const under = f?.explicitUnderHoursRequest;
  const hours = f?.nonWorkdayConfirmed
    ? p.expectedHoursForDay > 0 && [0, 6].every((d) => new Date(`${p.dateYmd}T12:00:00Z`).getUTCDay() !== d)
      ? `${hoursText(f.hours)} de más, como pediste${others}`
      : `${hoursText(f.hours)} en un día no laborable que pediste reportar`
    : `${hoursText(f?.hours ?? 0)} de una jornada de ${hoursText(p.expectedHoursForDay)}${under ? ` (menos horas, como pediste${under.reason ? `: ${under.reason}` : ""})` : ""}${others}`;
  const fields = [
    fecha,
    { label: "Horas", value: hours },
    { label: "Notas", value: f?.description ?? "" },
    { label: "Evidencias", value: (f?.evidenceUrls ?? []).join("\n") || "Sin evidencia" },
    { label: "Proyecto", value: f?.areaProjectLabel ?? "" },
    { label: "Tarea", value: f?.taskLabel ?? "" },
    { label: "Transporte", value: f?.transportLabel ?? "" },
  ];
  if (p.op === "update" && p.before) fields.push({ label: "Antes", value: `${hoursText(p.before.hours)}${p.before.description ? ` · ${p.before.description}` : ""}` });
  return {
    title: p.op === "update" ? "Editar en Ripor" : "Registrar en Ripor",
    summary: [p.op === "update" ? `Se editará el reporte${p.reportId ? ` ${p.reportId}` : ""} con estos datos.` : "Se creará este reporte del día."],
    fields: fields.filter((x) => x.value),
    warnings: avisos,
  };
}

/** Deja sin efecto la vista previa vigente (y su archivo). */
export async function dropRiporPreview(history: StoredHistory): Promise<void> {
  for (const t of RIPOR_PREVIEWS) delete history.previews[t];
  const file = history.ripor?.file;
  delete history.ripor;
  if (file) await rm(file, { force: true }).catch(() => undefined);
}

/**
 * Corre ripor preview / delete-preview con un archivo propio de esta conversación. Solo un preview sin bloqueos queda
 * vigente; si falla, el anterior deja de serlo.
 */
export async function runRiporPreview(tool: RiporPreviewTool, args: string[], ws: Workspace, history: StoredHistory, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
  const id = randomUUID();
  const file = path.join(ws.scratchDir, `ripor-preview-${id}.json`);
  const r = await cli(ws, [...args, `--out=${file}`], { timeoutMs: 180_000, signal });
  await dropRiporPreview(history);
  let p: PreviewFile | null = null;
  if (r.ok) p = await readFile(file, "utf8").then((t) => JSON.parse(t) as PreviewFile).catch(() => null);
  if (!r.ok || !p || p.blockers.length) {
    await rm(file, { force: true }).catch(() => undefined);
    return { ok: false, text: r.text };
  }
  const avisos = ((r.json as { avisos?: unknown } | null)?.avisos ?? []) as unknown[];
  history.previews[tool] = r.text;
  history.ripor = { id, tool, file, snapshot: p.snapshotHash, op: p.op, dateYmd: p.dateYmd, card: riporCard(p, avisos.map(String)) };
  // La tarjeta es la pregunta: contar la vista previa y esperar un «sí» escrito obliga a la persona a pedirlo dos veces.
  return { ok: true, text: `${r.text}\n${tool === "ripor_preview" ? "Lista. Solicita ya ripor_apply con este snapshotHash: la persona ve esta vista previa en la tarjeta y ahí la permite, la rechaza o pide otra cosa. No le pidas confirmarla por escrito." : ""}`.trimEnd() };
}

/** Tarjeta para ripor_apply: la vista previa vigente o, si no hay, el motivo por el que no se puede aprobar. */
export function riporApprovalCard(history: StoredHistory): ApprovalCard & { shown?: string } {
  const shown = history.ripor;
  if (!shown) {
    return { title: "Registrar en Ripor", summary: [], blocked: "No hay una vista previa vigente de Ripor. Pide una nueva antes de permitirla." };
  }
  return { ...shown.card, shown: shown.id };
}

const UNCERTAIN = /incierta|unknown|pending|reconciliar|FAIL_CLOSED/i;

type ApplyJson = { result?: { ok?: boolean; message?: string; errors?: string[]; journalId?: string; reportId?: string; reportIds?: string[] } };

/** Aplica la vista previa vigente, YA aprobada por la persona en la tarjeta. */
export async function applyRipor(input: Record<string, unknown>, ws: Workspace, history: StoredHistory, by: string): Promise<RiporOutcome> {
  const fail = (outcome: string, text = outcome): RiporOutcome => ({ ok: false, text, outcome: [outcome], uncertain: false });
  const card = typeof input.shownPreview === "string" ? input.shownPreview : undefined;
  const asked = typeof input.snapshot === "string" && input.snapshot ? input.snapshot : undefined;
  if (card && history.riporApplied?.includes(card)) {
    return fail("Esta vista previa de Ripor ya se aplicó; no se repite. Si falta algo, pide una nueva vista previa.");
  }
  const shown = history.ripor;
  if (!shown) return fail("No hay una vista previa vigente de Ripor; no se aplicó nada. Pide una nueva vista previa.");
  if (!card || card !== shown.id || (asked && asked !== shown.snapshot)) {
    return fail("La vista previa de Ripor cambió desde que se mostró esta tarjeta; no se aplicó nada. Pide una nueva vista previa y apruébala.");
  }
  const args = ["ripor", "apply", "--approve", `--by=${by}`, `--preview=${shown.file}`, `--snapshot=${shown.snapshot}`];
  if (shown.op === "delete") args.push("--delete-confirmed");
  // Una escritura de Ripor a la vez por persona (dos conversaciones no guardan el mismo día en paralelo).
  const r = await serializedFor(ws.userId, () => cli(ws, args, { timeoutMs: 180_000 }));
  const res = (r.json as ApplyJson | null)?.result;
  const consume = async () => {
    history.riporApplied = [...(history.riporApplied ?? []), shown.id].slice(-MAX_APPLIED);
    await dropRiporPreview(history);
  };

  if (r.ok && res?.ok) {
    await consume();
    const what = shown.op === "delete" ? "Se borró el reporte de Ripor" : shown.op === "update" ? "Se editó el reporte en Ripor" : "Quedó registrado en Ripor";
    const ids = res.reportIds ?? (res.reportId ? [res.reportId] : []);
    const id = ids.length ? ` (${ids.length > 1 ? "reportes" : "reporte"} ${ids.join(", ")})` : "";
    return { ok: true, text: r.text, outcome: [`${what}${id}: ${dayText(shown.dateYmd)}.`], uncertain: false };
  }

  const message = [res?.message, ...(res?.errors ?? [])].filter(Boolean).join(" ");
  // Incierto: el núcleo dejó el journal abierto, el proceso no terminó o el journal ya estaba abierto.
  const open = (await uncertainWrites(ws.linkyDir).catch(() => ({ ripor: 1 }))).ripor;
  if (r.timedOut || (res?.journalId && UNCERTAIN.test(message))) {
    await consume();
    const outcome = [
      "No se sabe si Ripor guardó el reporte. No se repite para no duplicarlo.",
      "Revisa el día en Ripor y concilia (ripor_reconcile) antes de volver a intentarlo.",
    ];
    return { ok: false, uncertain: true, outcome, text: `INCIERTO: ${outcome.join(" ")}\n${r.text}` };
  }
  if (open > 0 || /Journal Ripor tiene/i.test(message)) {
    const outcome = ["Hay un registro de Ripor anterior sin conciliar, así que no se escribió nada.", "Concílialo primero (ripor_reconcile) y luego pide una nueva vista previa."];
    return { ok: false, uncertain: true, outcome, text: `INCIERTO: ${outcome.join(" ")}\n${r.text}` };
  }
  if (/snapshotHash mismatch|Política falló/i.test(message)) {
    await consume();
    return fail("Ripor cambió desde la vista previa (por ejemplo, ya hay otro reporte ese día); no se aplicó nada. Pide una nueva vista previa.", r.text);
  }
  // Quedaron unos sí y otros no: lo que falta necesita otra vista previa.
  if (res?.reportIds?.length) {
    await consume();
    return fail(res.message ?? "No quedaron todos los reportes.", r.text);
  }
  return fail(`No se pudo registrar en Ripor: ${res?.message ?? "revisa la conexión en Conectores"}.`, r.text);
}
