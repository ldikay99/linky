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

/** null si este equipo no tiene Chrome ni Edge. Usa web/dist si está al día; si no, compila en un temporal. */
export async function openUi(): Promise<Ui | null> {
  const pw = await import("playwright-core").catch(() => null);
  let browser: Chromium | null = null;
  for (const where of !pw ? [] : BROWSER ? [{ executablePath: BROWSER }] : [{ channel: "chrome" }, { channel: "msedge" }]) {
    browser = await pw!.chromium.launch({ ...where, headless: true }).catch(() => null);
    if (browser) break;
  }
  if (!browser) return null;
  let dist = path.join(WEB, "dist");
  let built: string | null = null;
  const sources = Math.max(newest(path.join(WEB, "client", "src")), newest(path.join(WEB, "shared")), statSync(path.join(WEB, "client", "index.html")).mtimeMs);
  if (!existsSync(path.join(dist, "index.html")) || statSync(path.join(dist, "index.html")).mtimeMs <= sources) {
    dist = built = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
    const { build } = await import("vite");
    await build({ configFile: path.join(WEB, "vite.config.ts"), logLevel: "warn", build: { outDir: built, emptyOutDir: true } });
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
