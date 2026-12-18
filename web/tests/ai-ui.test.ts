/**
 * Inteligencia artificial desde la interfaz compilada, en un Chrome o Edge sin ventana, con el servidor real y los
 * proveedores simulados (sin créditos ni red). El admin agrega varias conexiones (dos de DeepSeek y una de Gemini) con su llave (se prueba al guardarla y
 * solo se ve su comienzo), las edita, hace principal a una, quita otra, ve quién hace cada tarea, el saldo y el consumo por conexión y por persona; la persona no
 * ve el panel. Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateText } from "ai";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createAiHub, type AiHub } from "../server/ai/hub.js";
import { KEYS, fakeFactory, fakeFetch } from "./e2e/ai.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { choose, buildUi, readyDist } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

/** La interfaz compilada: web/dist si está al día; si no, se compila en un temporal (ver e2e/ui.ts). */
async function compiledUi(): Promise<string> {
  const own = readyDist();
  if (own) return own;
  builtDir = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
  await buildUi(builtDir);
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
    const card = (name: string) => panel.locator(`.ai-provider[aria-label="${name}"]`);
    const addBar = panel.locator(".ai-add");
    /** Abre el formulario de una conexión nueva del proveedor. */
    const startAdd = async (provider: string) => {
      await choose(addBar.getByRole("combobox"), provider);
      await addBar.getByRole("button", { name: "Agregar" }).click();
    };

    // Una llave que el proveedor rechaza no se guarda.
    await startAdd("DeepSeek");
    const addForm = panel.getByRole("form", { name: "Agregar conexión de DeepSeek" });
    await addForm.getByLabel("Nombre").fill("Producción");
    await addForm.getByLabel("Llave de DeepSeek").fill("sk-llave-que-no-sirve-000000000");
    await addForm.getByRole("button", { name: "Agregar" }).click();
    await panel.getByText("El proveedor rechazó la llave").waitFor();
    expect(await panel.locator(".ai-provider").count()).toBe(0);
    // La buena se prueba, se guarda y solo se ve su comienzo.
    await addForm.getByLabel("Llave de DeepSeek").fill(KEYS.deepseek);
    await addForm.getByRole("button", { name: "Agregar" }).click();
    await card("Producción").getByText("Llave válida: 2 modelos disponibles.").waitFor();
    expect(await card("Producción").innerText()).toContain("sk-de••••••");
    expect(await card("Producción").innerText()).toContain("Principal");
    // Una segunda de DeepSeek (otra llave, otro nombre) y una de Gemini sin nombre: queda de respaldo, en orden.
    await startAdd("DeepSeek");
    await panel.getByLabel("Nombre").fill("Pruebas");
    await panel.getByLabel("Llave de DeepSeek").fill(KEYS.deepseek2);
    await panel.getByRole("form").getByRole("button", { name: "Agregar" }).click();
    await card("Pruebas").getByText("Respaldo 1").waitFor();
    await startAdd("Gemini");
    await panel.getByLabel("Llave de Gemini").fill(KEYS.gemini);
    await panel.getByRole("form").getByRole("button", { name: "Agregar" }).click();
    await card("Gemini").getByText("Respaldo 2").waitFor();
    expect(await panel.innerText()).not.toContain(KEYS.deepseek);
    expect(await panel.innerText()).not.toContain(KEYS.gemini);
    expect(await panel.locator(".ai-provider").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).toEqual(["Producción", "Pruebas", "Gemini"]);

    // Editar: una llave nueva mala no reemplaza la guardada; el nombre y el modelo sí cambian, sin reiniciar.
    await card("Pruebas").getByRole("button", { name: "Editar" }).click();
    const edit = panel.getByRole("form", { name: "Editar Pruebas" });
    await edit.getByLabel("Llave de DeepSeek").fill("sk-llave-que-no-sirve-000000000");
    await edit.getByRole("button", { name: "Guardar" }).click();
    await edit.getByText("El proveedor rechazó la llave").waitFor();
    await edit.getByLabel("Llave de DeepSeek").fill("");
    await edit.getByLabel("Nombre").fill("Staging");
    await choose(edit.getByLabel("Modelo de conversación"), "deepseek-v4-pro");
    await edit.getByRole("button", { name: "Guardar" }).click();
    await card("Staging").getByText("deepseek-v4-pro").waitFor();

    // Hacer principal: pasa al primer lugar, la conversación la usa y la anterior queda de respaldo.
    await card("Staging").getByRole("button", { name: "Hacer principal" }).click();
    await panel.getByText("Ahora: Staging · deepseek-v4-pro").waitFor();
    expect(hub.status.model).toBe("deepseek-v4-pro"); // sin reiniciar
    await card("Staging").getByText("Principal").waitFor();
    await card("Producción").getByText("Respaldo 1").waitFor();
    expect(await panel.locator(".ai-provider").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).toEqual(["Staging", "Producción", "Gemini"]);
    expect(await panel.locator(".platform__card", { hasText: "Leer imágenes y documentos" }).innerText()).toMatch(/Ahora:\s*Gemini/);
    expect(await panel.locator(".platform__card", { hasText: "Memoria" }).innerText()).toMatch(/Ahora:\s*Gemini/);

    // Consumo de la persona (por persona y por conexión) y saldo de cada conexión.
    const ana = (await a.store.userByEmail("ana@ejemplo.com"))!;
    await generateText({ model: hub.modelFor!(ana.id, "chat")!, prompt: "registra mi día" });
    await new Promise((r) => setTimeout(r, 50));
    await choose(panel.getByRole("combobox").last(), "Últimos 7 días");
    const usage = panel.getByRole("table");
    await usage.getByRole("row", { name: /Ana Pérez/ }).waitFor();
    expect(await usage.getByRole("row", { name: /Ana Pérez/ }).innerText()).toMatch(/1\s+10\s+5/);
    await card("Staging").getByText("Consumo 7 días: 1 llamada, 15 tokens").waitFor();
    await card("Producción").getByText("Consumo 7 días: sin uso").waitFor();
    await card("Staging").getByText("Saldo 12,34 USD").waitFor();
    await shot(page, "ia-panel-admin");

    // Quitar pide confirmación; al quitar la principal, la siguiente pasa a ser principal.
    await card("Staging").getByRole("button", { name: "Quitar" }).click();
    await page.getByRole("button", { name: "Quitar", exact: true }).last().click();
    await card("Producción").getByText("Principal").waitFor();
    expect(await card("Staging").count()).toBe(0);
    expect(hub.status.model).toBe("deepseek-flash");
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
