/**
 * Sesión de Google del perfil compartido de Linky (Chat, Calendar, login de Ripor con Google).
 * logout invalida la sesión en los servidores de Google (sirve para rotarla); login la crea de nuevo.
 */
import { openSharedBrowser } from "../browser/shared.js";
import { waitForLogin } from "../browser/launch.js";
import { hasGoogleSession } from "../chat/browser.js";
import type { Argv } from "./args.js";
import { printJson, printUsage } from "./output.js";
import { isSignedOutUrl } from "../browser/googleRead.js";

const GOOGLE_LOGIN_TARGET = "https://calendar.google.com/calendar/u/0/r";
/** Tiempo que Calendar debe quedarse cargado para dar la sesión por lista (Google rebota un instante al renovarla). */
const LOGIN_SETTLE_MS = 4_000;

/** `true` si la URL es Calendar ya cargado, no una página de inicio de sesión o verificación (exportado para pruebas). */
export function isServiceLoaded(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "calendar.google.com" && u.pathname.startsWith("/calendar/") && !isSignedOutUrl(url);
  } catch {
    return false;
  }
}

export async function runGoogleCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  if (sub === "status") {
    const ctx = await openSharedBrowser({ headless: true, dataDir });
    try {
      printJson({ googleSession: await hasGoogleSession(ctx) });
    } finally {
      await ctx.close().catch(() => undefined);
    }
    return;
  }

  if (sub === "logout") {
    const ctx = await openSharedBrowser({ headless: true, dataDir });
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto("https://accounts.google.com/Logout", { waitUntil: "domcontentloaded" }).catch(() => undefined);
      await page.waitForTimeout(3000);
      printJson({ ok: !(await hasGoogleSession(ctx)), mensaje: "Sesión de Google del perfil de Linky cerrada (cookies invalidadas en Google)." });
    } finally {
      await ctx.close().catch(() => undefined);
    }
    return;
  }

  if (sub === "login") {
    const ctx = await openSharedBrowser({ headless: false, dataDir, channel: a.arg("--channel") });
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      // Con cookies, Google aún puede pedir "Demuestra que eres tú" al abrir un servicio: se abre Calendar y la
      // sesión cuenta como lista solo cuando Calendar carga y se queda ahí, no por tener cookies.
      const signedIn = await hasGoogleSession(ctx);
      await page.goto(signedIn ? GOOGLE_LOGIN_TARGET : "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent(GOOGLE_LOGIN_TARGET));
      process.stderr.write("Si Google lo pide, inicia sesión o confirma tu identidad en la ventana. Se cerrará sola al detectar la sesión.\n");
      let since: number | undefined;
      await waitForLogin(
        () => ctx.pages().length > 0,
        async () => {
          const ready = isServiceLoaded(page.url()) && (await hasGoogleSession(ctx));
          if (!ready) return (since = undefined);
          since ??= Date.now();
          return Date.now() - since >= LOGIN_SETTLE_MS ? true : undefined;
        },
      );
      printJson({ ok: true, googleSession: true });
    } finally {
      await ctx.close().catch(() => undefined);
    }
    return;
  }

  printUsage(`linky google <login|logout|status>
  login    navegador visible: inicias sesión en Google una vez (Chat, Calendar y Ripor con Google)
  logout   cierra e invalida la sesión de Google del perfil de Linky (rotación)
  status   ¿hay sesión de Google en el perfil de Linky?`, sub);
}
