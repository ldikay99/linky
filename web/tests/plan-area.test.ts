/**
 * Plan de trabajo del área: el líder define el formato y crea la pestaña de cada persona desde la modelo; Linky mantiene la pestaña de
 * cada persona con sus HU y Tasks (fila bajo su HU, estado por semana, número de la Task), con vista previa y permiso.
 * El Puente.gs real en el Apps Script simulado, con Drive simulado; el CLI contra el doble de Azure. Ninguna prueba llama a una IA.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { SheetReadRow, SheetView, SheetsView } from "../shared/puente.js";
import { planFormatSchema, suggestPlan, weekColumn, type PlanFormat } from "../shared/plan.js";
import type { Automation, AutomationRun, PeopleConversation } from "../shared/work.js";
import { workbookGrid } from "../server/documents/edit/index.js";
import type { Google } from "../server/puente/index.js";
import { checkPlan, expectedBook } from "../server/puente/excel.js";
import { planWork, type PlanTask } from "../server/puente/plan.js";
import type { Verdict } from "../server/work/requestRule.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY, startGoogleApps, withMinutes } from "./e2e/googleApps.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";
import { MODEL, MODEL_ROWS, PLAN_GID, PLAN_LINK, PLAN_XID, planBook } from "./plan-area-libro.js";

vi.setConfig({ testTimeout: 240_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
// Ana tiene el correo que conoce el doble de Azure: las HU que pide quedan a su nombre.
const LIDER = "lider.plan@empresa.co", ANA = "responsable.demo@ejemplo.com", LUIS = "luis.plan@empresa.co";
const GSHEET = "1HojaDelPlanDelAreaEnGoogle0123456789abcdefgh";
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

const FORMAT: PlanFormat = planFormatSchema.parse(suggestPlan(MODEL_ROWS.map((r) => r.map((v) => String(v ?? ""))), PLAN_GID, "2026-12-18").formato);
const HU = { id: 4100, titulo: "Tablero de seguimiento de solicitudes por canal" };
const TASKS: PlanTask[] = [
  { id: 4101, titulo: "Diseñar modelo de datos del tablero - Datos", fase: "entregado", inicio: "2026-11-17", hu: 4100 },
  { id: 4102, titulo: "Construir consulta de solicitudes por canal - Datos", fase: "en_curso", inicio: "2026-11-19", hu: 4100 },
  { id: 4103, titulo: "Publicar tablero en el espacio del equipo - Datos", fase: "planeado", inicio: "2026-11-21", hu: 4100 },
];

/** Las filas bajo los títulos, como las lee Linky. */
function rowsOf(cells: Record<string, unknown>, from = 3): SheetReadRow[] {
  const last = Math.max(...Object.keys(cells).map((k) => Number(k.slice(1))));
  return Array.from({ length: last - from + 1 }, (_, i) => {
    const n = from + i;
    const row: SheetReadRow = { n, h: `h${n}`, v: Array.from({ length: 15 }, () => ""), t: {}, f: {}, m: {} };
    for (const [ref, v] of Object.entries(cells)) {
      if (Number(ref.slice(1)) !== n) continue;
      const c = ref.charCodeAt(0) - 64;
      if (v && typeof v === "object" && "f" in v) {
        row.f[c] = `=${(v as { f: string }).f}`;
        row.v[c - 1] = (v as { v: number }).v;
      } else row.v[c - 1] = v as SheetReadRow["v"][number];
    }
    return row;
  });
}

