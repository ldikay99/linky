/**
 * «Crear HU desde una hoja de pedidos»: cuando cambia la hoja, se lee la primera fila sin «ID Azure», se crea la HU con el formato
 * del área (CECO, servicio, persona y código de la fila) y se escribe en esa misma fila su número, título, sprint y etiquetas.
 * Con dobles: Azure es el del CLI (LINKY_AZURE_MODE=mock con un servicio del área), la hoja y Drive están en memoria y el reloj es
 * de la prueba. Nada sale de la máquina ni llama a una IA.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { DriveFile } from "../shared/puente.js";
import { EMPTY_AI_RULES, automationSchema, fillFlow, usesNew, type AiRules, type Automation, type AutomationPreview, type AutomationRun } from "../shared/work.js";
import { stepWords } from "../shared/flowWords.js";
import type { registerRoutes } from "../server/routes.js";
import { huArea } from "../server/work/leaderRule.js";
import { FACTORY } from "../server/work/templates.js";
import { expected } from "../server/errors.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

vi.setConfig({ testTimeout: 600_000, hookTimeout: 300_000 });

type Work = ReturnType<typeof registerRoutes>["work"];
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock", LINKY_AZURE_MOCK_AREA: "1" } }) });
const at = (s: string) => Date.parse(`${s}:00-05:00`);

const FILE = "1HojaDePedidosDeHUDelArea0123456789abcdefg";
const LIDER = { nombre: "Laura Ríos", correo: "persona.demo@ejemplo.com" };
const ANA = { nombre: "Ana Pérez", correo: "responsable.demo@ejemplo.com" };
const COLUMNAS = { A: "Título", B: "CECO", C: "Servicio", D: "Correo", E: "Código", F: "ID Azure", G: "Título HU", H: "Sprint", I: "Estado", J: "Etiqueta" };
type Row = Record<string, string> & { fila: number };
const blank = (fila: number, o: Partial<Record<keyof typeof COLUMNAS, string>>): Row => ({ fila, ...Object.fromEntries(Object.keys(COLUMNAS).map((l) => [l, ""])), ...o }) as Row;

/** La hoja de pedidos y su archivo de Drive: aplicar escribe en las filas y sube la versión (como Google al guardar). */
function fakeSheet() {
  const rows: Row[] = [
    blank(2, { A: "Monitoreo nocturno", B: "421 - PROYECTO DEMO", C: "administración", D: ANA.correo }),
    blank(3, {}),
    blank(4, { A: "Afinamiento de consultas", B: "421", C: "administracion de bases", D: ANA.correo }),
  ];
  const file: DriveFile = { id: FILE, nombre: "Pedidos HU", tipo: "application/vnd.google-apps.spreadsheet", carpeta: false, enlace: `https://drive.google.com/open?id=${FILE}`, padres: [], version: 1, modificado: "2026-11-25T10:00:00Z", puedeEditar: true, puedeCompartir: true, puedeAgregar: true };
  const seen = { at: 0, archivos: new Map<string, DriveFile | { error: string }>([[FILE, file]]), carpetas: new Map() };
  const touch = () => {
    const f = seen.archivos.get(FILE) as DriveFile;
    seen.archivos.set(FILE, { ...f, version: f.version + 1, modificado: `2026-11-25T1${f.version % 10}:00:00Z` });
  };
  const pending = new Map<string, Array<{ celda: string; valor: string }>>();
  const prepared: Array<{ cambios: Array<{ celda: string; valor?: unknown }>; verificar?: Array<{ celda: string; valor: unknown }> }> = [];
  const cell = (a1: string) => {
    const [, l, n] = /^([A-Z]+)(\d+)$/.exec(a1)!;
    return { row: rows.find((r) => r.fila === Number(n)), l };
  };
  const sheets = {
    fileOf: async (_u: unknown, hoja: string) => (/pedidos/i.test(hoja) ? { archivo: FILE } : null),
    read: async (_u: unknown, q: { pestana?: string; desde?: number; cantidad?: number; buscar?: string }) => {
      const from = rows.filter((r) => r.fila >= (q.desde ?? 1));
      return { hoja: "Pedidos HU", pestana: q.pestana || "Pedidos", columnas: COLUMNAS, filas: from.slice(0, q.cantidad ?? 200).map((r) => ({ ...r })), hayMas: from.length > (q.cantidad ?? 200), ultimaFila: rows.at(-1)!.fila };
    },
    prepare: async (_u: unknown, q: (typeof prepared)[number]) => {
      for (const v of q.verificar ?? []) {
        const { row, l } = cell(v.celda);
        if (String(row?.[l] ?? "") !== String(v.valor)) throw expected(`${v.celda} ya no dice «${String(v.valor)}». No se preparó el cambio.`, 409);
      }
      prepared.push(q);
      const id = `vista-${prepared.length}`;
      pending.set(id, q.cambios.map((c) => ({ celda: c.celda, valor: String(c.valor ?? "") })));
      return { id, snapshotHash: `huella-${prepared.length}`, resumen: ["Hoja «Pedidos HU», pestaña «Pedidos»", ...q.cambios.map((c) => `${c.celda} → ${String(c.valor)}`)], avisos: [] as string[] };
    },
    apply: async (_u: unknown, id: string) => {
      for (const c of pending.get(id) ?? []) {
        const { row, l } = cell(c.celda);
        if (row) row[l] = c.valor;
      }
      touch();
      return { ok: true, text: "{}", outcome: ["Escrito en «Pedidos HU»"] };
    },
  };
  return { rows, seen, touch, prepared, sheets };
}

