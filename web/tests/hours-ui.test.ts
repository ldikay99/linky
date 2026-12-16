/**
 * El informe de horas desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real, el CLI real y
 * Azure y Ripor simulados (los mismos datos que hours-e2e.test.ts). La persona abre "Informe de horas" desde la barra
 * lateral, elige el sprint y ve cada día con sus descuadres y no ve la pestaña del área; el admin ve la pestaña Área con
 * la tabla persona × día, los descuadres resaltados y el enlace de exportación a CSV. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { assertNoRealNetwork, cleanup, runCleanup } from "./e2e/day.js";
import { ME } from "./e2e/fakes.js";
import { sprintWorld } from "./e2e/hours.js";
import { choose } from "./e2e/ui.js";
import { GOOD, ORIGIN } from "./harness.js";
import { closeTestStores } from "./stores.js";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

/** Fecha de modificación más reciente bajo una carpeta. */
function newest(dir: string): number {
  return readdirSync(dir).reduce((m, n) => {
    const p = path.join(dir, n);
    const s = statSync(p);
    return Math.max(m, s.isDirectory() ? newest(p) : s.mtimeMs);
  }, 0);
}

/** La interfaz compilada: web/dist si está al día con el código de la interfaz; si no, se compila en un temporal. */
async function compiledUi(): Promise<string> {
  const own = path.join(WEB, "dist");
  const sources = Math.max(newest(path.join(WEB, "client", "src")), newest(path.join(WEB, "shared")), statSync(path.join(WEB, "client", "index.html")).mtimeMs);
  if (existsSync(path.join(own, "index.html")) && statSync(path.join(own, "index.html")).mtimeMs > sources) return own;
  builtDir = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
  const { build } = await import("vite");
  await build({ configFile: path.join(WEB, "vite.config.ts"), logLevel: "warn", build: { outDir: builtDir, emptyOutDir: true } });
  return builtDir;
}

beforeAll(async () => {
  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    skipReason = "playwright-core no está instalado";
    return;
  }
  for (const channel of ["chrome", "msedge"]) {
    try {
      browser = await pw.chromium.launch({ channel, headless: true });
      break;
    } catch {
      browser = null;
    }
  }
  if (!browser) {
    skipReason = "no hay Chrome ni Edge en este equipo";
    return;
  }
  dist = await compiledUi();
}, 300_000);

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

afterAll(async () => {
  await browser?.close();
  if (builtDir) await rm(builtDir, { recursive: true, force: true });
}, 120_000);

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function signIn(page: Page, origin: string, email: string) {
  await page.goto(origin);
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.getByRole("textbox", { name: "Mensaje" }).waitFor({ timeout: 30_000 });
}

