/**
 * Sesión de Google del perfil compartido de Linky (Chat, Calendar, login de Ripor con Google).
 * logout invalida la sesión en los servidores de Google (sirve para rotarla); login la crea de nuevo.
 */
import { openSharedBrowser } from "../browser/shared.js";
import { waitForLogin } from "../browser/launch.js";
import { hasGoogleSession } from "../chat/browser.js";
import type { Argv } from "./args.js";
import { connectGoogle, disconnectGoogle, GOOGLE_CODE_INPUT_ENV, googleClient, saveGoogleAccount } from "../google/oauth.js";
import { openSecretStore } from "../security/secretStore.js";
import { LinkyError, printJson, printUsage } from "./output.js";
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
  if (sub === "connect") {
    const raw = process.env[GOOGLE_CODE_INPUT_ENV]?.trim();
    delete process.env[GOOGLE_CODE_INPUT_ENV];
    const client = googleClient();
    if (!client) throw new LinkyError("«Continuar con Google» no está configurado en esta instalación de Linky.");
    if (!raw) throw new LinkyError("La cuenta de Google se conecta desde la web de Linky: Conectores → Google → Continuar con Google.");
    const account = await connectGoogle(JSON.parse(raw) as Parameters<typeof connectGoogle>[0], client, { domain: process.env.LINKY_GOOGLE_DOMAIN?.trim() || undefined });
    await saveGoogleAccount(await openSecretStore(), account);
    printJson({ ok: true, cuenta: account.email });
    return;
  }

  if (sub === "disconnect") {
    const { revoked } = await disconnectGoogle(await openSecretStore());
    printJson({ ok: true, mensaje: revoked ? "Cuenta de Google desconectada: Linky ya no puede leerla." : "Cuenta de Google borrada de Linky. Google no respondió: quita el permiso en myaccount.google.com/permissions." });
    return;
  }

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

  printUsage(`linky google <connect|disconnect|login|logout|status>
  connect     termina «Continuar con Google» (lo usa la web; el código llega en ${GOOGLE_CODE_INPUT_ENV})
  disconnect  quita el permiso de la cuenta conectada así
  login    navegador visible: inicias sesión en Google una vez (Chat, Calendar y Ripor con Google)
  logout   cierra e invalida la sesión de Google del perfil de Linky (rotación)
  status   ¿hay sesión de Google en el perfil de Linky?`, sub);
}
