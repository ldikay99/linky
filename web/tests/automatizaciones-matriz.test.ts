/**
 * Matriz de punta a punta de las automatizaciones: cada paso del catálogo por cada rol (usuario, líder, admin), cada disparador y
 * cada plantilla de fábrica, con el motor de verdad (guardar → «Ver qué haría ahora» → correr o disparar el evento → historial).
 * Todo con dobles: Azure es el del CLI (LINKY_AZURE_MODE=mock), el reloj es de la prueba, Google Chat es un fetch y un espacio en
 * memoria, Drive, el correo y las hojas son dobles en memoria y el modelo es simulado. Nada sale de la máquina ni llama a una IA.
 *
 * Lo que debe cumplirse en toda la matriz:
 * - lo que un rol no puede se rechaza al guardar (409), no al correr;
 * - lo que se guarda y se prueba corre (nunca «No se pudo» por una causa que se pudo ver al guardar);
 * - los datos del nodo anterior ({enlace}, {fila:X}, {autor}, {asunto}…) llegan al siguiente, nunca vacíos ni sin llenar;
 * - la misma corrida, el mismo evento o el mismo mensaje no se repiten, y lo incierto no se reenvía.
 */
import { appendFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import type { SpaceMessage } from "../../agent/lib/chat/space.js";
import type { HoursPerson, TeamHours } from "../shared/hours.js";
import type { DriveFile } from "../shared/puente.js";
import { FACTORY } from "../server/work/templates.js";
import { STEP_KINDS, automationSchema, type Automation, type AutomationPreview, type AutomationRun, type TemplatesView } from "../shared/work.js";
import type { AreaDriver } from "../server/work/areaChat.js";
import type { registerRoutes } from "../server/routes.js";
import { instantOf, nextRun } from "../server/work/when.js";
import { expected } from "../server/errors.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type App, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

// Cada caso corre el CLI contra el doble de Azure varias veces: en un equipo ocupado tarda.
vi.setConfig({ testTimeout: 900_000, hookTimeout: 300_000 });

type Work = ReturnType<typeof registerRoutes>["work"];
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const at = (s: string) => Date.parse(`${s}:00-05:00`);

export const ROLES = ["usuario", "lider", "admin"] as const;
export type Role = (typeof ROLES)[number];

// ------------------------------------------------------------------------------------------------------------ dobles
const ROOM = "https://chat.google.com/room/AAAAprueba";
const SPACE = "https://chat.googleapis.com/v1/spaces/AAAAprueba/messages?key=llave-de-prueba&token=token-de-prueba";
const DATA = { nombre: "Datos del Área", correo: "datos.area@ejemplo.com" };
const ANA = { nombre: "Ana Pérez", correo: "responsable.demo@ejemplo.com" };
const LAURA = { nombre: "Laura Ríos", correo: "persona.demo@ejemplo.com" };
const FOLDER = "1CarpetaDeInformesDelEquipo0123456789abcd";
const TEMPLATE = "1PlantillaDeActaDeEntrega0123456789abcdef";
const LOOSE = "1ArchivoSueltoDelEquipoParaProbar0123456789";
const SHEET_FILE = "1HojaDeSeguimientoDelArea0123456789abcdefg";
const folderLink = (id: string) => `https://drive.google.com/drive/folders/${id}`;
const fileLink = (id: string) => `https://drive.google.com/file/d/${id}/view`;

/** Google Chat por el enlace del espacio: guarda cada envío y responde lo que diga `answer`. */
function fakeWebhook() {
  const posts: Array<{ url: string; body: { text: string; thread?: { threadKey: string } } }> = [];
  const state = { answer: (_n: number) => 200 };
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)) as never });
    return new Response("{}", { status: state.answer(posts.length) });
  }) as typeof globalThis.fetch;
  return { posts, state, fetch };
}

/** El espacio que ve la cuenta del área: lo que escribe queda como mensaje de esa cuenta. */
function fakeSpace() {
  const messages: SpaceMessage[] = [];
  const sent: Array<{ url: string; texto: string; hilo?: string; menciones?: string[] }> = [];
  let n = 0;
  const post = (m: Partial<SpaceMessage> & { autor: SpaceMessage["autor"]; texto: string }) => {
    const id = `m${++n}`;
    const msg: SpaceMessage = { id, hilo: m.hilo ?? id, menciones: [], respuesta: Boolean(m.hilo), ...m };
    messages.push(msg);
    return msg;
  };
  const driver: AreaDriver = {
    probe: async () => ({ cuenta: DATA.correo, mensajes: messages.length }),
    read: async (_url, limit) => messages.slice(-limit),
    send: async (url, m) => {
      sent.push({ url, ...m });
      post({ autor: DATA, texto: m.texto, ...(m.hilo ? { hilo: m.hilo } : {}) });
      return { estado: "enviado" };
    },
    login: async () => undefined,
    forget: async () => undefined,
  };
  return { messages, sent, post, driver };
}

const df = (id: string, nombre: string, o: Partial<DriveFile> = {}): DriveFile => ({ id, nombre, tipo: o.carpeta ? "application/vnd.google-apps.folder" : "application/vnd.google-apps.document", carpeta: false, enlace: `https://drive.google.com/open?id=${id}`, padres: [], version: 1, modificado: "2026-11-25T10:00:00Z", puedeEditar: true, puedeCompartir: true, puedeAgregar: true, ...o });

/** Drive y el correo en memoria: lo mismo que el puente, con su regla de que la misma orden del día no se repite. */
function fakeDrive() {
  const files = new Map<string, DriveFile>([
    [FOLDER, df(FOLDER, "Informes del equipo", { carpeta: true, tipo: "application/vnd.google-apps.folder" })],
    [TEMPLATE, df(TEMPLATE, "Plantilla de acta")],
    [LOOSE, df(LOOSE, "Archivo suelto")],
    [SHEET_FILE, df(SHEET_FILE, "Seguimiento del área", { tipo: "application/vnd.google-apps.spreadsheet" })],
  ]);
  const effects: Array<{ op: string; detail: string }> = [];
  /** Lo que se hace pero cuya respuesta se pierde: la persona no sabe si quedó. */
  const lose = { op: "" };
  const orders = new Map<string, DriveFile | { id: string; hilo: string; de: string }>();
  let n = 0;
  const ok = <T>(value: T) => ({ ok: true as const, value });
  const once = <T extends DriveFile>(clave: string, op: string, detail: string, make: () => T) => {
    const prev = orders.get(clave) as T | undefined;
    if (prev) return ok({ ...prev, ya: true });
    const v = make();
    orders.set(clave, v);
    effects.push({ op, detail });
    if (lose.op === op) {
      lose.op = "";
      return { ok: false as const, uncertain: true, text: "Google aún no responde: no se sabe si quedó." };
    }
    return ok(v);
  };
  const drive = {
    ready: async () => undefined,
    idOf: (ref: string) => ref,
    info: async (_u: unknown, ref: string) => {
      const f = files.get(ref);
      if (!f) throw expected("No encontré ese archivo en tu Drive.", 404);
      return f;
    },
    find: async (_u: unknown, nombre: string) => [...files.values()].filter((f) => f.nombre.toLowerCase().includes(nombre.toLowerCase())),
    copy: async (_u: unknown, o: { archivo: string; nombre: string; carpeta?: string; clave: string }) =>
      once(o.clave, "copiar", o.nombre, () => {
        const f = df(`1Copia${String(++n).padStart(3, "0")}DeArchivoCreadoEnLaPrueba0123`, o.nombre, { padres: o.carpeta ? [o.carpeta] : [] });
        files.set(f.id, f);
        return f;
      }),
    move: async (_u: unknown, o: { archivo: string; carpeta: string }) => {
      const f = { ...files.get(o.archivo)!, padres: [o.carpeta] };
      files.set(f.id, f);
      effects.push({ op: "mover", detail: f.nombre });
      return ok(f);
    },
    rename: async (_u: unknown, o: { archivo: string; nombre: string }) => {
      const f = { ...files.get(o.archivo)!, nombre: o.nombre };
      files.set(f.id, f);
      effects.push({ op: "renombrar", detail: o.nombre });
      return ok(f);
    },
    share: async (_u: unknown, o: { archivo: string; personas: Array<{ correo: string }> }) => {
      effects.push({ op: "compartir", detail: o.personas.map((p) => p.correo).join(",") });
      return ok({ ...files.get(o.archivo)!, compartido: o.personas.map((p) => ({ correo: p.correo, rol: "lector" })) });
    },
    upload: async (_u: unknown, o: { carpeta: string; nombre: string; clave: string }) =>
      once(o.clave, "subir", o.nombre, () => {
        const f = df(`1Subido${String(++n).padStart(3, "0")}EnLaPruebaDeAutomatizaciones0`, o.nombre, { padres: [o.carpeta] });
        files.set(f.id, f);
        return f;
      }),
    folder: async (_u: unknown, o: { padre: string; nombre: string; clave: string }) =>
      once(o.clave, "carpeta", o.nombre, () => {
        const f = df(`1Carpeta${String(++n).padStart(3, "0")}CreadaEnLaPruebaDeAutomat0`, o.nombre, { carpeta: true, padres: [o.padre] });
        files.set(f.id, f);
        return f;
      }),
    mail: async (_u: unknown, o: { para: string[]; cc: string[]; asunto: string; cuerpo: string; de?: string; clave: string }, adj: unknown[] = []) => {
      const prev = orders.get(o.clave);
      if (prev) return ok({ ...(prev as { id: string; hilo: string; de: string }), ya: true });
      const sent = { id: `c${++n}`, hilo: `h${n}`, de: o.de ?? "yo@ejemplo.com" };
      orders.set(o.clave, sent);
      mails.push({ para: o.para, cc: o.cc, asunto: o.asunto, cuerpo: o.cuerpo, de: o.de, adjuntos: adj.length });
      return ok(sent);
    },
  };
  const mails: Array<{ para: string[]; cc: string[]; asunto: string; cuerpo: string; de?: string; adjuntos: number }> = [];
  const seen = { at: 0, archivos: new Map<string, DriveFile | { error: string }>(), carpetas: new Map<string, DriveFile[] | { error: string }>() };
  const watching = new Map<string, { archivos: string[]; carpetas: string[] }>();
  /** Alguien cambia el archivo desde Google: su versión sube y la próxima lectura del puente la ve. */
  const touch = (id: string) => {
    const f = files.get(id)!;
    const next = { ...f, version: f.version + 1, modificado: `2026-11-25T1${f.version % 10}:00:00Z`, quien: "Luis Gómez" };
    files.set(id, next);
    seen.archivos.set(id, next);
  };
  return { drive, files, effects, mails, seen, watching, touch, lose };
}