describe("informe de horas desde la interfaz (navegador sin ventana)", () => {
  it("la persona ve su informe por día y no ve el área; el admin ve la tabla persona × día y el enlace al CSV", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz del informe de horas: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const w = await sprintWorld({ overrides: { origins: new Set([ORIGIN, origin]), port }, staticDir: dist });
    await w.a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => w.a.app.close());
    const pageErrors: string[] = [];
    const open = async (email: string, viewport = { width: 1280, height: 900 }) => {
      const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      // Con toda la suite corriendo a la vez, cada lectura del CLI tarda más: plazos holgados.
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => pageErrors.push(e.message));
      await signIn(page, origin, email);
      return { page, context };
    };

    // La persona: su informe del sprint elegido.
    const me = await open(ME.mail);
    await me.page.getByRole("button", { name: "Informe de horas" }).first().click();
    const panel = me.page.getByRole("dialog", { name: "Informe de horas" });
    await panel.getByLabel("Sprint").waitFor();
    await choose(panel.getByLabel("Sprint"), "Sprint 11");
    const table = panel.getByRole("table", { name: "Horas por día del sprint" });
    await panel.locator(".hours-sprint", { hasText: "Sprint 11" }).waitFor({ timeout: 120_000 });
    const row = (name: RegExp) => table.getByRole("row", { name });
    expect(await row(/lun 23 nov/).innerText()).toContain("Descuadre");
    expect(await row(/lun 23 nov/).innerText()).toContain("2,5");
    expect(await row(/mar 24 nov/).innerText()).toContain("Sin horas");
    expect(await row(/mié 25 nov/).innerText()).toContain("Falta en Ripor");
    expect(await row(/jue 26 nov/).innerText()).toContain("Falta en Azure");
    expect(await row(/lun 16 nov/).innerText()).toContain("Festivo");
    expect(await row(/vie 27 nov/).innerText()).toContain("Completo");
    expect(await panel.getByText("Esperado hasta hoy").isVisible()).toBe(true);
    expect(await panel.getByText("75,5 h").isVisible()).toBe(true);
    // Sin permiso de admin no hay pestaña del área ni exportación.
    expect(await panel.getByRole("tab", { name: "Área" }).count()).toBe(0);
    expect(await panel.getByRole("link", { name: /Exportar CSV/ }).count()).toBe(0);
    await shot(me.page, "informe-horas-persona");
    await me.page.keyboard.press("Escape");

    // El admin: la tabla del área.
    await w.a.store.updateUser((await w.a.store.userByEmail("admin@empresa.co"))!.id, { onboarded: true });
    const admin = await open("admin@empresa.co");
    await admin.page.getByRole("button", { name: "Informe de horas" }).first().click();
    const apanel = admin.page.getByRole("dialog", { name: "Informe de horas" });
    await apanel.getByRole("tab", { name: "Área" }).click();
    await apanel.getByLabel("Sprint").waitFor();
    await choose(apanel.getByLabel("Sprint"), "Sprint 11");
    const team = apanel.getByRole("table", { name: "Horas por persona y día del sprint" });
    await apanel.locator(".hours-sprint", { hasText: "Sprint 11" }).waitFor({ timeout: 180_000 });
    const mine = team.getByRole("row", { name: new RegExp(ME.displayName) });
    expect(await mine.innerText()).toContain("52,5");
    expect(await mine.innerText()).toContain("58,5");
    expect(await mine.innerText()).toContain("4 por revisar");
    expect(await team.getByRole("row", { name: /Administración del área/ }).innerText()).toContain("Aún no conecta Azure DevOps");
    // El día descuadrado se resalta y dice su estado a quien usa lector de pantalla.
    const bad = mine.locator("td.hours-cell.is-bad");
    expect(await bad.count()).toBe(4);
    expect(await bad.first().innerText()).toContain("Descuadre");
    const link = apanel.getByRole("link", { name: /Exportar CSV/ });
    const href = (await link.getAttribute("href"))!;
    expect(href).toBe("/api/admin/reports/hours.csv?sprint=Sprint+11");
    const csv = await admin.context.request.get(`${origin}${href}`);
    expect(csv.status()).toBe(200);
    expect(csv.headers()["content-disposition"]).toMatch(/^attachment; filename="horas-/);
    expect(await csv.text()).toContain(`${ME.displayName};${ME.mail};Sprint 11;2026-11-23;lun;Descuadre;8,5;2,5;8,5;-6`);
    await shot(admin.page, "informe-horas-area");
    await admin.page.keyboard.press("Escape");

    // En un teléfono el informe cabe en la pantalla y la tabla se desplaza dentro de su contenedor.
    const phone = await open(ME.mail, { width: 390, height: 800 });
    await phone.page.getByRole("button", { name: "Abrir barra lateral" }).first().click().catch(() => undefined);
    await phone.page.getByRole("button", { name: "Informe de horas" }).first().click();
    await phone.page.getByRole("dialog", { name: "Informe de horas" }).getByRole("table", { name: "Horas por día del sprint" }).waitFor({ timeout: 120_000 });
    const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await shot(phone.page, "informe-horas-telefono");

    expect(pageErrors).toEqual([]);
    assertNoRealNetwork(w);
  }, 400_000);
});
