/**
 * Plantillas de automatización por HTTP, desde el asistente y en los dos almacenes: las de fábrica se usan y no se
 * cambian; usar una crea con un clic la automatización de la persona; las propias se guardan, cambian y borran; el líder
 * comparte las suyas con su equipo, que las ve y las usa sin cambiarlas. Azure es el doble del CLI y ningún modelo se
 * llama: el de la prueba es simulado.
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { askReason } from "../server/linky/permissions.js";
import { cardFor, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import type { registerRoutes } from "../server/routes.js";
import type { Automation, AutomationTemplate, AutomationsView, TemplatesView } from "../shared/work.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type App, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

type Work = ReturnType<typeof registerRoutes>["work"];
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const remind = { nombre: "Cerrar el día", cuando: { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "17:00" }, hacer: { tipo: "recordar", texto: "Revisar mis Tasks." } };

describe.each(BACKENDS)("plantillas de automatización en %s", (backend) => {
  async function area() {
    let work!: Work;
    const model = new MockLanguageModelV4({ doGenerate: revisor() });
    const a = await makeApp(backend, "multi", {}, FAST, false, {
      workspaces: mock,
      ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null },
      onRoutes: (r) => (work = r.work),
    });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "persona.demo@ejemplo.com", "Laura Ríos", "203.0.113.41", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.42", { leaderId: lider.user.id });
    const luis = await addMember(a, admin, "luis@ejemplo.com", "Luis Gómez", "203.0.113.43");
    return { a, work, lider, ana, luis };
  }
  type Person = Awaited<ReturnType<typeof area>>["ana"];
  const view = async (p: Person) => (await p.browser.req("GET", "/api/automation-templates")).body as unknown as TemplatesView;
  const ids = (v: TemplatesView, origen?: AutomationTemplate["origen"]) => v.plantillas.filter((t) => !origen || t.origen === origen).map((t) => t.id);
  const row = async (a: App, id: string) => (await a.store.userById(id))!;

  it("las de fábrica: cada quien ve las de su rol; un clic crea su automatización lista y activa; no se cambian ni se borran", async () => {
    const { ana, lider } = await area();
    const mine = await view(ana);
    expect(ids(mine, "fabrica")).toEqual(["fabrica:arrancar", "fabrica:entregar-dia", "fabrica:vencida", "fabrica:evidencia", "fabrica:entregar", "fabrica:registrar", "fabrica:resumen", "fabrica:plan", "fabrica:avisar-entregas", "fabrica:sin-tasks", "fabrica:mis-horas", "fabrica:informe-horas-drive", "fabrica:plan-al-entregar", "fabrica:evidencia-drive", "fabrica:hoja-cambio"]);
    expect(ids(await view(lider), "fabrica")).toEqual(expect.arrayContaining(["fabrica:clonar", "fabrica:solicitudes", "fabrica:pestanas", "fabrica:revision-espacio", "fabrica:revision", "fabrica:sprint-siguiente", "fabrica:cerrar-listas", "fabrica:sin-tasks-equipo", "fabrica:horas-equipo", "fabrica:informe-horas-equipo", "fabrica:evidencia-equipo-drive", "fabrica:hoja-cambio-equipo"]));
    expect(mine.comparte).toBe(false);
    // Las de Drive y hojas piden la carpeta o la hoja; las demás no piden nada.
    expect(mine.plantillas.every((t) => !t.usada && (["fabrica:informe-horas-drive", "fabrica:evidencia-drive", "fabrica:hoja-cambio"].includes(t.id) ? t.falta.length === 1 : !t.falta.length))).toBe(true);

    const made = (await ana.browser.req("POST", "/api/automation-templates/fabrica:arrancar/use", {})).body as unknown as Automation;
    expect(made).toMatchObject({ nombre: "Arrancar mis Tasks del día", activa: true, proxima: expect.any(Number), si: { estados: ["planeado"], fecha: "inicia_hoy" }, pasos: [{ tipo: "estado", a: "en_curso" }] });
    expect((await view(ana)).plantillas.find((t) => t.id === "fabrica:arrancar")).toMatchObject({ usada: true });
    // Es suya: la cambia como cualquier otra, y la plantilla no cambia.
    expect((await ana.browser.req("PUT", `/api/automations/${made.id}`, { ...remind, nombre: "Arrancar a las 9" })).status).toBe(200);
    expect((await view(ana)).plantillas.find((t) => t.id === "fabrica:arrancar")).toMatchObject({ titulo: "Arrancar mis Tasks del día", usada: true });

    // La de fábrica no se edita, no se borra ni se comparte; la de un rol que no es el suyo no se usa.
    expect((await ana.browser.req("PUT", "/api/automation-templates/fabrica:arrancar", { titulo: "x", draft: remind })).status).toBe(409);
    expect((await ana.browser.req("DELETE", "/api/automation-templates/fabrica:arrancar")).status).toBe(409);
    expect((await lider.browser.req("POST", "/api/automation-templates/fabrica:arrancar/share", { compartir: true })).status).toBe(409);
    expect((await ana.browser.req("POST", "/api/automation-templates/fabrica:revision/use", {})).status).toBe(404);
    expect((await ana.browser.req("POST", "/api/automation-templates/fabrica:no-existe/use", {})).status).toBe(404);
    expect((await ana.browser.req("POST", "/api/automation-templates/..%2Fadmin/use", {})).status).toBe(400);
  }, 120_000);

  it("las propias: guardar como plantilla, cambiarla, usarla y borrarla; si falta el día y la hora se piden al usarla", async () => {
    const { a, ana, luis } = await area();
    const auto = (await ana.browser.req("POST", "/api/automations", remind)).body as unknown as Automation;
    const saved = (await ana.browser.req("POST", "/api/automation-templates", { automatizacion: auto.id })).body as unknown as AutomationTemplate;
    expect(saved).toMatchObject({ origen: "mia", titulo: "Cerrar el día", icono: "bell", compartida: false, draft: { pasos: [{ tipo: "recordar" }] } });
    // Nadie más la ve, la cambia ni la usa.
    expect(ids(await view(luis))).not.toContain(saved.id);
    expect((await luis.browser.req("PUT", `/api/automation-templates/${saved.id}`, { titulo: "x", draft: remind })).status).toBe(404);
    expect((await luis.browser.req("POST", `/api/automation-templates/${saved.id}/use`, {})).status).toBe(404);

    const changed = (await ana.browser.req("PUT", `/api/automation-templates/${saved.id}`, { titulo: "Cierre de la semana", texto: "El viernes, revisar todo.", icono: "check", draft: { ...remind, cuando: { tipo: "semanal", dias: [5], hora: "16:00" } } })).body as unknown as AutomationTemplate;
    expect(changed).toMatchObject({ titulo: "Cierre de la semana", texto: "El viernes, revisar todo.", icono: "check", draft: { cuando: { dias: [5], hora: "16:00" } } });
    const used = (await ana.browser.req("POST", `/api/automation-templates/${saved.id}/use`, {})).body as unknown as Automation;
    expect(used).toMatchObject({ nombre: "Cerrar el día", cuando: { dias: [5], hora: "16:00" }, activa: true });

    // Una que corre una vez y ya pasó pide el día y la hora, y con ellos crea la automatización.
    const once = (await ana.browser.req("POST", "/api/automation-templates", { titulo: "Entrega del informe", draft: { ...remind, cuando: { tipo: "una_vez", dia: "2025-01-10", hora: "09:00" } } })).body as unknown as AutomationTemplate;
    expect(once.falta).toEqual(["dia", "hora"]);
    expect((await ana.browser.req("POST", `/api/automation-templates/${once.id}/use`, {})).status).toBe(409);
    // Desde el editor: llega la automatización como la dejó la persona, se valida igual y queda ligada a la plantilla.
    expect((await ana.browser.req("POST", `/api/automation-templates/${once.id}/use`, { draft: { ...remind, cuando: { tipo: "una_vez", dia: "2025-01-10", hora: "09:00" } } })).status).toBe(409);
    expect((await ana.browser.req("POST", `/api/automation-templates/${once.id}/use`, { draft: { ...remind, cuando: { tipo: "una_vez", dia: "", hora: "09:00" } } })).status).toBe(400);
    const edited = (await ana.browser.req("POST", `/api/automation-templates/${once.id}/use`, { draft: { ...remind, nombre: "Informe revisado", cuando: { tipo: "una_vez", dia: "2031-02-03", hora: "08:15" } } })).body as unknown as Automation;
    expect(edited).toMatchObject({ nombre: "Informe revisado", cuando: { dia: "2031-02-03", hora: "08:15" }, activa: true });
    expect((await view(ana)).plantillas.find((t) => t.id === once.id)).toMatchObject({ usada: true });
    // Con un draft, la plantilla igual tiene que ser una que la persona puede usar.
    expect((await luis.browser.req("POST", `/api/automation-templates/${once.id}/use`, { draft: remind })).status).toBe(404);
    const later = (await ana.browser.req("POST", `/api/automation-templates/${once.id}/use`, { dia: "2031-02-04", hora: "10:30" })).body as unknown as Automation;
    expect(later).toMatchObject({ cuando: { tipo: "una_vez", dia: "2031-02-04", hora: "10:30" }, proxima: expect.any(Number) });

    expect((await ana.browser.req("DELETE", `/api/automation-templates/${saved.id}`)).status).toBe(200);
    expect(ids(await view(ana), "mia")).toEqual([once.id]);
    // Lo creado con ella se queda.
    expect(((await ana.browser.req("GET", "/api/automations")).body as unknown as AutomationsView).automatizaciones.map((x) => x.id)).toContain(used.id);
    // Borrar los datos de la persona se lleva sus plantillas.
    await a.store.deleteUserData(ana.user.id);
    expect(await a.store.templates(ana.user.id)).toEqual([]);
  }, 120_000);

  it("el líder comparte las suyas: su equipo las ve y las usa, no las cambia; quien no es de su equipo no las ve", async () => {
    const { a, lider, ana, luis } = await area();
    const t = (await lider.browser.req("POST", "/api/automation-templates", { titulo: "Entregar el viernes", texto: "Lo del equipo, a las 4.", icono: "check", draft: { ...remind, nombre: "Entregar el viernes", cuando: { tipo: "semanal", dias: [5], hora: "16:00" } } })).body as unknown as AutomationTemplate;
    expect(ids(await view(ana))).not.toContain(t.id);
    expect((await view(lider)).comparte).toBe(true);
    expect((await lider.browser.req("POST", `/api/automation-templates/${t.id}/share`, { compartir: true })).body).toMatchObject({ compartida: true });

    const got = (await view(ana)).plantillas.find((x) => x.id === t.id);
    expect(got).toMatchObject({ origen: "compartida", de: "Laura Ríos", titulo: "Entregar el viernes", texto: "Lo del equipo, a las 4." });
    expect(ids(await view(luis))).not.toContain(t.id);
    // La usa (y la automatización es de ella), pero no la cambia, no la borra ni la comparte.
    const used = (await ana.browser.req("POST", `/api/automation-templates/${t.id}/use`, {})).body as unknown as Automation;
    expect(used).toMatchObject({ nombre: "Entregar el viernes", activa: true });
    expect((await a.store.automations(ana.user.id)).map((x) => x.id)).toContain(used.id);
    expect((await a.store.automations(lider.user.id)).map((x) => x.id)).not.toContain(used.id);
    for (const [m, url, body] of [["PUT", "", { titulo: "x", draft: remind }], ["DELETE", "", undefined], ["POST", "/share", { compartir: false }]] as const) {
      expect((await ana.browser.req(m, `/api/automation-templates/${t.id}${url}`, body)).status, `${m} ${url}`).toBe(404);
    }
    // Un usuario no comparte.
    const own = (await ana.browser.req("POST", "/api/automation-templates", { titulo: "Mía", draft: remind })).body as unknown as AutomationTemplate;
    expect((await ana.browser.req("POST", `/api/automation-templates/${own.id}/share`, { compartir: true })).status).toBe(409);
    // Lo que el líder cambia le llega al equipo; si deja de compartirla, ya no la ven.
    await lider.browser.req("PUT", `/api/automation-templates/${t.id}`, { titulo: "Entregar el viernes a las 3", draft: { ...remind, cuando: { tipo: "semanal", dias: [5], hora: "15:00" } } });
    expect((await view(ana)).plantillas.find((x) => x.id === t.id)).toMatchObject({ titulo: "Entregar el viernes a las 3", draft: { cuando: { hora: "15:00" } } });
    await lider.browser.req("POST", `/api/automation-templates/${t.id}/share`, { compartir: false });
    expect(ids(await view(ana))).not.toContain(t.id);
    // Si Ana deja el equipo, lo compartido deja de valer aunque la copia siga.
    await lider.browser.req("POST", `/api/automation-templates/${t.id}/share`, { compartir: true });
    await a.store.updateUser(ana.user.id, { leaderId: null });
    expect(ids(await view(ana))).not.toContain(t.id);
    // La copia sigue en la base (cifrada con la clave del líder) hasta que él la cambie o la quite.
    expect(JSON.stringify(await a.store.templateShares(ana.user.id))).toContain("Entregar el viernes a las 3");
  }, 120_000);

  it("desde el chat: ve las plantillas, crea con una (tarjeta solo si escribirá sin preguntar) y guarda una como plantilla", async () => {
    const { a, work, lider, ana } = await area();
    const ctxOf = async (id: string): Promise<ToolContext> => {
      const user = await row(a, id);
      return { user, requests: work.people.requests, work, conversationId: "c", ws: a.workspaces.forUser(user), files: {} as never, memory: {} as never, history: { messages: [], previews: {} } };
    };
    const ctx = await ctxOf(ana.user.id);
    const listed = JSON.parse((await runTool("plantillas", {}, ctx)).text) as { plantillas: Array<{ id: string; queHace: string[] }> };
    expect(listed.plantillas.find((t) => t.id === "fabrica:entregar")?.queHace).toEqual(expect.arrayContaining([expect.stringMatching(/De lunes a viernes a las 17:00/)]));
    // Sin la tarjeta no crea nada.
    expect((await runTool("plantilla_usar", { id: "fabrica:entregar" }, ctx)).ok).toBe(false);
    const card = await cardFor("plantilla_usar", ctx, { id: "fabrica:entregar" });
    expect(card).toMatchObject({ title: "Usar plantilla: Recordarme entregar", summary: expect.arrayContaining(["De lunes a viernes a las 17:00, menos festivos"]) });
    expect(await askReason("normal", "plantilla_usar", ctx.history, card.backing)).toBeNull();
    const done = await runApproved("plantilla_usar", { id: "fabrica:entregar" }, ctx);
    expect(done).toMatchObject({ ok: true, outcome: ["Creada y activa", expect.stringMatching(/Próxima vez/)] });
    // Una hora que no es una hora se rechaza; la que falta se pide.
    expect((await cardFor("plantilla_usar", ctx, { id: "fabrica:entregar", hora: "25:00" })).blocked).toBeTruthy();

    const auto = JSON.parse(done.text) as { id: string };
    expect((await runApproved("plantilla_guardar", { automatizacion: auto.id, titulo: "Mi cierre" }, ctx))).toMatchObject({ ok: true, outcome: ["Plantilla «Mi cierre» guardada"] });
    expect((await runApproved("plantilla_guardar", { automatizacion: auto.id, compartir: true }, ctx)).ok).toBe(false);
    // El líder la comparte: la tarjeta lo dice y pregunta.
    const lctx = await ctxOf(lider.user.id);
    const mine = (await lider.browser.req("POST", "/api/automations", remind)).body as unknown as Automation;
    const share = await cardFor("plantilla_guardar", lctx, { automatizacion: mine.id, compartir: true });
    expect(await askReason("normal", "plantilla_guardar", lctx.history, share.backing)).toMatch(/tu equipo/);
    expect(await runApproved("plantilla_guardar", { automatizacion: mine.id, compartir: true }, lctx)).toMatchObject({ ok: true, outcome: [expect.any(String), "Compartida con tu equipo"] });
    expect((await view(ana)).plantillas.filter((t) => t.origen === "compartida")).toHaveLength(1);
    // En un turno que lanzó una automatización solo se leen.
    const scheduled = { ...ctx, work: { ...work, scheduled: true } };
    expect((await runApproved("plantilla_usar", { id: "fabrica:entregar" }, scheduled)).ok).toBe(false);
    expect((await runTool("plantillas", {}, scheduled)).ok).toBe(true);
  }, 120_000);
});