let W: Awaited<ReturnType<typeof build>>;
async function build() {
  const clock = { t: at("2026-11-25T09:00") };
  const sheet = fakeSheet();
  let work!: Work;
  const a = await makeApp("sqlite", "multi", {}, FAST, false, {
    workspaces: mock,
    ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model: new MockLanguageModelV4({ doGenerate: revisor() }), transcriber: null, embedder: null, problem: null },
    workOptions: {
      now: () => clock.t,
      sheets: () => sheet.sheets,
      google: () => ({ drive: { info: async () => sheet.seen.archivos.get(FILE) }, watchFiles: () => undefined, filesSeen: () => sheet.seen }),
    } as never,
    onRoutes: (r) => (work = r.work),
  });
  const admin = await bootstrapAdmin(a);
  const lider = await addMember(a, admin, LIDER.correo, LIDER.nombre, "203.0.113.51", { role: "lider" });
  await addMember(a, admin, ANA.correo, ANA.nombre, "203.0.113.52", { leaderId: lider.user.id });
  return { a, clock, sheet, lider: lider.browser, work: () => work };
}
beforeAll(async () => {
  W = await build();
});
afterAll(async () => {
  await W?.work().automations.idle();
  await closeTestStores();
  await dropTestSchemas();
});

async function pass() {
  W.clock.t += 4 * 60_000;
  const n = await W.work().automations.tick();
  await W.work().automations.idle();
  return n;
}
const runsOf = async (id: string) => JSON.parse((await W.lider.req("GET", `/api/automations/${id}/runs`)).raw) as AutomationRun[];
const allow = async (run: AutomationRun) => {
  let cur = run;
  const trail = [cur];
  for (let i = 0; i < 6 && cur.estado === "espera"; i++) trail.push((cur = (await W.lider.req("POST", `/api/automations/runs/${cur.id}`, { decision: "aplicar" })).body as unknown as AutomationRun));
  return trail;
};
const said = (t: AutomationRun[]) => t.map((x) => `${x.estado}: ${x.detalle.join(" | ")}`).join("\n");

