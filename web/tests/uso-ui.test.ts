/**
 * Uso responsable desde la interfaz compilada, en un Chrome o Edge sin ventana y con un modelo simulado: lo ajeno se contesta en
 * breve, una respuesta cortada ofrece Continuar, cada persona ve su uso y el admin cambia topes y ve el registro sin el texto.
 * Sin Chrome ni Edge se salta. Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockLanguageModelV4 } from "ai/test";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, runCleanup } from "./e2e/day.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { revisor } from "./revisor.js";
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

describe("uso del asistente desde la interfaz (navegador sin ventana)", () => {
  it("lo ajeno, Continuar, el uso propio y el panel del admin", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz de uso del asistente: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const usage = { inputTokens: { total: 90, noCache: 90, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } };
    const recibido: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: revisor({ pedido: (p) => (/<ultimo \w+>\nhoróscopo/.test(p) ? "ajeno es" : "trabajo es") }) as never,
      doStream: async (o) => {
        recibido.push(JSON.stringify(o.prompt.at(-1)));
        const reason = recibido.length === 1 ? "length" : "stop";
        const parts = [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: recibido.length === 1 ? "El informe empieza con" : "los datos de enero." }, { type: "text-end", id: "t" }, { type: "finish", finishReason: { unified: reason, raw: reason }, usage }];
        return { stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p as never)), c.close()) }) } as never;
      },
    });
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: dist, ai: { status: { configured: true, provider: "deepseek", model: "mock" }, model, transcriber: null, embedder: null, problem: null } });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez");
    await a.store.updateUser(ana.user.id, { onboarded: true });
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

    const page = await open("ana@ejemplo.com");
    const send = async (text: string) => {
      await page.getByRole("textbox", { name: "Mensaje" }).fill(text);
      await page.keyboard.press("Enter");
    };
    await send("horóscopo de la semana");
    await page.getByText("Soy Linky y estoy para temas de trabajo").waitFor();
    expect(recibido).toEqual([]);
    await send("escribe el informe");
    await page.getByText("quedó cortada").waitFor();
    await shot(page, "uso-chat");
    await page.getByRole("button", { name: "Continuar" }).click();
    await page.getByText("los datos de enero.").waitFor();
    expect(recibido[1]).toContain("Continúa");
    expect(await page.getByRole("button", { name: "Continuar" }).count()).toBe(0); // ya no es el último

    await page.locator("button.user-btn").click();
    await page.getByRole("menuitem", { name: "Uso del asistente" }).click();
    const mine = page.getByRole("dialog", { name: "Uso del asistente" });
    await mine.getByText(/de 3\.000\.000 tokens/).waitFor();
    expect(await mine.innerText()).toMatch(/No se guarda lo que escribiste/);
    await shot(page, "uso-propio");

    const boss = await open("admin@empresa.co");
    await boss.locator("button.user-btn").click();
    await boss.getByRole("menuitem", { name: "Inteligencia artificial" }).click();
    const panel = boss.getByRole("dialog", { name: "Inteligencia artificial" });
    const log = panel.getByRole("list", { name: "Lo que se frenó" });
    await log.getByText("Ajeno al trabajo").waitFor();
    expect(await log.innerText()).toMatch(/Ana Pérez/);
    expect(await panel.innerText()).not.toMatch(/horóscopo/);
    await panel.getByLabel("Tokens por respuesta").fill("5");
    await panel.getByRole("button", { name: "Guardar topes" }).click();
    await panel.getByText("un número entero de 1.000 a 128.000").waitFor();
    await panel.getByLabel("Tokens por respuesta").fill("8000");
    await panel.getByLabel("Tokens por persona y día").fill("50");
    await shot(boss, "uso-admin");
    await panel.getByRole("button", { name: "Guardar topes" }).click();
    await boss.getByText("Rige desde el próximo mensaje").waitFor();

    await page.keyboard.press("Escape");
    await send("otra cosa del trabajo");
    await page.getByText("Llegaste al tope de uso del asistente por hoy (50 tokens)").waitFor();
    expect(recibido).toHaveLength(2);
    expect(pageErrors).toEqual([]);
  }, 300_000);
});
