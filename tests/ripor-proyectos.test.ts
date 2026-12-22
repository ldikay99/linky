/** Varios proyectos de Ripor en un día: elegir el proyecto como lo dice la persona y repartir el día en una sola aprobación. */
import { describe, expect, it } from "vitest";
import { createMockRiporUiAdapter } from "../agent/lib/browser/adapter.js";
import { argvHelpers } from "../agent/lib/cli/args.js";
import { fillEvidence, fitToLimit, riporParts } from "../agent/lib/cli/riporHttp.js";
import { applyRiporDay, previewRiporDay, type RiporDayPart } from "../agent/lib/ripor/day.js";
import { catalogFromPageData } from "../agent/lib/ripor/http/reports.js";
import { assignedOn, matchProjects, resolveProject, type RiporProjectReader } from "../agent/lib/ripor/projects.js";
import { emptyRiporProfile } from "../agent/lib/ripor/setup.js";
import type { RiporAreaProject, RiporProfile } from "../agent/lib/ripor/types.js";
import { tempDir } from "./support/tempDir.js";

const DATE = "2026-11-05";
const CORE = { label: "416 - PROYECTO DEMO CORE", projectId: 11, analyticAccountId: 21, code: "0416001" };
const SGD = { label: "005 - GESTIÓN DOCUMENTAL DEMO", projectId: 12, analyticAccountId: 22, code: "0005008" };
const OLD = { label: "201 - GESTIÓN DE PROYECTOS", projectId: 13, analyticAccountId: 23, code: "0201001" };
const verified = (p: typeof CORE): RiporAreaProject => ({ ...p, verifiedFromUi: true });

function profile(): RiporProfile {
  return { ...emptyRiporProfile(), setupComplete: true, areaProject: verified(CORE), defaultTransport: { label: "🚲 Bicicleta", verifiedFromUi: true } };
}

/** La página de Ripor: el proyecto (id propio, cuenta aparte) y la cuenta analítica suelta. */
const page = [
  null,
  {
    projects: [CORE, SGD].map((p, i) => ({ id: p.projectId, name: p.label, analytic_account_id: p.analyticAccountId, code: p.code, date_start: "2026-10-01", date_end: "2027-03-31", occupation_perc: i ? 0.4 : 0.6 })),
    requestCostCenters: [CORE, SGD, OLD].map((p) => ({ id: p.analyticAccountId, name: p.label, code: p.code })),
  },
];
const reader = (over: Partial<RiporProjectReader> = {}): RiporProjectReader => ({ catalog: async () => catalogFromPageData(page), reportsForDate: async () => [], ...over });

describe("qué proyecto de Ripor", () => {
  it("la lista de la página sale con todos los IDs y la dedicación", () => {
    const list = catalogFromPageData(page).areaProjects;
    expect(list.find((p) => p.code === SGD.code)).toMatchObject({ ...SGD, dedication: 0.4 });
    expect(assignedOn(list, DATE).map((p) => p.code)).toEqual([CORE.code, SGD.code]);
    expect(assignedOn(list, "2027-05-01")).toEqual([]);
  });

  it("calza por nombre, código, número o una parte, sin importar tildes; un número no calza a medias", () => {
    const all = [CORE, SGD, OLD];
    for (const asked of ["005", "0005008", "gestion documental", "005 - SGDEA", SGD.label.toLowerCase()]) expect(matchProjects(all, asked).map((p) => p.code), asked).toEqual([SGD.code]);
    expect(matchProjects(all, "gestión")).toHaveLength(2);
    expect(matchProjects(all, "16")).toEqual([]);
    expect(matchProjects(all, "  ")).toEqual([]);
  });

  it("entre varios que calzan manda el asignado ese día; si no existe, dice cuáles hay", async () => {
    expect(await resolveProject("gestión", profile(), reader(), DATE, [])).toEqual({ project: verified(SGD) });
    expect(await resolveProject("nómina", profile(), reader(), DATE, [DATE])).toEqual({ error: expect.stringMatching(/no le muestra a la persona un proyecto «nómina».*«416 - PROYECTO DEMO CORE».*«005 - GESTIÓN DOCUMENTAL DEMO»/) });
  });

  it("lo que la página trae sin datos se completa con un reporte anterior; sin él, lo dice", async () => {
    const report = { id: "1", dateYmd: "2026-09-29", hours: 8.5, notes: "", evidence: "", transport: "", projectName: OLD.label, projectId: OLD.projectId, analyticAccountId: OLD.analyticAccountId, code: OLD.code } as never;
    expect(await resolveProject("201", profile(), reader({ reportsForDate: async () => [report] }), DATE, [DATE])).toEqual({ project: verified(OLD) });
    expect(await resolveProject("201", profile(), reader(), DATE, [DATE])).toEqual({ error: expect.stringMatching(/sin sus datos para reportar/) });
  });
});