describe("la plantilla y los datos del flujo (sin servidor)", () => {
  it("la plantilla es válida con la hoja que se diga; {nueva:…} solo después de crear, y escribir en la fila leída pide haberla leído", () => {
    const t = FACTORY.find((f) => f.id === "hu-desde-hoja")!;
    expect(t.leader).toBe(true);
    const draft = JSON.parse(JSON.stringify(t.draft).replaceAll('"hoja":""', '"hoja":"Pedidos HU"').replace('"archivos":[]', '"archivos":["Pedidos HU"]'));
    const ok = automationSchema.safeParse(draft);
    expect(ok.success, JSON.stringify(ok.error?.issues)).toBe(true);
    const [leer, crear, escribir] = draft.pasos;
    expect(automationSchema.safeParse({ ...draft, pasos: [leer, escribir, crear] }).success).toBe(false);
    expect(automationSchema.safeParse({ ...draft, pasos: [crear, escribir] }).success).toBe(false);
    expect(automationSchema.safeParse({ ...draft, pasos: [{ ...leer, buscar: { columna: "ID Azure" } }, crear] }).success).toBe(false);
    expect(usesNew(JSON.stringify(escribir))).toBe(true);
    expect(fillFlow("HU {nueva:numero}: {nueva:titulo}", { "nueva:numero": "9", "nueva:titulo": "HU_043_DB_421_X" })).toBe("HU 9: HU_043_DB_421_X");
    expect(stepWords(crear, (d) => d)).toMatch(/formato del área/);
    expect(stepWords(escribir, (d) => d)).toMatch(/fila leída/);
    expect(stepWords(leer, (d) => d)).toMatch(/«ID Azure» vacía/);
  });

  it("la regla del líder: el CECO de sus «Reglas para la IA» manda; si no, el que dijo la persona; con un título ya armado se toma solo su tema", () => {
    const f = (o: Partial<AiRules["formato"]>) => ({ ...EMPTY_AI_RULES.formato, ...o });
    expect(huArea(f({ ceco: "421" }), { ceco: "005", servicio: "bases", titulo: "Respaldo semanal" })).toEqual({ ceco: "421", servicio: "bases" });
    expect(huArea(f({}), { ceco: "005", servicio: "bases", titulo: "HU_007_AD_005_RESPALDO SEMANAL" })).toEqual({ ceco: "005", servicio: "bases", titulo: "RESPALDO SEMANAL" });
    // Ya armado y sin servicio ni Feature: queda como lo escribió (no hay de dónde sacar el código de servicio).
    expect(huArea(f({ ceco: "242" }), { ceco: null, servicio: null, titulo: "HU_101_DES_242_TABLERO" })).toEqual({});
    // «N/A» no es un servicio ni un CECO: no arma título.
    expect(huArea(f({}), { ceco: "N/A", servicio: "N/A", titulo: "Radicación automática" })).toEqual({});
    expect(huArea(f({ feature: 9001 }), { ceco: null, servicio: "otra cosa", titulo: "Respaldo" })).toEqual({});
  });
});

