/**
 * Drive, hojas y correo en las automatizaciones y en el chat, para cada persona y para el líder: subir su informe de horas o la
 * evidencia de una Task a una carpeta, crear desde una plantilla, compartir (dentro del área; fuera, solo el líder y siempre con
 * permiso), enviar un correo con adjunto, leer y agregar filas, copiar una pestaña, y los disparadores «cuando cambie una hoja o un
 * archivo» y «cuando llegue un correo». El Puente.gs real en el Apps Script simulado (Drive, Docs y Gmail simulados); el CLI contra
 * el doble de Azure. Nada llega a Google de verdad y ninguna prueba llama a una IA.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ymdInTimeZone } from "../../agent/lib/planning/dates.js";
import type { HoursPerson, TeamHours } from "../shared/hours.js";
import type { Automation, AutomationPreview, AutomationRun, TemplatesView } from "../shared/work.js";
import type { Google } from "../server/puente/index.js";
import type { Work } from "../server/work/index.js";
import { applyGoogle, googleCard, runGoogleTool } from "../server/linky/googleTools.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY, startGoogleApps, withMinutes } from "./e2e/googleApps.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

// Cada prueba conecta a dos personas, corre el CLI contra el doble de Azure y espera las vueltas del puente: en PostgreSQL tarda más.
vi.setConfig({ testTimeout: 480_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
// Ana tiene el correo que conoce el doble de Azure: las Tasks 4101 a 4103 son suyas.
const LIDER = "lider.drive@empresa.co", ANA = "responsable.demo@ejemplo.com", LUIS = "luis.drive@empresa.co";
const FOLDER = "1CarpetaDeInformesDelEquipo0123456789abcd";
const OTHER = "1CarpetaDeArchivoDelEquipo0123456789abcd";
const TEMPLATE = "1PlantillaDeActaDeEntrega0123456789abcdef";
const SHEET = "1HojaDeSeguimientoDeAna0123456789abcdefghij";
const folderLink = (id: string) => `https://drive.google.com/drive/folders/${id}`;
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

/** Un informe de horas ficticio (el CLI real lo lee de Azure y Ripor). */
const report = (name: string, email: string): HoursPerson => ({
  id: email,
  name,
  email,
  status: "ok",
  report: {
    sprint: { nombre: "Sprint 12", proyecto: "Demo", inicio: "2026-11-16", fin: "2026-11-27" },
    hoy: "2026-11-20",
    dias: [
      { fecha: "2026-11-16", dia: "lunes", estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5, diferencia: 0 },
      { fecha: "2026-11-17", dia: "martes", estado: "sin_ripor", esperado: 8.5, azure: 8.5, ripor: 0, diferencia: 8.5 },
    ],
    totales: { esperado: 17, azure: 17, ripor: 8.5, diferencia: 8.5 },
    diasConDiferencias: ["2026-11-17"],
    sprintsDisponibles: [],
    fuentes: { azure: true, ripor: true },
    avisos: [],
  } as unknown as HoursPerson["report"],
});

