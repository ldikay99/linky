/**
 * El paso «Crear una HU» en el editor de automatizaciones, desde la interfaz compilada en un Chrome o Edge sin ventana: los datos
 * del formato del área (CECO, servicio, para quién; código y consecutivo en «Más del formato») y, con CECO, el título pasa a ser
 * el tema. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda la captura.
 */
import { MockLanguageModelV4 } from "ai/test";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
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

describe("crear una HU con el formato del área en el editor (navegador sin ventana)", () => {
  it("CECO, servicio y para quién a la vista; código y consecutivo en «Más del formato»; con CECO el título es el tema", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Editor de «Crear una HU»: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const ai: Ai = { status: { configured: true, provider: "anthropic", model: "simulado" }, model: new MockLanguageModelV4({ doGenerate: revisor() }), transcriber: null, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "responsable.demo@ejemplo.com", "Camila Restrepo", "203.0.113.61", { role: "lider", teamTag: "CAMILA RESTREPO" });
    await a.store.updateUser(lider.user.id, { onboarded: true });
    await a.store.forgetDevices(lider.user.id);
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
    await page.locator(".nav-btn", { hasText: "Automatizaciones" }).click();
    const panel = page.getByRole("main");
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    const catalog = panel.getByRole("region", { name: "Catálogo de nodos" });
    await catalog.getByRole("button", { name: /^Crear una HU/ }).click();

    const title = panel.getByLabel("Título de la HU");
    await title.waitFor();
    await title.fill("Monitoreo nocturno");
    await panel.getByLabel("CECO", { exact: true }).fill("421");
    // Con CECO, el campo es el tema: Linky arma el título del área.
    await panel.getByLabel("Tema de la HU").waitFor();
    expect(await panel.getByLabel("Tema de la HU").inputValue()).toBe("Monitoreo nocturno");
    await panel.getByLabel("Servicio (su Feature)").fill("administración de bases");
    await panel.getByLabel("Para", { exact: true }).fill("persona.demo@ejemplo.com");
    // Código y consecutivo van plegados hasta que se necesitan.
    expect(await panel.getByLabel("Código de servicio").isVisible()).toBe(false);
    await panel.getByText("Más del formato").click();
    await panel.getByLabel("Código de servicio").fill("DB");
    await panel.getByLabel("Consecutivo", { exact: true }).fill("43");
    await shot(page, "linky-crear-hu-formato-del-area");
    // La frase del flujo lo dice en palabras.
    await panel.getByRole("button", { name: "Ajustes del flujo" }).click();
    expect(await panel.locator(".flow-sentence").innerText()).toMatch(/formato del área/);
    expect(errors).toEqual([]);
  });
});
