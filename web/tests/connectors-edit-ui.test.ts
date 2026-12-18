/**
 * Conectores desde la interfaz compilada, en un Chrome o Edge sin ventana: cada organización de Azure con sus acciones
 * (Cambiar token en el sitio, Hacer principal, Desconectar), siempre un botón para agregar otra, una organización que no
 * responde con «Revisar de nuevo» y «Cambiar token», y lo mismo en GitHub. Azure es un servidor simulado.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { A1, B1, B2, MALO, ORG_A, ORG_B, startAzure } from "./e2e/azureTokens.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
let ui: Ui | null = null;
const saved = { mode: process.env.LINKY_GITHUB_MODE, id: process.env.LINKY_GITHUB_CLIENT_ID };
beforeAll(async () => {
  process.env.LINKY_GITHUB_MODE = "mock";
  process.env.LINKY_GITHUB_CLIENT_ID = "";
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await ui?.close();
  for (const [k, v] of [["LINKY_GITHUB_MODE", saved.mode], ["LINKY_GITHUB_CLIENT_ID", saved.id]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}, 120_000);

describe("conectores: editar, no solo desconectar (navegador sin ventana)", () => {
  it("Azure: cambiar token en el sitio, hacer principal, agregar otra y una organización que no responde; GitHub: cambiar acceso y agregar cuenta", async (ctx) => {
    if (!ui) {
      process.stdout.write("\n  Conectores: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
      ctx.skip();
    }
    const azure = await startAzure();
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": azure.url, "https://vssps.dev.azure.com": azure.url }), NODE_OPTIONS: `--import=${GUARD}` };
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, {
      staticDir: ui!.dist,
      workspaces: (base) => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, ...net } }) }),
    });
    const admin = await bootstrapAdmin(a);
    const { browser: me, user } = await addMember(a, admin, "persona@example.com", "Persona de Prueba");
    await a.store.updateUser(user.id, { onboarded: true });
    expect((await me.req("POST", "/api/connectors/azure", { organizationUrl: ORG_A, pat: A1, primary: true })).status).toBe(200);
    expect((await me.req("POST", "/api/connectors/azure", { organizationUrl: ORG_B, pat: B1, primary: false })).status).toBe(200);
    expect((await me.req("POST", "/api/connectors/github", { token: "ghp_tokensinteticodeprueba" })).status).toBe(200);
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());

    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 1100 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill("persona@example.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    await page.getByRole("button", { name: "Conectores" }).first().click();
    const card = (name: string) => page.locator(".conn", { has: page.locator(".conn__name", { hasText: new RegExp(`^${name}$`) }) });
    const az = card("Azure DevOps");
    await az.locator(".pill").waitFor();
    if ((await az.locator(".conn__head").getAttribute("aria-expanded")) !== "true") await az.locator(".conn__head").click();
    const row = (name: string) => az.locator(".orgs__item", { hasText: name });

    // Cada organización con sus acciones, y siempre un botón para agregar otra.
    for (const n of ["OrgUno", "OrgDos"]) {
      expect(await row(n).getByRole("button", { name: /Cambiar token/ }).count()).toBe(1);
      expect(await row(n).getByRole("button", { name: "Desconectar" }).count()).toBe(1);
    }
    expect(await row("OrgUno").locator(".orgs__tag", { hasText: "Principal" }).count()).toBe(1);
    expect(await row("OrgUno").getByRole("button", { name: /Hacer principal/ }).count()).toBe(0);
    expect(await row("OrgDos").getByRole("button", { name: /Hacer principal/ }).count()).toBe(1);
    await az.getByRole("button", { name: "Agregar organización" }).waitFor();
    await shot(page, "conectores-1-azure-acciones");

    // Cambiar token en el sitio: con la organización ya puesta; uno malo no toca el guardado.
    await row("OrgDos").getByRole("button", { name: /Cambiar token/ }).click();
    const token = az.getByLabel("Token nuevo para OrgDos");
    await token.fill(MALO);
    await az.getByRole("button", { name: "Probar y guardar" }).click();
    await az.getByText(/Tu token anterior sigue guardado/).waitFor();
    await shot(page, "conectores-2-cambiar-token");
    expect(azure.used.OrgDos.at(-1)).toBe(MALO);
    azure.accepts.OrgDos.add(B2);
    await token.fill(B2);
    await az.getByRole("button", { name: "Probar y guardar" }).click();
    await page.getByText("Token de OrgDos actualizado.").waitFor();
    // Cada acción deja un solo aviso.
    expect(await page.locator(".toast").count()).toBe(1);
    expect(await token.count()).toBe(0);
    // El mismo aviso pulsado otra vez reemplaza al anterior en vez de apilarse.
    await row("OrgDos").getByRole("button", { name: /Cambiar token/ }).click();
    await token.fill(B2);
    await az.getByRole("button", { name: "Probar y guardar" }).click();
    await token.waitFor({ state: "detached" });
    expect(await page.locator(".toast", { hasText: "Token de OrgDos actualizado." }).count()).toBe(1);
    azure.accepts.OrgDos.delete(B1);
    azure.used.OrgDos.length = 0;

    // Hacer principal, sin pegar el token otra vez.
    await row("OrgDos").getByRole("button", { name: /Hacer principal/ }).click();
    await page.getByText("OrgDos es ahora tu organización principal.").waitFor();
    // Los avisos de acciones distintas conviven (máximo unos segundos); el mismo no se repite.
    expect(await page.locator(".toast", { hasText: "OrgDos es ahora tu organización principal." }).count()).toBe(1);
    await row("OrgDos").locator(".orgs__tag", { hasText: "Principal" }).waitFor();
    await row("OrgUno").locator(".orgs__tag").waitFor({ state: "detached" });
    expect(await row("OrgUno").getByRole("button", { name: /Hacer principal/ }).count()).toBe(1);

    // Agregar otra: formulario con la organización por escribir, sin ser la principal por defecto.
    await az.getByRole("button", { name: "Agregar organización" }).click();
    await az.getByPlaceholder("https://dev.azure.com/tu-organizacion").waitFor();
    expect(await az.getByRole("checkbox", { name: /organización principal/ }).isChecked()).toBe(false);
    await az.getByRole("button", { name: "Cancelar" }).click();
    await az.getByRole("button", { name: "Agregar organización" }).waitFor();

    // Una organización que no responde: sigue conectada y ofrece revisar de nuevo y cambiar el token.
    // Los avisos de lo anterior se van solos antes de seguir (así la pantalla no los trae encimados).
    await page.locator(".toast").first().waitFor({ state: "detached", timeout: 15_000 });
    azure.down.add("OrgUno");
    await az.getByRole("button", { name: "Revisar", exact: true }).click();
    await row("OrgUno").getByText("No respondió", { exact: true }).waitFor();
    await row("OrgUno").getByRole("button", { name: "Revisar de nuevo" }).waitFor();
    expect(await row("OrgUno").getByRole("button", { name: /Cambiar token/ }).count()).toBe(1);
    expect(await row("OrgUno").getByText(/Tu token sigue guardado/).count()).toBe(1);
    // Revisar no avisa nada: solo cambia el estado de la fila.
    expect(await page.locator(".toast").count()).toBe(0);
    await shot(page, "conectores-3-no-respondio");
    azure.down.delete("OrgUno");
    await row("OrgUno").getByRole("button", { name: "Revisar de nuevo" }).click();
    expect(await page.locator(".toast").count()).toBe(0);
    await row("OrgUno").getByText("No respondió", { exact: true }).waitFor({ state: "detached" });
    await az.getByText("No respondió", { exact: true }).waitFor({ state: "detached" });

    // GitHub: cada cuenta con «Cambiar acceso» y siempre «Agregar cuenta».
    const gh = card("GitHub");
    await gh.locator(".pill", { hasText: "Conectado" }).waitFor();
    if ((await gh.locator(".conn__head").getAttribute("aria-expanded")) !== "true") await gh.locator(".conn__head").click();
    await gh.getByRole("button", { name: /Cambiar acceso de persona-demo/ }).click();
    await gh.getByText(/el acceso nuevo reemplaza al anterior/).waitFor();
    await gh.getByRole("button", { name: "Cancelar" }).first().click();
    await gh.getByRole("button", { name: "Agregar cuenta" }).waitFor();
    await gh.getByRole("button", { name: "Agregar cuenta" }).scrollIntoViewIfNeeded();
    await shot(page, "conectores-4-github");
    await gh.getByRole("button", { name: "Agregar cuenta" }).click();
    await gh.getByPlaceholder("Pega tu token").waitFor();
    expect(errors).toEqual([]);
  }, 300_000);
});