describe("plan del área: qué cambiar, sin escribir", () => {
  it("el formato se propone desde la pestaña modelo: columnas por su título y semanas con el lunes de cada una", () => {
    expect(FORMAT).toMatchObject({ modelo: PLAN_GID, encabezado: 2, hito: "Hito", tarea: "Tareas", columnas: { nivel: "A", real: "B", estimado: "C", tarea: "D", observacion: "E", responsable: "F", tipo: "G", duracion: "H", inicio: "I", fin: "J", predecesoras: "K" }, semanas: { desde: "L", hasta: "O", lunes: "2026-11-16" }, estados: { planeado: "1", en_curso: "3", terminado: "2", atrasado: "0" } });
    expect([weekColumn(FORMAT, "2026-11-21"), weekColumn(FORMAT, "2026-11-23"), weekColumn(FORMAT, "2026-12-11"), weekColumn(FORMAT, "2026-12-14")]).toEqual([12, 13, 15, null]);
    // Sin columna Tipo u Observación no hay formato: con ellas se encuentra cada Hito y cada Tarea.
    expect(planFormatSchema.safeParse({ ...FORMAT, columnas: { nivel: "A" } }).success).toBe(false);
    expect(planFormatSchema.safeParse({ ...FORMAT, estados: { planeado: "1", en_curso: "1", terminado: "2", atrasado: "0" } }).success).toBe(false);
  });

  it("llena el Hito y las Tareas vacías de la modelo, inserta la que falta al final del bloque y marca cada semana", () => {
    const w = planWork(FORMAT, rowsOf(MODEL), TASKS, [HU], { persona: "Ana Pérez", today: "2026-12-18", tab: "Ana" });
    const cell = (ref: string) => w.cambios.find((x) => x.celda === ref)?.exacto.valor;
    expect([cell("D3"), cell("E3"), cell("F3"), cell("I3"), cell("J3"), cell("L3")]).toEqual([HU.titulo, `${HU.titulo} (4100)`, "Ana Pérez", { fecha: "2026-11-17" }, { fecha: "2026-11-21" }, 3]);
    expect([cell("E4"), cell("L4"), cell("E5"), cell("L5")]).toEqual(["- Tarea: 4101. Diseñar modelo de datos del tablero - Datos", 2, "- Tarea: 4102. Construir consulta de solicitudes por canal - Datos", 3]);
    // Lo que ya dice la fila (Nivel y Tipo) y las fórmulas no se tocan.
    expect(w.cambios.map((x) => x.celda)).not.toEqual(expect.arrayContaining(["A3", "G3", "B3", "H3", "A4", "G4"]));
    expect(w.insertar).toEqual([
      {
        despues: 5,
        extender: [
          { f: 3, c: 2, formula: "=SUM(B4:B6)" },
          { f: 7, c: 2, formula: "=SUM(B3:B6)" },
        ],
        filas: [{ como: 4, comoAhora: 4, formulas: { 2: "=SUM(L6:O6)" }, valores: expect.objectContaining({ 1: { tipo: "texto", valor: "1.1.3" }, 5: { tipo: "texto", valor: "- Tarea: 4103. Publicar tablero en el espacio del equipo - Datos" }, 7: { tipo: "texto", valor: "Tareas" }, 8: { tipo: "numero", valor: 1 }, 12: { tipo: "numero", valor: 1 } }) }],
      },
    ]);
    expect(w.notas).toEqual([]);
  });

  it("al cambiar de estado solo cambia la semana; una entrega vencida queda atrasada; una fila escrita a mano recibe su número", () => {
    const filled = {
      ...MODEL,
      D3: HU.titulo, E3: `${HU.titulo} (4100)`, L3: 3,
      D4: "Diseñar modelo de datos del tablero - Datos", E4: "- Tarea: 4101. Diseñar modelo", L4: 2, I4: { fecha: "2026-11-17" } as never, J4: { fecha: "2026-11-17" } as never,
      D5: "Construir consulta de solicitudes por canal - Datos", L5: 1,
    };
    const tasks: PlanTask[] = [{ ...TASKS[0], entrega: "2026-11-17" }, { ...TASKS[1], fase: "entregado" }, { ...TASKS[2], entrega: "2026-11-27" }];
    const w = planWork(FORMAT, rowsOf(filled), tasks, [HU], { persona: "Ana Pérez", today: "2026-12-18", tab: "Ana" });
    const cell = (ref: string) => w.cambios.find((x) => x.celda === ref)?.exacto.valor;
    expect(cell("E5")).toBe("- Tarea: 4102. Construir consulta de solicitudes por canal - Datos");
    expect(cell("L5")).toBe(2);
    expect(cell("L4")).toBeUndefined(); // ya decía terminado
    // 4103 se planeó del 21 al 27 de noviembre y no se entregó: atrasada en sus dos semanas; el Hito, atrasado en ellas.
    expect(w.insertar[0].filas[0].valores).toMatchObject({ 12: { valor: 0 }, 13: { valor: 0 }, 9: { valor: { fecha: "2026-11-21" } }, 10: { valor: { fecha: "2026-11-27" } } });
    expect([cell("L3"), cell("M3"), cell("J3")]).toEqual([0, 0, { fecha: "2026-11-27" }]);
  });

  it("una HU nueva va con su Hito después del último bloque, con el formato del primer Hito; su suma no entra en la del Hito de arriba", () => {
    const filled = { ...MODEL, E3: `${HU.titulo} (4100)`, E4: "- Tarea: 4101. a", E5: "- Tarea: 4102. b" };
    const other = { id: 4200, titulo: "Alertas de vencimiento del tablero" };
    const w = planWork(FORMAT, rowsOf(filled), [{ id: 4201, titulo: "Regla de alertas - Datos", fase: "planeado", inicio: "2026-11-30", hu: 4200 }], [other], { persona: "Ana Pérez", today: "2026-11-25", tab: "Ana" });
    expect(w.insertar).toHaveLength(1);
    const [ins] = w.insertar;
    expect(ins).toMatchObject({ despues: 5, crecer: 4, filas: [{ como: 3, formulas: { 2: "=SUM(B7:B8)", 8: "=SUM(L6:O6)" } }, { como: 4, formulas: { 2: "=SUM(L7:O7)" } }] });
    expect(ins.filas[0].valores).toMatchObject({ 1: { valor: "1.2" }, 4: { valor: other.titulo }, 5: { valor: `${other.titulo} (4200)` }, 7: { valor: "Hito" }, 14: { valor: 1 } });
    expect(ins.filas[1].valores).toMatchObject({ 1: { valor: "1.2.1" }, 5: { valor: "- Tarea: 4201. Regla de alertas - Datos" }, 14: { valor: 1 } });
    // El total de abajo sí crece; la suma del Hito de arriba (B4:B5) no.
    expect(ins.extender).toEqual([{ f: 8, c: 2, formula: "=SUM(B3:B7)" }]);
  });
});