describe("el día repartido en varios reportes", () => {
  const part = (p: typeof CORE, hours: number, description: string): RiporDayPart => ({
    areaProject: verified(p),
    fields: { dateYmd: DATE, areaProjectLabel: p.label, taskLabel: "Tarea Personalizada", hours, description, evidenceUrls: [`https://dev.azure.com/demo/P/_workitems/edit/${p.projectId}`], transportLabel: "🚲 Bicicleta", transportIsDailyOverride: false },
  });
  const parts = () => [part(SGD, 7, "Se ajustaron los formularios de radicación y se probaron con el equipo."), part(CORE, 1.5, "Se atendió la reunión de seguimiento y se revisaron los pendientes del equipo.")];

  it("7 h en uno y 1,5 h en otro: una aprobación, dos reportes, cada uno en su proyecto", async () => {
    const adapter = createMockRiporUiAdapter();
    const preview = await previewRiporDay({ adapter, profile: profile(), dateYmd: DATE, parts: parts() });
    expect(preview).toMatchObject({ blockers: [], avisos: [], proposedTotalHours: 8.5, expectedHoursForDay: 8.5 });
    const seen: string[] = [];
    const r = await applyRiporDay({ adapterFor: async (p) => (seen.push(p.areaProject!.label), adapter), profile: profile(), preview, snapshot: preview.snapshotHash, dataDir: await tempDir("linky-ripor-") });
    expect(r, r.errors.join(";")).toMatchObject({ ok: true, errors: [] });
    expect(r.reportIds).toHaveLength(2);
    expect(new Set(seen)).toEqual(new Set([SGD.label, CORE.label]));
    expect((await adapter.listReportsForDate(DATE)).map((x) => x.hours).sort()).toEqual([1.5, 7]);
  });

  it("un solo enlace para el día sirve en todos los reportes; con dos distintos, el que falta se pide", async () => {
    const adapter = { ...createMockRiporUiAdapter(), catalog: async () => catalogFromPageData(page), reportsForDate: async () => [] } as never;
    const [a, b] = ["https://dev.azure.com/demo/P/_workitems/edit/1", "https://dev.azure.com/demo/P/_workitems/edit/2"];
    const links = async (list: Array<string | undefined>, ...flags: string[]) =>
      (await riporParts(list.map((evidencia, i) => ({ proyecto: i ? "416" : "005", horas: 2, notas: "Se revisaron los pendientes.", evidencia })), argvHelpers(["node", "linky", ...flags]), adapter, profile(), DATE)).parts.map((p) => p.fields.evidenceUrls);
    expect(await links([a, undefined])).toEqual([[a], [a]]);
    expect(await links([undefined, undefined], "--evidence", a)).toEqual([[a], [a]]);
    expect(await links([a, b])).toEqual([[a], [b]]);
    expect(await links([a, b, undefined])).toEqual([[a], [b], []]);
  });

  it("sin enlace va el de su Azure de ese día: la Task de cada proyecto o, si no, la HU; el del reporte que edita se conserva", async () => {
    const o = { a: argvHelpers([]), dateYmd: DATE };
    const url = (id: number) => `https://dev.azure.com/demo/P/_workitems/edit/${id}`;
    const task = (id: number, horas: number, etiquetasHu: string) => ({ id, titulo: `Task ${id}`, horas, etiquetas: "", hu: 1, tituloHu: "HU_001_ID_4160_X", etiquetasHu, url: url(id) });
    const read = async () => ({ main: { url: url(1), title: "HU del día" }, tasks: [task(5, 1, "005-SGDEA"), task(6, 3, "005-SGDEA")] as never });
    const draft = (areaProjectLabel: string, ...evidenceUrls: string[]) => ({ areaProjectLabel, evidenceUrls });
    const split = [draft(SGD.label), draft(CORE.label), draft(OLD.label, url(9))];
    const avisos = await fillEvidence(split, { ...o, read });
    expect(split.map((d) => d.evidenceUrls)).toEqual([[url(6)], [url(1)], [url(9)]]);
    expect(avisos).toEqual([expect.stringMatching(/005 - .*«Task 6»/), expect.stringMatching(/416 - .*«HU del día»/)]);
    const edited = [draft(CORE.label)];
    expect(await fillEvidence(edited, { ...o, editing: url(7), read })).toEqual([]);
    expect(edited[0].evidenceUrls).toEqual([url(7)]);
    // Sin Azure o sin nada ese día: queda vacío y la vista previa pide un enlace.
    const none = [draft(CORE.label)];
    expect(await fillEvidence(none, { ...o, read: async () => { throw new Error("sin token"); } })).toEqual([]);
    const adapter = createMockRiporUiAdapter();
    expect((await previewRiporDay({ adapter, profile: profile(), dateYmd: DATE, parts: [{ ...parts()[0], fields: { ...parts()[0].fields, evidenceUrls: [] } }] })).blockers.join()).toMatch(/Ripor no guarda un reporte sin enlace/);
  });

  it("un reporte con más horas queda en el tope de Ripor; con otros ese día no se toca", async () => {
    const of = async (hours: number, existing: string[] = [], reportId?: string, dateYmd = DATE) => {
      const d = { hours } as never as Parameters<typeof fitToLimit>[0];
      const avisos = await fitToLimit(d, { adapter: { listReportsForDate: async () => existing.map((id) => ({ id, dateYmd, hours: 7 })) } as never, dateYmd, reportId });
      return [d.hours, avisos.length];
    };
    expect(await of(12)).toEqual([8.5, 1]);
    expect(await of(8.5)).toEqual([8.5, 0]);
    expect(await of(9, [], undefined, "2026-11-06")).toEqual([8, 1]);
    expect(await of(12, ["1"], "1")).toEqual([8.5, 1]);
    expect(await of(12, ["1"])).toEqual([12, 0]);
    expect(await of(12, [], undefined, "2026-11-07")).toEqual([12, 0]);
  });

  it("si suman más que el tope de Ripor no pasa; si suman menos, avisa y pasa", async () => {
    const adapter = createMockRiporUiAdapter();
    const more = await previewRiporDay({ adapter, profile: profile(), dateYmd: DATE, parts: [part(SGD, 7, parts()[0].fields.description), part(CORE, 3, parts()[1].fields.description)] });
    expect(more.blockers.join(" ")).toMatch(/416 - PROYECTO DEMO CORE: Ripor recibe hasta 8,5 h ese día y quedaría en 10 h/);
    const less = await previewRiporDay({ adapter, profile: profile(), dateYmd: DATE, parts: [parts()[1]] });
    expect(less).toMatchObject({ blockers: [], avisos: ["Con esto el día queda en 1,5 h de 8,5 h: faltan 7 h."] });
  });

  it("lo aprobado no se aplica cambiado ni si el día cambió; un fallo a medias dice qué sí quedó", async () => {
    const adapter = createMockRiporUiAdapter();
    const preview = await previewRiporDay({ adapter, profile: profile(), dateYmd: DATE, parts: parts() });
    const apply = async (over: Partial<Parameters<typeof applyRiporDay>[0]>) => applyRiporDay({ adapterFor: async () => adapter, profile: profile(), preview, snapshot: preview.snapshotHash, dataDir: await tempDir("linky-ripor-"), ...over });
    const changed = structuredClone(preview);
    changed.parts[0].areaProject = verified(OLD);
    expect((await apply({ preview: changed })).message).toMatch(/snapshotHash mismatch/);
    expect((await apply({ snapshot: "otro" })).ok).toBe(false);
    expect(await adapter.listReportsForDate(DATE)).toEqual([]);

    let writes = 0;
    const flaky = { ...adapter, listReportsForDate: adapter.listReportsForDate.bind(adapter), applyUiAction: async (a: Parameters<typeof adapter.applyUiAction>[0]) => (++writes === 2 ? { ok: false, message: "rechazado" } : adapter.applyUiAction(a)) };
    const half = await apply({ adapterFor: async () => flaky });
    expect(half.ok).toBe(false);
    expect(half.reportIds).toHaveLength(1);
    expect(half.message).toMatch(/No quedó 416 - PROYECTO DEMO CORE \(1,5 h\).*Sí quedó registrado: 005 - GESTIÓN DOCUMENTAL DEMO \(7 h\)/);
  });
});
