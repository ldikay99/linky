/**
 * Inteligencia artificial desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real y los
 * proveedores simulados (sin créditos ni red). El admin conecta DeepSeek y Gemini con su llave (se prueba al guardarla y
 * solo se ve su comienzo), cambia el modelo, ve quién hace cada tarea, el saldo y el consumo por persona; la persona no
 * ve el panel. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateText } from "ai";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createAiHub, type AiHub } from "../server/ai/hub.js";
import { KEYS, fakeFactory, fakeFetch } from "./e2e/ai.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { choose } from "./e2e/ui.js";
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
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

async function signIn(page: Page, origin: string, email: string) {
  await page.goto(origin);
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.getByRole("textbox", { name: "Mensaje" }).waitFor({ timeout: 30_000 });
}

describe("inteligencia artificial desde la interfaz (navegador sin ventana)", () => {
  it("el admin conecta y prueba llaves, elige modelos y ve saldo y consumo; la persona no ve el panel", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz de proveedores de IA: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    let hub!: AiHub;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, {
      staticDir: dist,
      aiFor: (store, config) => (hub = createAiHub({ config, store, fetch: fakeFetch(), factory: fakeFactory([]) })),
    });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a).then(async (admin) => {
      const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez");
      await a.store.updateUser(ana.user.id, { onboarded: true });
    });
    await a.store.updateUser((await a.store.userByEmail("admin@empresa.co"))!.id, { onboarded: true });

    const pageErrors: string[] = [];
    const open = async (email: string) => {
      const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      page.on("pageerror", (e) => pageErrors.push(e.message));
      await signIn(page, origin, email);
      return page;
    };

    const page = await open("admin@empresa.co");
    await page.locator("button.user-btn").click();
    await page.getByRole("menuitem", { name: "Inteligencia artificial" }).click();
    const panel = page.getByRole("dialog", { name: "Inteligencia artificial" });
    const card = (name: string) => panel.locator(".ai-provider", { hasText: name });

    // Una llave que el proveedor rechaza no se guarda.
    await card("DeepSeek").getByRole("button", { name: "Conectar" }).click();
    await panel.getByLabel("Llave de DeepSeek").fill("sk-llave-que-no-sirve-000000000");
    await panel.getByRole("button", { name: "Guardar y probar" }).click();
    await panel.getByText("El proveedor rechazó la llave").waitFor();
    // La buena se prueba, se guarda y solo se ve su comienzo.
    await panel.getByLabel("Llave de DeepSeek").fill(KEYS.deepseek);
    await panel.getByRole("button", { name: "Guardar y probar" }).click();
    await card("DeepSeek").getByText("Llave válida: 2 modelos disponibles.").waitFor();
    expect(await card("DeepSeek").innerText()).toContain("sk-de••••••");
    await card("Gemini").getByRole("button", { name: "Conectar" }).click();
    await panel.getByLabel("Llave de Gemini").fill(KEYS.gemini);
    await panel.getByRole("button", { name: "Guardar y probar" }).click();
    await card("Gemini").getByText(/Llave válida/).waitFor();
    expect(await panel.innerText()).not.toContain(KEYS.deepseek);
    expect(await panel.innerText()).not.toContain(KEYS.gemini);

    // Modelo de DeepSeek y tareas: DeepSeek conversa; Gemini lee las imágenes y hace la memoria.
    await choose(card("DeepSeek").getByLabel("Modelo de conversación"), "deepseek-reasoner");
    await panel.getByText("Ahora: DeepSeek · deepseek-reasoner").waitFor();
    expect(hub.status.model).toBe("deepseek-reasoner"); // sin reiniciar
    expect(await panel.locator(".platform__card", { hasText: "Leer imágenes y documentos" }).innerText()).toMatch(/Ahora:\s*Gemini/);
    expect(await panel.locator(".platform__card", { hasText: "Memoria" }).innerText()).toMatch(/Ahora:\s*Gemini/);

    // Consumo de la persona y saldo.
    const ana = (await a.store.userByEmail("ana@ejemplo.com"))!;
    await generateText({ model: hub.modelFor!(ana.id, "chat")!, prompt: "registra mi día" });
    await new Promise((r) => setTimeout(r, 50));
    await choose(panel.getByRole("combobox").last(), "Últimos 7 días");
    const usage = panel.getByRole("table");
    await usage.getByRole("row", { name: /Ana Pérez/ }).waitFor();
    expect(await usage.getByRole("row", { name: /Ana Pérez/ }).innerText()).toMatch(/1\s+10\s+5/);
    await panel.getByText("12,34 USD").waitFor();
    await shot(page, "ia-panel-admin");
    await page.keyboard.press("Escape");

    // La persona no tiene el panel.
    const member = await open("ana@ejemplo.com");
    await member.locator("button.user-btn").click();
    await member.getByRole("menuitem", { name: "Conectores" }).waitFor();
    expect(await member.getByRole("menuitem", { name: "Inteligencia artificial" }).count()).toBe(0);
    expect((await member.request.get(`${origin}/api/admin/ai`)).status()).toBe(403);

    expect(pageErrors).toEqual([]);
  }, 300_000);
});
