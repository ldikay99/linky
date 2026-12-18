/**
 * La franja de recordatorios sobre el chat en el navegador (Chrome o Edge sin ventana, la interfaz compilada): una sola
 * línea discreta que no empuja la conversación, se expande sobre ella, se cierra por hoy y vuelve si aparece otro día
 * pendiente. Se mide en escritorio ancho, en laptop y en teléfono. Sin Chrome ni Edge la prueba se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda capturas (con LINKY_SHOT_PREFIX=<texto> antepone ese texto al nombre).
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FAST, GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { closeTestStores } from "./stores.js";
import { buildUi, readyDist } from "./e2e/ui.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
const PREFIX = process.env.LINKY_SHOT_PREFIX?.trim() ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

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
  dist = readyDist() ?? "";
  if (!dist) {
    builtDir = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
    await buildUi(builtDir);
    dist = builtDir;
  }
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
  // La fecha de la última revisión es la real del equipo: en las capturas no se muestra.
  await page.evaluate(() => document.querySelectorAll(".reminder__checked").forEach((e) => (e.textContent = "")));
  await page.screenshot({ path: path.join(SHOTS, `${PREFIX}${name}.png`) });
}

const SIZES = [
  { name: "1915x900", width: 1915, height: 900, max: 48 },
  { name: "1366x768", width: 1366, height: 768, max: 48 },
  { name: "telefono-390x844", width: 390, height: 844, max: 56 },
] as const;

describe("franja de recordatorios en la interfaz (navegador sin ventana)", () => {
  it("es una línea que no empuja el chat, se expande encima, se cierra por hoy y vuelve con otro día pendiente", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Interfaz: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, FAST, true, { staticDir: dist });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a, "jonathan@ejemplo.com", "Jonathan Contreras");
    const me = (await a.store.userByEmail("jonathan@ejemplo.com"))!;
    await a.store.updateUser(me.id, { onboarded: true });
    const seed = (pending: Array<{ day: string; reasons: Array<"ripor" | "azure"> }>) =>
      a.store.syncReminders(me.id, { pending, resolve: true, runDay: "2026-11-11", checkedAt: Date.parse("2026-11-11T18:00:00-05:00") });
    await seed([
      { day: "2026-11-04", reasons: ["azure"] },
      { day: "2026-11-10", reasons: ["azure"] },
    ]);

    for (const size of SIZES) {
      const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: size.width, height: size.height }, ...(size.width < 600 ? { isMobile: true, hasTouch: true } : {}) });
      cleanup.push(() => context.close());
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Correo").fill("jonathan@ejemplo.com");
      await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
      await page.getByRole("button", { name: "Entrar" }).click();

      const banner = page.getByRole("status", { name: "Recordatorio del registro diario" });
      await banner.waitFor({ timeout: 30_000 });
      await sleep(500); // termina la animación de entrada
      await shot(page, `franja-${size.name}-cerrada`);
      const box = (await banner.boundingBox())!;
      const scroll = page.locator(".chat__scroll");
      const top = (await scroll.boundingBox())!.y;

      // Una sola línea discreta: dice cuántos días y dónde, sin una fila por día.
      expect(box.height, `alto de la franja en ${size.name}`).toBeLessThanOrEqual(size.max);
      await banner.getByText(/2 días por registrar/).waitFor();
      await banner.getByText("Azure").first().waitFor();
      expect(await banner.getByRole("button", { name: "Registrar con Linky" }).count()).toBe(0);

      // Se expande sin mover la conversación.
      await banner.getByRole("button", { name: /Ver los días/ }).click();
      await banner.getByRole("button", { name: "Registrar con Linky" }).first().waitFor();
      await sleep(300);
      await shot(page, `franja-${size.name}-abierta`);
      expect((await scroll.boundingBox())!.y, `la conversación no se mueve en ${size.name}`).toBe(top);
      expect((await banner.boundingBox())!.height).toBeLessThanOrEqual(size.max);
      await page.keyboard.press("Escape");
      await banner.getByRole("button", { name: "Registrar con Linky" }).first().waitFor({ state: "detached" });

      // Cerrar la deja de ver por hoy, también al recargar.
      await banner.getByRole("button", { name: "Ocultar por hoy" }).click();
      await banner.waitFor({ state: "detached" });
      await page.reload();
      await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
      await sleep(1500);
      expect(await banner.count()).toBe(0);

      // Un día pendiente nuevo la vuelve a mostrar.
      await seed([
        { day: "2026-11-04", reasons: ["azure"] },
        { day: "2026-11-10", reasons: ["azure"] },
        { day: "2026-11-11", reasons: ["ripor", "azure"] },
      ]);
      await page.reload();
      await banner.getByText(/3 días por registrar/).waitFor({ timeout: 30_000 });

      // Para la siguiente medida vuelve a empezar con los dos días.
      await seed([
        { day: "2026-11-04", reasons: ["azure"] },
        { day: "2026-11-10", reasons: ["azure"] },
      ]);
      expect(pageErrors).toEqual([]);
      await context.close();
    }
  }, 240_000);
});
