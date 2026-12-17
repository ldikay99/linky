import { errorLine } from "../security/redact.js";
import { browserForbidden, NoBrowserError, safeBrowserError, trackForExit } from "./shared.js";
/**
 * Abre Chrome/Edge INSTALADO en modo visible para que la persona inicie sesión.
 * Contexto efímero: no se escribe perfil ni cookies en disco; quien llama copia
 * solo las cookies necesarias al keyring y cierra el navegador.
 */
export type VisibleBrowser = {
  browser: import("playwright-core").Browser;
  context: import("playwright-core").BrowserContext;
  page: import("playwright-core").Page;
};

export async function launchVisibleBrowser(opts?: { channel?: string }): Promise<VisibleBrowser> {
  if (browserForbidden()) throw new NoBrowserError();
  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    throw new Error("playwright-core no está instalado (dependencia opcional). Ejecuta `npm install`.");
  }
  // Chrome → Edge → Chromium de Playwright (Linux sin Chrome: `npx playwright-core install chromium`).
  const channels: Array<string | undefined> = opts?.channel ? [opts.channel] : ["chrome", "msedge", undefined];
  let lastError: unknown;
  for (const channel of channels) {
    let browser: import("playwright-core").Browser;
    try {
      browser = await pw.chromium.launch({
        headless: false,
        channel,
        // Google/Microsoft bloquean el login si ven el flag de automatización.
        ignoreDefaultArgs: ["--enable-automation"],
        args: ["--disable-blink-features=AutomationControlled"],
      });
    } catch (e) {
      lastError = e;
      continue;
    }
    const untrack = trackForExit(browser);
    browser.on("disconnected", untrack);
    try {
      const context = await browser.newContext({ viewport: null });
      return { browser, context, page: await context.newPage() };
    } catch (e) {
      // El navegador ya abrió: se cierra antes de probar otro (sin ventanas huérfanas).
      await browser.close().catch(() => undefined);
      throw safeBrowserError(e, "No se pudo preparar la ventana de inicio de sesión");
    }
  }
  throw new Error(
    `No se pudo abrir Chrome/Edge ni Chromium (${errorLine(lastError)}). Instala Google Chrome o ejecuta: npx playwright-core install chromium`,
  );
}

/** Espera activa hasta que `check` devuelva un valor o venza el plazo. */
export async function waitForLogin<T>(
  isAlive: () => boolean,
  check: () => Promise<T | undefined>,
  timeoutMs = 10 * 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error("El navegador se cerró antes de completar el login.");
    const v = await check().catch(() => undefined);
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Tiempo de login agotado (${Math.round(timeoutMs / 60_000)} min).`);
}
