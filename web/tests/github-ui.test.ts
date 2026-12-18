/**
 * «Conectar con GitHub» en la interfaz compilada, en un Chrome o Edge real sin ventana, con el GitHub simulado: el botón, el código
 * grande para copiar, la conexión y la cuenta en la tarjeta; sin client_id, directo el token; los repos que no cuentan como
 * evidencia. Nada sale a github.com.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, type TestContext } from "vitest";
import type { Page } from "playwright-core";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

let ui: Ui | null = null;
const saved = { mode: process.env.LINKY_GITHUB_MODE, id: process.env.LINKY_GITHUB_CLIENT_ID };
beforeAll(async () => {
  process.env.LINKY_GITHUB_MODE = "mock";
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
  if (saved.id === undefined) delete process.env.LINKY_GITHUB_CLIENT_ID;
  else process.env.LINKY_GITHUB_CLIENT_ID = saved.id;
});
afterAll(async () => {
  await ui?.close();
  if (saved.mode === undefined) delete process.env.LINKY_GITHUB_MODE;
  else process.env.LINKY_GITHUB_MODE = saved.mode;
}, 120_000);

async function open(ctx: TestContext) {
  if (!ui) {
    process.stdout.write("\n  GitHub en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
    ctx.skip();
  }
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist });
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const admin = await bootstrapAdmin(a);
  const { user } = await addMember(a, admin, "persona@example.com", "Persona de Prueba");
  await a.store.updateUser(user.id, { onboarded: true });
  const context = await ui!.browser.newContext({ locale: "es-CO", viewport: { width: 1280, height: 900 } });
  cleanup.push(() => context.close());
  // Nada sale a GitHub: la página que se abre con el botón se corta.
  const opened: string[] = [];
  await context.route(/github\.com/, (r) => (opened.push(r.request().url()), r.abort()));
  const page: Page = await context.newPage();
  page.setDefaultTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin);
  await page.getByLabel("Correo").fill("persona@example.com");
  await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
  await page.getByRole("button", { name: "Conectores" }).first().click();
  const card = page.locator(".conn", { has: page.locator(".conn__name", { hasText: /^GitHub$/ }) });
  await card.locator(".pill").waitFor();
  await card.locator(".conn__head").click();
  return { page, card, errors, opened };
}

describe("GitHub en la interfaz (navegador sin ventana)", () => {
  it("«Conectar con GitHub»: abre la página de GitHub, muestra el código grande y queda conectado", async (ctx) => {
    process.env.LINKY_GITHUB_CLIENT_ID = "id-sintetico-de-prueba";
    const { page, card, errors, opened } = await open(ctx);
    await card.getByText("Linky solo lee: nunca crea, cambia ni borra nada en GitHub.").waitFor();
    expect(await card.getByText("Incluir repos privados").count()).toBe(0);
    const popup = page.context().waitForEvent("page");
    await card.getByRole("button", { name: "Conectar con GitHub" }).click();
    await popup;
    await card.getByLabel("Código para GitHub").waitFor();
    expect(await card.getByLabel("Código para GitHub").innerText()).toBe("ABCD-1234");
    expect(await card.getByRole("button", { name: "Copiar código" }).count()).toBe(1);
    await shot(page, "github-1-codigo");
    expect(opened.some((u) => u.startsWith("https://github.com/login/device"))).toBe(true);
    // El sondeo respeta el intervalo de GitHub (5 s) y luego queda conectado.
    await card.locator(".pill", { hasText: "Conectado" }).waitFor({ timeout: 60_000 });
    await card.getByText("persona-demo").first().waitFor();
    await card.getByText(/ve lo público y lo privado/).waitFor();
    await shot(page, "github-2-conectado");
    expect(errors).toEqual([]);
  }, 240_000);

  it("con el código apagado (client_id vacío), directo el token; el formulario valida antes de enviar", async (ctx) => {
    process.env.LINKY_GITHUB_CLIENT_ID = "";
    const { page, card, errors } = await open(ctx);
    expect(await card.getByRole("button", { name: "Conectar con GitHub" }).count()).toBe(0);
    await card.getByPlaceholder("Pega tu token").fill("corto");
    await card.getByRole("button", { name: "Conectar de forma segura" }).click();
    await card.getByText(/Pega el token completo de GitHub/).waitFor();
    await card.getByPlaceholder("Pega tu token").fill("ghp_tokensinteticodeprueba");
    await card.getByRole("button", { name: "Conectar de forma segura" }).click();
    await page.getByText("GitHub conectado como persona-demo.").waitFor();
    await card.locator(".pill", { hasText: "Conectado" }).waitFor({ timeout: 60_000 });
    await shot(page, "github-3-token");
    expect(errors).toEqual([]);
  }, 240_000);

  it("«No usar como evidencia»: un repo personal se marca desde la tarjeta y se puede volver a usar", async (ctx) => {
    process.env.LINKY_GITHUB_CLIENT_ID = "";
    const { page, card, errors } = await open(ctx);
    await card.getByPlaceholder("Pega tu token").fill("ghp_tokensinteticodeprueba");
    await card.getByRole("button", { name: "Conectar de forma segura" }).click();
    await card.locator(".pill", { hasText: "Conectado" }).waitFor({ timeout: 60_000 });
    await card.getByText("No usar como evidencia").waitFor();
    await card.getByLabel("Repo que no cuenta como evidencia").fill("persona-demo/notas-privadas");
    await card.getByRole("button", { name: "No usar", exact: true }).click();
    await page.getByText("persona-demo/notas-privadas ya no se usa como evidencia.").waitFor();
    await card.locator(".evidence .dev__name", { hasText: "persona-demo/notas-privadas" }).waitFor();
    await card.locator(".evidence").scrollIntoViewIfNeeded();
    await page.locator(".toast").last().waitFor({ state: "detached", timeout: 15_000 });
    await shot(page, "github-4-no-usar-como-evidencia");
    await card.getByRole("button", { name: "Volver a usar persona-demo/notas-privadas como evidencia" }).click();
    await card.locator(".evidence .dev__name").waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  }, 240_000);
});
