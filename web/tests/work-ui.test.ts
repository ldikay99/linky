/**
 * Mensajes, automatizaciones y avisos desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real
 * en modo del área y Azure simulado (LINKY_AZURE_MODE=mock). Dos personas a la vez: lo que una hace le llega en vivo a la
 * otra. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { closeTestStores } from "./stores.js";
import { buildUi, readyDist } from "./e2e/ui.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
const cleanup: Array<() => Promise<unknown>> = [];

/** La interfaz compilada: web/dist si está al día; si no, se compila en un temporal (ver e2e/ui.ts). */
async function compiledUi(): Promise<string> {
  const own = readyDist();
  if (own) return own;
  builtDir = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
  await buildUi(builtDir);
  return builtDir;
}

beforeAll(async () => {
  const pw = await import("playwright-core").catch(() => null);
  for (const channel of pw ? ["chrome", "msedge"] : []) {
    browser = await pw!.chromium.launch({ channel, headless: true }).catch(() => null);
    if (browser) break;
  }
  if (browser) dist = await compiledUi();
}, 300_000);

afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn().catch(() => undefined);
  await closeTestStores();
});

afterAll(async () => {
  await browser?.close();
  if (builtDir) await rm(builtDir, { recursive: true, force: true });
}, 120_000);

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await settle(); // termina la animación
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

/** El área con un líder y dos personas, escuchando en un puerto. */
async function area() {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { workspaces: mock, staticDir: dist });
  const admin = await bootstrapAdmin(a);
  const camila = await addMember(a, admin, "responsable.demo@ejemplo.com", "Camila Restrepo", "203.0.113.41", { role: "lider" });
  const jonathan = await addMember(a, admin, "persona.demo@ejemplo.com", "Jonathan Contreras", "203.0.113.42", { leaderId: camila.user.id });
  const andres = await addMember(a, admin, "andres.molina@empresa.co", "Andrés Molina", "203.0.113.43", { leaderId: camila.user.id });
  for (const m of [camila, jonathan, andres]) {
    // El navegador de la prueba es su primer equipo: sin aviso de equipo nuevo.
    await a.store.forgetDevices(m.user.id);
  }
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const errors: string[] = [];

  /** Una persona en su navegador. Las notificaciones del sistema se anotan en vez de salir. */
  const enter = async (email: string, viewport = { width: 1440, height: 900 }) => {
    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport });
    cleanup.push(() => context.close());
    await context.addInitScript(() => {
      const shown: string[] = [];
      class Fake {
        static permission = "default";
        static requestPermission = async () => (Fake.permission = "granted");
        onclick: (() => void) | null = null;
        constructor(title: string, o: { body: string }) {
          shown.push(`${title}: ${o.body}`);
        }
        close() {}
      }
      Object.assign(window, { Notification: Fake, shownNotices: shown });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => void (m.type() === "error" && /Content Security Policy|React/.test(m.text()) && errors.push(m.text())));
    await page.goto(origin);
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    return page;
  };
  return { a, camila, jonathan, andres, enter, errors };
}

const nav = (page: Page, name: string) => page.locator(".nav-btn", { hasText: name });

