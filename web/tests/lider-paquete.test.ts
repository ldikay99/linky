/**
 * El paquete del líder, con su versión para cada persona: crear el sprint siguiente, cerrar las listas para cerrar, recordar a
 * quien no tiene Tasks hoy, el informe de horas de la semana y atender solicitudes que llegan por Google Chat respondiendo
 * también en el hilo. Azure es el doble del CLI (LINKY_AZURE_MODE=mock), Google Chat y la cuenta del área son dobles, el
 * informe de horas sale de una fuente en memoria y el modelo que revisa solicitudes es simulado.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { buildHoursReport } from "../../agent/lib/report/hours.js";
import type { SpaceMessage } from "../../agent/lib/chat/space.js";
import type { Automation, AutomationRun, NoticesView, PeopleConversation, TemplatesView } from "../shared/work.js";
import type { AreaDriver } from "../server/work/areaChat.js";
import { createHoursReports } from "../server/linky/hoursReport.js";
import type { CliResult, Workspace } from "../server/linky/workspace.js";
import type { Verdict } from "../server/work/requestRule.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const SPACE = "https://chat.googleapis.com/v1/spaces/AAAAprueba/messages?key=llave-de-prueba&token=token-de-prueba";
const ROOM = "https://chat.google.com/room/AAAAprueba";
const at = (s: string) => Date.parse(`${s}:00-05:00`);
const SPRINT = { nombre: "Sprint 12", proyecto: "Proyecto Demo", inicio: "2026-11-16", fin: "2026-12-04" };

/** Lo que imprime `report hours` de una persona de ejemplo. */
function hoursJson(azure: Record<string, number>, ripor: Record<string, number>) {
  const core = buildHoursReport({ start: SPRINT.inicio, finish: SPRINT.fin, todayYmd: "2026-12-02", azureByDay: azure, riporByDay: ripor });
  return { sprint: SPRINT, hoy: "2026-12-02", ...core, sprintsDisponibles: [{ ...SPRINT, actual: true }], fuentes: { azure: true, ripor: true }, avisos: [] };
}
const ok = (json: unknown): CliResult => ({ ok: true, text: JSON.stringify(json), json, timedOut: false });

function doubles() {
  const posts: Array<{ text: string; thread?: { threadKey: string } }> = [];
  const chatFetch = (async (_url: string | URL, init?: RequestInit) => (posts.push(JSON.parse(String(init?.body)) as never), new Response("{}", { status: 200 }))) as typeof fetch;
  const messages: SpaceMessage[] = [];
  const sent: Array<{ texto: string; hilo?: string; menciones?: string[] }> = [];
  let n = 0;
  const post = (m: Partial<SpaceMessage> & { autor: SpaceMessage["autor"]; texto: string }) => {
    const id = `m${++n}`;
    const msg: SpaceMessage = { id, hilo: m.hilo ?? id, menciones: [], respuesta: Boolean(m.hilo), ...m };
    messages.push(msg);
    return msg;
  };
  const areaDriver: AreaDriver = {
    probe: async () => ({ cuenta: "datos.area@ejemplo.com", mensajes: messages.length }),
    read: async (_u, limit) => messages.slice(-limit),
    send: async (_u, m) => (sent.push(m), post({ autor: { nombre: "Datos del Área" }, texto: m.texto, ...(m.hilo ? { hilo: m.hilo } : {}) }), { estado: "enviado" }),
    login: async () => undefined,
    forget: async () => undefined,
  };
  const hoursAnswers = new Map<string, () => CliResult>();
  const hours = createHoursReports({ connected: async (ws: Workspace) => hoursAnswers.has(ws.userId), run: async (ws: Workspace) => hoursAnswers.get(ws.userId)!() });
  return { posts, chatFetch, messages, sent, post, areaDriver, hoursAnswers, hours };
}