describe("de punta a punta: cada pedido nuevo, una HU con el formato del área y su número en la fila", () => {
  let id = "";
  it("se guarda desde la plantilla, aunque escriba en la hoja que la dispara; «Ver qué haría ahora» no escribe nada", async () => {
    const used = await W.lider.req("POST", "/api/automation-templates/fabrica%3Ahu-desde-hoja/use", { hoja: "Pedidos HU" });
    expect(used.status, JSON.stringify(used.body)).toBe(200);
    const saved = used.body as unknown as Automation;
    id = saved.id;
    const { id: _i, proxima: _p, vistas: _v, ultima: _u, esperan: _e, creada: _c, falta: _f, ...rest } = saved as unknown as Record<string, unknown>;
    // El doble de Azure tiene sprints de noviembre: la HU va al Sprint 12 en vez de al «actual».
    const input = { ...rest, pasos: (rest.pasos as Array<Record<string, unknown>>).map((p) => (p.tipo === "crear_hu" ? { ...p, sprint: "Sprint 12" } : p)) };
    const put = await W.lider.req("PUT", `/api/automations/${id}`, input);
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const preview = await W.lider.req("POST", "/api/automations/preview", input);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const lines = (preview.body as unknown as AutomationPreview).pasos.flatMap((p) => p.lineas).join("\n");
    expect(lines).toMatch(/Fila 2 de «Pedidos»: Título = Monitoreo nocturno/);
    expect(lines).toMatch(/Quedan 1 fila por atender/);
    expect(lines).toMatch(/HU_043_DB_421_MONITOREO NOCTURNO/);
    expect(lines).toMatch(/F2 → \(número de la nueva\)/);
    expect(lines).toMatch(/G2 → HU_043_DB_421_MONITOREO NOCTURNO/);
    expect(W.sheet.prepared).toEqual([]);
    expect(W.sheet.rows[0].F).toBe("");
    // Otra automatización que escribe en otra fila de la hoja que la dispara sí se rechaza: se dispararía sola.
    const loop = await W.lider.req("POST", "/api/automations", { nombre: "Bucle", cuando: { tipo: "archivo", archivos: ["Pedidos HU"] }, pasos: [{ tipo: "hoja_fila", hoja: "Pedidos HU", valores: [{ columna: "Título", valor: "x" }] }] });
    expect(loop.status).toBe(409);
  });

  it("un cambio en la hoja crea la HU de la primera fila con su permiso y escribe en esa fila su número, título, sprint y etiquetas", async () => {
    expect(await pass()).toBe(0);
    W.sheet.touch();
    expect(await pass()).toBe(1);
    const [run] = await runsOf(id);
    expect(run.estado, said([run])).toBe("espera");
    expect(run.detalle.join(" ")).toMatch(/HU_043_DB_421_MONITOREO NOCTURNO/);
    const trail = await allow(run);
    const last = trail.at(-1)!;
    expect(last.estado, said(trail)).toBe("hecha");
    const row = W.sheet.rows[0];
    expect(Number(row.F)).toBeGreaterThan(0);
    // La etiqueta es la que llevan sus HU anteriores en Azure, no el nombre de quien lidera.
    expect(row).toMatchObject({ G: "HU_043_DB_421_MONITOREO NOCTURNO", J: "Equipo Datos" });
    expect(said(trail)).toMatch(/etiqueta Equipo Datos: la de sus HU en .*\(2 de 2\)/);
    expect(row.H).toBe("Sprint 12");
    // Se escribió solo si la fila seguía como se leyó.
    expect(W.sheet.prepared.at(-1)!.verificar).toEqual(expect.arrayContaining([{ celda: "A2", valor: "Monitoreo nocturno" }]));
    expect(said(trail)).not.toMatch(/\{(nueva|fila):/);
  });

  it("escribir en la hoja la vuelve a disparar y toma la siguiente fila; la ya atendida o descartada no se repite", async () => {
    expect(await pass()).toBe(1);
    const runs = await runsOf(id);
    const next = runs[0];
    expect(next.detalle.join(" "), said([next])).toMatch(/AFINAMIENTO DE CONSULTAS/);
    // La descarta: esa fila queda tomada y otro cambio no la vuelve a proponer.
    expect((await W.lider.req("POST", `/api/automations/runs/${next.id}`, { decision: "descartar" })).body).toMatchObject({ estado: "descartada" });
    expect(W.sheet.rows[2].F).toBe("");
    W.sheet.touch();
    expect(await pass()).toBe(1);
    const [again] = await runsOf(id);
    expect(again.estado, said([again])).toBe("nada");
    expect(again.detalle.join(" ")).toMatch(/No hay filas nuevas con «ID Azure» vacía/);
    // Si alguien cambia esa fila (otro pedido), cuenta como nueva.
    W.sheet.rows[2].A = "Afinamiento de índices";
    W.sheet.touch();
    expect(await pass()).toBe(1);
    expect((await runsOf(id))[0].detalle.join(" ")).toMatch(/AFINAMIENTO DE ÍNDICES/);
  });

  it("si la fila cambió entre leerla y escribirla, no se escribe y lo dice", async () => {
    const [waiting] = await runsOf(id);
    expect(waiting.estado).toBe("espera");
    // Mientras espera permiso, alguien edita el pedido: la HU se crea (se permitió), pero su número no cae en otro pedido.
    W.sheet.rows[2].A = "Otro pedido en su lugar";
    const trail = await allow(waiting);
    expect(said(trail)).toMatch(/La fila 4 cambió desde que se leyó/);
    expect(W.sheet.rows[2].F).toBe("");
  });
});