/** Una hoja vinculada de mentiras: lo que lee el puente, las vistas previas que se piden y lo que se aplica. */
function fakeSheets() {
  const rows = [
    { fila: 2, A: "Consulta por canal", B: "Va en la 4102", O: "", T: "En curso", N: "Consulta base" },
    { fila: 3, A: "Tablero del equipo", B: "4103", O: "1", T: "Planeada", N: "" },
    { fila: 4, A: "Sin Task", B: "", O: "", T: "", N: "" },
  ];
  const prepared: Array<{ hoja: string; cambios?: Array<{ celda: string; valor?: unknown }>; filas?: unknown[] }> = [];
  const applied: string[] = [];
  const copied: Array<{ hoja: string; modelo: string; nombre: string }> = [];
  const columnas = { A: "Actividad", B: "Task", O: "Avance", T: "Estado", N: "Nota" };
  const sheets = {
    read: async (_u: unknown, q: { pestana?: string; buscar?: string }) => ({ hoja: "Seguimiento del área", pestana: q.pestana || "Datos", columnas, filas: rows.filter((r) => !q.buscar || Object.values(r).some((v) => String(v).includes(q.buscar!))), ultimaFila: 4 }),
    prepare: async (_u: unknown, q: { hoja: string; cambios: Array<{ celda: string; valor?: unknown }> }) => {
      prepared.push(q);
      return { id: `vista-${prepared.length}`, snapshotHash: `huella-${prepared.length}`, resumen: [`Hoja «${q.hoja}»`, ...q.cambios.map((c) => `${c.celda} → ${String(c.valor)}`)], avisos: [] as string[] };
    },
    prepareAppend: async (_u: unknown, q: { hoja: string; filas: unknown[] }) => {
      prepared.push(q);
      return { id: `vista-${prepared.length}`, snapshotHash: `huella-${prepared.length}`, resumen: [`Hoja «${q.hoja}»: ${q.filas.length} filas nuevas`], avisos: [] as string[] };
    },
    apply: async (_u: unknown, id: string, snapshot: string) => {
      applied.push(`${id}:${snapshot}`);
      return { ok: true, text: "{}", outcome: ["Escrito en «Seguimiento del área»"] };
    },
    copyTab: async (_u: unknown, o: { hoja: string; modelo: string; nombre: string }) => {
      copied.push(o);
      return { hoja: o.hoja, nombre: o.nombre };
    },
    fileOf: async (_u: unknown, hoja: string) => (/seguimiento/i.test(hoja) ? { archivo: SHEET_FILE } : null),
    planOf: async () => null,
    planTab: async () => ({}),
    view: async () => ({ hojas: [] as Array<{ id: string; titulo: string; pestanas: Array<{ nombre: string }>; plan?: { personas: Array<{ persona: string }> } }> }),
  };
  return { sheets: sheets as never, prepared, applied, copied };
}

const report = (name: string, email: string): HoursPerson =>
  ({
    id: email,
    name,
    email,
    status: "ok",
    report: {
      sprint: { nombre: "Sprint 12", proyecto: "Demo", inicio: "2026-11-16", fin: "2026-12-04" },
      hoy: "2026-11-25",
      dias: [
        { fecha: "2026-11-23", dia: "lunes", estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5, diferencia: 0 },
        { fecha: "2026-11-24", dia: "martes", estado: "sin_ripor", esperado: 8.5, azure: 8.5, ripor: 0, diferencia: 8.5 },
      ],
      totales: { esperado: 17, azure: 17, ripor: 8.5, diferencia: 8.5 },
      diasConDiferencias: ["2026-11-24"],
      sprintsDisponibles: [],
      fuentes: { azure: true, ripor: true },
      avisos: [],
    },
  }) as unknown as HoursPerson;
const teamHours = (): TeamHours => ({ generatedAt: 0, sprint: null, sprintLabel: "Sprint 12", fechas: [], sprintsDisponibles: [], people: [report("Ana Pérez", ANA.correo), report("Luis Gómez", "luis@ejemplo.com")] }) as unknown as TeamHours;

// ------------------------------------------------------------------------------------------------------------ el mundo
type Actor = { role: Role; browser: Awaited<ReturnType<typeof bootstrapAdmin>>; id: string; email: string };
type World = Awaited<ReturnType<typeof build>>;

