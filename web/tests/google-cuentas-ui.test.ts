/**
 * Conectores con dos cuentas de Google, en un Chrome o Edge sin ventana y con el servidor y el CLI reales (Google simulado): se agrega
 * otra, se ve cada una con su estado, una que se cae pide volver a conectarla sin tocar la principal, y se desconecta sola.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, runCleanup } from "./e2e/day.js";
import { startFakeCalendar, startFakeGoogle } from "./e2e/fakes.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const MAIL = "persona@example.com";
const OTRA = "persona@otra.example.com";

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

describe("Conectores › Google con dos cuentas (navegador sin ventana)", () => {
  it("agrega otra, muestra cada una con su estado y desconecta solo esa", async (ctx) => {
    if (!ui) ctx.skip();
    const secret = randomBytes(16).toString("hex"), key = randomBytes(16).toString("hex");
    const google = await startFakeGoogle({ clientId: "app-linky", secret, email: MAIL, events: [], messages: [] });
    const cal = await startFakeCalendar({ key, calendarId: OTRA, ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" });
    const logs = await mkdtemp(path.join(tmpdir(), "linky-cuentas-ui-"));
    cleanup.push(() => google.close(), () => cal.close(), () => rm(logs, { recursive: true, force: true }));
    /** Google Calendar deja de aceptar la dirección: el simulado de siempre responde 404 a otra ruta. */
    let calendar = cal.url;
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port, google: { id: "app-linky", secret, domain: null, redirectUri: `${origin}/` } }, undefined, true, {
      staticDir: ui!.dist,
      workspaces: (base) => ({
        ...base,
        forUser(u) {
          const ws = base.forUser(u);
          Object.assign(ws.env, { LINKY_TEST_NET_MAP: JSON.stringify({ ...google.map, "https://calendar.google.com": calendar }), LINKY_TEST_NET_LOG: path.join(logs, "red.jsonl"), NODE_OPTIONS: `--import=${GUARD}` });
          return ws;
        },
      }),
    });
    const admin = await bootstrapAdmin(a);
    const { browser: person } = await addMember(a, admin, MAIL, "Persona Prueba");
    const state = new URL(String((await person.req("POST", "/api/connectors/google/oauth/start")).body.url)).searchParams.get("state");
    expect((await person.req("POST", "/api/connectors/google/oauth/finish", { code: "codigo-de-google", state })).status).toBe(200);
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());

    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 860 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.getByLabel("Correo").fill(MAIL);
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("button", { name: "Conectores" }).first().click();
    const card = page.locator(".conn", { has: page.locator(".conn__name", { hasText: /^Google$/ }) });
    await card.locator(".pill", { hasText: "Conectado" }).waitFor();
    await card.locator(".conn__head").click();

    // Con una sola cuenta: ninguna lista, solo el botón para agregar otra.
    const list = card.getByRole("list", { name: "Cuentas de Google" });
    expect(await list.count()).toBe(0);
    await card.getByRole("button", { name: "Agregar otra cuenta de Google" }).click();
    await card.getByRole("button", { name: "Continuar con otra cuenta de Google" }).waitFor();
    await card.getByText("Conectar solo su calendario").click();
    await card.getByLabel("Dirección secreta del otro calendario").fill(cal.address);
    await card.getByRole("button", { name: "Conectar Calendar" }).click();

    const row = (email: string) => list.getByRole("listitem").filter({ hasText: email });
    await row(OTRA).getByText("Solo lectura").waitFor();
    await row(OTRA).getByText("Conectada · solo Calendar").waitFor();
    await row(MAIL).filter({ hasText: "Principal" }).filter({ hasText: "Conectada" }).waitFor();
    await card.getByRole("button", { name: "Desconectar la principal" }).waitFor();
    await shot(page, "google-dos-cuentas");

    // Cada adicional se actualiza sola desde su fila, y también se puede volver a conectar sin que haya fallado.
    await row(OTRA).getByRole("button", { name: `Actualizar ${OTRA}` }).click();
    await row(OTRA).getByText("Conectada · solo Calendar").waitFor();
    await row(OTRA).getByRole("button", { name: `Volver a conectar ${OTRA}` }).waitFor();
    expect(await row(MAIL).getByRole("button").count()).toBe(0);

    // La otra se cae: el conector pide revisarse, dice cuál es y la principal sigue conectada.
    calendar = google.url;
    await card.getByRole("button", { name: "Revisar", exact: true }).click();
    await row(OTRA).getByText("Hay que volver a conectarla").waitFor();
    await card.locator(".pill", { hasText: "Revisar" }).waitFor();
    await row(MAIL).getByText("Conectada").waitFor();
    await shot(page, "google-una-vencida");
    await row(OTRA).getByRole("button", { name: `Volver a conectar ${OTRA}` }).click();
    await row(OTRA).getByLabel("Dirección secreta del otro calendario").waitFor();

    await row(OTRA).getByRole("button", { name: "Desconectar" }).click();
    const dialog = page.getByRole("dialog", { name: `Desconectar ${OTRA}` });
    await dialog.getByText("Tu cuenta principal y las demás siguen igual.").waitFor();
    await dialog.getByRole("button", { name: "Desconectar" }).click();
    await page.getByText(`${OTRA} desconectada.`).waitFor();
    await card.locator(".pill", { hasText: "Conectado" }).waitFor();
    await list.waitFor({ state: "detached" });
    expect(await card.locator(".conn__desc").textContent()).toBe(MAIL);
    expect(errors).toEqual([]);
  }, 240_000);
});
