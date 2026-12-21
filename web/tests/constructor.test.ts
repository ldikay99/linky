/**
 * Automatizaciones por pasos (Cuando → Si → Entonces): el esquema y su paso desde el modelo anterior, varios pasos en orden
 * con permiso a mitad de camino, «Ver qué haría ahora» sin escribir, los disparadores nuevos (una nueva, una regla del área
 * incumplida, el inicio de un sprint), lo que permite cada rol, el asistente y la migración de lo guardado, en los dos
 * almacenes. Azure es el doble del CLI (LINKY_AZURE_MODE=mock) y ningún modelo se llama.
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { flowSentence } from "../shared/flowWords.js";
import { automationSchema, upgradeDraft, type Automation, type AutomationPreview, type AutomationRun } from "../shared/work.js";
import { cardFor, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import type { registerRoutes } from "../server/routes.js";
import { SQLITE_FILE } from "../server/store/sqlite.js";
import { segmentsOf } from "../server/work/automations.js";
import { instantOf, nextRun } from "../server/work/when.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, rawPool, type Backend } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

type Work = ReturnType<typeof registerRoutes>["work"];
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const week = { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "17:30" } as const;
const day = (s: string) => s;
const at = (s: string) => Date.parse(`${s}:00-05:00`);

describe("el flujo por pasos", () => {
  it("lo del modelo anterior pasa a pasos sin perder nada, y lo nuevo pasa igual", () => {
    expect(upgradeDraft({ nombre: "a", cuando: week, hacer: { tipo: "azure", que: { filtro: { tipo: "task", estado: "en_curso", fecha: "entrega_hoy", persona: "yo" } }, cambios: { estado: "entregado", sprint: "siguiente", persona: "x@ejemplo.com", etiquetas: ["Revisión"], comentario: "Listo" } } })).toEqual({
      nombre: "a",
      cuando: week,
      si: { tipo: "task", estados: ["en_curso"], fecha: "entrega_hoy", persona: "yo" },
      pasos: [{ tipo: "estado", a: "entregado" }, { tipo: "mover", sprint: "siguiente" }, { tipo: "asignar", persona: "x@ejemplo.com" }, { tipo: "etiquetar", poner: ["Revisión"] }, { tipo: "comentar", texto: "Listo" }],
    });
    expect(upgradeDraft({ nombre: "h", cuando: week, hacer: { tipo: "hoja", hoja: "H", que: { items: [7] }, buscar: { columna: "B" }, poner: [{ columna: "O", valor: "2" }] } })).toMatchObject({ si: { items: [7] }, pasos: [{ tipo: "hoja", hoja: "H", buscar: { columna: "B" } }] });
    for (const tipo of ["recordar", "pedido", "plan", "pestanas", "revision"]) expect(upgradeDraft({ nombre: "x", cuando: week, hacer: { tipo, texto: "t" } })).toMatchObject({ pasos: [{ tipo }] });
    expect(upgradeDraft({ nombre: "s", cuando: { tipo: "solicitud" }, hacer: { tipo: "solicitud", criterios: "c" } })).toMatchObject({ pasos: [{ tipo: "solicitud", criterios: "c" }] });
    const fresh = { nombre: "n", cuando: week, pasos: [{ tipo: "recordar", texto: "t" }] };
    expect(upgradeDraft(fresh)).toBe(fresh);
    // Lo viejo se acepta por la API y el asistente: el esquema lo pasa a pasos.
    expect(automationSchema.parse({ nombre: "v", cuando: week, hacer: { tipo: "recordar", texto: "t" } }).pasos).toEqual([{ tipo: "recordar", texto: "t" }]);
  });

  it("las reglas del flujo: solicitud va sola, con hora hay que decir a cuáles, y los pasos de Azure seguidos van juntos", () => {
    const ok = (x: object) => automationSchema.safeParse({ nombre: "n", cuando: week, pasos: [{ tipo: "recordar", texto: "t" }], ...x }).success;
    expect(ok({})).toBe(true);
    expect(ok({ pasos: [] })).toBe(false);
    expect(ok({ cuando: { tipo: "solicitud" } })).toBe(false);
    expect(ok({ cuando: { tipo: "solicitud" }, pasos: [{ tipo: "solicitud", criterios: "c" }, { tipo: "recordar", texto: "t" }] })).toBe(false);
    expect(ok({ pasos: [{ tipo: "solicitud", criterios: "c" }] })).toBe(false);
    // A una hora, un paso sobre HU o Tasks necesita a cuáles; con un disparador de Azure, son las que lo dispararon.
    expect(ok({ pasos: [{ tipo: "estado", a: "en_curso" }] })).toBe(false);
    expect(ok({ si: { estados: ["planeado"] }, pasos: [{ tipo: "estado", a: "en_curso" }] })).toBe(true);
    expect(ok({ cuando: { tipo: "cambio", a: "entregado" }, pasos: [{ tipo: "comentar", texto: "Recibido" }] })).toBe(true);
    expect(ok({ cuando: { tipo: "cambio" }, pasos: [{ tipo: "comentar", texto: "Recibido" }] })).toBe(false);
    expect(ok({ cuando: { tipo: "regla", reglas: ["A1", "E1"] } })).toBe(true);
    expect(ok({ cuando: { tipo: "regla", reglas: ["E8"] } })).toBe(false);
    expect(ok({ cuando: { tipo: "sprint", momento: "inicia", hora: "08:00" }, si: { tipo: "hu", sprint: "anterior", estados: ["en_curso"] }, pasos: [{ tipo: "clonar_hu" }] })).toBe(true);
    expect(ok({ pasos: Array.from({ length: 13 }, () => ({ tipo: "recordar", texto: "t" })) })).toBe(false);
    expect(ok({ si: { items: [1] }, pasos: [{ tipo: "fechas" }] })).toBe(false);
    expect(ok({ si: { items: [1] }, pasos: [{ tipo: "etiquetar" }] })).toBe(false);

    const f = automationSchema.parse({ nombre: "n", cuando: week, si: { items: [1] }, pasos: [{ tipo: "entregar" }, { tipo: "comentar", texto: "x" }, { tipo: "plan" }, { tipo: "recordar", texto: "r" }, { tipo: "cerrar" }] });
    expect(segmentsOf(f.pasos).map((s) => [s.from, s.steps.map((x) => x.tipo)])).toEqual([[0, ["entregar", "comentar"]], [2, ["plan"]], [3, ["recordar"]], [4, ["cerrar"]]]);
  });

  it("en palabras, de un vistazo", () => {
    const f = automationSchema.parse({ nombre: "n", cuando: { tipo: "semanal", dias: [5], hora: "17:00" }, si: { tipo: "task", estados: ["en_curso"], fecha: "entrega_hoy", persona: "yo" }, pasos: [{ tipo: "entregar", horas: 2 }, { tipo: "plan" }] });
    expect(flowSentence(f, day)).toBe("Cada viernes a las 17:00, menos festivos, tus Tasks en curso con entrega ese día → Entregarlas y 2 h reales y poner al día tu pestaña del plan del área.");
    const rule = automationSchema.parse({ nombre: "n", cuando: { tipo: "regla", reglas: ["A1"] }, pasos: [{ tipo: "recordar", texto: "{titulo} se venció" }] });
    expect(flowSentence(rule, day)).toBe("Cuando una Task tuya empiece a incumplir la regla A1 (task vencida: la entrega planeada ya pasó) → Recordarte: su título se venció.");
  });

  it("al iniciar o terminar un sprint: corre su primer o último día, a su hora", () => {
    const sprints = [
      { nombre: "Sprint 11", inicio: "2026-11-02", fin: "2026-11-13" },
      { nombre: "Sprint 12", inicio: "2026-11-16", fin: "2026-12-04" },
    ];
    const a = automationSchema.parse({ nombre: "n", cuando: { tipo: "sprint", momento: "inicia", hora: "08:00" }, pasos: [{ tipo: "recordar", texto: "t" }] });
    expect(nextRun({ ...a, sprints }, at("2026-11-10T12:00"))).toBe(instantOf("2026-11-16", "08:00"));
    expect(nextRun({ ...a, cuando: { tipo: "sprint", momento: "termina", hora: "16:00" }, sprints }, at("2026-11-10T12:00"))).toBe(instantOf("2026-11-13", "16:00"));
    expect(nextRun({ ...a, sprints }, at("2026-11-16T08:00"))).toBeNull();
  });
});

describe.each(BACKENDS)("automatizaciones por pasos en %s", (backend) => {
  async function area() {
    const clock = { t: Date.now() };
    let work!: Work;
    const model = new MockLanguageModelV4({ doGenerate: revisor() });
    const a = await makeApp(backend, "multi", {}, FAST, false, {
      workspaces: mock,
      ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null },
      workOptions: { now: () => clock.t },
      onRoutes: (r) => (work = r.work),
    });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "persona.demo@ejemplo.com", "Laura Ríos", "203.0.113.41", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.42", { leaderId: lider.user.id });
    return { a, work, clock, lider, ana };
  }
  type Person = Awaited<ReturnType<typeof area>>["ana"];
  const create = async (p: Person, body: object) => (await p.browser.req("POST", "/api/automations", body)).body as unknown as Automation;
  const runNow = async (p: Person, id: string) => (await p.browser.req("POST", `/api/automations/${id}/run`)).body as unknown as AutomationRun;
  const runsOf = async (p: Person, id: string) => JSON.parse((await p.browser.req("GET", `/api/automations/${id}/runs`)).raw) as AutomationRun[];

  it("varios pasos en orden: el de Azure espera permiso y, al permitirlo, siguen los demás con la misma Task", async () => {
    const { a, work, lider } = await area();
    const flow = { nombre: "Entregar lo del día", cuando: week, si: { tipo: "task", estados: ["en_curso"], persona: "yo" }, pasos: [{ tipo: "entregar", evidencia: "Artefactos: {titulo}", horas: 2 }, { tipo: "recordar", texto: "Entregué la {numero}: revisa su evidencia." }] };
    const made = await create(lider, flow);
    expect(made).toMatchObject({ pasos: [{ tipo: "entregar" }, { tipo: "recordar" }], proxima: expect.any(Number) });
    const waiting = await runNow(lider, made.id);
    expect(waiting).toMatchObject({ estado: "espera", porque: expect.any(String), detalle: expect.arrayContaining([expect.stringContaining("#4102")]) });
    expect(JSON.stringify(waiting)).not.toMatch(/resume|snapshot/);
    // Lo que falta queda guardado con la ejecución, para seguir al permitirla.
    const stored = await a.store.run(lider.user.id, waiting.id);
    expect(stored?.body.resume).toMatchObject({ from: 1, rows: [expect.objectContaining({ id: 4102 })] });
    const done = (await lider.browser.req("POST", `/api/automations/runs/${waiting.id}`, { decision: "aplicar" })).body as unknown as AutomationRun;
    expect(done).toMatchObject({ estado: "hecha", detalle: expect.arrayContaining([expect.stringContaining("4102"), "Entregué la 4102: revisa su evidencia."]) });
    expect((await runsOf(lider, made.id))[0]).toMatchObject({ id: waiting.id, estado: "hecha" });
    // Ya se decidió: no se decide dos veces.
    expect((await lider.browser.req("POST", `/api/automations/runs/${waiting.id}`, { decision: "aplicar" })).status).toBe(409);
    await work.automations.idle();
  }, 120_000);

  it("«Ver qué haría ahora» arma la vista previa real sin escribir nada", async () => {
    const { a, work, lider } = await area();
    const flow = { nombre: "Prueba", cuando: week, si: { tipo: "task", estados: ["en_curso"], persona: "yo" }, pasos: [{ tipo: "estado", a: "entregado" }, { tipo: "comentar", texto: "Revisado: {titulo}" }, { tipo: "recordar", texto: "Listo {numero}" }] };
    const r = await lider.browser.req("POST", "/api/automations/preview", flow);
    expect(r.status).toBe(200);
    const p = r.body as unknown as AutomationPreview;
    expect(p).toMatchObject({ ejemplo: false, items: [expect.objectContaining({ id: 4102, estado: "En curso" })] });
    expect(p.pasos).toHaveLength(2);
    expect(p.pasos[0].lineas.join(" ")).toMatch(/#4102/);
    expect(p.pasos[1].lineas).toEqual(["Listo 4102"]);
    // No quedó nada: ni automatización, ni ejecución, ni cambio en Azure.
    expect(await a.store.automations(lider.user.id)).toEqual([]);
    const after = (await lider.browser.req("POST", "/api/automations/preview", flow)).body as unknown as AutomationPreview;
    expect(after.items.map((x) => x.id)).toEqual([4102]);
    // Con un disparador de Azure, prueba con las que hoy cumplen, como si acabaran de dispararlo.
    const rule = (await lider.browser.req("POST", "/api/automations/preview", { nombre: "Regla", cuando: { tipo: "regla", reglas: ["A4"] }, pasos: [{ tipo: "recordar", texto: "{numero} sin fechas" }] })).body as unknown as AutomationPreview;
    expect(rule.ejemplo).toBe(true);
    // Lo que no valida no se prueba.
    expect((await lider.browser.req("POST", "/api/automations/preview", { nombre: "x", cuando: week, pasos: [{ tipo: "estado", a: "en_curso" }] })).status).toBe(400);
    await work.automations.idle();
  }, 120_000);

  it("disparadores nuevos: una Task nueva, una regla del área incumplida y el inicio de un sprint", async () => {
    const { a, work, clock, lider } = await area();
    // Una nueva: corre con la que no estaba la vez anterior.
    const nueva = await create(lider, { nombre: "Nueva", cuando: { tipo: "nueva", objeto: "task" }, pasos: [{ tipo: "recordar", texto: "Te llegó {numero} «{titulo}»" }] });
    expect(nueva.proxima).toBeNull();
    const saved = (await a.store.automation(lider.user.id, nueva.id))!;
    expect(Object.keys(saved.body.estados ?? {})).toContain("4103");
    const { 4103: _gone, ...rest } = saved.body.estados!;
    await a.store.updateAutomation(lider.user.id, nueva.id, { ...saved.body, estados: rest }, null);
    clock.t += 10 * 60_000;
    await work.automations.tick();
    await work.automations.idle();
    expect(await runsOf(lider, nueva.id)).toMatchObject([{ estado: "hecha", detalle: [expect.stringMatching(/^Te llegó 4103 «/), expect.stringMatching(/^Nuevas: #4103/)] }]);
    // No se corre a mano: corre sola.
    expect((await lider.browser.req("POST", `/api/automations/${nueva.id}/run`)).status).toBe(409);

    // Una regla: corre con las Tasks que empezaron a incumplirla (un día con sprint en curso en el Azure simulado).
    clock.t = at("2026-11-20T09:00");
    const regla = await create(lider, { nombre: "Sin fechas", cuando: { tipo: "regla", reglas: ["A4"] }, pasos: [{ tipo: "recordar", texto: "{numero} no tiene fechas" }] });
    const r0 = (await a.store.automation(lider.user.id, regla.id))!;
    const failing = r0.body.fallas?.A4 ?? [];
    expect(failing.length).toBeGreaterThan(0);
    await a.store.updateAutomation(lider.user.id, regla.id, { ...r0.body, fallas: { A4: [] } }, null);
    clock.t += 31 * 60_000;
    work.automations.nudge(lider.user.id);
    await work.automations.tick();
    await work.automations.idle();
    const ruled = await runsOf(lider, regla.id);
    expect(ruled).toHaveLength(1);
    expect(ruled[0].detalle).toEqual(expect.arrayContaining(failing.map((id) => `${id} no tiene fechas`)));
    // La siguiente pasada ya las conoce: no corre otra vez.
    clock.t += 31 * 60_000;
    await work.automations.tick();
    await work.automations.idle();
    expect(await runsOf(lider, regla.id)).toHaveLength(1);

    // El inicio de un sprint: la próxima vez es el primer día del siguiente, a su hora.
    const sprint = { nombre: "Al empezar el sprint", cuando: { tipo: "sprint", momento: "inicia", hora: "08:00" }, pasos: [{ tipo: "recordar", texto: "Arranca el sprint" }] };
    clock.t = at("2026-11-10T12:00");
    const s = await create(lider, sprint);
    expect(s.proxima).toBe(instantOf("2026-11-16", "08:00"));
    clock.t = at("2027-06-01T12:00");
    expect((await lider.browser.req("POST", "/api/automations", sprint)).body).toMatchObject({ statusCode: 409, message: expect.stringMatching(/No encontré un sprint que empiece/) });
    await work.automations.idle();
  }, 180_000);

  it("cada rol: el usuario solo lo suyo; crear o clonar HU, cerrar y escribirle al equipo son del líder; un mensaje llega a la persona", async () => {
    const { a, work, lider, ana } = await area();
    const base = { nombre: "x", cuando: week, si: { items: [4102] } };
    for (const pasos of [[{ tipo: "crear_hu", titulo: "HU_1_DES_242_NUEVA" }], [{ tipo: "clonar_hu" }], [{ tipo: "cerrar" }], [{ tipo: "mensaje", para: "equipo", texto: "Hola" }], [{ tipo: "asignar", persona: "otra@ejemplo.com" }]]) {
      expect((await ana.browser.req("POST", "/api/automations", { ...base, pasos })).status, JSON.stringify(pasos)).toBe(409);
    }
    expect((await ana.browser.req("POST", "/api/automations", { ...base, si: { estados: ["en_curso"], persona: "equipo" }, pasos: [{ tipo: "estado", a: "entregado" }] })).status).toBe(409);
    expect((await ana.browser.req("POST", "/api/automations", { ...base, pasos: [{ tipo: "mensaje", para: "lider", texto: "Revisa la {numero}" }] })).status).toBe(200);
    // Con «Puedo crear HU» activo, crear o clonar sus HU ya se guarda; cerrar sigue siendo del líder.
    await a.store.updateUser(ana.user.id, { huProjects: [{ org: "https://dev.azure.com/EjemploOrg", proyecto: "Proyecto Demo", estado: "activo", por: ana.user.id, at: 1 }] });
    expect((await ana.browser.req("POST", "/api/automations", { ...base, pasos: [{ tipo: "clonar_hu" }] })).status).toBe(200);
    expect((await ana.browser.req("POST", "/api/automations", { ...base, pasos: [{ tipo: "cerrar" }] })).status).toBe(409);
    // El líder le escribe a una persona con los datos de la Task.
    const msg = await create(lider, { ...base, nombre: "Avisar a Ana", pasos: [{ tipo: "mensaje", para: ana.user.id, texto: "Revisa la {numero} «{titulo}»" }] });
    expect(await runNow(lider, msg.id)).toMatchObject({ estado: "hecha", detalle: [expect.stringMatching(/^Mensaje a Ana Pérez: «Revisa la 4102 «/)] });
    const got = await a.store.messages(ana.user.id, lider.user.id, { limit: 5 });
    expect(got[0]).toMatchObject({ fromUser: lider.user.id, auto: true, items: [4102], text: expect.stringMatching(/^Revisa la 4102/) });
    await work.automations.idle();
  }, 120_000);

  it("desde el chat: «créame una automatización que…» usa el mismo flujo de pasos, se prueba y se guarda con su tarjeta", async () => {
    const { a, work, lider } = await area();
    const user = (await a.store.userById(lider.user.id))!;
    const ctx: ToolContext = { user, requests: work.people.requests, work, conversationId: "c", ws: a.workspaces.forUser(user), files: {} as never, memory: {} as never, history: { messages: [], previews: {} } };
    const flow = { nombre: "Cierre del viernes", cuando: { tipo: "semanal", dias: [5], hora: "17:00" }, si: { tipo: "task", estados: ["en_curso"], fecha: "cualquiera", persona: "yo" }, pasos: [{ tipo: "entregar", evidencia: "Artefactos: {titulo}" }, { tipo: "recordar", texto: "Revisa lo entregado" }] };
    const tried = await runTool("automatizacion_probar", flow, ctx);
    expect(tried.ok).toBe(true);
    expect(JSON.parse(tried.text)).toMatchObject({ enPalabras: expect.stringMatching(/^Cada viernes a las 17:00/), items: [expect.objectContaining({ id: 4102 })] });
    const card = await cardFor("automatizacion_guardar", ctx, flow);
    expect(card.summary).toEqual(["Cierre del viernes", "Cada viernes a las 17:00, menos festivos", "Si: tus Tasks en curso", "1. Entregarlas con la evidencia «Artefactos: su título»", "2. Recordarte: Revisa lo entregado"]);
    const done = await runApproved("automatizacion_guardar", flow, ctx);
    expect(done).toMatchObject({ ok: true, outcome: ["Guardada", expect.stringMatching(/Próxima vez/)] });
    expect((await a.store.automations(lider.user.id))[0].body.pasos.map((p) => p.tipo)).toEqual(["entregar", "recordar"]);
    expect(JSON.parse((await runTool("automatizaciones", {}, ctx)).text).automatizaciones[0].enPalabras).toMatch(/→ Entregarlas/);
    await work.automations.idle();
  }, 120_000);

  it("migración: lo guardado en el modelo anterior se lee en pasos y Linky lo reescribe así una sola vez", async () => {
    const t = await openTestStore(backend as Backend);
    const u = await t.store.createUser("Persona", "persona@ejemplo.com", "usuario");
    const old = { nombre: "Vieja", cuando: week, hacer: { tipo: "azure", que: { items: [4102] }, cambios: { estado: "entregado" } }, activa: true, sinPreguntar: false, desde: null, hasta: null, seen: [{ id: 4102, titulo: "t", estado: "En Curso", fase: "en_curso" }] };
    const id = await t.store.addAutomation(u.id, old as never, null);
    const tid = await t.store.addTemplate(u.id, { titulo: "Plantilla vieja", texto: "", icono: "bell", draft: { nombre: "R", cuando: week, hacer: { tipo: "recordar", texto: "Hola" } } as never, compartida: false });
    // Como si vinieran de antes de la 0022.
    const sql = ["UPDATE automations SET modelo = 1", "UPDATE automation_templates SET modelo = 1"];
    if (backend === "sqlite") {
      const db = new DatabaseSync(path.join(t.dir, SQLITE_FILE));
      for (const q of sql) db.exec(q);
      db.close();
    } else {
      const pool = rawPool(t.schema);
      const c = await pool.connect();
      await c.query("BEGIN");
      await c.query("SELECT set_config('linky.user_id', $1, true)", [u.id]);
      for (const q of sql) await c.query(q);
      await c.query("COMMIT");
      c.release();
      await pool.end();
    }
    // Se lee en pasos aunque siga guardada en el anterior; lo que el servidor guarda junto a ella se conserva.
    const read = (await t.store.automation(u.id, id))!;
    expect(read.body).toMatchObject({ si: { items: [4102] }, pasos: [{ tipo: "estado", a: "entregado" }], seen: [{ id: 4102 }] });
    expect("hacer" in read.body).toBe(false);
    expect((await t.store.template(u.id, tid))!.body.draft).toMatchObject({ pasos: [{ tipo: "recordar", texto: "Hola" }] });
    expect(await t.store.upgradeWork(u.id)).toBe(2);
    expect(await t.store.upgradeWork(u.id)).toBe(0);
    expect((await t.store.automation(u.id, id))!.body).toMatchObject({ pasos: [{ tipo: "estado", a: "entregado" }], seen: [{ id: 4102 }] });
  }, 120_000);
});
