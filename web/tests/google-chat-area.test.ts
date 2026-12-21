/**
 * La cuenta del área para Google Chat: el conector (quién la configura, probar sin sacar el contenido, desconectar borra su
 * sesión), el disparador «cuando pasa algo en Google Chat» (respuestas en un hilo, menciones) y el paso «volver a revisar y
 * responder en el hilo», para el líder y para cada persona. El navegador de la cuenta es un doble con un espacio en memoria;
 * Azure, el del CLI (LINKY_AZURE_MODE=mock). No se lee ni se escribe ningún chat real.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SPACE_READER, citedItems, type SpaceMessage } from "../../agent/lib/chat/space.js";
import type { AreaChatView } from "../shared/areaChat.js";
import type { Automation, AutomationRun, NoticesView, TemplatesView } from "../shared/work.js";
import type { AreaDriver } from "../server/work/areaChat.js";
import { samePerson } from "../server/work/automations.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const ROOM = "https://chat.google.com/room/AAAAprueba";
const DATA = { nombre: "Datos del Área", correo: "datos.area@ejemplo.com" };
const ANA = { nombre: "Ana Pérez", correo: "responsable.demo@ejemplo.com" };
const LAURA = { nombre: "Laura Ríos", correo: "lider@ejemplo.com" };

/** El espacio en memoria que ve la cuenta del área: lo que escribe queda como mensaje de esa cuenta. */
function fakeSpace() {
  const messages: SpaceMessage[] = [];
  const sent: Array<{ url: string; texto: string; hilo?: string; menciones?: string[] }> = [];
  const calls = { login: 0, forget: 0, read: 0 };
  let n = 0;
  const post = (m: Partial<SpaceMessage> & { autor: SpaceMessage["autor"]; texto: string }) => {
    const id = `m${++n}`;
    const msg: SpaceMessage = { id, hilo: m.hilo ?? id, menciones: [], respuesta: Boolean(m.hilo), ...m };
    messages.push(msg);
    return msg;
  };
  const driver: AreaDriver = {
    probe: async () => ({ cuenta: DATA.correo, mensajes: messages.length }),
    read: async (_url, limit) => (calls.read++, messages.slice(-limit)),
    send: async (url, m) => {
      sent.push({ url, ...m });
      post({ autor: DATA, texto: m.texto, ...(m.hilo ? { hilo: m.hilo } : {}) });
      return { estado: "enviado" };
    },
    login: async () => void calls.login++,
    forget: async () => void calls.forget++,
  };
  return { messages, sent, calls, post, driver };
}

describe("leer el espacio", () => {
  it("cada mensaje con su hilo, su autor, sus menciones y si es respuesta; mensajes seguidos toman el autor de antes", async () => {
    const pw = await import("playwright-core").catch(() => null);
    let browser: import("playwright-core").Browser | null = null;
    for (const channel of pw ? ["chrome", "msedge"] : []) {
      browser = await pw!.chromium.launch({ channel, headless: true }).catch(() => null);
      if (browser) break;
    }
    if (!browser) return void console.warn("Sin Chrome ni Edge: la lectura del espacio no se probó en una página.");
    try {
      const page = await browser.newPage();
      await page.setContent(`<main>
      <c-wiz data-topic-id="T1">
        <div data-message-id="a1"><span data-member-id="user/human/1" data-name="Datos del Área" data-hovercard-id="datos.area@ejemplo.com">Datos del Área</span>
          <div jsname="bgckF">*Laura Ríos* <span data-user-mention-id="2" data-name="Ana Pérez">@Ana Pérez</span> Revisión Azure</div></div>
        <div data-message-id="a2"><span data-member-id="user/human/2" data-name="Ana Pérez" data-hovercard-id="responsable.demo@ejemplo.com">Ana Pérez</span><div jsname="bgckF">ya corregí la #4101</div></div>
        <div data-message-id="a3"><div jsname="bgckF">y la Task 4102</div></div>
      </c-wiz>
      <c-wiz data-topic-id="T2"><div data-message-id="b1"><span data-member-id="user/human/3">Luis Gómez</span><div jsname="bgckF">Buenos días</div></div></c-wiz>
    </main>`);
      const out = (await page.evaluate(`(${SPACE_READER})(document)`)) as SpaceMessage[];
      expect(out.map((m) => [m.id, m.hilo, m.autor.nombre, m.respuesta])).toEqual([
        ["a1", "T1", "Datos del Área", false],
        ["a2", "T1", "Ana Pérez", true],
        ["a3", "T1", "Ana Pérez", true],
        ["b1", "T2", "Luis Gómez", false],
      ]);
      expect(out[0].autor.correo).toBe("datos.area@ejemplo.com");
      expect(out[0].menciones).toEqual([{ nombre: "Ana Pérez" }]);
      expect(out[3].autor).toEqual({ nombre: "Luis Gómez" });
      expect(citedItems(`${out[1].texto} ${out[2].texto}`)).toEqual([4101, 4102]);
    } finally {
      await browser.close();
    }
  }, 60_000);

  it("la misma persona: por correo si los dos lo traen; si no, por todas las palabras de su nombre", () => {
    const u = { name: "Ana María Pérez", email: "ana@ejemplo.com" };
    expect(samePerson(u, { nombre: "Otra", correo: "ANA@ejemplo.com" })).toBe(true);
    expect(samePerson(u, { nombre: "Ana Pérez" })).toBe(true);
    expect(samePerson(u, { nombre: "Ana" })).toBe(false);
    expect(samePerson(u, { nombre: "Ana Pérez", correo: "otra@ejemplo.com" })).toBe(false);
  });
});

