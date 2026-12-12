/**
 * Personas → Incorporación desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real y las
 * herramientas de cada persona simuladas (personas ficticias). El admin ve el resumen y una fila por persona con su
 * siguiente paso; la persona no ve el panel de Personas. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda una captura.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, runCleanup } from "./e2e/day.js";
import { createIncorporation, type Tools, type ToolsSource } from "../server/incorporacion.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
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

const connected: Tools = { azure: "connected", google: "connected", ripor: "connected", chat: "connected" };
const TOOLS: Record<string, Tools> = {
  "ana@ejemplo.com": connected,
  "luis@ejemplo.com": { azure: "connected", google: "missing", ripor: "missing", chat: "missing" },
  "eva@ejemplo.com": { azure: "connected", google: "connected", ripor: "connected", chat: "missing" },
};

describe("incorporación desde la interfaz (navegador sin ventana)", () => {
  it("el admin ve el resumen y el siguiente paso de cada persona; la persona no ve Personas", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz de la incorporación: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const byId = new Map<string, string>();
    const source: ToolsSource = async (u) => TOOLS[byId.get(u.id) ?? ""] ?? { azure: "missing", google: "missing", ripor: "missing", chat: "missing" };
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: dist, incorporation: createIncorporation(source) });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez");
    const luis = await addMember(a, admin, "luis@ejemplo.com", "Luis Gómez");
    const eva = await addMember(a, admin, "eva@ejemplo.com", "Eva Ruiz");
    for (const p of [ana, luis, eva]) byId.set(p.user.id, p.user.email!);
    for (const p of [ana, luis, eva]) await a.store.updateUser(p.user.id, { onboarded: true });
    await a.store.updateUser((await a.store.userByEmail("admin@empresa.co"))!.id, { onboarded: true });
    await a.store.audit(ana.user.id, "approval.approved", "azure_task_apply");
    await a.store.syncReminders(eva.user.id, { pending: [], resolve: true, runDay: "2026-11-04", checkedAt: 1 });
    await a.store.setReminderPrefs(eva.user.id, { enabled: false });

    const pageErrors: string[] = [];
    const open = async (email: string, viewport = { width: 1280, height: 900 }) => {
      const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      page.on("pageerror", (e) => pageErrors.push(e.message));
      await signIn(page, origin, email);
      return page;
    };

    const page = await open("admin@empresa.co");
    await page.locator("button.user-btn").click();
    await page.getByRole("menuitem", { name: "Personas" }).click();
    const panel = page.getByRole("dialog", { name: "Personas" });
    await panel.getByRole("tab", { name: "Incorporación" }).click();
    const table = panel.getByRole("table", { name: "Incorporación por persona" });
    await table.waitFor();
    expect(await panel.getByRole("status").innerText()).toMatch(/1 de 4 personas con la incorporación completa · 3 en curso/);
    const row = (name: RegExp) => table.getByRole("row", { name });
    expect(await row(/Ana Pérez/).innerText()).toContain("Incorporación completa.");
    expect(await row(/Luis Gómez/).innerText()).toContain("Conectar su cuenta de Google.");
    expect(await row(/Eva Ruiz/).innerText()).toContain("Activar los recordatorios del registro diario.");
    expect(await row(/Administración del área/).innerText()).toContain("Conectar Azure DevOps");
    await shot(page, "incorporacion-panel");
    // Ningún secreto en la pantalla.
    expect(await table.innerText()).not.toMatch(/token|cookie|sesión guardada/i);

    // Una persona no tiene el panel de Personas.
    const member = await open("ana@ejemplo.com");
    await member.locator("button.user-btn").click();
    await member.getByRole("menuitem", { name: "Conectores" }).waitFor();
    expect(await member.getByRole("menuitem", { name: "Personas" }).count()).toBe(0);

    expect(pageErrors).toEqual([]);
  }, 300_000);
});
