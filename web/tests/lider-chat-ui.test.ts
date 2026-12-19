/**
 * Google Chat y el paquete del líder desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real del área,
 * Azure simulado, el enlace del espacio y la cuenta del área como dobles (nada sale de la máquina): el conector de la cuenta
 * del área (conectar y probar), las plantillas del líder, la revisión al espacio, el paso «Publicar en Google Chat» y el
 * disparador «responden en un hilo». Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SpaceMessage } from "../../agent/lib/chat/space.js";
import type { AreaDriver } from "../server/work/areaChat.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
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

const SPACE = "https://chat.googleapis.com/v1/spaces/AAAAprueba/messages?key=llave-de-prueba&token=token-de-prueba";

describe("Google Chat y el paquete del líder (navegador sin ventana)", () => {
  it("conector de la cuenta del área, plantillas del líder, revisión al espacio, publicar en Google Chat y responder en el hilo", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Google Chat en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const posts: string[] = [];
    const chatFetch = (async (_u: string | URL, init?: RequestInit) => (posts.push(String(init?.body)), new Response("{}", { status: 200 }))) as typeof fetch;
    const messages: SpaceMessage[] = [
      { id: "m1", hilo: "m1", autor: { nombre: "Datos del Área" }, texto: "*Camila Restrepo*\n@Jonathan Contreras  Revisión Azure", menciones: [{ nombre: "Jonathan Contreras" }], respuesta: false },
      { id: "m2", hilo: "m1", autor: { nombre: "Jonathan Contreras" }, texto: "Ya corregí la #4102", menciones: [], respuesta: true },
    ];
    const areaDriver: AreaDriver = { probe: async () => ({ cuenta: "datos.area@ejemplo.com", mensajes: messages.length }), read: async () => messages, send: async () => ({ estado: "enviado" }), login: async () => undefined, forget: async () => undefined };
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, workOptions: { chatFetch, areaDriver } });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const camila = await addMember(a, admin, "responsable.demo@ejemplo.com", "Camila Restrepo", "203.0.113.91", { role: "lider", teamTag: "CAMILA RESTREPO" });
    const jonathan = await addMember(a, admin, "persona.demo@ejemplo.com", "Jonathan Contreras", "203.0.113.92", { leaderId: camila.user.id });
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
    for (const m of [camila, jonathan]) {
      await a.store.updateUser(m.user.id, { onboarded: true });
      await a.store.forgetDevices(m.user.id);
    }
    await camila.browser.req("PUT", "/api/connectors/chat/space", { enlace: SPACE, nombre: "Equipo Datos", equipo: true });
    const errors: string[] = [];
    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 1100 } });
    cleanup.push(() => context.close());
    const page: Page = await context.newPage();
    page.setDefaultTimeout(120_000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("responsable.demo@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    /** Sin avisos encima de lo que se captura. */
    const quiet = () => page.locator(".toast").first().waitFor({ state: "detached" }).catch(() => undefined);

    // 1. Conectores › Google Chat: la cuenta del área, conectada y probada (cuántos mensajes ve, sin su contenido).
    await page.getByRole("button", { name: "Conectores" }).first().click();
    const chatCard = page.locator(".conn", { has: page.locator(".conn__name", { hasText: /^Google Chat$/ }) });
    await chatCard.locator(".pill").waitFor();
    if ((await chatCard.locator(".conn__head").getAttribute("aria-expanded")) !== "true") await chatCard.locator(".conn__head").click();
    const areaBox = chatCard.getByRole("region", { name: "Cuenta del área para Google Chat" });
    await areaBox.getByLabel("Dirección del espacio").fill("https://chat.google.com/room/AAAAprueba");
    await areaBox.getByLabel("Nombre del espacio").fill("Revisión Azure del área");
    await areaBox.getByRole("button", { name: "Conectar la cuenta del área" }).click();
    await areaBox.getByRole("button", { name: "Probar" }).click();
    await areaBox.getByText(/Funciona: datos\.area@ejemplo\.com ve 2 mensajes en el espacio\./).waitFor();
    expect(await areaBox.innerText()).not.toContain("Ya corregí");
    await areaBox.scrollIntoViewIfNeeded();
    await quiet();
    await shot(page, "linky-lider-chat-1-cuenta-del-area");
    await page.keyboard.press("Escape");

    // 2. Plantillas: las del líder (revisión al espacio, responder en el hilo, sprint, cierres, horas, solicitudes).
    await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
    const panel = page.getByRole("main");
    const factory = panel.getByRole("group", { name: "Para líder" });
    await factory.waitFor();
    for (const t of ["Revisión Azure del equipo al espacio cada mañana", "Responder en el hilo cuando alguien de mi equipo corrige", "Crear el sprint siguiente y clonar las HU de mi equipo", "Cerrar las listas para cerrar", "Recordar a quien de mi equipo no tiene Tasks hoy", "Informe semanal de horas del equipo al espacio"])
      await factory.getByRole("button", { name: `Usar ${t}` }).waitFor();
    await factory.getByRole("button", { name: "Usar Crear el sprint siguiente y clonar las HU de mi equipo" }).scrollIntoViewIfNeeded();
    await shot(page, "linky-lider-chat-2-paquete-del-lider");

    // 3. La revisión al espacio: la plantilla abre el flujo y el paso dice que publica cada persona en su hilo.
    await factory.getByRole("button", { name: "Usar Revisión Azure del equipo al espacio cada mañana" }).click();
    const node = (name: RegExp) => panel.locator(".flow-canvas .fnode__main").and(panel.getByRole("button", { name }));
    await node(/^Paso 1:/).waitFor();
    await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    expect(await panel.locator(".flow-sentence").innerText()).toMatch(/^De lunes a viernes a las 08:00, menos festivos → Publicar la «Revisión Azure» del equipo en el espacio de Google Chat, cada persona en su hilo\./);
    if ((await node(/^Paso 1:/).getAttribute("aria-pressed")) !== "true") await node(/^Paso 1:/).click();
    await panel.getByText(/Se publica en «Equipo Datos» por su enlace/).waitFor();
    await shot(page, "linky-lider-chat-3-revision-al-espacio");
    await panel.getByRole("button", { name: "Automatizaciones" }).click();

    // 4. «Publicar en Google Chat» desde el catálogo, con los datos de cada Task.
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const catalog = panel.getByRole("region", { name: "Catálogo de nodos" });
    await catalog.getByRole("group", { name: "Google Chat" }).getByRole("button", { name: /^Publicar en Google Chat/ }).click();
    await panel.getByLabel("Mensaje").fill("Entregué");
    await panel.getByRole("button", { name: "Poner título" }).click();
    await panel.getByText(/Se publica en «Equipo Datos» por su enlace, con tu nombre arriba\./).waitFor();
    await shot(page, "linky-lider-chat-4-paso-publicar-en-google-chat");
    // Tiene un paso sin guardar: pregunta antes de salir.
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    await page.getByRole("button", { name: "Salir sin guardar" }).click();

    // 5. Disparador «responden en un hilo» con «volver a revisar y responder en el hilo».
    await factory.getByRole("button", { name: "Usar Responder en el hilo cuando alguien de mi equipo corrige" }).click();
    await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    expect(await panel.locator(".flow-sentence").innerText()).toMatch(/^Cuando alguien de tu equipo responda en un hilo de la «Revisión Azure» de Google Chat → Volver a revisar las reglas de quien escribió/);
    await node(/^Disparador:/).click();
    await panel.getByRole("radio", { name: "Responden en un hilo", exact: true }).waitFor();
    await shot(page, "linky-lider-chat-5-disparador-responden-en-el-hilo");
    await node(/^Paso 1:/).click();
    await panel.getByRole("textbox", { name: "Si quedó al día" }).scrollIntoViewIfNeeded();
    await shot(page, "linky-lider-chat-6-volver-a-revisar-y-responder");
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    await panel.getByRole("button", { name: "Guardado" }).waitFor();
    await panel.getByRole("button", { name: "Automatizaciones" }).click();
    await panel.getByText("Atenta a Google Chat").first().waitFor();

    expect(posts).toEqual([]);
    expect(errors).toEqual([]);
  }, 300_000);
});