describe.each(BACKENDS)("cuenta del área para Google Chat en %s", (backend) => {
  async function area(withDriver = true) {
    const space = fakeSpace();
    const clock = { t: Date.now() };
    let work!: Parameters<NonNullable<Parameters<typeof makeApp>[5]["onRoutes"]>>[0]["work"];
    const a = await makeApp(backend, "multi", {}, FAST, false, { workspaces: mock, workOptions: { areaDriver: withDriver ? space.driver : null, now: () => clock.t }, onRoutes: (r) => (work = r.work) });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, LAURA.correo, LAURA.nombre, "203.0.113.71", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, ANA.correo, ANA.nombre, "203.0.113.72", { leaderId: lider.user.id });
    const luis = await addMember(a, admin, "luis@ejemplo.com", "Luis Gómez", "203.0.113.73");
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
    /** Una pasada del reloj: lee el espacio y corre lo que dispare. */
    const pass = async () => {
      clock.t += 4 * 60_000;
      const n = await work.automations.tick();
      await work.automations.idle();
      return n;
    };
    return { a, space, clock, pass, admin, lider, ana, luis };
  }

  it("el conector: lo configura el admin o un líder; probar no saca el contenido; desconectar borra su sesión", async () => {
    const { a, space, lider, ana } = await area();
    const none = (await ana.browser.req("GET", "/api/connectors/chat/area")).body as unknown as AreaChatView;
    expect(none).toMatchObject({ modo: "navegador", cliente: { listo: false, desde: null }, autorizada: null, cuenta: null, puede: false, admin: false, ventana: true });
    expect((await ana.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" })).status).toBe(403);
    expect((await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: "https://chat.googleapis.com/v1/spaces/X/messages?key=a&token=b", nombre: "Equipo Datos" })).status).toBe(400);
    const saved = (await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" })).body as unknown as AreaChatView;
    expect(saved.cuenta).toMatchObject({ espacio: "Equipo Datos", enlace: ROOM, correo: null, conectadaPor: LAURA.nombre, probada: null, problema: null });

    space.post({ autor: ANA, texto: "Un mensaje privado del equipo" });
    expect((await ana.browser.req("POST", "/api/connectors/chat/area/test")).status).toBe(403);
    const test = await lider.browser.req("POST", "/api/connectors/chat/area/test");
    expect(test.body).toEqual({ ok: true, correo: DATA.correo, mensajes: 1, problema: null });
    expect(test.raw).not.toContain("privado");
    expect(((await ana.browser.req("GET", "/api/connectors/chat/area")).body as unknown as AreaChatView).cuenta).toMatchObject({ correo: DATA.correo, probada: expect.any(Number) });

    expect((await lider.browser.req("POST", "/api/connectors/chat/area/login")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(space.calls.login).toBe(1);

    const gone = (await lider.browser.req("DELETE", "/api/connectors/chat/area")).body as unknown as AreaChatView;
    expect(gone.cuenta).toBeNull();
    expect(space.calls.forget).toBe(1);
    expect((await a.store.auditEntries(50)).map((e) => e.action)).toEqual(expect.arrayContaining(["connector.chat.area.save", "connector.chat.area.test", "connector.chat.area.disconnect"]));
  }, 120_000);

  it("sin un Linky que abra navegadores, lo dice; sin la cuenta, lo que lee el espacio no se guarda y sus plantillas no aparecen", async () => {
    const { lider } = await area(false);
    const v = (await lider.browser.req("GET", "/api/connectors/chat/area")).body as unknown as AreaChatView;
    expect(v).toMatchObject({ modo: null, ventana: false, puede: true });
    const draft = { nombre: "Responder", cuando: { tipo: "chat", evento: "respuesta", hilo: "revision", de: "equipo" }, pasos: [{ tipo: "revisar_persona" }], sinPreguntar: true };
    const r = await lider.browser.req("POST", "/api/automations", draft);
    expect(r.status).toBe(409);
    expect(String(r.body.message ?? r.body.error)).toMatch(/cuenta del área/);
    const ids = ((await lider.browser.req("GET", "/api/automation-templates")).body as unknown as TemplatesView).plantillas.map((t) => t.id);
    expect(ids).not.toContain("fabrica:responder-revision");
  }, 120_000);

  it("líder: cuando alguien de su equipo responde en su hilo de la revisión, vuelve a revisarle y le contesta ahí una sola vez", async () => {
    const { space, pass, lider, luis } = await area();
    await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" });
    const root = space.post({ autor: DATA, texto: "*Laura Ríos*\n@Ana Pérez  Revisión Azure (27-11)\nNo tienes ninguna tarea registrada en este sprint.", menciones: [{ nombre: "Ana Pérez" }] });
    const templates = (await lider.browser.req("GET", "/api/automation-templates")).body as unknown as TemplatesView;
    expect(templates.plantillas.map((t) => t.id)).toEqual(expect.arrayContaining(["fabrica:responder-revision", "fabrica:revision-espacio"]));
    const made = (await lider.browser.req("POST", "/api/automation-templates/fabrica:responder-revision/use", {})).body as unknown as Automation;
    expect(made.cuando).toEqual({ tipo: "chat", evento: "respuesta", hilo: "revision", de: "equipo", contiene: "" });

    // La primera lectura solo toma nota de lo que ya había.
    space.post({ autor: ANA, texto: "Ya la registré", hilo: root.hilo });
    await pass();
    expect(space.sent).toHaveLength(0);

    space.post({ autor: ANA, texto: "@Laura Ríos ya corregí", hilo: root.hilo });
    space.post({ autor: { nombre: "Luis Gómez" }, texto: "yo también corregí", hilo: root.hilo });
    space.post({ autor: ANA, texto: "Mensaje suelto, sin hilo" });
    expect(await pass()).toBe(1);
    expect(space.sent).toHaveLength(1);
    expect(space.sent[0]).toMatchObject({ url: ROOM, hilo: root.hilo, menciones: ["Ana Pérez"] });
    expect(space.sent[0].texto).toMatch(/^\*Laura Ríos\*\n@Ana Pérez Aún falta:\n/);
    const runs = (await lider.browser.req("GET", `/api/automations/${made.id}/runs`)).body as unknown as AutomationRun[];
    expect(runs[0]).toMatchObject({ estado: "hecha" });
    expect(runs[0].detalle[0]).toBe("Mensaje de Ana Pérez en Google Chat: «@Laura Ríos ya corregí»");

    // Lo mismo no corre otra vez, y la respuesta de Linky no dispara nada.
    await pass();
    expect(space.sent).toHaveLength(1);
    void luis;
  }, 180_000);

  it("persona: confirma en su hilo cuando dice que ya corrigió (solo lo suyo) y le avisa cuando la mencionan", async () => {
    const { space, pass, lider, ana } = await area();
    await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" });
    const root = space.post({ autor: DATA, texto: "*Laura Ríos*\n@Ana Pérez  Revisión Azure (27-11)", menciones: [{ nombre: "Ana Pérez" }] });
    const other = space.post({ autor: DATA, texto: "*Laura Ríos*\n@Luis Gómez  Revisión Azure (27-11)", menciones: [{ nombre: "Luis Gómez" }] });
    const fix = (await ana.browser.req("POST", "/api/automation-templates/fabrica:confirmar-correccion/use", {})).body as unknown as Automation;
    const ping = (await ana.browser.req("POST", "/api/automation-templates/fabrica:mencion/use", {})).body as unknown as Automation;
    expect(fix.cuando).toMatchObject({ tipo: "chat", hilo: "mios", contiene: "corregí" });
    // Un usuario no mira lo de su equipo.
    expect((await ana.browser.req("POST", "/api/automations", { nombre: "x", cuando: { tipo: "chat", de: "equipo" }, pasos: [{ tipo: "recordar", texto: "x" }] })).status).toBe(409);
    await pass();

    space.post({ autor: ANA, texto: "Listo, ya corregí la #4101", hilo: root.hilo });
    space.post({ autor: { nombre: "Luis Gómez" }, texto: "ya corregí", hilo: other.hilo });
    space.post({ autor: LAURA, texto: "@Ana Pérez revisa la HU de tableros", menciones: [{ nombre: "Ana Pérez" }] });
    await pass();
    expect(space.sent).toHaveLength(1);
    expect(space.sent[0]).toMatchObject({ hilo: root.hilo, menciones: ["Ana Pérez"] });
    expect(space.sent[0].texto).toMatch(/^\*Ana Pérez\*\n@Ana Pérez (Aún falta:\n• |Quedó al día)/);
    const notices = (await ana.browser.req("GET", "/api/notices")).body as unknown as NoticesView;
    expect(notices.avisos.map((n) => n.texto)).toEqual(expect.arrayContaining([expect.stringMatching(/^Mensaje de Laura Ríos en Google Chat: «@Ana Pérez revisa la HU de tableros»/)]));
    expect(notices.avisos.some((n) => /Laura Ríos te mencionó en Google Chat: @Ana Pérez revisa la HU de tableros/.test(n.texto))).toBe(true);
    void ping;
  }, 180_000);

  it("un Si mira el mensaje: lo que dice y quién lo escribió lo mandan por Sí o por No, y el paso común corre una vez por mensaje", async () => {
    const { space, pass, lider } = await area();
    await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" });
    const made = (await lider.browser.req("POST", "/api/automations", {
      nombre: "Urgentes del espacio",
      cuando: { tipo: "chat", evento: "mensaje", hilo: "cualquiera" },
      pasos: [{ tipo: "recordar", texto: "Urgente de {autor}" }, { tipo: "recordar", texto: "Sin prisa: {mensaje}" }, { tipo: "recordar", texto: "Leído" }],
      grafo: {
        nodos: [{ id: "s", clase: "si", si: { mensaje: "urgente" } }, { id: "a", clase: "paso", paso: 0 }, { id: "b", clase: "paso", paso: 1 }, { id: "c", clase: "paso", paso: 2 }],
        aristas: [{ de: "inicio", a: "s" }, { de: "s", a: "a", salida: "si" }, { de: "s", a: "b", salida: "no" }, { de: "a", a: "c" }, { de: "b", a: "c" }],
      },
    })).body as unknown as Automation;
    expect(made.id, JSON.stringify(made)).toBeTruthy();
    await pass();
    space.post({ autor: ANA, texto: "Es URGENTE: el tablero no carga" });
    space.post({ autor: { nombre: "Luis Gómez" }, texto: "Mañana reviso lo de ventas" });
    await pass();
    const runs = ((await lider.browser.req("GET", `/api/automations/${made.id}/runs`)).body as unknown as AutomationRun[]).slice().reverse();
    expect(runs.map((r) => r.nodos)).toMatchObject([
      { s: { lineas: ["Sí: el mensaje cumple.", expect.any(String)] }, a: { estado: "hecha", lineas: ["Urgente de Ana Pérez"] }, b: { estado: "omitida" }, c: { estado: "hecha", lineas: ["Leído"] } },
      { s: { lineas: ["No: el mensaje no cumple.", expect.any(String)] }, a: { estado: "omitida" }, b: { estado: "hecha", lineas: ["Sin prisa: Mañana reviso lo de ventas"] }, c: { estado: "hecha", lineas: ["Leído"] } },
    ]);
  }, 180_000);

  it("responder en el hilo pide la cuenta del área y un disparador de Google Chat", async () => {
    const { lider } = await area();
    const base = { nombre: "x", cuando: { tipo: "semanal", dias: [1], hora: "08:00" }, pasos: [{ tipo: "google_chat", texto: "Hola", hilo: "responder" }] };
    expect((await lider.browser.req("POST", "/api/automations", base)).status).toBe(400);
    const onChat = { ...base, cuando: { tipo: "chat", evento: "mencion" } };
    expect((await lider.browser.req("POST", "/api/automations", onChat)).status).toBe(409);
    await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: ROOM, nombre: "Equipo Datos" });
    expect((await lider.browser.req("POST", "/api/automations", onChat)).status).toBe(200);
  }, 120_000);
});