describe.each(BACKENDS)("paquete del líder en %s", (backend) => {
  async function area(verdicts: Verdict[] = []) {
    const d = doubles();
    const clock = { t: at("2026-11-19T10:00") };
    let work!: Parameters<NonNullable<Parameters<typeof makeApp>[5]["onRoutes"]>>[0]["work"];
    const model = new MockLanguageModelV4({ doGenerate: revisor() });
    const a = await makeApp(backend, "multi", {}, FAST, false, {
      workspaces: mock,
      hours: d.hours,
      ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null },
      workOptions: { now: () => clock.t, chatFetch: d.chatFetch, areaDriver: d.areaDriver, judge: async () => verdicts.shift()! },
      onRoutes: (r) => (work = r.work),
    });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "lider@ejemplo.com", "Laura Ríos", "203.0.113.81", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.82", { leaderId: lider.user.id });
    const pedro = await addMember(a, admin, "persona.demo@ejemplo.com", "Pedro Demo", "203.0.113.83", { leaderId: lider.user.id });
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
    await lider.browser.req("PUT", "/api/connectors/chat/space", { enlace: SPACE, nombre: "Equipo Datos", equipo: true });
    const run = async (who: typeof lider, draft: object) => {
      const made = await who.browser.req("POST", "/api/automations", draft);
      expect(made.status).toBe(200);
      const r = (await who.browser.req("POST", `/api/automations/${(made.body as unknown as Automation).id}/run`)).body as unknown as AutomationRun;
      await work.automations.idle();
      return r;
    };
    const pass = async () => {
      clock.t += 4 * 60_000;
      await work.automations.tick();
      await work.automations.idle();
    };
    return { a, d, clock, run, pass, admin, lider, ana, pedro };
  }
  const daily = (pasos: object[], extra: object = {}) => ({ nombre: "Prueba", cuando: { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "09:00" }, pasos, ...extra });

  it("las plantillas del paquete: el líder ve las suyas; cada persona, su versión", async () => {
    const { lider, ana } = await area();
    const ids = async (who: typeof lider) => ((await who.browser.req("GET", "/api/automation-templates")).body as unknown as TemplatesView).plantillas.map((t) => t.id);
    expect(await ids(lider)).toEqual(expect.arrayContaining(["fabrica:sprint-siguiente", "fabrica:cerrar-listas", "fabrica:sin-tasks-equipo", "fabrica:horas-equipo", "fabrica:sin-tasks", "fabrica:mis-horas"]));
    const mine = await ids(ana);
    expect(mine).toEqual(expect.arrayContaining(["fabrica:sin-tasks", "fabrica:mis-horas"]));
    expect(mine).not.toContain("fabrica:sprint-siguiente");
    // Lo del líder no lo guarda una persona.
    for (const p of [{ tipo: "crear_sprint" }, { tipo: "cerrar_listas" }, { tipo: "informe_horas", alcance: "equipo" }]) expect((await ana.browser.req("POST", "/api/automations", daily([p]))).status).toBe(409);
  }, 120_000);

  it("crear el sprint siguiente: solo si aún no hay uno después del actual, y con vista previa", async () => {
    const { clock, run, lider } = await area();
    clock.t = at("2026-11-10T09:00");
    const skip = await run(lider, daily([{ tipo: "crear_sprint" }]));
    expect(skip.estado).toBe("nada");
    expect(skip.detalle).toContain("Ya existe el sprint siguiente (Sprint 12): no se creó otro.");
    clock.t = at("2026-12-18T09:00");
    const made = await run(lider, daily([{ tipo: "crear_sprint" }]));
    expect(["espera", "hecha"]).toContain(made.estado);
    expect(made.detalle.join("\n")).toMatch(/Crear el sprint Sprint 13/);
  }, 180_000);

  it("cerrar las listas para cerrar: sin listas no hace nada", async () => {
    const { run, lider } = await area();
    const r = await run(lider, daily([{ tipo: "cerrar_listas" }], { sinPreguntar: true }));
    expect(r.estado).toBe("nada");
    expect(r.detalle).toEqual(["No hay Tasks listas para cerrar."]);
  }, 180_000);

  it("recordar a quien no tiene Tasks hoy: el líder, a cada quien de su equipo por Linky y en el espacio; la persona, a sí misma", async () => {
    const { d, run, lider, ana, pedro } = await area();
    const r = await run(lider, daily([{ tipo: "sin_tasks", donde: "ambos" }], { sinPreguntar: true }));
    expect(r.estado).toBe("hecha");
    expect(r.detalle[0]).toBe("Sin Tasks para hoy: Ana Pérez.");
    const talk = ((await ana.browser.req("GET", `/api/people/${lider.user.id}/messages`)).body as unknown as PeopleConversation).mensajes;
    expect(talk.at(-1)).toMatchObject({ automatico: true, texto: expect.stringMatching(/^Hoy no tienes Tasks en Azure/) });
    expect(d.posts).toEqual([{ text: expect.stringMatching(/^\*Laura Ríos\*\n@Ana Pérez Hoy no tienes Tasks/) }]);

    const own = await run(ana, daily([{ tipo: "sin_tasks" }]));
    expect(own.estado).toBe("hecha");
    expect(((await ana.browser.req("GET", "/api/notices")).body as unknown as NoticesView).avisos.some((n) => /Hoy no tienes Tasks en Azure/.test(n.texto))).toBe(true);
    expect((await run(pedro, daily([{ tipo: "sin_tasks" }]))).detalle).toEqual(["Tienes Tasks para hoy."]);
  }, 180_000);

  it("informe de horas de la semana: el del equipo al espacio con permiso; el de la persona en un aviso", async () => {
    const { d, clock, run, lider, ana, pedro } = await area();
    clock.t = at("2026-12-02T16:00");
    d.hoursAnswers.set(ana.user.id, () => ok(hoursJson({ "2026-11-30": 8.5, "2026-12-01": 8.5, "2026-12-02": 8.5 }, { "2026-11-30": 8.5, "2026-12-02": 6 })));
    d.hoursAnswers.set(pedro.user.id, () => ok(hoursJson({ "2026-11-30": 8.5, "2026-12-01": 8.5, "2026-12-02": 8.5 }, { "2026-11-30": 8.5, "2026-12-01": 8.5, "2026-12-02": 8.5 })));
    const team = await run(lider, daily([{ tipo: "informe_horas", alcance: "equipo", donde: "chat" }]));
    expect(team.estado).toBe("espera");
    const text = team.mensajes![0].texto;
    expect(text.split("\n")[0]).toBe("Horas de esta semana del equipo, Azure contra Ripor:");
    expect(text).toMatch(/• Ana Pérez: Azure 25,5 h · Ripor 14,5 h · jornada 25,5 h — revisar martes \(falta en ripor\), miércoles \(descuadre\)/);
    expect(text).toMatch(/• Pedro Demo: Azure 25,5 h · Ripor 25,5 h · jornada 25,5 h — al día/);
    expect(text).not.toMatch(/20\d\d-\d\d-\d\d/);
    const done = (await lider.browser.req("POST", `/api/automations/runs/${team.id}`, { decision: "aplicar" })).body as unknown as AutomationRun;
    expect(done.estado).toBe("hecha");
    expect(d.posts.at(-1)?.text).toBe(`*Laura Ríos*\n${text}`);

    const mine = await run(ana, daily([{ tipo: "informe_horas" }]));
    expect(mine.detalle).toEqual(["Horas de esta semana, Azure contra Ripor:", expect.stringMatching(/^• Ana Pérez: Azure 25,5 h/)]);
  }, 180_000);

  it("una solicitud que llega por Google Chat queda en Mensajes y lo que Linky le pregunta le llega también en el hilo", async () => {
    const { d, pass, lider, ana } = await area([{ pide: "hu", hu: null, cumple: false, falta: ["para quién"], pregunta: "¿Para quién es el tablero?", titulo: "", descripcion: "", tasks: [] }]);
    await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" });
    const made = (await lider.browser.req("POST", "/api/automation-templates/fabrica:solicitudes-chat/use", {})).body as unknown as Automation;
    expect(made.cuando).toMatchObject({ tipo: "chat", evento: "mencion", de: "equipo" });
    await pass();
    const asked = d.post({ autor: { nombre: "Ana Pérez", correo: "responsable.demo@ejemplo.com" }, texto: "@Laura Ríos necesito una HU para el tablero de solicitudes", menciones: [{ nombre: "Laura Ríos", correo: "lider@ejemplo.com" }] });
    await pass();
    const talk = ((await ana.browser.req("GET", `/api/people/${lider.user.id}/messages`)).body as unknown as PeopleConversation).mensajes;
    expect(talk[0]).toMatchObject({ texto: "Desde Google Chat: @Laura Ríos necesito una HU para el tablero de solicitudes", solicitud: { estado: "pendiente" } });
    expect(talk.at(-1)).toMatchObject({ automatico: true, texto: "¿Para quién es el tablero?" });
    expect(d.sent).toEqual([{ texto: "*Laura Ríos*\n@Ana Pérez ¿Para quién es el tablero?", hilo: asked.hilo, menciones: ["Ana Pérez"] }]);
  }, 180_000);
});