describe("mensajes, automatizaciones y avisos (navegador sin ventana)", () => {
  it("un mensaje llega en vivo, y una solicitud al líder se responde en el mismo chat", async (ctx) => {
    if (!browser) ctx.skip();
    const { enter, errors } = await area();
    const [lead, me] = [await enter("responsable.demo@ejemplo.com"), await enter("persona.demo@ejemplo.com")];

    await nav(me, "Mensajes").click();
    const mine = me.getByRole("dialog", { name: "Mensajes" });
    // El líder aparece primero entre las personas.
    await mine.locator(".talker").first().filter({ hasText: "Camila Restrepo" }).filter({ hasText: "Tu líder" }).click();
    const write = mine.getByRole("textbox", { name: "Mensaje para Camila Restrepo" });
    await write.fill("Hola, ¿revisamos hoy el tablero de #4102?");
    await write.press("Enter");
    await mine.locator(".said.is-mine", { hasText: "revisamos hoy el tablero" }).waitFor();

    // Al líder le llega sin recargar: tarjeta, contador y título de la pestaña.
    const card = lead.locator(".notice-card");
    await card.getByText("Jonathan Contreras").waitFor();
    await nav(lead, "Mensajes").getByText("1", { exact: true }).waitFor();
    expect(await lead.title()).toBe("(1) Linky");
    await shot(lead, "linky-avisos-16-1-llega-un-mensaje");
    await card.locator(".notice-card__open").click();
    const theirs = lead.getByRole("dialog", { name: "Mensajes" });
    await theirs.locator(".said", { hasText: "revisamos hoy el tablero" }).waitFor();
    await mine.getByText("Leído").waitFor();
    await nav(lead, "Mensajes").locator(".nav-btn__count").waitFor({ state: "detached" });
    expect(await lead.title()).toBe("Linky");
    // #4102 muestra la Task ahí mismo.
    await theirs.getByRole("button", { name: "#4102", exact: true }).click();
    await lead.getByRole("dialog", { name: "#4102" }).getByRole("link", { name: "Abrir en Azure" }).waitFor();
    await lead.getByRole("dialog", { name: "#4102" }).getByRole("button", { name: "Cerrar" }).last().click();

    await mine.getByRole("radio", { name: "Solicitud" }).click();
    await write.fill("Necesito una HU para el tablero de solicitudes por canal: lo usa el equipo de servicio cada lunes y lo necesitan para el 18. Queda listo cuando muestre el total por canal y por semana.");
    await shot(me, "linky-mensajes-16-1-pedir-a-mi-lider");
    await mine.getByRole("button", { name: "Enviar solicitud" }).click();
    await mine.locator(".request__state", { hasText: "Pendiente" }).waitFor();
    const request = theirs.locator(".said.is-request");
    await request.getByRole("button", { name: "Hacerlo con Linky" }).waitFor();
    await shot(lead, "linky-mensajes-16-2-la-recibe-el-lider");
    await request.getByLabel("Respuesta a la solicitud").fill("Es la #4100, ya está en el sprint.");
    await request.getByRole("button", { name: "Marcar hecha" }).click();
    await mine.locator(".request__state", { hasText: "Hecha" }).waitFor();
    await mine.getByText("ya está en el sprint").waitFor();
    await shot(me, "linky-mensajes-16-3-respuesta-del-lider");

    // En un celular: primero las personas y luego el chat.
    const phone = await enter("andres.molina@empresa.co", { width: 390, height: 844 });
    await phone.getByRole("button", { name: "Abrir barra lateral" }).click();
    await nav(phone, "Mensajes").click();
    await phone.locator(".talker", { hasText: "Jonathan Contreras" }).click();
    await phone.getByRole("textbox", { name: "Mensaje para Jonathan Contreras" }).fill("¿Me ayudas con la #4103?");
    await phone.getByRole("dialog", { name: "Mensajes" }).getByRole("button", { name: "Enviar" }).click();
    await phone.locator(".said.is-mine").waitFor();
    await shot(phone, "linky-mensajes-16-4-celular");
    await phone.getByRole("button", { name: "Volver a las personas" }).click();
    await phone.locator(".talker", { hasText: "Camila Restrepo" }).waitFor();
    expect(errors).toEqual([]);
  }, 240_000);

  it("automatizaciones: desde una plantilla, con permiso, y el aviso que suena y sale en el navegador", async (ctx) => {
    if (!browser) ctx.skip();
    const { a, jonathan, enter, errors } = await area();
    const me = await enter("persona.demo@ejemplo.com");
    await nav(me, "Automatizaciones").click();
    // Las automatizaciones son páginas: la lista y el editor de cada una.
    const panel = me.getByRole("main");
    await panel.getByRole("group", { name: "Para ti" }).waitFor();
    /** Guarda (se queda en el editor) y vuelve a la lista. */
    const save = async () => {
      await panel.getByRole("button", { name: "Guardar", exact: true }).click();
      await panel.getByRole("button", { name: "Guardado" }).waitFor();
      await panel.getByRole("button", { name: "Automatizaciones" }).click();
    };
    // Un usuario no usa las plantillas del líder (las ve con candado, para saber qué pedirle).
    expect(await panel.getByRole("button", { name: "Usar Atender lo que me piden" }).count()).toBe(0);
    const node = (name: RegExp) => panel.locator(".flow-canvas .fnode__main").and(panel.getByRole("button", { name }));

    // De una plantilla: se abre lista en el constructor y queda creada y activa al guardar.
    await panel.getByRole("button", { name: "Usar Arrancar mis Tasks del día" }).click();
    await save();
    await panel.locator(".auto:not(.auto--template)", { hasText: "Arrancar mis Tasks del día" }).getByText(/Próxima:/).waitFor();

    // Un recordatorio para una hora: los errores salen junto a su campo.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    await panel.getByRole("region", { name: "Catálogo de nodos" }).getByRole("button", { name: /^Recordarme/ }).click();
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await panel.locator(".field__error").first().waitFor();
    await panel.getByLabel("Texto del aviso").fill("Subir la evidencia de la #4102");
    await node(/^Disparador:/).click();
    await panel.getByRole("radio", { name: "Una vez", exact: true }).click();
    await panel.getByLabel("Día", { exact: true }).fill("2030-01-15");
    await panel.getByLabel("Hora", { exact: true }).fill("16:30");
    await save();
    const reminder = panel.locator(".auto", { hasText: "Subir la evidencia de la #4102" });
    await reminder.waitFor();

    // Ofrece los avisos del navegador una vez y, activos, el recordatorio sale fuera de Linky.
    await panel.getByRole("button", { name: "Activar avisos" }).click();
    await panel.getByText("Activar avisos").waitFor({ state: "detached" });
    await me.evaluate(() => Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true }));
    await reminder.getByRole("button", { name: "Ejecutar ahora" }).click();
    await me.waitForFunction(() => (window as unknown as { shownNotices: string[] }).shownNotices.length === 1);
    expect(await me.evaluate(() => (window as unknown as { shownNotices: string[] }).shownNotices[0])).toContain("Subir la evidencia de la #4102");
    await me.evaluate(() => Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true }));

    // Entregar una Task elegida: en modo Normal espera permiso y se aplica con un clic.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    await panel.getByRole("region", { name: "Catálogo de nodos" }).getByRole("button", { name: /^Cambiar el estado/ }).click();
    await panel.getByLabel("Pasar a").click();
    await me.getByRole("option", { name: "Entregado" }).click();
    await node(/^Disparador:/).click();
    await panel.getByRole("radio", { name: "Elegirlas yo" }).click();
    await panel.locator("#picker-sprint").click();
    await me.getByRole("option", { name: "Sprint 12" }).click();
    await panel.locator(".picker__found button", { hasText: "#4102" }).click();
    await panel.locator(".flow-inspector").getByRole("button", { name: "Cerrar la configuración" }).click();
    await panel.getByRole("textbox", { name: "Nombre", exact: true }).fill("Entregar la Task del tablero");
    await shot(me, "linky-programadas-18-2-elegir-tasks");
    await save();
    const deliver = panel.locator(".auto", { hasText: "Entregar la Task del tablero" });
    await deliver.getByRole("button", { name: "Ejecutar ahora" }).click();
    const waiting = panel.locator(".auto-wait");
    await waiting.getByText("#4102").first().waitFor();
    await nav(me, "Automatizaciones").locator(".nav-btn__count").waitFor({ state: "attached" });
    await shot(me, "linky-programadas-18-3-espera-permiso");
    await waiting.getByRole("button", { name: "Permitir", exact: true }).click();
    await waiting.waitFor({ state: "detached" });
    expect((await a.store.runs(jonathan.user.id, { status: "hecha" })).length).toBe(2);
    await deliver.getByRole("button", { name: /^Hecha/ }).click();
    await deliver.locator(".auto-history").waitFor();
    await shot(me, "linky-programadas-18-4-lista-e-historial");

    // Pausar y borrar.
    await deliver.locator(".switch").click();
    await deliver.getByText("En pausa").waitFor();
    await deliver.getByRole("button", { name: /Más acciones/ }).click();
    await me.getByRole("menuitem", { name: "Borrar" }).click();
    await me.getByRole("dialog", { name: "Borrar la automatización" }).getByRole("button", { name: "Borrar" }).click();
    await deliver.waitFor({ state: "detached" });

    // El panel de avisos guarda lo que pasó y deja probar.
    await nav(me, "Avisos").click();
    const notices = me.getByRole("dialog", { name: "Avisos" });
    await notices.getByText("Subir la evidencia de la #4102").first().waitFor();
    await notices.getByRole("button", { name: "Probar aviso" }).click();
    await me.waitForFunction(() => (window as unknown as { shownNotices: string[] }).shownNotices.length >= 2);
    await shot(me, "linky-avisos-16-2-panel");
    await notices.getByRole("button", { name: "Marcar todo como leído" }).click();
    await notices.getByRole("button", { name: "Marcar todo como leído" }).waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  }, 240_000);

  it("el líder automatiza un tipo de solicitud a partir de la que tiene delante", async (ctx) => {
    if (!browser) ctx.skip();
    const { a, camila, jonathan, enter, errors } = await area();
    const me = await enter("persona.demo@ejemplo.com");
    await nav(me, "Mensajes").click();
    await me.locator(".talker", { hasText: "Camila Restrepo" }).click();
    await me.getByRole("radio", { name: "Solicitud" }).click();
    await me.getByRole("textbox", { name: "Mensaje para Camila Restrepo" }).fill("Necesito una HU para automatizar el informe semanal.");
    await me.getByRole("button", { name: "Enviar solicitud" }).click();

    const lead = await enter("responsable.demo@ejemplo.com");
    await nav(lead, "Mensajes").click();
    await lead.locator(".talker", { hasText: "Jonathan Contreras" }).click();
    await lead.getByRole("button", { name: "Automatizar", exact: true }).click();
    // Abre la página del editor con la regla ya armada.
    const panel = lead.getByRole("main", { name: "Editor de automatización" });
    await panel.getByLabel("Qué quieres que tenga en cuenta (opcional)").waitFor();
    expect(new URL(lead.url()).pathname).toBe("/automatizaciones/nueva");
    expect(await panel.getByLabel("Qué quieres que tenga en cuenta (opcional)").inputValue()).toBe("");
    expect(await panel.getByRole("button", { name: "Jonathan Contreras" }).getAttribute("aria-pressed")).toBe("false");
    await shot(lead, "linky-programadas-18-5-regla-del-lider");
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await panel.getByRole("button", { name: "Guardado" }).waitFor();
    // Aquí no hay IA conectada: al guardar lo dice.
    await lead.getByRole("button", { name: "Cancelar" }).click();
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    await lead.getByRole("main", { name: "Automatizaciones" }).getByText("Atenta a las solicitudes").waitFor();
    const [rule] = await a.store.automations(camila.user.id);
    expect(rule.body.pasos).toMatchObject([{ tipo: "solicitud", modo: "preparar", personas: [], sinCuenta: "nadie" }]);
    expect(jonathan.user.id).not.toBe(camila.user.id);
    // Quien pide ve que Linky revisa sus solicitudes, con el nombre completo de su líder.
    await me.reload();
    await nav(me, "Mensajes").click();
    await me.locator(".talker", { hasText: "Camila Restrepo" }).click();
    await me.locator(".talk__attended", { hasText: "Linky atiende lo que le pides a Camila Restrepo" }).waitFor();
    expect(errors).toEqual([]);
  }, 240_000);
});
