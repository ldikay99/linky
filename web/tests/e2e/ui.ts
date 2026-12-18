/** La interfaz compilada y un Chrome o Edge sin ventana, para las pruebas que recorren pantallas. */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser as Chromium, Locator, Page } from "playwright-core";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();
/** Con LINKY_E2E_BROWSER=<programa> se usa ese Chrome: cada versión avisa de cosas distintas. */
const BROWSER = process.env.LINKY_E2E_BROWSER?.trim();

const newest = (dir: string): number =>
  readdirSync(dir).reduce((m, n) => {
    const s = statSync(path.join(dir, n));
    return Math.max(m, s.isDirectory() ? newest(path.join(dir, n)) : s.mtimeMs);
  }, 0);

export type Ui = { browser: Chromium; dist: string; close(): Promise<void> };

/**
 * Con LINKY_E2E_REACT=desarrollo las pruebas de interfaz usan React de desarrollo: monta cada efecto dos veces, así que saca a la luz
 * lo que no se limpia bien. Si no, lo mismo que se publica.
 */
export const DEV_REACT = process.env.LINKY_E2E_REACT?.trim() === "desarrollo";
/** Una interfaz ya compilada para todas las pruebas (en GitHub, la de desarrollo se compila una sola vez). */
const GIVEN = process.env.LINKY_E2E_DIST?.trim();

/** La interfaz ya compilada que se pide: LINKY_E2E_DIST o, para la de producción, web/dist si está al día con el código. */
export function readyDist(): string | null {
  if (GIVEN) return GIVEN;
  if (DEV_REACT) return null;
  const index = path.join(WEB, "dist", "index.html");
  const sources = Math.max(newest(path.join(WEB, "client", "src")), newest(path.join(WEB, "shared")), statSync(path.join(WEB, "client", "index.html")).mtimeMs);
  return existsSync(index) && statSync(index).mtimeMs > sources ? path.join(WEB, "dist") : null;
}

/** Compila la interfaz en `outDir`. El modo va explícito: sin él, dentro de Vitest (NODE_ENV=test) saldría React de desarrollo. */
export async function buildUi(outDir: string, dev = DEV_REACT): Promise<void> {
  const { build } = await import("vite");
  const mode = dev ? "development" : "production";
  // El plugin de React elige su JSX por NODE_ENV del proceso: dentro de Vitest es «test» y saldría jsxDEV en una
  // interfaz de producción, que no arranca.
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = mode;
  try {
    await build({ configFile: path.join(WEB, "vite.config.ts"), mode, logLevel: "warn", define: { "process.env.NODE_ENV": JSON.stringify(mode) }, build: { outDir, emptyOutDir: true } });
  } finally {
    process.env.NODE_ENV = prev;
  }
}

/** null si este equipo no tiene Chrome ni Edge. Usa web/dist si está al día; si no, compila en un temporal. */
export async function openUi(): Promise<Ui | null> {
  const pw = await import("playwright-core").catch(() => null);
  let browser: Chromium | null = null;
  for (const where of !pw ? [] : BROWSER ? [{ executablePath: BROWSER }] : [{ channel: "chrome" }, { channel: "msedge" }]) {
    browser = await pw!.chromium.launch({ ...where, headless: true }).catch(() => null);
    if (browser) break;
  }
  if (!browser) return null;
  let built: string | null = null;
  let dist = readyDist();
  if (!dist) {
    dist = built = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
    await buildUi(built);
  }
  const open = browser;
  return {
    browser: open,
    dist,
    async close() {
      await open.close();
      if (built) await rm(built, { recursive: true, force: true });
    },
  };
}

export async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as { port: number };
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** Elige en una lista desplegable de Linky (ui/select.tsx), como lo haría la persona. */
export async function choose(list: Locator, option: string | RegExp) {
  await list.click();
  await list.page().getByRole("option", { name: option }).first().click();
}

/** Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda la pantalla. */
export async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
