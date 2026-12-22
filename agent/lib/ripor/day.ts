/**
 * El día repartido en varios reportes de Ripor (uno por proyecto) con una sola aprobación: la huella cubre todos. Al
 * aplicar van uno por uno; si uno no queda, se para y se dice cuáles sí quedaron.
 */
import type { RiporUiAdapter } from "../browser/adapter.js";
import { applyRiporMutation, previewRiporMutation } from "./apply.js";
import { riporSnapshotHash } from "./hash.js";
import { buildRiporPreview } from "./preview.js";
import type { RiporAreaProject, RiporDraftFields, RiporExistingReport, RiporProfile } from "./types.js";

export type RiporDayPart = { fields: RiporDraftFields; areaProject: RiporAreaProject };
export type RiporDayPreview = {
  op: "create";
  dateYmd: string;
  parts: RiporDayPart[];
  existingHoursSameDay: number;
  proposedTotalHours: number;
  expectedHoursForDay: number;
  snapshotHash: string;
  blockers: string[];
  avisos: string[];
};
export type RiporDayResult = { ok: boolean; message: string; errors: string[]; reportIds: string[]; journalId?: string };

const forPart = (profile: RiporProfile, p: RiporDayPart): RiporProfile => ({ ...profile, areaProject: p.areaProject });
const hoursText = (h: number) => `${String(Math.round(h * 100) / 100).replace(".", ",")} h`;
const nameOf = (p: RiporDayPart) => `${p.areaProject.label} (${hoursText(p.fields.hours)})`;

export async function previewRiporDay(input: { adapter: RiporUiAdapter; profile: RiporProfile; dateYmd: string; parts: RiporDayPart[] }): Promise<RiporDayPreview> {
  const { adapter, profile, dateYmd, parts } = input;
  const blockers: string[] = [];
  const existing: RiporExistingReport[] = await adapter.listReportsForDate(dateYmd).then(
    (l) => l.map((r) => ({ id: r.id, dateYmd: r.dateYmd, hours: r.hours, description: r.summary })),
    () => {
      blockers.push("No se pudo leer el día en Ripor: no se sabe qué hay reportado.");
      return [];
    },
  );
  // Cada reporte cuenta con los anteriores, como quedarán.
  const previews = parts.map((p, i) =>
    buildRiporPreview({
      op: "create",
      dateYmd,
      draft: p.fields,
      existingSameDay: [...existing, ...parts.slice(0, i).map((x, k) => ({ id: `parte-${k + 1}`, dateYmd, hours: x.fields.hours }))],
      profile: forPart(profile, p),
    }),
  );
  previews.forEach((v, i) => blockers.push(...v.blockers.map((b) => `${parts[i].areaProject.label}: ${b}`)));
  const last = previews.at(-1);
  return {
    op: "create",
    dateYmd,
    parts: parts.map((p, i) => ({ ...p, fields: previews[i].fields ?? p.fields })),
    existingHoursSameDay: previews[0]?.existingHoursSameDay ?? 0,
    proposedTotalHours: last?.proposedTotalHours ?? 0,
    expectedHoursForDay: last?.expectedHoursForDay ?? 0,
    snapshotHash: riporSnapshotHash({ dateYmd, parts: previews.map((v) => v.snapshotHash) }),
    blockers: [...new Set(blockers)],
    avisos: [...new Set([...previews.flatMap((v) => v.avisos), ...(last?.faltante ? [last.faltante] : [])])],
  };
}

export async function applyRiporDay(input: { adapterFor(profile: RiporProfile): Promise<RiporUiAdapter>; profile: RiporProfile; preview: RiporDayPreview; snapshot: string; dataDir?: string; dryRun?: boolean }): Promise<RiporDayResult> {
  const { profile, preview, dataDir, dryRun } = input;
  const { dateYmd, parts } = preview;
  const stop = (message: string, errors = [message], reportIds: string[] = [], journalId?: string): RiporDayResult => ({ ok: false, message, errors, reportIds, ...(journalId ? { journalId } : {}) });
  const first = await input.adapterFor(forPart(profile, parts[0]));
  const now = await previewRiporDay({ adapter: first, profile, dateYmd, parts });
  if (now.snapshotHash !== input.snapshot) return stop("snapshotHash mismatch: re-preview required (preview caducado o alterado).");
  if (now.blockers.length) return stop("Política falló en revalidación", now.blockers);
  const before = (await first.listReportsForDate(dateYmd)).length;
  const done: string[] = [];
  const saved = (i: number) => (i ? ` Sí quedó registrado: ${parts.slice(0, i).map(nameOf).join(", ")}.` : "");
  for (const [i, p] of parts.entries()) {
    const partProfile = forPart(profile, p);
    const adapter = await input.adapterFor(partProfile);
    // Alguien más escribió ese día entre un reporte y otro: se para.
    if (!dryRun && (await adapter.listReportsForDate(dateYmd)).length !== before + i) return stop(`El día cambió en Ripor mientras se guardaba; no se siguió con ${parts.slice(i).map(nameOf).join(", ")}.${saved(i)}`, undefined, done);
    const v = await previewRiporMutation({ adapter, profile: partProfile, op: "create", dateYmd, draft: p.fields });
    const r = await applyRiporMutation({ adapter, profile: partProfile, op: "create", dateYmd, draft: p.fields, approval: { op: "create", dateYmd, snapshotHash: v.snapshotHash }, dataDir, dryRun });
    if (!r.ok) return stop(`No quedó ${nameOf(p)}: ${r.message}.${saved(i)}`, r.errors, done, r.journalId);
    if (r.reportId) done.push(r.reportId);
  }
  return { ok: true, message: dryRun ? "Dry-run OK (sin escribir)" : `Quedaron ${parts.length} reportes: ${parts.map(nameOf).join(", ")}.`, errors: [], reportIds: done };
}