async function setup(backend: (typeof BACKENDS)[number]) {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-drive-auto-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let google!: Google;
  let work!: Work;
  let clock = Date.now();
  const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY }, FAST, true, {
    workspaces: mock,
    onRoutes: (r) => {
      google = r.google;
      work = r.work;
    },
    puente: { waitMs: 20_000, lapsPerMinute: 100_000, filesMs: 1_000 },
    workOptions: {
      now: () => clock,
      hoursOf: async (u, team) => (team ? ({ generatedAt: 0, sprint: null, sprintLabel: "Sprint 12", fechas: [], sprintsDisponibles: [], people: [report("Ana Pérez", ANA), report("Luis Gómez", LUIS)] } satisfies TeamHours) : report(u.name, u.email ?? "")),
    },
  });
  const g = await startGoogleApps(() => a.app, { linky: LINKY, direct: true });
  cleanup.push(g.close);
  await g.item({ id: FOLDER, title: "Informes del equipo", folder: true });
  await g.item({ id: OTHER, title: "Archivo del sprint", folder: true });
  await g.item({ id: TEMPLATE, title: "Plantilla de acta", doc: "Acta de entrega. Responsable: [persona]. Sprint: [sprint].", parents: [OTHER] });
  await g.file({ id: SHEET, title: "Seguimiento de Ana", sheets: [{ gid: 0, name: "Tareas", data: [["Task", "Estado", "Nota"], ["4102", "En curso", "Consulta base"], ["4101", "Entregada", ""]] }, { gid: 7, name: "Plantilla", data: [["Semana", "Avance"]] }] });
  const admin = await bootstrapAdmin(a);
  expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
  const { browser: lider, user: jefe } = await addMember(a, admin, LIDER, "Laura Ríos", "203.0.113.31", { role: "lider" });
  const { browser: ana, user: anaUser } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.32", { leaderId: jefe.id });
  const { user: luisUser } = await addMember(a, admin, LUIS, "Luis Gómez", "203.0.113.33", { leaderId: jefe.id });
  await g.person({ email: ANA, labels: [{ id: "Label_7", name: "Clientes" }], mail: [{ id: "m1", box: "inbox", at: Date.now() - 60_000, subject: "Bienvenida al sprint", from: "Cliente Demo <cliente@otra.co>", labels: ["INBOX", "Label_7"] }] });
  for (const [p, email] of [[lider, LIDER], [ana, ANA]] as const) expect(await g.open(email, String((await p.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
  const as = (email: string) => <T>(w: Promise<T>) => withMinutes(g, email, w);
  const me = async (id: string) => (await a.store.userById(id))!;
  return { a, g, google: () => google, work: () => work, lider, ana, jefe, anaUser, luisUser, me, minutes: { lider: as(LIDER), ana: as(ANA) }, advance: (ms: number) => (clock += ms) };
}

const later = () => ({ tipo: "una_vez" as const, dia: ymdInTimeZone(Date.now() + 3 * 86_400_000, "America/Bogota"), hora: "09:00" });

describe.each(BACKENDS)("Drive, hojas y correo en las automatizaciones (%s)", (backend) => {
  it("la persona sube su informe de horas a una carpeta y recibe el enlace; repetirla el mismo día no duplica el archivo", async () => {
    const s = await setup(backend);
    const { g, ana, minutes } = s;
    const draft = { nombre: "Mi informe a Drive", cuando: later(), pasos: [{ tipo: "drive_subir", documento: "horas", formato: "pdf", carpeta: folderLink(FOLDER) }, { tipo: "recordar", texto: "Quedó en Drive: {enlace}" }] };
    // Ver qué haría ahora: los nombres reales, sin armar ni subir nada.
    const preview = (await minutes.ana(ana.req("POST", "/api/automations/preview", draft))).body as unknown as AutomationPreview;
    expect(preview.pasos[0], JSON.stringify(preview)).toMatchObject({ lineas: ["Armaría tu informe de horas del sprint en PDF y lo subiría a la carpeta «Informes del equipo»"] });
    expect(await g.children({ id: FOLDER })).toEqual([]);
    // La de otro rol no se guarda: el informe del equipo es del líder.
    expect((await ana.req("POST", "/api/automations", { ...draft, pasos: [{ ...draft.pasos[0], documento: "horas_equipo" }] })).body).toMatchObject({ error: "El informe de horas del equipo es del líder." });

    const auto = (await ana.req("POST", "/api/automations", draft)).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    const run = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
    expect(run, JSON.stringify(run)).toMatchObject({ estado: "espera", porque: "Cambia archivos de tu Drive.", detalle: [expect.stringMatching(/^Subir «Informe de horas - Sprint 12 - Ana Pérez\.pdf» a la carpeta «Informes del equipo»: 2 días de Sprint 12/)] });
    const done = (await minutes.ana(ana.req("POST", `/api/automations/runs/${run.id}`, { decision: "aplicar" }))).body as unknown as AutomationRun;
    expect(done, JSON.stringify(done)).toMatchObject({ estado: "hecha" });
    const [file] = await g.children({ id: FOLDER });
    expect(file).toMatchObject({ title: "Informe de horas - Sprint 12 - Ana Pérez.pdf", mime: "application/pdf" });
    expect(Buffer.from(file.bytes!, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    expect(done.detalle).toEqual([expect.stringMatching(/^Subido «Informe de horas - Sprint 12 - Ana Pérez\.pdf»: https:\/\/drive\.google\.com\/open\?id=/), `Quedó en Drive: https://drive.google.com/open?id=${file.id}`]);

    // Otra vez el mismo día: Google encuentra lo que ya subió esta orden y no crea otro.
    const again = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
    const twice = (await minutes.ana(ana.req("POST", `/api/automations/runs/${again.id}`, { decision: "aplicar" }))).body as unknown as AutomationRun;
    expect(twice.detalle[0]).toMatch(/^Ya estaba en Drive «Informe de horas/);
    expect(await g.children({ id: FOLDER })).toHaveLength(1);
  });

  it("crear desde una plantilla con sus textos, moverla y enviarla por correo a su líder sin volver a preguntar; el correo no se repite", async () => {
    const s = await setup(backend);
    const { g, ana, minutes } = s;
    const auto = (await ana.req("POST", "/api/automations", {
      nombre: "Acta de entrega",
      cuando: later(),
      sinPreguntar: true,
      pasos: [
        { tipo: "drive_crear", plantilla: `https://docs.google.com/document/d/${TEMPLATE}/edit`, nombre: "Acta de entrega de Ana", reemplazos: [{ buscar: "[persona]", poner: "Ana Pérez" }, { buscar: "[sprint]", poner: "Sprint 12" }] },
        { tipo: "drive_mover", carpeta: folderLink(FOLDER) },
        { tipo: "correo", para: ["lider"], asunto: "Acta lista: {nombre}", cuerpo: "Hola, el acta quedó aquí: {enlace}" },
      ],
    })).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    const run = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
    expect(run, JSON.stringify(run)).toMatchObject({ estado: "hecha" });
    const [acta] = await g.children({ id: FOLDER });
    expect(acta).toMatchObject({ title: "Acta de entrega de Ana" });
    expect((await g.look({ id: acta.id }))).toMatchObject({ doc: "Acta de entrega. Responsable: Ana Pérez. Sprint: Sprint 12.", parents: [FOLDER] });
    // La plantilla no cambió.
    expect((await g.look({ id: TEMPLATE })).doc).toBe("Acta de entrega. Responsable: [persona]. Sprint: [sprint].");
    const [mail] = await g.sent();
    expect(mail).toMatchObject({ from: ANA, to: LIDER, subject: "Acta lista: Acta de entrega de Ana" });
    expect(Buffer.from(/base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/.exec(mail.raw)![1].replace(/\r\n/g, ""), "base64").toString("utf8")).toBe(`Hola, el acta quedó aquí: https://drive.google.com/open?id=${acta.id}`);
    expect(run.detalle).toEqual(expect.arrayContaining([expect.stringMatching(/^Creado «Acta de entrega de Ana»/), "«Acta de entrega de Ana» quedó en su carpeta nueva.", `Correo enviado a ${LIDER}: «Acta lista: Acta de entrega de Ana»`]));

    // El mismo día otra vez: la copia ya existe (no se duplica) y el correo ya salió (no se repite).
    const again = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
    expect(again.detalle).toEqual(expect.arrayContaining([expect.stringMatching(/^Ya estaba «Acta de entrega de Ana»/), expect.stringMatching(/^Ya se había enviado/)]));
    expect(await g.sent()).toHaveLength(1);
    expect(await g.children({ id: FOLDER })).toHaveLength(1);
  });

  it("compartir: la persona, con su líder y su área; fuera del equipo solo el líder y siempre con permiso, aunque su modo sea Acceso total", async () => {
    const s = await setup(backend);
    const { g, ana, lider, minutes } = s;
    const share = (con: string[]) => ({ nombre: "Compartir la plantilla", cuando: later(), pasos: [{ tipo: "drive_compartir", archivo: `https://docs.google.com/document/d/${TEMPLATE}/edit`, con, rol: "comentador" }] });
    const outside = (await minutes.ana(ana.req("POST", "/api/automations/preview", share(["cliente@otra.co"])))).body as unknown as AutomationPreview;
    expect(outside.pasos[0].aviso).toMatch(/^Con tu rol, compartir es con tu líder y tus compañeros del área: cliente@otra\.co no está en tu equipo/);
    expect((await ana.req("POST", "/api/automations", share(["equipo"]))).body).toMatchObject({ error: "Compartir o escribirle a todo un equipo es del líder." });

    const mine = (await ana.req("POST", "/api/automations", share(["lider", LUIS]))).body as unknown as Automation;
    const run = (await minutes.ana(ana.req("POST", `/api/automations/${mine.id}/run`))).body as unknown as AutomationRun;
    expect(run.detalle).toEqual([`Compartir «Plantilla de acta» con ${LIDER}, ${LUIS} (puede comentar)`]);
    await minutes.ana(ana.req("POST", `/api/automations/runs/${run.id}`, { decision: "aplicar" }));
    expect((await g.look({ id: TEMPLATE })).perms).toEqual([{ correo: LIDER, rol: "commenter", aviso: false }, { correo: LUIS, rol: "commenter", aviso: false }]);

    // El líder en Acceso total: dentro de su equipo no pregunta; fuera, sí.
    expect((await lider.req("PATCH", "/api/me/permissions", { mode: "total" })).status).toBe(200);
    await g.item({ id: "1ArchivoDelLiderParaCompartir0123456789ab", title: "Tablero del equipo" });
    const leaderShare = (con: string[]) => ({ ...share(con), pasos: [{ tipo: "drive_compartir", archivo: "https://drive.google.com/file/d/1ArchivoDelLiderParaCompartir0123456789ab/view", con, rol: "lector" }] });
    const team = (await lider.req("POST", "/api/automations", leaderShare(["equipo"]))).body as unknown as Automation;
    const teamRun = (await minutes.lider(lider.req("POST", `/api/automations/${team.id}/run`))).body as unknown as AutomationRun;
    expect(teamRun, JSON.stringify(teamRun)).toMatchObject({ estado: "hecha", detalle: [expect.stringMatching(/^«Tablero del equipo» compartido con /)] });
    const out = (await lider.req("POST", "/api/automations", leaderShare(["cliente@otra.co"]))).body as unknown as Automation;
    const outRun = (await minutes.lider(lider.req("POST", `/api/automations/${out.id}/run`))).body as unknown as AutomationRun;
    expect(outRun).toMatchObject({ estado: "espera", porque: "Comparte fuera de tu equipo: cliente@otra.co." });
  });

  it("la evidencia de cada Task entregada a Drive, con el enlace comentado en la Task", async () => {
    const s = await setup(backend);
    const { g, ana, minutes } = s;
    const auto = (await ana.req("POST", "/api/automations", {
      nombre: "Evidencia a Drive",
      cuando: later(),
      si: { items: [4101] },
      pasos: [{ tipo: "drive_subir", documento: "evidencia", formato: "pdf", carpeta: folderLink(FOLDER) }, { tipo: "comentar", texto: "Evidencia en Drive: {enlace}" }],
    })).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    const run = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
    expect(run.detalle[0]).toMatch(/^Subir «Evidencia 4101 - Diseñar modelo de datos del tablero - Datos\.pdf» a la carpeta «Informes del equipo»: #4101 con /);
    const next = (await minutes.ana(ana.req("POST", `/api/automations/runs/${run.id}`, { decision: "aplicar" }))).body as unknown as AutomationRun;
    // Subida la evidencia, sigue el comentario en la Task con su enlace (un comentario propio es de rutina).
    const [pdf] = await g.children({ id: FOLDER });
    expect(next, JSON.stringify(next)).toMatchObject({ estado: "hecha" });
    expect(next.detalle).toEqual([expect.stringMatching(/^Subido «Evidencia 4101/), `#4101 «Diseñar modelo de datos del tablero - Datos»: comentario: Evidencia en Drive: https://drive.google.com/open?id=${pdf.id}`]);
  });

  it("hojas: leer una fila para los pasos siguientes, agregar una fila al final y copiar una pestaña de una hoja propia", async () => {
    const s = await setup(backend);
    const { g, ana, minutes } = s;
    const linked = await minutes.ana(ana.req("POST", "/api/sheets", { enlace: `https://docs.google.com/spreadsheets/d/${SHEET}/edit` }));
    expect(linked.status, linked.raw).toBe(200);
    const auto = (await ana.req("POST", "/api/automations", {
      nombre: "Seguimiento",
      cuando: later(),
      sinPreguntar: true,
      pasos: [
        { tipo: "hoja_leer", hoja: "Seguimiento de Ana", pestana: "Tareas", buscar: { columna: "Task", contiene: "4102" } },
        { tipo: "recordar", texto: "La 4102 está {fila:Estado}: {fila:Nota}" },
        { tipo: "hoja_fila", hoja: "Seguimiento de Ana", pestana: "Tareas", valores: [{ columna: "Task", valor: "4103" }, { columna: "Estado", valor: "Planeada" }] },
        { tipo: "pestana", hoja: "Seguimiento de Ana", modelo: "Plantilla", nombre: "Semana actual" },
      ],
    })).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    const run = (await minutes.ana(ana.req("POST", `/api/automations/${auto.id}/run`))).body as unknown as AutomationRun;
    expect(run, JSON.stringify(run)).toMatchObject({ estado: "hecha" });
    expect(run.detalle).toEqual(expect.arrayContaining(["La 4102 está En curso: Consulta base", "Pestaña «Semana actual» creada en «Seguimiento de Ana»."]));
    expect((await g.read(SHEET, 0)).cells).toMatchObject({ A4: 4103, B4: "Planeada" });
    expect((await g.sheets(SHEET)).map((x) => x.name)).toEqual(["Tareas", "Plantilla", "Semana actual"]);
    // Una hoja que le compartieron no recibe pestañas nuevas de su parte; tampoco puede escribir en la misma hoja que la dispara.
    expect((await ana.req("POST", "/api/automations", { nombre: "Bucle", cuando: { tipo: "archivo", archivos: ["Seguimiento de Ana"] }, pasos: [{ tipo: "hoja_fila", hoja: "Seguimiento de Ana", valores: [{ columna: "Task", valor: "x" }] }] })).body).toMatchObject({ error: expect.stringMatching(/misma hoja que la dispara/) });
  });

  it("cuando cambia una hoja: la primera lectura es el punto de partida, cada cambio corre una vez y trae su nombre y enlace", async () => {
    const s = await setup(backend);
    const { g, ana, minutes, work } = s;
    await minutes.ana(ana.req("POST", "/api/sheets", { enlace: `https://docs.google.com/spreadsheets/d/${SHEET}/edit` }));
    const auto = (await ana.req("POST", "/api/automations", { nombre: "Avisarme si cambia", cuando: { tipo: "archivo", archivos: ["Seguimiento de Ana"] }, pasos: [{ tipo: "recordar", texto: "Cambió «{nombre}»: {enlace}" }] })).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    expect((await ana.req("POST", `/api/automations/${auto.id}/run`)).status).toBe(409);
    const runs = async () => ((await ana.req("GET", `/api/automations/${auto.id}/runs`)).body as unknown as AutomationRun[]);
    // Cada pasada: el puente lee las versiones (en su vuelta) y la automatización compara.
    const pass = async () => {
      await new Promise((r) => setTimeout(r, 1_100));
      await g.tick(ANA);
      s.advance(4 * 60_000);
      await work().automations.tick();
      await work().automations.idle();
    };
    await pass();
    expect(await runs()).toEqual([]);
    await g.touch({ id: SHEET, by: "Luis Gómez" });
    await pass();
    expect(await runs()).toMatchObject([{ estado: "hecha", detalle: [`Cambió «Seguimiento de Ana»: https://drive.google.com/open?id=${SHEET}`] }]);
    await pass();
    expect(await runs()).toHaveLength(1);
  });

  it("cuando llega un correo: filtra por asunto y etiqueta; los números del asunto son sus Tasks y {remitente} y {asunto} van en los pasos", async () => {
    const s = await setup(backend);
    const { a, ana, anaUser, minutes, work } = s;
    // Lo que trajo el puente al conectar: los correos con sus etiquetas de Gmail (solo asunto, personas y hora).
    const day = ymdInTimeZone(Date.now(), "America/Bogota");
    const [read] = await a.store.googleDays(anaUser.id, "correo", [day]);
    expect(read.items).toEqual([expect.objectContaining({ id: "m1", asunto: "Bienvenida al sprint", etiquetas: ["INBOX", "Clientes"] })]);
    const auto = (await ana.req("POST", "/api/automations", { nombre: "Correos de clientes", cuando: { tipo: "correo", asunto: "revisar", etiqueta: "Clientes" }, pasos: [{ tipo: "comentar", texto: "Llegó un correo de {remitente}: «{asunto}»" }] })).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    // Sin filtros no se guarda: correría con cada correo.
    expect((await ana.req("POST", "/api/automations", { nombre: "x", cuando: { tipo: "correo" }, pasos: [{ tipo: "recordar", texto: "x" }] })).status).toBe(400);
    const runs = async () => ((await ana.req("GET", `/api/automations/${auto.id}/runs`)).body as unknown as AutomationRun[]);
    const arrive = async (m: { id: string; asunto: string; etiquetas: string[] }) => {
      const now = (await a.store.googleDays(anaUser.id, "correo", [day]))[0].items;
      await a.store.putGoogleDay(anaUser.id, "correo", day, [...now, { id: m.id, hilo: m.id, caja: "recibido", asunto: m.asunto, personas: ["Cliente Demo <cliente@otra.co>"], hora: Date.now(), etiquetas: m.etiquetas }]);
      s.advance(4 * 60_000);
      await minutes.ana(work().automations.tick());
      await work().automations.idle();
    };
    await arrive({ id: "m2", asunto: "Revisar #4102 por favor", etiquetas: ["INBOX"] });
    expect(await runs()).toEqual([]);
    await arrive({ id: "m3", asunto: "Revisar #4102 por favor", etiquetas: ["INBOX", "Clientes"] });
    const [run] = await runs();
    // El comentario va en la Task del asunto; uno propio es de rutina.
    expect(run, JSON.stringify(run)).toMatchObject({ estado: "hecha", detalle: ["#4102 «Construir consulta de solicitudes por canal - Datos»: comentario: Llegó un correo de Cliente Demo: «Revisar #4102 por favor»"] });
    await arrive({ id: "m4", asunto: "Otro tema", etiquetas: ["Clientes"] });
    expect(await runs()).toHaveLength(1);
  });

  it("un Si mira el correo que llegó: quién lo envía y el asunto mandan todo por Sí o por No, y el paso común corre con los dos", async () => {
    const s = await setup(backend);
    const { a, ana, anaUser, minutes, work } = s;
    const day = ymdInTimeZone(Date.now(), "America/Bogota");
    const auto = (await ana.req("POST", "/api/automations", {
      nombre: "Correos según quién",
      cuando: { tipo: "correo", etiqueta: "Clientes" },
      pasos: [{ tipo: "recordar", texto: "Del cliente: {asunto}" }, { tipo: "recordar", texto: "De otra persona: {remitente}" }, { tipo: "recordar", texto: "Leído: {asunto}" }],
      grafo: {
        nodos: [{ id: "s", clase: "si", si: { remitente: "cliente@otra.co", asunto: "revisar" } }, { id: "a", clase: "paso", paso: 0 }, { id: "b", clase: "paso", paso: 1 }, { id: "c", clase: "paso", paso: 2 }],
        aristas: [{ de: "inicio", a: "s" }, { de: "s", a: "a", salida: "si" }, { de: "s", a: "b", salida: "no" }, { de: "a", a: "c" }, { de: "b", a: "c" }],
      },
    })).body as unknown as Automation;
    expect(auto.id, JSON.stringify(auto)).toBeTruthy();
    const runs = async () => ((await ana.req("GET", `/api/automations/${auto.id}/runs`)).body as unknown as AutomationRun[]);
    const arrive = async (m: { id: string; asunto: string; de: string }) => {
      const now = (await a.store.googleDays(anaUser.id, "correo", [day]))[0].items;
      await a.store.putGoogleDay(anaUser.id, "correo", day, [...now, { id: m.id, hilo: m.id, caja: "recibido", asunto: m.asunto, personas: [m.de], hora: Date.now(), etiquetas: ["Clientes"] }]);
      s.advance(4 * 60_000);
      await minutes.ana(work().automations.tick());
      await work().automations.idle();
    };
    await arrive({ id: "c1", asunto: "Revisar el tablero", de: "Cliente Demo <cliente@otra.co>" });
    const [yes] = await runs();
    expect(yes, JSON.stringify(yes)).toMatchObject({ estado: "hecha", nodos: { s: { estado: "hecha", lineas: ["Sí: el correo cumple.", expect.stringMatching(/^Si el correo es de/)] }, a: { estado: "hecha", lineas: ["Del cliente: Revisar el tablero"] }, b: { estado: "omitida" }, c: { estado: "hecha", lineas: ["Leído: Revisar el tablero"] } } });
    // Con tildes y mayúsculas distintas igual cumple; de otra persona, va por No.
    await arrive({ id: "c2", asunto: "Revisar otra vez", de: "Luis Gómez <luis@otra.co>" });
    const [no] = await runs();
    expect(no, JSON.stringify(no)).toMatchObject({ estado: "hecha", nodos: { s: { lineas: ["No: el correo no cumple.", expect.any(String)] }, a: { estado: "omitida", lineas: ["No le llegó nada por esta rama: no corrió."] }, b: { estado: "hecha", lineas: ["De otra persona: Luis Gómez"] }, c: { estado: "hecha", lineas: ["Leído: Revisar otra vez"] } } });
    expect(await runs()).toHaveLength(2);
  });

  it("plantillas: la persona ve las suyas y el líder las del equipo; las que piden carpeta u hoja se usan con ella", async () => {
    const s = await setup(backend);
    const { ana, lider } = s;
    const titles = async (p: typeof ana) => ((await p.req("GET", "/api/automation-templates")).body as unknown as TemplatesView).plantillas.filter((t) => t.origen === "fabrica");
    const hers = await titles(ana);
    expect(hers.map((t) => t.titulo)).toEqual(expect.arrayContaining(["Mi informe de horas a una carpeta de Drive", "Actualizar el plan del área al entregar una Task", "Guardar la evidencia de cada Task entregada en Drive", "Avisarme cuando cambie una hoja"]));
    expect(hers.map((t) => t.titulo)).not.toContain("Informe semanal de horas del equipo a una carpeta de Drive");
    const his = await titles(lider);
    expect(his.map((t) => t.titulo)).toEqual(expect.arrayContaining(["Informe semanal de horas del equipo a una carpeta de Drive", "Guardar la evidencia de lo que entrega el equipo en Drive", "Avisarle a mi equipo cuando cambie una hoja"]));
    expect(his.find((t) => t.id === "fabrica:informe-horas-equipo")).toMatchObject({ falta: ["carpeta"] });
    expect((await lider.req("POST", "/api/automation-templates/fabrica:informe-horas-equipo/use", {})).body).toMatchObject({ error: "Di la carpeta de Drive (su enlace) donde va." });
    const used = (await lider.req("POST", "/api/automation-templates/fabrica:informe-horas-equipo/use", { carpeta: folderLink(FOLDER) })).body as unknown as Automation;
    expect(used, JSON.stringify(used)).toMatchObject({ pasos: [{ tipo: "drive_subir", documento: "horas_equipo", carpeta: folderLink(FOLDER) }, { tipo: "recordar" }], activa: true });
  });

  it("desde el chat: lee una carpeta, la tarjeta muestra los nombres reales y aplica lo mismo que mostró; compartir fuera es del líder", async () => {
    const s = await setup(backend);
    const { g, work, me, anaUser, jefe, minutes } = s;
    const ana = await me(anaUser.id);
    const ctx = { user: ana, work: work(), conversationId: "chat-prueba" };
    const look = await minutes.ana(runGoogleTool("drive_archivo", { enlace: folderLink(FOLDER) }, ctx));
    expect(JSON.parse(look.text)).toMatchObject({ nombre: "Informes del equipo", carpeta: true });
    const input = { accion: "subir", documento: "horas", formato: "xlsx", carpeta: folderLink(FOLDER) };
    const card = await minutes.ana(googleCard("drive_hacer", input, ctx));
    expect(card, JSON.stringify(card)).toMatchObject({ title: "Hacer en Drive", summary: [expect.stringMatching(/^Subir «Informe de horas - Sprint 12 - Ana Pérez\.xlsx» a la carpeta «Informes del equipo»/)], backing: { ask: "Cambia archivos de tu Drive." } });
    const done = await minutes.ana(applyGoogle("drive_hacer", { ...input, shownPreview: card.shown }, ctx));
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(JSON.parse(done.text).enlace).toMatch(/^https:\/\/drive\.google\.com\/open\?id=/);
    expect((await g.children({ id: FOLDER })).map((f) => f.title)).toEqual(["Informe de horas - Sprint 12 - Ana Pérez.xlsx"]);
    // Una tarjeta vieja (otra huella) no se aplica.
    expect((await minutes.ana(applyGoogle("drive_hacer", { ...input, shownPreview: "otra" }, ctx))).text).toMatch(/cambió desde la tarjeta/);
    // Compartir fuera: la persona no; el líder sí, y siempre pregunta.
    expect((await minutes.ana(googleCard("drive_hacer", { accion: "compartir", archivo: folderLink(FOLDER), con: ["cliente@otra.co"] }, ctx))).blocked).toMatch(/Fuera del equipo lo hace tu líder/);
    const leader = await minutes.lider(googleCard("correo_enviar", { para: ["cliente@otra.co"], asunto: "Informe", cuerpo: "Adjunto el informe.", adjunto: "horas_equipo", formato: "xlsx" }, { user: await me(jefe.id), work: work(), conversationId: "chat-lider" }));
    expect(leader, JSON.stringify(leader)).toMatchObject({ backing: { ask: "Escribe fuera de tu equipo: cliente@otra.co.", always: true }, summary: [expect.stringMatching(/^Correo a cliente@otra\.co: «Informe», con «Horas del equipo - Sprint 12\.xlsx» \(2 personas de Sprint 12\)$/), "Texto: Adjunto el informe."] });
  });
});
