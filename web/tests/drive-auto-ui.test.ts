/**
 * Drive, hojas y correo en el constructor de automatizaciones y en el chat, desde la interfaz compilada en un Chrome o Edge sin
 * ventana, con el servidor real del área, Azure simulado, el Puente.gs real en el Apps Script simulado (Drive simulado) y un modelo
 * simulado: nada llega a Google de verdad y ninguna prueba llama a una IA.
 * - Líder: las plantillas nuevas del equipo (y no las de la persona); «Usar» una que pide la carpeta la deja marcada; el disparador
 *   «cuando cambie una hoja o un archivo de Drive» con su hoja vinculada; un flujo con un informe del equipo subido a Drive,
 *   compartido con el equipo y avisado por correo, con el enlace del paso anterior; el disparador de correo que responde a quien escribió.
 * - Persona: sus plantillas (informe propio, evidencia de sus Tasks) y, en sus pasos, sin el informe del equipo ni «Enviar como».
 * - Desde el chat: «cada viernes sube mi informe…» arma la automatización con su tarjeta de permiso; «sube mi informe a esta
 *   carpeta» muestra los nombres reales de Drive y, al permitirlo, el archivo queda en la carpeta.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { MockLanguageModelV4 } from "ai/test";
import type { Locator, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { HoursPerson } from "../shared/hours.js";
import type { Ai } from "../server/ai/providers.js";
import { cleanup, runCleanup, toolResults } from "./e2e/day.js";
import { LINKY, startGoogleApps } from "./e2e/googleApps.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores } from "./stores.js";

let ui: Ui | null = null;
let prevMode: string | undefined;

beforeAll(async () => {
  prevMode = process.env.LINKY_AZURE_MODE;
  process.env.LINKY_AZURE_MODE = "mock";
  ui = await openUi();
}, 300_000);

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

afterAll(async () => {
  await ui?.close();
  if (prevMode === undefined) delete process.env.LINKY_AZURE_MODE;
  else process.env.LINKY_AZURE_MODE = prevMode;
}, 120_000);

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const LEAD = "responsable.demo@ejemplo.com", MEMBER = "persona.demo@ejemplo.com";
const FOLDER = "https://drive.google.com/drive/folders/1CarpetaInformesDelEquipoDatos0123";
const MY_FOLDER_ID = "1CarpetaInformesDeJonathan0123456789abc";
const MY_FOLDER = `https://drive.google.com/drive/folders/${MY_FOLDER_ID}`;

/** Un informe de horas ficticio (el de verdad sale de Azure y Ripor). */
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
      { fecha: "2026-11-17", dia: "martes", estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5, diferencia: 0 },
    ],
    totales: { esperado: 17, azure: 17, ripor: 17, diferencia: 0 },
    diasConDiferencias: [],
    sprintsDisponibles: [],
    fuentes: { azure: true, ripor: true },
    avisos: [],
  } as unknown as HoursPerson["report"],
});

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const finish = (r: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: r, raw: r }, usage });
const text = (t: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: t }, { type: "text-end", id: "t" }];
let n = 0;
const call = (toolName: string, input: unknown, intro = "") => [...(intro ? text(intro) : []), { type: "tool-call", toolCallId: `d${++n}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
const say = (t: string) => [...text(t), finish("stop")];

type Prompt = Array<{ role: string; content: unknown }>;
/** Un asistente de mentira: según lo que pide la persona, arma la automatización o sube su informe a la carpeta. */
function scripted(): Ai {
  const lastAsk = (prompt: Prompt) => {
    const m = [...prompt].reverse().find((x) => x.role === "user");
    return Array.isArray(m?.content) ? (m.content as Array<{ text?: string }>).map((p) => p.text ?? "").join(" ") : String(m?.content ?? "");
  };
  const steps = (prompt: Prompt) => {
    // Solo lo que pasó después del último pedido de la persona.
    const lastUser = prompt.map((m) => m.role).lastIndexOf("user");
    const r = toolResults(prompt.slice(lastUser) as never);
    const had = (name: string) => [...r].reverse().find((x) => x.name === name);
    if (/cada viernes/i.test(lastAsk(prompt))) {
      if (!had("herramientas_buscar")) return call("herramientas_buscar", { necesidad: "crear una automatización", nombres: ["automatizacion_guardar", "automatizacion_probar"] });
      const saved = had("automatizacion_guardar");
      if (!saved)
        return call(
          "automatizacion_guardar",
          { nombre: "Mi informe de horas a Drive", cuando: { tipo: "semanal", dias: [5], hora: "16:00" }, pasos: [{ tipo: "drive_subir", documento: "horas", formato: "pdf", carpeta: MY_FOLDER }, { tipo: "recordar", texto: "Tu informe de horas quedó en Drive: {enlace}" }] },
          "Te armo la automatización. ",
        );
      return say(saved.denied ? "Entendido: no la guardo." : "Listo: cada viernes a las 16:00 subo tu informe a la carpeta y te aviso con el enlace.");
    }
    if (!had("herramientas_buscar")) return call("herramientas_buscar", { necesidad: "subir un informe a Drive", nombres: ["drive_hacer"] });
    const up = had("drive_hacer");
    if (!up) return call("drive_hacer", { accion: "subir", documento: "horas", formato: "pdf", carpeta: MY_FOLDER }, "Esto es lo que subo a tu carpeta. ");
    return say(up.denied ? "Entendido: no subo nada." : "Listo: tu informe quedó en la carpeta.");
  };
  const model = new MockLanguageModelV4({
    doGenerate: revisor() as never,
    doStream: async (o: { prompt: unknown }) => ({ stream: new ReadableStream({ start: (c) => (steps(o.prompt as Prompt).forEach((p) => c.enqueue(p)), c.close()) }) }) as never,
  });
  return { status: { configured: true, provider: "anthropic", model: "simulado" }, model, transcriber: null, embedder: null, problem: null };
}

describe("Drive, hojas y correo en el constructor y en el chat (navegador sin ventana)", () => {
  it("plantillas de líder y de persona, disparadores de hoja y de correo, un flujo de Drive y correo, y desde el chat", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Drive en el constructor: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY, origins: new Set([ORIGIN, origin]) }, FAST, true, {
      staticDir: ui!.dist,
      ai: scripted(),
      puente: { waitMs: 30_000, lapsPerMinute: 100_000 },
      workOptions: { hoursOf: async (u) => report(u.name, u.email ?? "") },
    });
    const g = await startGoogleApps(() => a.app);
    cleanup.push(g.close);
    await g.item({ id: MY_FOLDER_ID, title: "Informes de Jonathan", folder: true });
    const admin = await bootstrapAdmin(a);
    expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
    const camila = await addMember(a, admin, LEAD, "Camila Restrepo", "203.0.113.41", { role: "lider", teamTag: "CAMILA RESTREPO" });
    const jonathan = await addMember(a, admin, MEMBER, "Jonathan Contreras", "203.0.113.42", { leaderId: camila.user.id });
    for (const [m, email] of [[camila, LEAD], [jonathan, MEMBER]] as const) {
      await a.store.updateUser(m.user.id, { onboarded: true });
      expect(await g.open(email, String((await m.browser.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
      await a.store.forgetDevices(m.user.id);
    }
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    // Pasan los minutos: el puente de cada persona da sus vueltas.
    let on = true;
    const minutes = (async () => {
      while (on) {
        for (const email of [LEAD, MEMBER]) await g.tick(email);
        await new Promise((r) => setTimeout(r, 150));
      }
    })();
    cleanup.push(async () => {
      on = false;
      await minutes;
    });
    // Una hoja ya vinculada por la líder (datos ficticios): el disparador y los pasos de hoja la ofrecen por su nombre.
    await a.store.addSheet(camila.user.id, { archivo: "1HojaSeguimientoDelEquipoDatos0123456789abcdef", titulo: "Seguimiento del equipo", pestanas: [{ gid: 0, nombre: "Entregas", encabezado: 1, columnas: ["Task", "Persona", "Estado", "Enlace"], filas: 40 }] });

    const errors: string[] = [];
    const enter = async (email: string) => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 1100 } });
      cleanup.push(() => context.close());
      const page: Page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };
    const openPanel = async (page: Page) => {
      await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
      // Las automatizaciones son páginas (la lista y el editor), sin nada encima.
      const panel = page.getByRole("main");
      await panel.getByRole("group", { name: "Para ti" }).waitFor();
      return panel;
    };
    /** Un nodo del lienzo por su nombre (Disparador: …, Paso 1: …). */
    const node = (panel: Locator, name: RegExp) => panel.locator(".flow-canvas .fnode__main").and(panel.getByRole("button", { name }));
    /** Toca un nodo del lienzo; si quedó fuera de la vista (el lienzo se angosta con los ajustes abiertos), primero «Ver todo». */
    const tap = async (panel: Locator, name: RegExp) => {
      const flow = panel.locator(".flow-canvas");
      const [box, area] = [await node(panel, name).boundingBox(), await flow.boundingBox()];
      if (!box || !area || box.x < area.x || box.x + box.width > area.x + area.width) {
        await flow.getByRole("button", { name: "Ver todo el flujo" }).click();
        await panel.page().waitForTimeout(300);
      }
      await node(panel, name).click();
    };
    /** La frase del flujo, en sus ajustes (la columna derecha sin nodo elegido). */
    const sentence = async (panel: Locator) => {
      await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
      const text = await panel.locator(".flow-sentence").innerText();
      await panel.page().keyboard.press("Escape");
      return text;
    };
    /** Vuelve a la lista; si quedó algo sin guardar, sale sin guardarlo. */
    const leave = async (panel: Locator) => {
      await panel.getByRole("button", { name: "Automatizaciones" }).click();
      const discard = panel.page().getByRole("button", { name: "Salir sin guardar" });
      const list = panel.getByRole("group", { name: "Para ti" });
      await discard.or(list).first().waitFor();
      if (await discard.isVisible()) await discard.click();
      await list.waitFor();
    };
    const steps = (panel: Locator) => node(panel, /^Paso \d:/).evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
    const pick = async (page: Page, scope: Locator, label: string, option: string) => {
      await scope.getByLabel(label, { exact: true }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    };
    // Las de fábrica que la persona puede usar (las de líder que no puede salen con candado y no cuentan).
    const factory = (panel: Locator) => panel.getByRole("region", { name: "Plantillas" });
    const titles = async (panel: Locator) => (await factory(panel).locator(".auto--template:not(.is-locked) .auto__name").allInnerTexts()).map((t) => t.trim());

    // 1. Líder: las plantillas del equipo (informe a Drive, evidencia, la hoja del equipo, avisar al equipo), no las de la persona.
    const lead = await enter("responsable.demo@ejemplo.com");
    let panel = await openPanel(lead);
    const leaderTitles = await titles(panel);
    expect(leaderTitles).toEqual(expect.arrayContaining(["Informe semanal de horas del equipo a una carpeta de Drive", "Guardar la evidencia de lo que entrega el equipo en Drive", "Marcar en la hoja del equipo lo que entregan", "Avisarle a mi equipo cuando cambie una hoja", "Avisarme cuando cambie una hoja", "Actualizar el plan del área al entregar una Task"]));
    expect(leaderTitles).not.toContain("Mi informe de horas a una carpeta de Drive");
    await factory(panel).locator(".auto", { hasText: "Informe semanal de horas del equipo a una carpeta de Drive" }).scrollIntoViewIfNeeded();
    expect(await factory(panel).locator(".auto", { hasText: "Informe semanal de horas del equipo a una carpeta de Drive" }).innerText()).toMatch(/Pide la carpeta de Drive/);
    await shot(lead, "01-plantillas-del-lider");

    // 2. «Usar» la del informe: el editor abre el paso que pide la carpeta, marcado.
    await panel.getByRole("button", { name: "Usar Informe semanal de horas del equipo a una carpeta de Drive" }).click();
    await panel.getByText(/Falta la carpeta de Drive donde va\./).waitFor();
    const open = panel.locator(".flow-inspector");
    await open.getByRole("textbox", { name: "A la carpeta" }).waitFor();
    expect(await open.locator(".field__error").first().innerText()).not.toBe("");
    await panel.getByText(/Desde la plantilla «Informe semanal/).waitFor();
    await shot(lead, "02-plantilla-pide-la-carpeta");
    expect(await sentence(panel)).toMatch(/^Cada viernes a las 16:00, menos festivos → Subir el informe de horas de tu equipo en Excel a la carpeta por elegir y recordarte: El informe de horas del equipo quedó en Drive: el enlace del archivo\.$/);
    await tap(panel, /^Paso 1:/);
    await open.getByRole("textbox", { name: "A la carpeta" }).fill(FOLDER);
    await expect.poll(() => open.locator(".field__error").count()).toBe(0);
    await leave(panel);

    // 3. Disparador «cuando cambie una hoja o un archivo de Drive»: la hoja vinculada por su nombre, o un enlace.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const catalog = panel.getByRole("region", { name: "Catálogo de nodos" });
    await catalog.getByRole("group", { name: "Hojas y Drive" }).waitFor();
    expect(await catalog.getByRole("group", { name: "Hojas y Drive" }).getByRole("button").allInnerTexts()).toEqual(expect.arrayContaining([expect.stringMatching(/^Crear un archivo desde una plantilla/), expect.stringMatching(/^Subir un informe o evidencia/), expect.stringMatching(/^Compartir/), expect.stringMatching(/^Mover a una carpeta/)]));
    expect(await catalog.getByRole("group", { name: "Correo" }).locator(".pal-item").allInnerTexts()).toEqual([expect.stringMatching(/^Enviar un correo/)]);
    expect(await catalog.getByRole("group", { name: "Hojas y Drive" }).getByRole("button").allInnerTexts()).toEqual(expect.arrayContaining([expect.stringMatching(/^Leer una fila/), expect.stringMatching(/^Agregar una fila/), expect.stringMatching(/^Crear una pestaña desde una modelo/)]));
    await catalog.getByRole("button", { name: /^Recordarme/ }).click();
    await tap(panel, /^Disparador:/);
    await panel.getByRole("radio", { name: /^Cambia una hoja o un archivo/ }).click();
    await panel.getByRole("group", { name: "Hojas vinculadas" }).getByRole("button", { name: "Seguimiento del equipo" }).click();
    await tap(panel, /^Paso 1:/);
    const reminder = panel.locator(".flow-inspector");
    await reminder.getByRole("textbox", { name: "Texto del aviso" }).fill("Cambió");
    await reminder.getByRole("button", { name: "Poner nombre del archivo" }).click();
    await reminder.getByRole("button", { name: "Poner enlace del archivo" }).click();
    expect(await reminder.getByRole("textbox", { name: "Texto del aviso" }).inputValue()).toBe("Cambió {nombre} {enlace}");
    expect(await sentence(panel)).toBe("Cuando cambie «Seguimiento del equipo» → Recordarte: Cambió el nombre del archivo el enlace del archivo.");
    await tap(panel, /^Disparador:/);
    await shot(lead, "03-disparador-cambio-de-hoja");
    await leave(panel);

    // 4. Un flujo de Drive y correo: cada viernes, el informe del equipo a la carpeta, compartido con el equipo y avisado por correo.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    await catalog.getByRole("button", { name: /^Subir un informe o evidencia/ }).click();
    let card = panel.locator(".flow-inspector");
    await pick(lead, card, "Documento", "El informe de horas de tu equipo");
    await card.getByRole("textbox", { name: "A la carpeta" }).fill(FOLDER);
    await catalog.getByRole("button", { name: /^Compartir/ }).click();
    card = panel.locator(".flow-inspector");
    const share = card.getByRole("group", { name: "Con" });
    await share.getByRole("button", { name: "Mi líder" }).click();
    await share.getByRole("button", { name: "Todo mi equipo" }).click();
    await card.getByRole("textbox", { name: "Y estos correos" }).fill("auditoria.externa@proveedor.co");
    await card.getByRole("radio", { name: "comentar" }).click();
    await catalog.getByRole("button", { name: /^Enviar un correo/ }).click();
    card = panel.locator(".flow-inspector");
    const to = card.getByRole("group", { name: "Para" });
    await to.getByRole("button", { name: "Mi líder" }).click();
    await to.getByRole("button", { name: "Todo mi equipo" }).click();
    await card.getByRole("textbox", { name: "Asunto" }).fill("Informe de horas del equipo:");
    await card.getByRole("button", { name: "Poner nombre del archivo" }).first().click();
    await card.getByLabel("Mensaje", { exact: true }).fill("Hola, quedó el informe de la semana en Drive:");
    await card.getByRole("button", { name: "Poner enlace del archivo" }).last().click();
    await card.getByRole("textbox", { name: "Enviar como" }).fill("area.datos@empresa.co");
    expect(await card.getByLabel("Mensaje", { exact: true }).inputValue()).toBe("Hola, quedó el informe de la semana en Drive: {enlace}");
    await tap(panel, /^Disparador:/);
    for (const d of ["lunes", "martes", "miércoles", "jueves"]) await panel.getByRole("button", { name: d, exact: true }).click();
    await panel.getByLabel("Hora", { exact: true }).fill("16:00");
    await tap(panel, /^Disparador:/);
    await panel.locator(".flow-inspector").getByRole("button", { name: "Cerrar la configuración" }).click();
    await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Informe del viernes a Drive");
    expect(await sentence(panel)).toBe(
      "Cada viernes a las 16:00, menos festivos → Subir el informe de horas de tu equipo en Excel a la carpeta del enlace, compartir el archivo del paso anterior con tu equipo y auditoria.externa@proveedor.co (puede comentar) y enviar un correo a tu equipo: «Informe de horas del equipo: el nombre del archivo» como area.datos@empresa.co.",
    );
    expect(await steps(panel)).toEqual([expect.stringMatching(/Hojas y Drive · Subir un informe o evidencia/), expect.stringMatching(/Hojas y Drive · Compartir/), expect.stringMatching(/Correo · Enviar un correo/)]);
    await tap(panel, /^Paso 3:/);
    await shot(lead, "04-constructor-drive-y-correo");
    await tap(panel, /^Paso 2:/);
    await panel.locator(".flow-inspector").getByRole("group", { name: "Con" }).scrollIntoViewIfNeeded();
    await shot(lead, "05-compartir-fuera-del-equipo");
    await leave(panel);

    // 5. Disparador de correo: le responde a quien escribió con el asunto del correo que llegó.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    await catalog.getByRole("button", { name: /^Enviar un correo/ }).click();
    await tap(panel, /^Disparador:/);
    await panel.getByRole("radio", { name: /^Llega un correo/ }).click();
    await panel.getByLabel("De", { exact: true }).fill("mesa.ayuda@empresa.co");
    await panel.getByLabel("El asunto contiene").fill("Solicitud");
    await tap(panel, /^Paso 1:/);
    card = panel.locator(".flow-inspector");
    const reply = card.getByRole("group", { name: "Para" });
    await reply.getByRole("button", { name: "Mi líder" }).click();
    await reply.getByRole("button", { name: "Quien escribió el correo" }).click();
    await card.getByRole("textbox", { name: "Asunto" }).fill("Recibida:");
    await card.getByRole("button", { name: "Poner asunto del correo" }).first().click();
    await card.getByLabel("Mensaje", { exact: true }).fill("Recibí tu solicitud; la reviso hoy y te escribo con el número de la Task.");
    expect(await sentence(panel)).toBe("Cuando llegue un correo de mesa.ayuda@empresa.co y con «Solicitud» en el asunto → Enviar un correo a quien escribió: «Recibida: el asunto».");
    await tap(panel, /^Disparador:/);
    await shot(lead, "06-disparador-correo");
    await leave(panel);

    // 6. Persona: sus plantillas (no las del equipo) y, en sus pasos, sin el informe del equipo ni «Enviar como».
    const member = await enter("persona.demo@ejemplo.com");
    panel = await openPanel(member);
    const mine = await titles(panel);
    expect(mine).toEqual(expect.arrayContaining(["Mi informe de horas a una carpeta de Drive", "Guardar la evidencia de cada Task entregada en Drive", "Actualizar el plan del área al entregar una Task", "Avisarme cuando cambie una hoja"]));
    expect(mine).not.toEqual(expect.arrayContaining(["Informe semanal de horas del equipo a una carpeta de Drive"]));
    expect(mine).not.toContain("Marcar en la hoja del equipo lo que entregan");
    await factory(panel).locator(".auto", { hasText: "Guardar la evidencia de cada Task entregada" }).scrollIntoViewIfNeeded();
    await shot(member, "07-plantillas-de-la-persona");
    await panel.getByRole("button", { name: "Usar Guardar la evidencia de cada Task entregada en Drive" }).click();
    await panel.getByText(/Falta la carpeta de Drive donde va\./).waitFor();
    card = panel.locator(".flow-inspector");
    await card.getByRole("textbox", { name: "A la carpeta" }).fill("https://drive.google.com/drive/folders/1CarpetaEvidenciasJonathan0123456");
    await card.getByLabel("Documento", { exact: true }).click();
    expect(await member.getByRole("option").allInnerTexts()).toEqual(["Tu informe de horas del sprint", "La evidencia de cada Task"]);
    await member.keyboard.press("Escape");
    expect(await sentence(panel)).toBe("Cuando una Task tuya pase a «Entregado» → Subir la evidencia de cada Task en PDF a la carpeta del enlace y comentar «Evidencia en Drive: el enlace del archivo».");
    await panel.getByRole("region", { name: "Catálogo de nodos" }).getByRole("button", { name: /^Enviar un correo/ }).click();
    card = panel.locator(".flow-inspector");
    expect(await card.getByRole("group", { name: "Para" }).getByRole("button").allInnerTexts()).toEqual(["Mi líder", "La persona de cada HU o Task"]);
    expect(await card.getByRole("textbox", { name: "Enviar como" }).count()).toBe(0);
    await card.getByRole("textbox", { name: "Asunto" }).fill("Evidencia de mi Task");
    await card.getByRole("button", { name: "Poner número" }).first().click();
    await card.getByLabel("Mensaje", { exact: true }).fill("Quedó en Drive:");
    await card.getByRole("button", { name: "Poner enlace del archivo" }).last().click();
    await shot(member, "08-persona-evidencia-y-correo");

    // En el constructor nada se guardó ni se ejecutó.
    await leave(panel);
    await member.locator(".nav-btn--primary").click();
    expect(await a.store.automations(camila.user.id)).toEqual([]);
    expect(await a.store.automations(jonathan.user.id)).toEqual([]);

    // 7. Desde el chat: «cada viernes sube mi informe…» arma la misma automatización de pasos, con su tarjeta.
    const ask = async (t: string) => {
      await member.getByRole("textbox", { name: "Mensaje" }).fill(t);
      await member.getByRole("button", { name: "Enviar" }).click();
    };
    const quiet = () => member.locator(".toast").first().waitFor({ state: "detached" }).catch(() => undefined);
    await ask(`Cada viernes sube mi informe de horas a esta carpeta y avísame con el enlace: ${MY_FOLDER}`);
    // Guardarla no escribe en Drive ni sin preguntar: en modo Normal se guarda sola, y cada viernes pedirá permiso antes de subir.
    const saveCard = member.locator(".approval", { hasText: "Guardar automatización" });
    await member.getByText("Listo: cada viernes a las 16:00 subo tu informe").waitFor();
    await saveCard.locator("details.approval__result > summary").click();
    await saveCard.getByText(/Subir tu informe de horas del sprint en PDF a la carpeta del enlace/).waitFor();
    expect(await saveCard.innerText()).toMatch(/Cada viernes a las 16:00, menos festivos/);
    expect(await saveCard.innerText()).toMatch(/2\. Recordarte: Tu informe de horas quedó en Drive: el enlace del archivo/);
    await quiet();
    await saveCard.scrollIntoViewIfNeeded();
    expect(await saveCard.innerText()).toMatch(/Próxima vez: viernes/);
    // La captura va sin fechas: se oculta solo la línea de la próxima vez (y su JSON), que dice el día.
    const dated = saveCard.locator(".approval__outcome, .approval__result pre");
    await dated.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.display = "none")));
    await shot(member, "09-chat-crea-automatizacion");
    await dated.evaluateAll((els) => els.forEach((el) => ((el as HTMLElement).style.display = "")));
    expect((await a.store.automations(jonathan.user.id)).map((x) => x.body.pasos.map((p) => p.tipo))).toEqual([["drive_subir", "recordar"]]);

    // 8. «Sube mi informe a esta carpeta»: la tarjeta lee de Drive el nombre real de la carpeta; al permitirlo, el archivo queda ahí.
    await member.getByRole("button", { name: "Nueva conversación" }).first().click();
    await ask(`Sube mi informe de horas a esta carpeta: ${MY_FOLDER}`);
    const driveCard = member.locator(".approval", { hasText: "Hacer en Drive" });
    await driveCard.getByText(/Subir «Informe de horas - Sprint 12 - Jonathan Contreras\.pdf» a la carpeta «Informes de Jonathan»/).waitFor();
    expect(await g.children({ id: MY_FOLDER_ID })).toEqual([]);
    await quiet();
    await driveCard.scrollIntoViewIfNeeded();
    await shot(member, "10-chat-subir-a-drive");
    await driveCard.getByRole("button", { name: "Permitir", exact: true }).click();
    await member.getByText("Listo: tu informe quedó en la carpeta.").waitFor();
    expect((await g.children({ id: MY_FOLDER_ID })).map((f) => f.title)).toEqual(["Informe de horas - Sprint 12 - Jonathan Contreras.pdf"]);
    expect(errors).toEqual([]);
  }, 500_000);
});
