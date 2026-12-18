/**
 * «Revisión Azure» desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real, el CLI real y Azure
 * simulado (LINKY_AZURE_MODE=mock, personas y Tasks ficticias). El admin anota las etiquetas de líder, ve el mensaje de
 * cada persona tal como saldría en Chat y lo copia; una persona sin equipo no ve la entrada. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FAST, GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { closeTestStores } from "./stores.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";

let ui: Ui | null = null;
const cleanup: Array<() => Promise<unknown>> = [];

beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn().catch(() => undefined);
  await closeTestStores();
});
afterAll(async () => ui?.close(), 120_000);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const nav = (page: Page, name: string) => page.locator(".nav-btn", { hasText: name });

describe("Revisión Azure desde la interfaz (navegador sin ventana)", () => {
  it("el admin ajusta las etiquetas y ve el mensaje de cada persona listo para Chat; un usuario no ve la entrada", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { workspaces: mock, staticDir: ui!.dist });
    const admin = await bootstrapAdmin(a);
    const camila = await addMember(a, admin, "camila.lider@ejemplo.com", "Camila Restrepo", "203.0.113.61", { role: "lider", teamTag: "CAMILA RESTREPO" });
    const andres = await addMember(a, admin, "andres.molina@ejemplo.com", "Andrés Molina", "203.0.113.62", { leaderId: camila.user.id });
    const adminId = (await a.store.userByEmail("admin@empresa.co"))!.id;
    for (const id of [adminId, camila.user.id, andres.user.id]) {
      await a.store.updateUser(id, { onboarded: true });
      await a.store.forgetDevices(id);
    }
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const errors: string[] = [];
    const enter = async (email: string, viewport = { width: 1440, height: 900 }) => {
      const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport, permissions: ["clipboard-read", "clipboard-write"] });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").waitFor({ timeout: 30_000 }).catch(async () => {
        throw new Error(`Sin pantalla de inicio: ${(await page.locator("body").innerText()).slice(0, 300)} ${errors.join(" | ")}`);
      });
      await page.getByLabel("Correo").fill(email);
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      return page;
    };

    // Un usuario no tiene la entrada.
    const user = await enter("andres.molina@ejemplo.com");
    expect(await nav(user, "Revisión Azure").count()).toBe(0);

    const page = await enter("admin@empresa.co");
    await nav(page, "Revisión Azure").click();
    const panel = page.getByRole("dialog", { name: "Revisión Azure" });
    await panel.getByText("Ajustes del área").click();
    await panel.getByLabel("Etiquetas de líder válidas").fill("Equipo Datos");
    await panel.getByLabel("Proyecto del área").fill("Proyecto Demo");
    await panel.getByRole("button", { name: "Guardar" }).click();
    const demo = panel.getByRole("article", { name: "Mensaje para Persona Demo" });
    await demo.waitFor({ timeout: 180_000 });
    const text = await demo.locator("pre").innerText();
    expect(text).toMatch(/^@Persona Demo {2}Revisión Azure \(27-11\)\nProyecto Demo · Sprint 12 \(16-11 al 04-12\)\nTareas entregadas que no se pueden cerrar:/);
    expect(text).toContain("Cuando lo corrijas en Azure, responde en este hilo mencionando a tu líder.");
    expect(await panel.getByRole("article", { name: "Mensaje para Todo el equipo" }).locator("pre").innerText()).toBe("Favor no olvidar crear sus tareas !");
    await panel.getByText("Ajustes del área").click();
    await shot(page, "revision-azure-equipo");
    await demo.getByRole("button", { name: "Copiar el mensaje" }).click();
    // Windows pone \r\n en el portapapeles.
    expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(text);

    // La líder: su equipo, con la persona a su cargo sin Tasks en el sprint.
    const lead = await enter("camila.lider@ejemplo.com", { width: 1280, height: 860 });
    await nav(lead, "Revisión Azure").click();
    const mine = lead.getByRole("dialog", { name: "Revisión Azure" });
    await mine.getByRole("article", { name: "Mensaje para andres.molina@ejemplo.com" }).waitFor({ timeout: 180_000 });
    expect(await mine.getByText("Ajustes del área").count()).toBe(0);
    await shot(lead, "revision-azure-lider");
    expect(errors).toEqual([]);
  }, 600_000);
});