// ------------------------------------------------------------------------------------------------------ montaje
async function setup(backend: (typeof BACKENDS)[number], kind: "excel" | "google", opts: { verdicts?: Verdict[] } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-plan-area-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let google!: Google;
  let work!: { automations: { idle(): Promise<void> } };
  const verdicts = [...(opts.verdicts ?? [])];
  const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY }, FAST, true, {
    workspaces: mock,
    onRoutes: (r) => {
      google = r.google;
      work = r.work;
    },
    puente: { waitMs: 20_000, lapsPerMinute: 100_000, clock: () => Date.parse("2026-12-16T10:00:00-05:00") },
    ...(opts.verdicts ? { ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model: new MockLanguageModelV4({ doGenerate: revisor() }), transcriber: null, embedder: null, problem: null }, workOptions: { judge: async () => verdicts.shift()! } } : {}),
  });
  const g = await startGoogleApps(() => a.app, { linky: LINKY, direct: true });
  cleanup.push(g.close);
  if (kind === "excel") await g.file({ id: PLAN_XID, title: "Plan de trabajo del área.xlsx", excel: true, xlsx: planBook().toString("base64") });
  else await g.file({ id: GSHEET, title: "Plan de trabajo del área", sheets: [{ gid: PLAN_GID, name: "Modelo", data: MODEL_ROWS }] });
  const admin = await bootstrapAdmin(a);
  expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
  const { browser: lider, user: jefe } = await addMember(a, admin, LIDER, "Laura Ríos", "203.0.113.21", { role: "lider" });
  const { browser: ana, user: anaUser } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.22", { leaderId: jefe.id });
  const { browser: luis, user: luisUser } = await addMember(a, admin, LUIS, "Luis Gómez", "203.0.113.23", { leaderId: jefe.id });
  for (const [p, email] of [[lider, LIDER], [ana, ANA], [luis, LUIS]] as const) expect(await g.open(email, String((await p.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
  const link = kind === "excel" ? PLAN_LINK : `https://docs.google.com/spreadsheets/d/${GSHEET}/edit`;
  const linked = await withMinutes(g, LIDER, lider.req("POST", "/api/sheets", { enlace: link }));
  expect(linked.status, linked.raw).toBe(200);
  const id = String(linked.body.id);
  const as = (email: string) => <T>(w: Promise<T>) => withMinutes(g, email, w);
  return { a, g, google, work: () => work, lider, ana, luis, jefe, anaUser, luisUser, id, minutes: { lider: as(LIDER), ana: as(ANA), luis: as(LUIS) } };
}

/** El líder propone el formato desde la modelo, lo guarda y crea la pestaña de Ana. */
async function planWithAna(s: Awaited<ReturnType<typeof setup>>, tab = true) {
  const { lider, id, anaUser, minutes } = s;
  const sug = await minutes.lider(lider.req("GET", `/api/sheets/${id}/plan/sugerido?gid=${PLAN_GID}`));
  expect(sug.status, sug.raw).toBe(200);
  expect(sug.body).toMatchObject({ formato: { columnas: { tipo: "G", observacion: "E" }, semanas: { desde: "L", hasta: "O", lunes: "2026-11-16" } }, avisos: [] });
  const saved = await lider.req("PUT", `/api/sheets/${id}/plan`, { formato: sug.body.formato });
  expect(saved.status, saved.raw).toBe(200);
  if (!tab) return saved.body as unknown as SheetView;
  const made = await minutes.lider(lider.req("POST", `/api/sheets/${id}/plan/pestanas`, { accion: "crear", persona: anaUser.id, nombre: "Ana" }));
  expect(made.status, made.raw).toBe(200);
  return made.body as unknown as SheetView;
}

/** Ana corre su automatización del plan y la permite. */
async function syncAna(s: Awaited<ReturnType<typeof setup>>) {
  const { ana, minutes } = s;
  const auto = (await ana.req("POST", "/api/automations", { nombre: "Mi pestaña del plan", cuando: { tipo: "cambio", objeto: "task", persona: "yo" }, hacer: { tipo: "plan" } })).body as unknown as Automation;
  expect(auto.id, JSON.stringify(auto)).toBeTruthy();
  const run = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
  expect(run, JSON.stringify(run)).toMatchObject({ estado: "espera", porque: expect.stringMatching(/pestaña del plan/) });
  const done = (await minutes.ana(ana.req("POST", `/api/automations/runs/${run.id}`, { decision: "aplicar" }))).body as unknown as AutomationRun;
  return { auto, run, done };
}

describe.each(BACKENDS)("plan del área en un Excel de Drive (%s)", (backend) => {
  it("el líder define el formato y crea, renombra y borra pestañas; la persona solo ve la suya y no crea, renombra ni borra pestañas", async () => {
    const s = await setup(backend, "excel");
    const { g, lider, ana, luis, id, anaUser, luisUser, minutes } = s;
    // Ana no configura el plan ni toca las pestañas del líder.
    expect((await ana.req("PUT", `/api/sheets/${id}/plan`, { formato: FORMAT })).status).toBe(403);
    const view = await planWithAna(s);
    expect(view.plan).toMatchObject({ formato: { modelo: PLAN_GID }, personas: [{ persona: anaUser.id, nombre: "Ana Pérez", pestana: "Ana" }] });
    // En Drive: la misma hoja, con la pestaña nueva igual a la modelo.
    const book = await workbookGrid("p.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    expect(book.map((x) => x.name)).toEqual(["Modelo", "Ana"]);
    expect(book[1].cells).toEqual(book[0].cells);
    expect(book[1].merges).toEqual(book[0].merges);
    const anaGid = book[1].gid;

    // Ana ve solo su pestaña, con el formato, y no puede crear, renombrar ni borrar pestañas.
    const hers = ((await ana.req("GET", "/api/sheets")).body as unknown as SheetsView).hojas;
    expect(hers).toMatchObject([{ de: "Laura Ríos", plan: { suya: { gid: anaGid, pestana: "Ana" } }, pestanas: [{ nombre: "Ana", limite: { tipo: "todo" } }] }]);
    for (const body of [{ accion: "crear", persona: anaUser.id, nombre: "Otra" }, { accion: "renombrar", gid: anaGid, nombre: "Mía" }, { accion: "borrar", gid: anaGid }]) expect((await ana.req("POST", `/api/sheets/${id}/plan/pestanas`, body)).status).toBe(403);
    // Ni escribir en la modelo: no es suya.
    await expect(minutes.ana(s.google.sheets.prepare((await s.a.store.userById(anaUser.id))!, { hoja: id, pestana: "Modelo", cambios: [{ celda: "D4", valor: "x" }] }))).rejects.toThrow(/No hay una pestaña con ese nombre/);
    // En su pestaña cambia lo que quiera, también una fórmula si lo pide.
    const me = (await s.a.store.userById(anaUser.id))!;
    const p = await minutes.ana(s.google.sheets.prepare(me, { hoja: id, pestana: "Ana", cambios: [{ celda: "K4", valor: "1.1.1" }, { celda: "B4", formula: "=SUM(L4:M4)" }], formulas: true }));
    expect(p.resumen[0]).toMatch(/pestaña «Ana»/);

    // El líder: no repite pestaña, no borra la modelo, renombra y borra.
    expect((await lider.req("POST", `/api/sheets/${id}/plan/pestanas`, { accion: "crear", persona: anaUser.id, nombre: "Ana 2" })).body).toMatchObject({ error: expect.stringMatching(/ya tiene su pestaña «Ana»/) });
    expect((await lider.req("POST", `/api/sheets/${id}/plan/pestanas`, { accion: "borrar", gid: PLAN_GID })).status).toBe(409);
    const luisTab = await minutes.lider(lider.req("POST", `/api/sheets/${id}/plan/pestanas`, { accion: "crear", persona: luisUser.id, nombre: "Luis" }));
    expect(luisTab.status, luisTab.raw).toBe(200);
    const luisGid = (luisTab.body as unknown as SheetView).plan!.personas!.find((x) => x.persona === luisUser.id)!.gid;
    const renamed = await minutes.lider(lider.req("POST", `/api/sheets/${id}/plan/pestanas`, { accion: "renombrar", gid: luisGid, nombre: "Luis Gómez" }));
    expect((renamed.body as unknown as SheetView).plan!.personas).toEqual(expect.arrayContaining([expect.objectContaining({ persona: luisUser.id, pestana: "Luis Gómez" })]));
    expect(((await luis.req("GET", "/api/sheets")).body as unknown as SheetsView).hojas[0]).toMatchObject({ plan: { suya: { pestana: "Luis Gómez" } } });
    const gone = await minutes.lider(lider.req("POST", `/api/sheets/${id}/plan/pestanas`, { accion: "borrar", gid: luisGid }));
    expect(gone.status, gone.raw).toBe(200);
    expect(((await luis.req("GET", "/api/sheets")).body as unknown as SheetsView).hojas).toEqual([]);
    const after = await workbookGrid("q.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    expect(after.map((x) => x.name)).toEqual(["Modelo", "Ana"]);
    expect((await g.drive(PLAN_XID)).revisions.map((r) => r.by)).toEqual(["Persona Líder", LIDER, LIDER, LIDER, LIDER]);
  });

  it("la automatización de la persona llena su pestaña: Hito y Tareas bajo su HU, la Task que falta en una fila nueva con formato y fórmulas, estados por semana y números", async () => {
    const s = await setup(backend, "excel");
    const { g } = s;
    await planWithAna(s);
    const before = await workbookGrid("a.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    const { run, done } = await syncAna(s);
    expect(run.detalle.join("\n")).toMatch(/Fila nueva después de la 5, con el formato y las fórmulas de la 4: .*Observación: - Tarea: 4103\. Publicar tablero/);
    expect(done, JSON.stringify(done)).toMatchObject({ estado: "hecha" });
    const after = await workbookGrid("b.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    const ana = after.find((x) => x.name === "Ana")!;
    const at = (ref: string) => ana.cells[`${ref.slice(1)}:${ref.charCodeAt(0) - 64}`];
    expect([at("E3")?.v, at("L3")?.v, at("E4")?.v, at("L4")?.v, at("E5")?.v, at("L5")?.v]).toEqual([`${HU.titulo} (4100)`, 3, "- Tarea: 4101. Diseñar modelo de datos del tablero - Datos", 2, "- Tarea: 4102. Construir consulta de solicitudes por canal - Datos", 3]);
    expect([at("A6")?.v, at("E6")?.v, at("G6")?.v, at("I6")?.v, at("L6")?.v, at("B6")?.f]).toEqual(["1.1.3", "- Tarea: 4103. Publicar tablero en el espacio del equipo - Datos", "Tareas", { fecha: "2026-11-21" }, 1, "=SUM(L6:O6)"]);
    // La suma del Hito y el avance general incluyen la fila nueva; la modelo no cambió.
    expect([at("B3")?.f, at("D7")?.v, at("B7")?.f]).toEqual(["=SUM(B4:B6)", "Avance general", "=SUM(B3:B6)"]);
    expect(after.find((x) => x.name === "Modelo")!.cells).toEqual(before.find((x) => x.name === "Modelo")!.cells);
    // Otra vez: ya está al día.
    const again = (await s.minutes.ana(s.ana.req("POST", `/api/automations/${(await s.ana.req("GET", "/api/automations")).body.automatizaciones[0].id}/run`))).body as unknown as AutomationRun;
    expect(again).toMatchObject({ estado: "nada", detalle: ["Tu pestaña del plan ya estaba al día."] });
  });

  it("si Drive guarda algo distinto de lo esperado con la fila nueva, se restaura la versión anterior", async () => {
    const s = await setup(backend, "excel");
    const { g, anaUser, minutes } = s;
    await planWithAna(s);
    const me = (await s.a.store.userById(anaUser.id))!;
    const plan = (await minutes.ana(s.google.sheets.planOf(me)))!;
    const w = planWork(plan.formato, plan.filas, TASKS, [HU], { persona: "Ana Pérez", today: "2026-12-18", tab: plan.pestana });
    const p = await minutes.ana(s.google.sheets.prepare(me, { hoja: plan.hoja, pestana: plan.pestana, cambios: w.cambios, insertar: w.insertar }));
    const original = await g.drive(PLAN_XID);
    await g.driveNext({ mangle: original.xlsx });
    const r = await minutes.ana(s.google.sheets.apply(me, p.id, p.snapshotHash));
    expect(r).toMatchObject({ ok: false, text: expect.stringMatching(/había diferencias con lo aprobado .*se restauró la versión anterior/) });
    expect((await g.drive(PLAN_XID)).md5).toBe(original.md5);
  });
});

describe.each(BACKENDS)("plan del área en una hoja de Google (%s)", (backend) => {
  it("el líder crea la pestaña desde la modelo y la automatización de la persona inserta la fila con sus fórmulas; las sumas crecen", async () => {
    const s = await setup(backend, "google");
    const { g, ana } = s;
    const view = await planWithAna(s);
    const sheets = await g.sheets(GSHEET);
    expect(sheets.map((x) => x.name)).toEqual(["Modelo", "Ana"]);
    const anaGid = sheets[1].gid;
    expect(view.plan!.personas).toMatchObject([{ gid: anaGid, pestana: "Ana" }]);
    expect(((await ana.req("GET", "/api/sheets")).body as unknown as SheetsView).hojas[0]).toMatchObject({ plan: { suya: { gid: anaGid } } });
    const { done } = await syncAna(s);
    expect(done, JSON.stringify(done)).toMatchObject({ estado: "hecha" });
    const { cells } = await g.read(GSHEET, anaGid);
    expect([cells.E3, cells.L3, cells.E4, cells.E5, cells.A6, cells.E6, cells.L6, cells.I6, cells.B6]).toEqual([`${HU.titulo} (4100)`, 3, "- Tarea: 4101. Diseñar modelo de datos del tablero - Datos", "- Tarea: 4102. Construir consulta de solicitudes por canal - Datos", "1.1.3", "- Tarea: 4103. Publicar tablero en el espacio del equipo - Datos", 1, { fecha: "2026-11-21" }, "=SUM(L6:O6)"]);
    expect([cells.B3, cells.D7, cells.B7]).toEqual(["=SUM(B4:B6)", "Avance general", "=SUM(B3:B6)"]);
    // La modelo sigue igual.
    expect((await g.read(GSHEET, PLAN_GID)).cells.E3).toBeUndefined();
  });

  it("si Google no inserta la fila, no queda nada: ni la fila ni las celdas", async () => {
    const s = await setup(backend, "google");
    const { g, anaUser, minutes } = s;
    await planWithAna(s);
    const anaGid = (await g.sheets(GSHEET))[1].gid;
    const me = (await s.a.store.userById(anaUser.id))!;
    const plan = (await minutes.ana(s.google.sheets.planOf(me)))!;
    const w = planWork(plan.formato, plan.filas, TASKS, [HU], { persona: "Ana Pérez", today: "2026-12-18", tab: plan.pestana });
    const p = await minutes.ana(s.google.sheets.prepare(me, { hoja: plan.hoja, pestana: plan.pestana, cambios: w.cambios, insertar: w.insertar }));
    const before = (await g.read(GSHEET, anaGid)).cells;
    await g.world({ insertFails: true });
    const r = await minutes.ana(s.google.sheets.apply(me, p.id, p.snapshotHash));
    expect(r).toMatchObject({ ok: false });
    expect((await g.read(GSHEET, anaGid)).cells).toEqual(before);
  });
});

describe.each(BACKENDS)("reglas para la IA del líder (%s)", (backend) => {
  const verdict = (x: Partial<Verdict> = {}): Verdict => ({ pide: "hu", hu: null, cumple: true, falta: [], pregunta: "", titulo: "HU_101_DES_242_TABLERO: alertas de vencimiento por canal", descripcion: "Alertas cuando una solicitud está por vencer.", tasks: [], ...x });
  const rules = { contexto: "Área de datos: tableros y consultas para servicio al cliente.", puede: { crearHu: true, clonarHu: true, crearTask: true, pestana: true }, formato: { tituloHu: "HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>: que diga qué se desarrolla", ceco: "242", feature: null, descripcionHu: "", tituloTask: "", hoja: "" } };

  it("el revisor recibe las reglas aparte; la HU se crea a nombre de quien pide, recibe su pestaña del plan y su equipo ve las reglas sin poder cambiarlas", async () => {
    const s = await setup(backend, "excel", { verdicts: [verdict(), verdict({ pide: "clonar", hu: 4100, titulo: "" })] });
    const { g, lider, ana, jefe, minutes } = s;
    await planWithAna(s, false);
    const made = await lider.req("POST", "/api/automations", { nombre: "Atender solicitudes", cuando: { tipo: "solicitud" }, hacer: { tipo: "solicitud", criterios: "Qué se necesita y para quién.", modo: "crear", sprint: "Sprint 12", reglas: { ...rules, puede: { ...rules.puede, clonarHu: false } } } });
    expect(made.status, made.raw).toBe(200);
    // Ana aún no tiene pestaña: al crearle la HU, la recibe.
    await minutes.lider(ana.req("POST", `/api/people/${jefe.id}/messages`, { texto: "Necesito alertas de vencimiento en el tablero, para servicio.", solicitud: true }));
    await minutes.lider(s.work().automations.idle());
    // La HU siempre la aprueba el líder: queda lista y él da el permiso.
    const first = (await lider.req("GET", "/api/automations")).body.automatizaciones as Automation[];
    const [waiting] = JSON.parse((await lider.req("GET", `/api/automations/${first[0].id}/runs`)).raw) as AutomationRun[];
    expect(waiting).toMatchObject({ estado: "espera" });
    await minutes.lider(lider.req("POST", `/api/automations/runs/${waiting.id}`, { decision: "aplicar" }));
    await minutes.lider(s.work().automations.idle());
    const talk = (await ana.req("GET", `/api/people/${jefe.id}/messages`)).body as unknown as PeopleConversation;
    expect(talk.mensajes.map((m) => m.texto), JSON.stringify(talk.mensajes)).toEqual(expect.arrayContaining([expect.stringMatching(/tu HU es la #\d+/), "Tu líder te creó tu pestaña «Ana» en el plan del área: Linky la mantiene con tus HU y Tasks."]));
    const book = await workbookGrid("r.xlsx", Buffer.from((await g.drive(PLAN_XID)).xlsx, "base64"));
    expect(book.map((x) => x.name)).toEqual(["Modelo", "Ana"]);
    // Las reglas se ven desde el chat con el líder, sin poder cambiarlas.
    expect(talk).toMatchObject({ atiende: true, reglas: { automatizacion: "Atender solicitudes", modo: "crear", sprint: "Sprint 12", reglas: { contexto: rules.contexto, formato: { ceco: "242" }, puede: { clonarHu: false, pestana: true } } } });
    const auto = (await lider.req("GET", "/api/automations")).body.automatizaciones as Automation[];
    expect((await ana.req("PUT", `/api/automations/${auto[0].id}`, { nombre: "x", cuando: { tipo: "una_vez", dia: "2030-01-15", hora: "17:00" }, hacer: { tipo: "recordar", texto: "x" } })).status).toBe(404);
    // Clonar no está permitido a la IA: le queda al líder.
    await minutes.lider(ana.req("POST", `/api/people/${jefe.id}/messages`, { texto: "Clona la 4100 para el sprint que viene.", solicitud: true, items: [4100] }));
    await minutes.lider(s.work().automations.idle());
    const runs = JSON.parse((await lider.req("GET", `/api/automations/${auto[0].id}/runs`)).raw) as AutomationRun[];
    expect(runs[0]).toMatchObject({ estado: "nada", detalle: [expect.stringMatching(/clonar una HU: te espera en Mensajes/)] });
  });
});

describe("el libro esperado con filas nuevas", () => {
  it("corre las filas, copia las fórmulas de la modelo y hace crecer solo los rangos debidos", async () => {
    const before = await workbookGrid("m.xlsx", planBook());
    const w = planWork(FORMAT, rowsOf(MODEL), TASKS, [HU], { persona: "Ana Pérez", today: "2026-12-18", tab: "Modelo" });
    const change = { celdas: [], insertar: w.insertar } as unknown as Parameters<typeof expectedBook>[0];
    const want = expectedBook(change, PLAN_GID, before)[0];
    expect([want.cells["6:2"], want.cells["3:2"], want.cells["7:2"], want.cells["7:4"]]).toEqual([{ v: "", f: "=SUM(L6:O6)" }, expect.objectContaining({ f: "=SUM(B4:B6)" }), expect.objectContaining({ f: "=SUM(B3:B6)" }), { v: "Avance general" }]);
    expect(checkPlan(change, PLAN_GID, before, before)).toMatchObject({ ok: false });
  });
});