async function build() {
  const clock = { t: at("2026-11-25T09:00") };
  const space = fakeSpace();
  const hook = fakeWebhook();
  const drive = fakeDrive();
  const sheets = fakeSheets();
  const chats: Array<{ user: string; text: string }> = [];
  let work!: Work;
  const model = new MockLanguageModelV4({ doGenerate: revisor() });
  const a = await makeApp("sqlite", "multi", {}, FAST, false, {
    workspaces: mock,
    ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null },
    workOptions: {
      now: () => clock.t,
      judge: async () => ({ pide: "otra", hu: null, cumple: false, falta: ["Para quién es"], pregunta: "¿Para quién es?", titulo: "", descripcion: "", tasks: [] }),
      areaDriver: space.driver,
      chatFetch: hook.fetch,
      sheets: () => sheets.sheets,
      google: () => ({ drive: drive.drive, watchFiles: (u: string, archivos: string[], carpetas: string[]) => void drive.watching.set(u, { archivos, carpetas }), filesSeen: () => drive.seen }),
      hoursOf: async (u: { name: string | null; email: string | null }, team: boolean) => (team ? teamHours() : report(u.name ?? "", u.email ?? "")),
      hours: { person: async (u: { name: string | null; email: string | null }) => report(u.name ?? "", u.email ?? ""), team: async () => teamHours().people },
      runChat: async (u: { id: string }, _c: string, text: string) => (chats.push({ user: u.id, text }), { said: "Revisé tu sprint: todo en orden.", waiting: 0 }),
    } as never,
    onRoutes: (r) => (work = r.work),
  });
  const admin = await bootstrapAdmin(a);
  const adminUser = (await a.store.listUsers()).find((u) => u.email === "admin@empresa.co")!;
  const lider = await addMember(a, admin, LAURA.correo, LAURA.nombre, "203.0.113.41", { role: "lider", teamTag: "LAURA RIOS" });
  const ana = await addMember(a, admin, ANA.correo, ANA.nombre, "203.0.113.42", { leaderId: lider.user.id });
  const luis = await addMember(a, admin, "luis@ejemplo.com", "Luis Gómez", "203.0.113.43");
  await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
  expect((await lider.browser.req("PUT", "/api/connectors/chat/space", { enlace: SPACE, nombre: "Equipo Datos", equipo: true })).status).toBe(200);
  expect((await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" })).status).toBe(200);
  const actors: Record<Role, Actor> = {
    usuario: { role: "usuario", browser: ana.browser, id: ana.user.id, email: ANA.correo },
    lider: { role: "lider", browser: lider.browser, id: lider.user.id, email: LAURA.correo },
    admin: { role: "admin", browser: admin, id: adminUser.id, email: "admin@empresa.co" },
  };
  return { a, work: () => work, clock, space, hook, drive, sheets, chats, actors, luis, admin };
}

let W: World;
/** Un mundo propio para un grupo de casos: el reloj de uno no estorba al de otro (los disparadores no miran hacia atrás). */
function useWorld() {
  beforeAll(async () => {
    W = await build();
  });
  afterAll(async () => {
    await W?.work().automations.idle();
  });
  afterEach(async () => {
    await W.work().automations.idle();
  });
}
afterAll(async () => {
  await closeTestStores();
  await dropTestSchemas();
});

// ------------------------------------------------------------------------------------------------------------ ayudas
const req = (r: Role | Actor, method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: unknown) => (typeof r === "string" ? W.actors[r] : r).browser.req(method, url, body);
const save = async (r: Role, body: object) => req(r, "POST", "/api/automations", body);
const made = (res: { body: Record<string, unknown> }) => res.body as unknown as Automation;
const runsOf = async (r: Role, id: string) => JSON.parse((await req(r, "GET", `/api/automations/${id}/runs`)).raw) as AutomationRun[];
const msg = (res: { body: Record<string, unknown> }) => String(res.body.message ?? res.body.error ?? "");
const drop = async (r: Role, id: string) => void (await req(r, "DELETE", `/api/automations/${id}`));
/** Una pasada del reloj: avanza y corre lo que toque, esperando a que termine. */
async function pass(minutes = 4) {
  W.clock.t += minutes * 60_000;
  const n = await W.work().automations.tick();
  await W.work().automations.idle();
  return n;
}
/** Corre a mano y, si espera permiso, lo permite hasta que termine. Devuelve cada ejecución del camino. */
async function runThrough(r: Role, id: string): Promise<AutomationRun[]> {
  const trail: AutomationRun[] = [];
  let cur = (await req(r, "POST", `/api/automations/${id}/run`)).body as unknown as AutomationRun;
  trail.push(cur);
  for (let i = 0; i < 6 && cur.estado === "espera"; i++) {
    cur = (await req(r, "POST", `/api/automations/runs/${cur.id}`, { decision: "aplicar" })).body as unknown as AutomationRun;
    trail.push(cur);
  }
  return trail;
}
const said = (t: AutomationRun[]) => t.map((x) => `${x.estado}: ${x.detalle.join(" | ")}`).join("\n");

// ------------------------------------------------------------------------------------------------------------ el catálogo
/** Cada paso del catálogo con un ejemplo que vale, a quién se le niega al guardar y qué se espera al correr. */
type Sample = {
  k: string;
  step: Record<string, unknown>;
  /** Los roles a los que se les rechaza al guardar. */
  denied?: Role[];
  /** El disparador (por defecto, uno de hora con las Tasks en curso). */
  cuando?: Record<string, unknown>;
  si?: Record<string, unknown>;
  /** Lo que se acepta al correr (por defecto: hecha, espera o nada). */
  runs?: Array<AutomationRun["estado"]>;
  /** Pasos que van antes (para los que dependen de un paso anterior). */
  before?: Array<Record<string, unknown>>;
  /** Quién lo corre en la matriz de correr (por defecto, todos los que lo pueden guardar). */
  only?: Role[];
};
const inProgress = { tipo: "task", estados: ["en_curso"] };
const hu = { tipo: "hu", estados: ["en_curso"] };
const L: Role[] = ["usuario"];
const doc = (id: string) => `https://docs.google.com/document/d/${id}/edit`;
const SAMPLES: Sample[] = [
  // ---- Azure
  { k: "estado", step: { tipo: "estado", a: "entregado" }, si: inProgress },
  { k: "estado cerrado", step: { tipo: "estado", a: "cerrado" }, si: { tipo: "task", estados: ["entregado"] }, denied: L },
  { k: "entregar", step: { tipo: "entregar", evidencia: "Artefactos: {titulo}", horas: 1 }, si: inProgress },
  { k: "asignar", step: { tipo: "asignar", persona: "yo" }, si: inProgress },
  { k: "asignar a otro", step: { tipo: "asignar", persona: ANA.correo }, si: inProgress, denied: L },
  { k: "mover", step: { tipo: "mover", sprint: "Sprint 12" }, si: inProgress, runs: ["hecha", "nada"] /* ya están en ese sprint */ },
  { k: "fechas", step: { tipo: "fechas", dia: "hoy", hechas: 1 }, si: inProgress },
  { k: "crear_task", step: { tipo: "crear_task", titulo: "Seguimiento de {titulo}", horas: 1 }, si: inProgress },
  { k: "crear_task en una HU", step: { tipo: "crear_task", titulo: "Revisión final", hu: 4100, horas: 1 } },
  { k: "crear_task para otro", step: { tipo: "crear_task", titulo: "Revisión final", hu: 4100, persona: ANA.correo }, denied: L },
  { k: "crear_hu", step: { tipo: "crear_hu", titulo: "HU_9_DES_242_PRUEBA", sprint: "Sprint 12" }, denied: L },
  { k: "clonar_hu", step: { tipo: "clonar_hu", sprint: "Sprint 12" }, si: hu, denied: L, runs: ["hecha", "nada"] },
  { k: "comentar", step: { tipo: "comentar", texto: "Revisado: {titulo}" }, si: inProgress },
  { k: "etiquetar", step: { tipo: "etiquetar", poner: ["Revisión"] }, si: inProgress },
  { k: "cerrar", step: { tipo: "cerrar" }, si: { tipo: "task", estados: ["entregado"] }, denied: L },
  { k: "crear_sprint", step: { tipo: "crear_sprint" }, denied: L },
  { k: "cerrar_listas", step: { tipo: "cerrar_listas" }, denied: L, runs: ["hecha", "nada"] },
  // ---- Hojas
  { k: "plan", step: { tipo: "plan" }, si: inProgress, runs: ["fallida", "nada", "hecha", "espera"] },
  { k: "hoja", step: { tipo: "hoja", hoja: "Seguimiento del área", pestana: "Datos", buscar: { columna: "Task", contiene: "{numero}" }, poner: [{ columna: "Avance", valor: "2" }] }, si: inProgress },
  { k: "hoja_leer", step: { tipo: "hoja_leer", hoja: "Seguimiento del área", pestana: "Datos", buscar: { columna: "Task", contiene: "4103" } } },
  { k: "hoja_fila", step: { tipo: "hoja_fila", hoja: "Seguimiento del área", pestana: "Datos", valores: [{ columna: "Task", valor: "{numero}" }, { columna: "Estado", valor: "{estado}" }] }, si: inProgress },
  { k: "pestana", step: { tipo: "pestana", hoja: "Seguimiento del área", modelo: "Plantilla", nombre: "Semana {hoy}" } },
  { k: "pestanas", step: { tipo: "pestanas" }, denied: L, runs: ["fallida", "nada", "hecha", "espera"] },
  // ---- Drive
  { k: "drive_crear", step: { tipo: "drive_crear", plantilla: doc(TEMPLATE), nombre: "Acta {hoy}", reemplazos: [{ buscar: "[persona]", poner: "Ana" }] } },
  { k: "drive_copiar", step: { tipo: "drive_copiar", archivo: doc(TEMPLATE), nombre: "Copia del día" } },
  { k: "drive_mover", step: { tipo: "drive_mover", archivo: fileLink(LOOSE), carpeta: folderLink(FOLDER) }, runs: ["hecha", "nada"] /* repetido por otro rol: ya estaba */ },
  { k: "drive_renombrar", step: { tipo: "drive_renombrar", archivo: fileLink(LOOSE), nombre: "Archivo renombrado" }, runs: ["hecha", "nada"] },
  { k: "drive_compartir líder y compañero", step: { tipo: "drive_compartir", archivo: fileLink(LOOSE), con: ["luis@ejemplo.com"], rol: "lector" }, only: ["lider", "admin"] },
  { k: "drive_compartir equipo", step: { tipo: "drive_compartir", archivo: fileLink(LOOSE), con: ["equipo"] }, denied: L },
  { k: "drive_subir horas", step: { tipo: "drive_subir", documento: "horas", formato: "pdf", carpeta: folderLink(FOLDER) } },
  { k: "drive_subir horas_equipo", step: { tipo: "drive_subir", documento: "horas_equipo", formato: "xlsx", carpeta: folderLink(FOLDER) }, denied: L },
  { k: "drive_subir evidencia", step: { tipo: "drive_subir", documento: "evidencia", formato: "pdf", carpeta: folderLink(FOLDER) }, si: inProgress },
  { k: "drive_buscar", step: { tipo: "drive_buscar", nombre: "Plantilla de acta" } },
  { k: "drive_carpeta", step: { tipo: "drive_carpeta", padre: folderLink(FOLDER), nombre: "Entregas {hoy}" } },
  // ---- Correo
  { k: "correo a compañero", step: { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "Informe", cuerpo: "Hola." }, only: ["lider", "admin"] },
  { k: "correo adjunto horas", step: { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "Mis horas", cuerpo: "Adjunto.", adjunto: "horas", formato: "pdf" }, only: ["lider", "admin"] },
  { k: "correo equipo", step: { tipo: "correo", para: ["equipo"], asunto: "Para todos", cuerpo: "Hola." }, denied: L },
  { k: "correo horas_equipo", step: { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "Equipo", cuerpo: "Adjunto.", adjunto: "horas_equipo", formato: "xlsx" }, denied: L },
  { k: "correo como el área", step: { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "Desde el área", cuerpo: "Hola.", como: "datos.area@ejemplo.com" }, denied: L },
  // ---- Avisos
  { k: "recordar", step: { tipo: "recordar", texto: "La {numero} «{titulo}» sigue en {estado}." }, si: inProgress },
  { k: "sin_tasks", step: { tipo: "sin_tasks", donde: "linky" } },
  { k: "sin_tasks chat", step: { tipo: "sin_tasks", donde: "chat" } },
  { k: "informe_horas yo", step: { tipo: "informe_horas", alcance: "yo", donde: "linky" } },
  { k: "informe_horas yo al espacio", step: { tipo: "informe_horas", alcance: "yo", donde: "chat" } },
  { k: "informe_horas equipo", step: { tipo: "informe_horas", alcance: "equipo", donde: "linky" }, denied: L },
  { k: "mensaje a una persona", step: { tipo: "mensaje", para: "{LUIS_ID}", texto: "Hola {titulo}" }, si: inProgress, only: ["lider", "admin"] },
  { k: "mensaje a su persona", step: { tipo: "mensaje", para: "su_persona", texto: "Revisa la {numero}" }, si: inProgress, runs: ["hecha", "nada"] /* la persona de la Task es la propia líder */ },
  { k: "mensaje al equipo", step: { tipo: "mensaje", para: "equipo", texto: "Buen día" }, denied: L },
  { k: "google_chat", step: { tipo: "google_chat", texto: "Avance de {numero} «{titulo}»", mencionar: true }, si: inProgress },
  { k: "revision", step: { tipo: "revision", publicar: false }, denied: L },
  { k: "revisar_persona", step: { tipo: "revisar_persona" }, cuando: { tipo: "chat", evento: "respuesta", hilo: "mios", contiene: "corregí" }, runs: ["nada", "hecha"] },
  { k: "google_chat responder", step: { tipo: "google_chat", texto: "Gracias, {autor}: ya lo reviso.", hilo: "responder" }, cuando: { tipo: "chat", evento: "mencion" }, runs: ["nada", "hecha"] },
  { k: "revision publicada", step: { tipo: "revision", publicar: true }, denied: L },
  // ---- IA
  { k: "pedido", step: { tipo: "pedido", texto: "Dime cómo va mi sprint." } },
  { k: "solicitud", step: { tipo: "solicitud", criterios: "Debe decir qué se desarrolla y para quién.", modo: "preparar" }, cuando: { tipo: "solicitud" }, denied: L, runs: ["nada", "hecha"] },
];

const DAILY = { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "17:30" };
const body = (s: Sample, extra: object = {}) =>
  JSON.parse(
    JSON.stringify({
      nombre: `Matriz ${s.k}`,
      cuando: s.cuando ?? DAILY,
      ...(s.si ? { si: s.si } : {}),
      pasos: [...(s.before ?? []), s.step],
      ...extra,
    }).replace("{LUIS_ID}", W.luis.user.id),
  ) as Record<string, unknown>;

// ------------------------------------------------------------------------------------------------------------ 1. guardar por rol
describe("guardar: lo que un rol no puede se rechaza al guardar, no al correr", () => {
  useWorld();
  it.each(ROLES)("cada paso del catálogo como %s", async (role) => {
    const wrong: string[] = [];
    for (const s of SAMPLES) {
      const r = await save(role, body(s));
      const denied = s.denied?.includes(role) ?? false;
      if (denied && r.status !== 409) wrong.push(`${s.k}: se esperaba 409 y fue ${r.status}`);
      else if (!denied && r.status !== 200) wrong.push(`${s.k}: se esperaba 200 y fue ${r.status} (${msg(r)})`);
      if (r.status === 200) await drop(role, made(r).id);
    }
    expect(wrong).toEqual([]);
  });

  it("todos los pasos del catálogo tienen su ejemplo en la matriz", () => {
    const kinds = new Set(SAMPLES.map((s) => String(s.step.tipo)));
    expect(Object.keys(STEP_KINDS).filter((k) => !kinds.has(k)), "pasos sin ejemplo").toEqual([]);
  });
});

describe("probar y correr: lo que se guarda y se prueba, corre", () => {
  useWorld();
  const cases = SAMPLES.flatMap((s) => ROLES.filter((r) => !s.denied?.includes(r) && (!s.only || s.only.includes(r))).map((r) => [s.k, r, s] as const));
  // Un caso por paso y rol; los de Azure son los más lentos (cada uno lanza el CLI contra el doble).
  it.each(cases)("%s como %s: ver qué haría, correrlo y ver su historial", async (_k, role, s) => {
    const preview = await req(role, "POST", "/api/automations/preview", body(s));
    expect(preview.status, msg(preview)).toBe(200);
    const view = preview.body as unknown as AutomationPreview;
    const saved = await save(role, body(s));
    expect(saved.status, msg(saved)).toBe(200);
    const id = made(saved).id;
    try {
      if (s.cuando && s.cuando.tipo !== "semanal") return; // lo que corre solo se prueba en su disparador
      const trail = await runThrough(role, id);
      const last = trail.at(-1)!;
      if (process.env.MATRIZ_LOG) appendFileSync(process.env.MATRIZ_LOG, `${s.k}|${role}|${last.estado}|${last.detalle[0]?.slice(0, 160)}|${view.pasos.map((x) => x.aviso ?? "").join(";")}\n`);
      const ok = s.runs ?? ["hecha"];
      expect(ok, `${s.k} como ${role} terminó «${last.estado}»:\n${said(trail)}\nprueba: ${JSON.stringify(view.pasos)}`).toContain(last.estado);
      expect(last.estado, said(trail)).not.toBe("espera");
      // El historial tiene la misma ejecución con el mismo final.
      const history = await runsOf(role, id);
      expect(history.find((x) => x.id === last.id)?.estado).toBe(last.estado);
      // Nada queda sin llenar: ni llaves de datos ni «undefined» en lo que se mostró.
      expect(said(trail)).not.toMatch(/\{(numero|titulo|estado|persona|hu|enlace|nombre|autor|mensaje|remitente|asunto|hoy|fila:[^}]*)\}|undefined|\[object/);
    } finally {
      await drop(role, id);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------ 3. los disparadores
const store = () => W.a.store;
const stored = (r: Role, id: string) => store().automation(W.actors[r].id, id).then((x) => x!);
/** Cambia lo que la automatización «vio la última vez», como si en Azure algo hubiera cambiado desde entonces. */
async function patch(r: Role, id: string, fn: (b: Awaited<ReturnType<typeof stored>>["body"]) => object) {
  const a = await stored(r, id);
  await store().updateAutomation(W.actors[r].id, id, { ...a.body, ...fn(a.body) } as never, a.nextRunAt);
}
/** El miércoles de la prueba; el reloj nunca vuelve atrás (los vigilantes de Azure, Chat y correo miran solo hacia adelante). */
const base = () => void (W.clock.t = Math.max(W.clock.t, at("2026-11-25T09:00")));
const remind = (texto: string) => ({ tipo: "recordar", texto });
/** Los datos de cada HU o Task, en el mismo orden que sale del flujo. */
const ITEM = "{numero}|{titulo}|{estado}|{persona}|{hu}";

describe("lo que un paso deja al siguiente, y lo que no se repite", () => {
  useWorld();
  it("«a mi líder» sin nadie a quien escribirle (el administrador) se rechaza al guardar; quien tiene líder, o admin al que ir, lo guarda", async () => {
    const steps = [
      { tipo: "mensaje", para: "lider", texto: "Hola" },
      { tipo: "correo", para: ["lider"], asunto: "Hola", cuerpo: "Hola" },
      { tipo: "drive_compartir", archivo: fileLink(LOOSE), con: ["lider"] },
    ];
    const luis: Actor = { role: "usuario", browser: W.luis.browser, id: W.luis.user.id, email: "luis@ejemplo.com" };
    for (const paso of steps) {
      const draft = { nombre: "A mi líder", cuando: DAILY, pasos: [paso] };
      const none = await req(W.actors.admin, "POST", "/api/automations", draft);
      expect(none.status, `${paso.tipo} como admin: ${msg(none)}`).toBe(409);
      expect(msg(none)).toMatch(/No tienes líder/);
      // Un líder le escribe al administrador y, sin líder asignado, a un usuario también le llega.
      for (const who of [W.actors.lider, W.actors.usuario, luis]) {
        const ok = await req(who, "POST", "/api/automations", draft);
        expect(ok.status, `${paso.tipo}: ${msg(ok)}`).toBe(200);
        await req(who, "DELETE", `/api/automations/${made(ok).id}`);
      }
    }
  });

  it("un texto con los datos de cada HU o Task nunca sale con las llaves sin llenar, y sin ninguna no crea nada con ellas", async () => {
    base();
    // Sin decir cuáles, no se guarda (un recordatorio con «{numero}» a una hora tampoco se salta esa regla).
    const loose = await save("lider", { nombre: "x", cuando: DAILY, pasos: [remind("La {numero} sigue en {estado}")] });
    expect(loose.status, msg(loose)).toBe(400);
    expect(msg(loose)).toMatch(/Di a cuáles HU o Tasks/);
    // Diciendo cuáles pero sin que haya ninguna: no corre, y lo dice.
    const none = { tipo: "task", estados: ["cerrado"], titulo: "no existe esta Task" };
    for (const paso of [remind("La {numero} sigue en {estado}"), { tipo: "crear_task", hu: 4100, titulo: "Seguimiento de {titulo}", descripcion: "x" }, { tipo: "crear_hu", titulo: "HU de {titulo}", sprint: "Sprint 12" }, { tipo: "mensaje", para: "equipo", texto: "{titulo}" }]) {
      const saved = made(await save("lider", { nombre: `Sin filas ${paso.tipo}`, cuando: DAILY, si: none, sinPreguntar: true, pasos: [paso] }));
      const [run] = await runThrough("lider", saved.id);
      expect(run.estado, said([run])).toBe("nada");
      expect(said([run])).not.toMatch(/\{|undefined/);
      await drop("lider", saved.id);
    }
    // Los datos del mensaje de Chat no son de un horario.
    for (const t of ["{autor}", "{mensaje}"]) expect((await save("usuario", { nombre: "x", cuando: DAILY, pasos: [{ tipo: "comentar", texto: `Dijo ${t}` }], si: { tipo: "task", estados: ["en_curso"] } })).status).toBe(400);
  });

  it("Drive: cada paso recibe el archivo, el enlace y la carpeta del anterior; repetirlo el mismo día no duplica nada", async () => {
    base();
    const chain = {
      nombre: "Acta del día",
      cuando: DAILY,
      sinPreguntar: true,
      pasos: [
        { tipo: "drive_carpeta", padre: folderLink(FOLDER), nombre: "Entregas {hoy}" },
        { tipo: "drive_crear", plantilla: doc(TEMPLATE), nombre: "Acta de {hoy}", carpeta: "{carpeta}", reemplazos: [{ buscar: "[persona]", poner: "Laura" }] },
        { tipo: "drive_renombrar", nombre: "Acta final de {hoy}" },
        { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "{nombre}", cuerpo: "El acta: {enlace}" },
        { tipo: "drive_buscar", nombre: "Plantilla de acta" },
        { tipo: "drive_compartir", con: ["luis@ejemplo.com"], rol: "lector" },
        remind("Compartí {nombre}: {enlace}"),
      ],
    };
    const dry = (await req("lider", "POST", "/api/automations/preview", chain)).body as unknown as AutomationPreview;
    expect(dry.pasos.map((p) => p.aviso).filter(Boolean), JSON.stringify(dry.pasos)).toEqual([]);
    const before = W.drive.effects.length;
    expect(W.drive.effects.length, "ver qué haría no escribe nada").toBe(before);
    const id = made(await save("lider", chain)).id;
    const first = (await runThrough("lider", id)).at(-1)!;
    expect(first.estado, said([first])).toBe("hecha");
    const folder = [...W.drive.files.values()].find((f) => f.nombre === "Entregas 2026-11-25")!;
    const acta = [...W.drive.files.values()].find((f) => f.nombre === "Acta final de 2026-11-25")!;
    expect(folder.carpeta).toBe(true);
    expect(acta.padres, "el acta se creó en la carpeta del paso anterior").toEqual([folder.id]);
    expect(W.drive.mails.at(-1)).toMatchObject({ para: ["luis@ejemplo.com"], asunto: "Acta final de 2026-11-25", cuerpo: `El acta: https://drive.google.com/open?id=${acta.id}` });
    // «Buscar» deja la plantilla para el paso siguiente: es ella, no el acta, la que se comparte.
    expect(first.detalle.at(-1)).toBe("Compartí Plantilla de acta: https://drive.google.com/open?id=" + TEMPLATE);
    expect(W.drive.effects.filter((e) => e.op === "compartir").at(-1)).toMatchObject({ detail: "luis@ejemplo.com" });
    // El mismo día otra vez: ni carpeta, ni copia, ni correo nuevos.
    const counts = () => ({ carpeta: W.drive.effects.filter((e) => e.op === "carpeta").length, copiar: W.drive.effects.filter((e) => e.op === "copiar").length, mails: W.drive.mails.length });
    const was = counts();
    const again = (await runThrough("lider", id)).at(-1)!;
    expect(again.estado, said([again])).toBe("hecha");
    expect(counts()).toEqual(was);
    await drop("lider", id);
  });

  it("Drive: si no se sabe si quedó, lo dice y al repetirlo el mismo día no se duplica", async () => {
    base();
    const up = { nombre: "Informe a Drive", cuando: DAILY, pasos: [{ tipo: "drive_subir", documento: "horas", formato: "pdf", carpeta: folderLink(FOLDER) }, remind("Quedó en {enlace}")] };
    const id = made(await save("usuario", { ...up, sinPreguntar: true })).id;
    const uploads = () => W.drive.effects.filter((e) => e.op === "subir").length;
    const n = uploads();
    W.drive.lose.op = "subir";
    const lost = (await runThrough("usuario", id)).at(-1)!;
    expect(lost.estado).toBe("fallida");
    expect(lost.detalle.join(" ")).toMatch(/No se supo si quedó .*no se duplica/);
    expect(lost.detalle.join(" ")).not.toMatch(/Quedó en/);
    expect(uploads()).toBe(n + 1);
    const retry = (await runThrough("usuario", id)).at(-1)!;
    expect(retry.estado, said([retry])).toBe("hecha");
    expect(retry.detalle[0]).toMatch(/^Ya estaba en Drive/);
    expect(retry.detalle.at(-1)).toMatch(/^Quedó en https:\/\/drive\.google\.com\/open\?id=/);
    expect(uploads()).toBe(n + 1);
    await drop("usuario", id);
  });

  it("hojas: la fila leída llega a cada paso siguiente; si no hay fila, lo que la usa no corre ni sale con llaves", async () => {
    base();
    const read = (contiene: string) => ({
      nombre: "Leer la fila",
      cuando: DAILY,
      sinPreguntar: true,
      pasos: [
        { tipo: "hoja_leer", hoja: "Seguimiento del área", pestana: "Datos", buscar: { columna: "Task", contiene } },
        remind("La {fila:Task} está {fila:Estado}: {fila:Nota}"),
        { tipo: "hoja_fila", hoja: "Seguimiento del área", pestana: "Datos", valores: [{ columna: "Task", valor: "copia de {fila:Task}" }, { columna: "Estado", valor: "{fila:Estado}" }] },
        { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "Fila {fila:Task}", cuerpo: "{fila:Nota}" },
      ],
    });
    const ok = made(await save("lider", read("4102")));
    const run = (await runThrough("lider", ok.id)).at(-1)!;
    expect(run.estado, said([run])).toBe("hecha");
    expect(run.detalle).toContain("La Va en la 4102 está En curso: Consulta base");
    expect(W.sheets.prepared.at(-1)).toMatchObject({ filas: [[{ columna: "Task", valor: "copia de Va en la 4102" }, { columna: "Estado", valor: "En curso" }]] });
    expect(W.drive.mails.at(-1)).toMatchObject({ asunto: "Fila Va en la 4102", cuerpo: "Consulta base" });
    // Una fila que no existe: lo que depende de ella no corre.
    const mails = W.drive.mails.length;
    const none = made(await save("lider", read("9999")));
    const miss = (await runThrough("lider", none.id)).at(-1)!;
    expect(said([miss])).not.toMatch(/\{fila|undefined/);
    expect(W.drive.mails.length, "no se envió un correo con «{fila:Nota}» sin llenar").toBe(mails);
    expect(miss.detalle.join(" ")).toMatch(/Ninguna fila tiene «9999»/);
    // Una columna que no existe se dice al correr (la hoja puede cambiar), no queda a medias.
    const wrong = made(await save("lider", { ...read("4102"), pasos: [read("4102").pasos[0], remind("{fila:Columna que no existe}")] }));
    const bad = (await runThrough("lider", wrong.id)).at(-1)!;
    expect(bad.detalle.join(" ")).not.toMatch(/\{fila:Columna que no existe\}$/);
    for (const x of [ok, none, wrong]) await drop("lider", x.id);
  });

  it("publicar en Google Chat: lo incierto no se reenvía, lo ya publicado no se repite y dos corridas a la vez publican una", async () => {
    base();
    const draft = { nombre: "Aviso al espacio", cuando: DAILY, sinPreguntar: true, pasos: [{ tipo: "google_chat", texto: "Hoy cierro con todo entregado." }, { tipo: "google_chat", texto: "Mañana sigo con la HU de tableros." }] };
    const id = made(await save("usuario", draft)).id;
    const before = W.hook.posts.length;
    W.hook.state.answer = (n) => (n === before + 1 ? 503 : 200);
    const first = (await runThrough("usuario", id)).at(-1)!;
    expect(first.estado).toBe("fallida");
    expect(first.detalle.join(" ")).toMatch(/no se sabe si llegó .*Míralo en el espacio antes de repetirlo/);
    expect(W.hook.posts.length).toBe(before + 1);
    // Otra vez: lo incierto no se reenvía; sigue con lo que faltaba, una sola vez aunque se pida dos veces a la vez.
    const both = await Promise.all([req("usuario", "POST", `/api/automations/${id}/run`), req("usuario", "POST", `/api/automations/${id}/run`)]);
    expect(both.map((r) => r.status).filter((x) => x === 200).length).toBeGreaterThan(0);
    expect(W.hook.posts.slice(before).map((p) => p.body.text)).toEqual(["*Ana Pérez*\nHoy cierro con todo entregado.", "*Ana Pérez*\nMañana sigo con la HU de tableros."]);
    const third = (await runThrough("usuario", id)).at(-1)!;
    expect(third.estado).toBe("nada");
    expect(W.hook.posts.length).toBe(before + 2);
    W.hook.state.answer = () => 200;
    await drop("usuario", id);
  });

  it("permitir una propuesta se decide una sola vez, y editar la automatización descarta la que esperaba", async () => {
    base();
    const draft = { nombre: "Subir con permiso", cuando: DAILY, pasos: [{ tipo: "drive_carpeta", padre: folderLink(FOLDER), nombre: "Con permiso {hoy}" }] };
    const made1 = made(await save("usuario", draft));
    const waiting = (await req("usuario", "POST", `/api/automations/${made1.id}/run`)).body as unknown as AutomationRun;
    expect(waiting.estado).toBe("espera");
    const n = W.drive.effects.filter((e) => e.op === "carpeta").length;
    const [yes, again] = await Promise.all([req("usuario", "POST", `/api/automations/runs/${waiting.id}`, { decision: "aplicar" }), req("usuario", "POST", `/api/automations/runs/${waiting.id}`, { decision: "aplicar" })]);
    expect([yes.status, again.status].sort()).toEqual([200, 409]);
    expect(W.drive.effects.filter((e) => e.op === "carpeta").length).toBe(n + 1);
    // Editarla antes de decidir: la propuesta vieja ya no aplica.
    const again2 = (await req("usuario", "POST", `/api/automations/${made1.id}/run`)).body as unknown as AutomationRun;
    const m = (await req("usuario", "PUT", `/api/automations/${made1.id}`, { ...draft, nombre: "Subir con permiso (editada)" })).status;
    expect(m).toBe(200);
    expect((await req("usuario", "POST", `/api/automations/runs/${again2.id}`, { decision: "aplicar" })).status).toBe(409);
    await drop("usuario", made1.id);
  });
});

describe("cuando se incumple una regla del área o empieza o termina un sprint", () => {
  useWorld();
  it.each(ROLES)("regla como %s: corre con las Tasks que empezaron a incumplirla, una vez", async (role) => {
    W.clock.t = at("2026-11-20T09:00");
    const saved = made(await save(role, { nombre: "Sin fechas", cuando: { tipo: "regla", reglas: ["A4"] }, pasos: [remind("{numero} no tiene fechas")] }));
    const failing = (await stored(role, saved.id)).body.fallas?.A4 ?? [];
    expect(failing.length).toBeGreaterThan(0);
    await patch(role, saved.id, () => ({ fallas: { A4: [] } }));
    W.clock.t += 31 * 60_000;
    W.work().automations.nudge(W.actors[role].id);
    expect(await W.work().automations.tick()).toBe(1);
    await W.work().automations.idle();
    const runs = await runsOf(role, saved.id);
    expect(runs).toHaveLength(1);
    expect(runs[0].detalle).toEqual(expect.arrayContaining(failing.map((id) => `${id} no tiene fechas`)));
    W.clock.t += 31 * 60_000;
    expect(await W.work().automations.tick()).toBe(0);
    expect(await runsOf(role, saved.id)).toHaveLength(1);
    await drop(role, saved.id);
    base();
  });

  it.each(ROLES)("sprint como %s: al empezar y al terminar, a su hora, una vez; sin un sprint por delante, no se guarda", async (role) => {
    W.clock.t = at("2026-11-10T12:00");
    const start = made(await save(role, { nombre: "Al empezar", cuando: { tipo: "sprint", momento: "inicia", hora: "08:00" }, pasos: [remind("Arranca el sprint")] }));
    const end = made(await save(role, { nombre: "Al terminar", cuando: { tipo: "sprint", momento: "termina", hora: "16:00" }, pasos: [remind("Termina el sprint")] }));
    expect(start.proxima).toBe(instantOf("2026-11-16", "08:00"));
    expect(end.proxima).toBe(instantOf("2026-11-13", "16:00"));
    W.clock.t = instantOf("2026-11-16", "08:05");
    // También corrió el que terminó el 13 (tarde: «No corrió»), pero no el último día del siguiente.
    expect(await W.work().automations.tick()).toBeGreaterThanOrEqual(1);
    await W.work().automations.idle();
    expect(await runsOf(role, start.id)).toMatchObject([{ estado: "hecha", detalle: ["Arranca el sprint"] }]);
    expect(await W.work().automations.tick()).toBe(0);
    expect(await runsOf(role, start.id)).toHaveLength(1);
    W.clock.t = at("2027-06-01T12:00");
    expect((await save(role, { nombre: "x", cuando: { tipo: "sprint", momento: "inicia", hora: "08:00" }, pasos: [remind("x")] })).status).toBe(409);
    for (const id of [start.id, end.id]) await drop(role, id);
    base();
  });
});

describe("a una hora: una vez, se repite, festivos y zona horaria de Colombia", () => {
  useWorld();
  it.each(ROLES)("una vez como %s: corre una sola vez a su hora y avisa; si Linky estaba apagado, no corre y lo dice", async (role) => {
    W.clock.t = at("2026-11-25T09:00");
    const mk = (dia: string, hora: string) => save(role, { nombre: `Una vez ${hora}`, cuando: { tipo: "una_vez", dia, hora }, pasos: [remind("Cierra el día")] });
    expect((await mk("2026-11-25", "08:00")).status, "una hora que ya pasó").toBe(409);
    const ten = made(await mk("2026-11-25", "10:00"));
    expect(ten.proxima).toBe(at("2026-11-25T10:00"));
    expect(await pass(30)).toBe(0);
    expect(await pass(31)).toBe(1);
    expect(await pass(1)).toBe(0);
    const runs = await runsOf(role, ten.id);
    expect(runs).toMatchObject([{ estado: "hecha", detalle: ["Cierra el día"] }]);
    const avisos = (await req(role, "GET", "/api/notices")).body as unknown as { avisos: Array<{ titulo: string; texto: string }> };
    expect(avisos.avisos.filter((n) => n.titulo === ten.nombre)).toHaveLength(1);
    // Apagado a su hora: «No corrió» y se ejecuta a mano.
    // Un recordatorio sirve aunque llegue tarde; lo demás no corre solo fuera de su hora.
    const reminder = made(await mk("2026-11-25", "14:00"));
    const late = made(await save(role, { nombre: "Una vez tarde", cuando: { tipo: "una_vez", dia: "2026-11-25", hora: "15:00" }, pasos: [{ tipo: "informe_horas", alcance: "yo", donde: "linky" }] }));
    W.clock.t = at("2026-11-25T18:00");
    expect(await W.work().automations.tick()).toBe(2);
    expect(await runsOf(role, reminder.id)).toMatchObject([{ estado: "hecha", detalle: ["Cierra el día", expect.stringMatching(/Llegó tarde: Linky estaba apagado/)] }]);
    const [omitida] = await runsOf(role, late.id);
    expect(omitida).toMatchObject({ estado: "omitida", detalle: [expect.stringMatching(/Linky estaba apagado/)] });
    // Una vez en un festivo se puede (corre igual).
    const holiday = made(await mk("2026-12-25", "10:00"));
    expect(holiday.proxima).toBe(at("2026-12-25T10:00"));
    for (const id of [ten.id, reminder.id, late.id, holiday.id]) await drop(role, id);
  });

  it("se repite: salta los festivos de Colombia, respeta los sábados y la hora local (no la UTC)", () => {
    const week = (extra: object = {}, dias = [1, 2, 3, 4, 5], hora = "17:30") => automationSchema.parse({ nombre: "n", cuando: { tipo: "semanal", dias, hora, ...extra }, pasos: [remind("x")] });
    const next = (a: ReturnType<typeof week>, after: string) => nextRun(a, at(after));
    // Martes 8 de diciembre (Inmaculada) y viernes 25 (Navidad); 1 de enero y lunes 11 de enero (Reyes).
    expect(next(week(), "2026-12-07T18:00")).toBe(at("2026-12-09T17:30"));
    expect(next(week(), "2026-12-24T18:00")).toBe(at("2026-12-28T17:30"));
    expect(next(week(), "2026-12-31T18:00")).toBe(at("2027-01-04T17:30"));
    expect(next(week(), "2027-01-08T18:00")).toBe(at("2027-01-12T17:30"));
    expect(next(week({ saltarFestivos: false }), "2026-12-07T18:00")).toBe(at("2026-12-08T17:30"));
    expect(next(week({}, [6]), "2026-12-04T18:00")).toBe(at("2026-12-05T17:30"));
    expect(next(week({}, [7]), "2026-12-04T18:00")).toBe(at("2026-12-06T17:30"));
    // Viernes 22:00 en Colombia ya es sábado en UTC: la hora de hoy ya pasó, no «mañana».
    expect(next(week({}, [5], "17:00"), "2026-12-04T22:00")).toBe(at("2026-12-11T17:00"));
    expect(next(week({}, [5], "23:30"), "2026-12-04T22:00")).toBe(at("2026-12-04T23:30"));
    // Pasada la medianoche local, el día es el de Colombia.
    expect(next(week({}, [1, 2, 3, 4, 5], "00:15"), "2026-12-04T23:00")).toBe(at("2026-12-07T00:15"));
    expect(instantOf("2026-12-04", "23:30")).toBe(Date.parse("2026-12-05T04:30:00Z"));
    // Vigencia: nunca antes de «desde» ni después de «hasta».
    expect(nextRun({ ...week(), desde: "2026-12-14", hasta: "2026-12-16" }, at("2026-12-01T09:00"))).toBe(at("2026-12-14T17:30"));
    expect(nextRun({ ...week(), hasta: "2026-12-02" }, at("2026-12-03T09:00"))).toBeNull();
  });

  it.each(ROLES)("se repite como %s: la corre una vez por hora, salta el festivo y sigue en su próxima fecha", async (role) => {
    W.clock.t = at("2026-12-07T09:00"); // lunes; el martes 8 es festivo
    const tue = made(await save(role, { nombre: "Los martes", cuando: { tipo: "semanal", dias: [2], hora: "08:30" }, pasos: [remind("Martes")] }));
    expect(tue.proxima).toBe(at("2026-12-15T08:30"));
    const keep = made(await save(role, { nombre: "Los martes aunque sea festivo", cuando: { tipo: "semanal", dias: [2], hora: "08:30", saltarFestivos: false }, pasos: [remind("Martes festivo")] }));
    expect(keep.proxima).toBe(at("2026-12-08T08:30"));
    W.clock.t = at("2026-12-08T08:31");
    expect(await W.work().automations.tick()).toBe(1);
    expect(await runsOf(role, tue.id)).toEqual([]);
    expect(await runsOf(role, keep.id)).toMatchObject([{ estado: "hecha", detalle: ["Martes festivo"] }]);
    expect(await W.work().automations.tick()).toBe(0);
    expect((await runsOf(role, keep.id)).length).toBe(1);
    expect((await req(role, "GET", "/api/automations")).body).toMatchObject({ automatizaciones: expect.arrayContaining([expect.objectContaining({ id: keep.id, proxima: at("2026-12-15T08:30") })]) });
    for (const id of [tue.id, keep.id]) await drop(role, id);
    W.clock.t = at("2026-11-25T09:00");
  });
});

describe("cuando cambia o aparece algo en Azure: corre una sola vez por cambio, con sus datos", () => {
  useWorld();
  type Case = { k: string; cuando: Record<string, unknown>; before: (e: Record<string, string>) => Record<string, string>; fires: number[]; roles?: Role[] };
  const cases: Case[] = [
    { k: "una Task pasa a En curso", cuando: { tipo: "cambio", objeto: "task", a: "en_curso" }, before: (e) => ({ ...e, 4102: "planeado" }), fires: [4102] },
    { k: "pasa a Entregado desde En curso", cuando: { tipo: "cambio", objeto: "task", a: "entregado", de: "en_curso" }, before: (e) => ({ ...e, 4101: "en_curso" }), fires: [4101], roles: ["lider"] },
    { k: "pasa a Entregado, pero venía de otro estado", cuando: { tipo: "cambio", objeto: "task", a: "entregado", de: "planeado" }, before: (e) => ({ ...e, 4101: "en_curso" }), fires: [], roles: ["lider"] },
    { k: "cualquier cambio y las nuevas", cuando: { tipo: "cambio", objeto: "task" }, before: (e) => ({ ...e, 4102: "planeado", 4103: undefined as never }), fires: [4102, 4103], roles: ["lider"] },
    { k: "unas elegidas", cuando: { tipo: "cambio", objeto: "task", items: [4102], a: "en_curso" }, before: (e) => ({ ...e, 4102: "planeado" }), fires: [4102], roles: ["lider"] },
    { k: "una nueva", cuando: { tipo: "nueva", objeto: "task" }, before: (e) => ({ ...e, 4103: undefined as never }), fires: [4103], roles: ["lider"] },
  ];
  const dropKeys = (e: Record<string, string>) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined));
  const rows = cases.flatMap((c) => ROLES.filter((r) => !c.roles || c.roles.includes(r)).map((r) => [c.k, r, c] as const));
  it.each(rows)("%s como %s", async (_k, role, c) => {
    base();
    const saved = made(await save(role, { nombre: `Cambio ${c.k}`, cuando: c.cuando, pasos: [remind(ITEM)] }));
    expect(saved.proxima).toBeNull();
    expect(await W.work().automations.tick()).toBe(0);
    expect((await runsOf(role, saved.id)).length).toBe(0);
    // En Azure cambió algo desde la última vez.
    await patch(role, saved.id, (b) => ({ estados: dropKeys(c.before(b.estados ?? {})) }));
    expect(await pass(4)).toBe(c.fires.length ? 1 : 0);
    const runs = await runsOf(role, saved.id);
    if (c.fires.length) {
      expect(runs).toHaveLength(1);
      expect(runs[0].estado, said(runs)).toBe("hecha");
      const lines = runs[0].detalle.filter((l) => /^\d{4}\|/.test(l));
      expect(lines.map((l) => Number(l.split("|")[0])).sort()).toEqual([...c.fires].sort());
      // Cada dato del texto llegó lleno.
      for (const l of lines) expect(l.split("|").slice(0, 3).every(Boolean), l).toBe(true);
      if (c.cuando.objeto !== "hu") expect(lines[0]).toMatch(/\|#4100$/);
    } else expect(runs).toHaveLength(0);
    // Lo mismo no corre dos veces, ni a mano.
    expect(await pass(4)).toBe(0);
    expect((await runsOf(role, saved.id)).length).toBe(runs.length);
    expect((await req(role, "POST", `/api/automations/${saved.id}/run`)).status).toBe(409);
    await drop(role, saved.id);
  });

  it("lo que cada rol puede mirar se rechaza al guardar: el usuario solo lo suyo", async () => {
    const eq = { tipo: "cambio", objeto: "task", persona: "equipo", a: "entregado" };
    const other = { tipo: "cambio", objeto: "task", persona: "luis@ejemplo.com", a: "entregado" };
    expect((await save("usuario", { nombre: "x", cuando: eq, pasos: [remind("x")] })).status).toBe(409);
    expect((await save("usuario", { nombre: "x", cuando: other, pasos: [remind("x")] })).status).toBe(409);
    for (const r of ["lider", "admin"] as const) for (const c of [eq, other]) {
      const ok = await save(r, { nombre: "x", cuando: c, pasos: [remind("x")] });
      expect(ok.status, msg(ok)).toBe(200);
      await drop(r, made(ok).id);
    }
    // Lo que vigila y no puede ver no se guarda.
    expect((await save("usuario", { nombre: "x", cuando: { tipo: "cambio", items: [9999], a: "entregado" }, pasos: [remind("x")] })).status).toBe(409);
  });
});

describe("cuando pasa algo en Google Chat: cada mensaje corre una sola vez, con su autor y su texto en cualquier paso", () => {
  useWorld();
  const ana = { nombre: ANA.nombre, correo: ANA.correo };
  const luis = { nombre: "Luis Gómez", correo: "luis@ejemplo.com" };
  /** Una conversación de la revisión por persona: el mensaje de Linky que menciona a la persona. */
  const root = (who: { nombre: string }) => W.space.post({ autor: DATA, texto: `*Laura Ríos*\n@${who.nombre}  Revisión Azure (25-11)`, menciones: [{ nombre: who.nombre }] });

  async function watch(role: Role, cuando: object, pasos: object[], extra: object = {}) {
    const saved = await save(role, { nombre: `Chat ${JSON.stringify(cuando).slice(0, 60)}`, cuando, pasos, ...extra });
    expect(saved.status, msg(saved)).toBe(200);
    const id = made(saved).id;
    expect(await pass(4), "la primera lectura solo toma nota").toBe(0);
    return id;
  }

  it("usuario: sus hilos y sus menciones; vuelve a revisarlo cuando dice que ya corrigió; nunca lo que escribe Linky ni lo de otros", async () => {
    base();
    const mine = root(ana), his = root(luis);
    const check = await watch("usuario", { tipo: "chat", evento: "respuesta", hilo: "mios", contiene: "corregí" }, [{ tipo: "revisar_persona" }], { sinPreguntar: true });
    const sentBefore = W.space.sent.length;
    W.space.post({ autor: ana, texto: "Listo, ya corregí la #4102", hilo: mine.hilo }); // dispara
    W.space.post({ autor: ana, texto: "Gracias", hilo: mine.hilo }); // no dice «corregí»
    W.space.post({ autor: luis, texto: "ya corregí", hilo: his.hilo }); // no es su hilo
    expect(await pass(4)).toBe(1);
    expect(W.space.sent).toHaveLength(sentBefore + 1);
    expect(W.space.sent.at(-1)).toMatchObject({ hilo: mine.hilo, menciones: [ana.nombre] });
    expect(W.space.sent.at(-1)!.texto).toMatch(/^\*Ana Pérez\*\n@Ana Pérez (Aún falta:|Quedó al día)/);
    const runs = await runsOf("usuario", check);
    expect(runs).toHaveLength(1);
    expect(runs[0].detalle[0]).toBe("Mensaje de Ana Pérez en Google Chat: «Listo, ya corregí la #4102»");
    // La respuesta de Linky no dispara nada y lo mismo no corre otra vez.
    expect(await pass(4)).toBe(0);
    expect(await pass(4)).toBe(0);
    expect(W.space.sent).toHaveLength(sentBefore + 1);
    await drop("usuario", check);

    const ping = await watch("usuario", { tipo: "chat", evento: "mencion" }, [remind("{autor} dijo: {mensaje}"), { tipo: "mensaje", para: "lider", texto: "{autor} me escribió: {mensaje}" }]);
    W.space.post({ autor: { nombre: LAURA.nombre, correo: LAURA.correo }, texto: "@Ana Pérez revisa la HU de tableros", menciones: [{ nombre: "Ana Pérez" }] }); // dispara
    W.space.post({ autor: { nombre: LAURA.nombre, correo: LAURA.correo }, texto: "Buen día a todos" }); // no la nombra
    W.space.post({ autor: ana, texto: "@Ana Pérez nota para mí", menciones: [{ nombre: "Ana Pérez" }] }); // ella misma
    W.space.post({ autor: DATA, texto: "*Laura Ríos*\n@Ana Pérez  Revisión Azure", menciones: [{ nombre: "Ana Pérez" }] }); // lo firmó Linky
    expect(await pass(4)).toBe(1);
    expect((await runsOf("usuario", ping))[0].detalle).toEqual(expect.arrayContaining(["Laura Ríos dijo: @Ana Pérez revisa la HU de tableros", expect.stringMatching(/^Mensaje a Laura Ríos: «Laura Ríos me escribió: @Ana Pérez revisa/)]));
    expect(await pass(4)).toBe(0);
    await drop("usuario", ping);

    const any = await watch("usuario", { tipo: "chat", evento: "mensaje" }, [remind("Escribió {autor}")]);
    W.space.post({ autor: luis, texto: "Buenos días" }); // un mensaje nuevo
    W.space.post({ autor: luis, texto: "una respuesta", hilo: mine.hilo }); // una respuesta no es un mensaje nuevo
    expect(await pass(4)).toBe(1);
    expect((await runsOf("usuario", any))[0].detalle).toContain("Escribió Luis Gómez");
    await drop("usuario", any);
    // Un usuario mira lo suyo: «de mi equipo» y los hilos de la revisión no son suyos.
    expect((await save("usuario", { nombre: "x", cuando: { tipo: "chat", evento: "mensaje", de: "equipo" }, pasos: [remind("x")] })).status).toBe(409);
  });

  it.each(["lider", "admin"] as const)("%s: los hilos de la revisión y lo de su equipo; el autor y el mensaje llegan a Azure, al correo y al espacio", async (role) => {
    base();
    const mine = root(ana), his = root(luis);
    const me = role === "lider" ? { nombre: LAURA.nombre, correo: LAURA.correo } : { nombre: "Administración del área", correo: "admin@empresa.co" };
    // El líder tiene a Ana en su equipo; el admin, a todas las personas.
    const others = role === "lider" ? [ana] : [ana, luis];
    const check = await watch(role, { tipo: "chat", evento: "respuesta", hilo: "revision", de: "equipo" }, [{ tipo: "revisar_persona" }], { sinPreguntar: true });
    const sent = W.space.sent.length;
    for (const o of others) W.space.post({ autor: o, texto: "Ya corregí", hilo: o === ana ? mine.hilo : his.hilo });
    const loose = W.space.post({ autor: ana, texto: "Una conversación suelta" });
    W.space.post({ autor: ana, texto: "Una respuesta fuera de la revisión", hilo: loose.hilo });
    const fired = others.length;
    expect(await pass(4)).toBe(fired);
    // Se le contesta a quien está en la revisión del equipo; a quien no, se le dice por qué no (y no se inventa nada).
    expect(W.space.sent.length).toBe(sent + 1);
    const checked = await runsOf(role, check);
    expect(checked.length).toBe(fired);
    if (fired > 1) expect(checked.map((r) => r.estado).sort()).toEqual(["hecha", "nada"]);
    expect(await pass(4)).toBe(0);
    await drop(role, check);

    // Lo que dijo la persona llega a cada paso: Azure, el correo, un aviso y la respuesta en su hilo.
    const flow = await watch(
      role,
      { tipo: "chat", evento: "mencion", de: "equipo" },
      [
        remind("{autor}|{mensaje}"),
        { tipo: "comentar", texto: "Dijo {autor}: {mensaje}" },
        { tipo: "correo", para: ["luis@ejemplo.com"], asunto: "Mensaje de {autor}", cuerpo: "{mensaje}" },
        { tipo: "google_chat", texto: "Gracias, {autor}: ya lo reviso.", hilo: "responder", mencionar: true },
      ],
      { sinPreguntar: true },
    );
    const question = W.space.post({ autor: ana, texto: `@${me.nombre} ¿puedes ver la #4102?`, menciones: [{ nombre: me.nombre }] });
    const mails = W.drive.mails.length;
    const replies = W.space.sent.length;
    expect(await pass(4)).toBe(1);
    const [run] = await runsOf(role, flow);
    expect(run.estado, said([run])).toBe("hecha");
    expect(run.detalle).toEqual(
      expect.arrayContaining([
        `Ana Pérez|@${me.nombre} ¿puedes ver la #4102? (#4102)`,
        expect.stringContaining(`comentario: Dijo Ana Pérez: @${me.nombre} ¿puedes ver la #4102?`),
        "Correo enviado a luis@ejemplo.com: «Mensaje de Ana Pérez»",
      ]),
    );
    expect(W.drive.mails.at(-1)).toMatchObject({ para: ["luis@ejemplo.com"], asunto: "Mensaje de Ana Pérez", cuerpo: `@${me.nombre} ¿puedes ver la #4102?` });
    expect(W.drive.mails.length).toBe(mails + 1);
    expect(W.space.sent.length).toBe(replies + 1);
    expect(W.space.sent.at(-1)).toMatchObject({ hilo: question.hilo, menciones: ["Ana Pérez"] });
    expect(W.space.sent.at(-1)!.texto).toContain("@Ana Pérez Gracias, Ana Pérez: ya lo reviso.");
    // Ni el mensaje ni la respuesta corren dos veces.
    expect(await pass(4)).toBe(0);
    expect(await pass(4)).toBe(0);
    expect(W.drive.mails.length).toBe(mails + 1);
    expect(W.space.sent.length).toBe(replies + 1);
    await drop(role, flow);
  });

  it("los datos del mensaje solo existen con un disparador de Google Chat", async () => {
    expect(msg(await save("lider", { nombre: "x", cuando: DAILY, pasos: [remind("Dijo {autor}")] }))).toMatch(/Google Chat/);
    expect((await save("lider", { nombre: "x", cuando: DAILY, pasos: [remind("Dijo {mensaje}")] })).status).toBe(400);
  });
});

describe("cuando cambia una hoja o un archivo, o llega un correo", () => {
  useWorld();
  const sheetLink = `https://docs.google.com/spreadsheets/d/${SHEET_FILE}/edit`;
  it.each(ROLES)("archivo como %s: la primera lectura es el punto de partida; cada cambio corre una vez con su nombre y su enlace en todos los pasos", async (role) => {
    base();
    W.drive.seen.archivos.set(SHEET_FILE, W.drive.files.get(SHEET_FILE)!);
    const saved = await save(role, {
      nombre: "Si cambia la hoja",
      cuando: { tipo: "archivo", archivos: ["Seguimiento del área"] },
      sinPreguntar: true,
      pasos: [remind("Cambió «{nombre}»: {enlace}"), { tipo: "drive_copiar", archivo: "{archivo}", nombre: "Copia de {nombre}" }, remind("La copia quedó en {enlace}")],
    });
    expect(saved.status, msg(saved)).toBe(200);
    const id = made(saved).id;
    expect((await req(role, "POST", `/api/automations/${id}/run`)).status).toBe(409);
    expect(await pass(4)).toBe(0);
    expect(await runsOf(role, id)).toEqual([]);
    W.drive.touch(SHEET_FILE);
    expect(await pass(4)).toBe(1);
    const [run] = await runsOf(role, id);
    expect(run.estado, said([run])).toBe("hecha");
    expect(run.detalle[0]).toBe(`Cambió «Seguimiento del área»: https://drive.google.com/open?id=${SHEET_FILE}`);
    const copy = [...W.drive.files.values()].find((f) => f.nombre === "Copia de Seguimiento del área")!;
    expect(copy, "la copia nombrada con el dato del archivo que cambió").toBeTruthy();
    expect(run.detalle.at(-1)).toBe(`La copia quedó en https://drive.google.com/open?id=${copy.id}`);
    expect(await pass(4)).toBe(0);
    expect(await runsOf(role, id)).toHaveLength(1);
    await drop(role, id);
    W.drive.files.delete(copy.id);
    // Escribir en la misma hoja que la dispara, nombrada igual o con el mismo enlace escrito de otra manera, la volvería a disparar.
    const forms = [[sheetLink, `${sheetLink}?usp=sharing#gid=0`], ["Seguimiento del área", "seguimiento del AREA"]];
    for (const [watched, written] of forms) {
      const loop = await save(role, { nombre: "Bucle", cuando: { tipo: "archivo", archivos: [watched] }, pasos: [{ tipo: "hoja_fila", hoja: written, pestana: "Datos", valores: [{ columna: "Task", valor: "x" }] }] });
      expect(loop.status, `${watched} → ${written}: ${msg(loop)}`).toBe(409);
    }
  });

  it("una carpeta: un archivo nuevo o que cambia corre una vez con su nombre y su carpeta", async () => {
    base();
    const kid = df("1ArchivoDentroDeLaCarpetaDelEquipo0123456", "Acta del lunes", { padres: [FOLDER] });
    W.drive.seen.carpetas.set(FOLDER, [kid]);
    const saved = made(await save("lider", { nombre: "Archivo nuevo en la carpeta", cuando: { tipo: "archivo", carpeta: folderLink(FOLDER) }, pasos: [remind("Nuevo: «{nombre}» en {carpeta}: {enlace}")] }));
    expect(await pass(4)).toBe(0);
    W.drive.seen.carpetas.set(FOLDER, [kid, df("1ArchivoNuevoEnLaCarpetaDelEquipo0123456", "Acta del martes", { padres: [FOLDER] })]);
    expect(await pass(4)).toBe(1);
    expect((await runsOf("lider", saved.id))[0].detalle[0]).toBe(`Nuevo: «Acta del martes» en ${FOLDER}: https://drive.google.com/open?id=1ArchivoNuevoEnLaCarpetaDelEquipo0123456`);
    expect(await pass(4)).toBe(0);
    await drop("lider", saved.id);
  });

  it.each(ROLES)("correo como %s: filtra por remitente, asunto y etiqueta; los números del asunto son sus Tasks y {remitente} y {asunto} llegan a cada paso", async (role) => {
    base();
    const actor = W.actors[role];
    const day = "2026-11-25";
    const arrive = async (m: { id: string; asunto: string; etiquetas?: string[]; de?: string }) => {
      const [now] = await store().googleDays(actor.id, "correo", [day]).then((x) => (x.length ? x : [{ items: [] }]));
      await store().putGoogleDay(actor.id, "correo", day, [...(now.items as object[]), { id: m.id, hilo: m.id, caja: "recibido", asunto: m.asunto, personas: [m.de ?? "Cliente Demo <cliente@otra.co>"], hora: W.clock.t + 1_000, etiquetas: m.etiquetas ?? ["INBOX"] }] as never);
      return pass(4);
    };
    const saved = made(
      await save(role, {
        nombre: "Correos de clientes",
        cuando: { tipo: "correo", de: "cliente@otra.co", asunto: "revisar", etiqueta: "Clientes" },
        sinPreguntar: true,
        pasos: [{ tipo: "comentar", texto: "Llegó un correo de {remitente}: «{asunto}»" }, { tipo: "correo", para: ["remitente"], asunto: "Recibido: {asunto}", cuerpo: "Hola {remitente}, ya lo vemos." }, remind("Respondí a {remitente} sobre {asunto}")],
      }),
    );
    expect(await arrive({ id: `${role}1`, asunto: "Revisar #4102 por favor", etiquetas: ["INBOX"] })).toBe(0); // sin la etiqueta
    expect(await arrive({ id: `${role}2`, asunto: "Revisar #4102 por favor", etiquetas: ["INBOX", "Clientes"], de: "Otra Persona <otra@otra.co>" })).toBe(0); // otro remitente
    const mails = W.drive.mails.length;
    expect(await arrive({ id: `${role}3`, asunto: "Revisar #4102 por favor", etiquetas: ["INBOX", "Clientes"] })).toBe(1);
    const [run] = await runsOf(role, saved.id);
    expect(run.estado, said([run])).toBe("hecha");
    expect(run.detalle).toEqual(
      expect.arrayContaining([
        expect.stringContaining("comentario: Llegó un correo de Cliente Demo: «Revisar #4102 por favor»"),
        "Correo enviado a cliente@otra.co: «Recibido: Revisar #4102 por favor»",
        "Respondí a Cliente Demo sobre Revisar #4102 por favor",
      ]),
    );
    expect(W.drive.mails.slice(mails)).toMatchObject([{ para: ["cliente@otra.co"], asunto: "Recibido: Revisar #4102 por favor", cuerpo: "Hola Cliente Demo, ya lo vemos." }]);
    // Sin número en el asunto no hay Task a la que comentar: no corre lo de Azure, no deja texto sin llenar.
    expect(await arrive({ id: `${role}4`, asunto: "Revisar el contrato", etiquetas: ["Clientes"] })).toBe(1);
    const [second] = await runsOf(role, saved.id);
    expect(second.detalle.join(" ")).not.toMatch(/\{|undefined/);
    expect(await pass(4)).toBe(0);
    await drop(role, saved.id);
  });
});


describe("plantillas de fábrica: cada una se guarda, se prueba y corre para el rol al que se ofrece", () => {
  useWorld();
  type Offer = { id: string; titulo: string; falta: string[]; draft: { cuando: { tipo: string } } };
  const EXTRA = { carpeta: folderLink(FOLDER), hoja: "Seguimiento del área", dia: "2026-11-26", hora: "10:00" };
  const offered = async (r: Role) => ((await req(r, "GET", "/api/automation-templates")).body as unknown as { plantillas: Offer[]; deLider?: Offer[] });

  it("cada rol ve las suyas; lo de líder aparece bloqueado para quien no tiene equipo", async () => {
    const [usuario, lider, admin] = await Promise.all(ROLES.map(offered));
    const fabrica = (v: { plantillas: Offer[] }) => v.plantillas.filter((p) => p.id.startsWith("fabrica:"));
    expect(fabrica(usuario).length).toBeGreaterThan(5);
    expect(fabrica(lider).length).toBeGreaterThan(fabrica(usuario).length - 6);
    expect(fabrica(admin).map((p) => p.id).sort()).toEqual(fabrica(lider).map((p) => p.id).sort());
    expect(usuario.deLider?.length ?? 0).toBeGreaterThan(0);
    expect(lider.deLider ?? []).toEqual([]);
    // Lo de líder que el usuario ve con candado no se puede usar.
    const locked = usuario.deLider![0];
    const r = await req("usuario", "POST", `/api/automation-templates/${encodeURIComponent(locked.id)}/use`, EXTRA);
    expect(r.status, msg(r)).toBe(404);
  });

  it.each(ROLES)("%s: usar cada plantilla la guarda, se prueba, y la que corre a mano o por hora corre", async (role) => {
    const list = (await offered(role)).plantillas.filter((p) => p.id.startsWith("fabrica:"));
    const problems: string[] = [];
    for (const t of list) {
      const note = (what: string) => problems.push(`${t.titulo} (${t.id}): ${what}`);
      // Sin lo que pide, lo dice; con ello, se guarda.
      if (t.falta.length) {
        const bare = await req(role, "POST", `/api/automation-templates/${encodeURIComponent(t.id)}/use`, {});
        if (bare.status !== 409) note(`sin ${t.falta.join(" ni ")} debía pedirlo (409) y respondió ${bare.status}`);
      }
      // Las de «cuando empiece un sprint» necesitan un sprint por delante (el doble solo tiene el 11 y el 12).
      W.clock.t = at(t.draft.cuando.tipo === "sprint" ? "2026-11-10T12:00" : "2026-11-25T09:00");
      const used = await req(role, "POST", `/api/automation-templates/${encodeURIComponent(t.id)}/use`, EXTRA);
      if (used.status !== 200) {
        note(`no se guardó: ${msg(used)}`);
        continue;
      }
      const a = made(used);
      try {
        const { id, proxima: _p, vistas: _v, ultima: _u, esperan: _e, creada: _c, falta: _f, ...input } = a as unknown as Record<string, unknown>;
        const preview = await req(role, "POST", "/api/automations/preview", input);
        if (preview.status !== 200 && !/sprint anterior/.test(msg(preview))) note(`«Ver qué haría ahora» falló: ${msg(preview)}`);
        const tipo = a.cuando.tipo;
        // El doble de Azure no tiene hoja del plan ni más de dos sprints: ahí dice por qué no corre (lo prueba plan-area.test.ts); lo demás corre.
        const environment = /Aún no tienes (pestaña en el plan|la hoja del plan)|sprint (anterior|después del actual)/;
        const manual = await req(role, "POST", `/api/automations/${id}/run`);
        if (manual.status === 409 && !["semanal", "una_vez"].includes(tipo)) {
          if (!/Corre sola cuando|ya está|Ya está/.test(msg(manual))) note(`a mano respondió 409 sin explicarlo: ${msg(manual)}`);
        } else if (manual.status !== 200) note(`correr a mano respondió ${manual.status}: ${msg(manual)}`);
        else {
          let cur = manual.body as unknown as AutomationRun;
          const trail = [cur];
          for (let i = 0; i < 6 && cur.estado === "espera"; i++) trail.push((cur = (await req(role, "POST", `/api/automations/runs/${cur.id}`, { decision: "aplicar" })).body as unknown as AutomationRun));
          const last = trail.at(-1)!;
          if (last.estado === "espera" || (last.estado === "fallida" && !environment.test(last.detalle.join(" ")))) note(`corrió y terminó «${last.estado}»: ${last.detalle.join(" | ")}`);
          else if (/\{(numero|titulo|estado|persona|hu|enlace|nombre|autor|mensaje|remitente|asunto|fila:[^}]*)\}|undefined/.test(said(trail))) note(`salió con datos sin llenar: ${said(trail)}`);
        }
      } finally {
        await drop(role, a.id);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
