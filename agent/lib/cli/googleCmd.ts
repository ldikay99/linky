/**
 * Sesión de Google del perfil compartido de Linky (Chat, Calendar, login de Ripor con Google).
 * logout invalida la sesión en los servidores de Google (sirve para rotarla); login la crea de nuevo.
 * Con --account, una cuenta adicional de solo lectura (google/accounts.ts), con su propio perfil: nunca toca la principal.
 */
import { rm } from "node:fs/promises";
import { openSharedBrowser, sharedBrowserProfileDir } from "../browser/shared.js";
import { waitForLogin } from "../browser/launch.js";
import { forgetGoogleSession, rememberGoogleSession } from "../browser/googleState.js";
import { googleAccount, hasGoogleSession } from "../chat/browser.js";
import { accountEmail, extraFailure, extraFix, loadGoogleExtras } from "../google/accounts.js";
import { assertNewExtra, connectExtraOAuth, disconnectExtra, EXTRA_READS, keepExtra, probeExtra, promoteExtra } from "../google/extras.js";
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

/** Espera en la ventana a que Calendar cargue y se quede ahí: esa es la sesión lista, no solo tener cookies. */
async function signIn(ctx: import("playwright-core").BrowserContext, account?: string): Promise<void> {
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  // Con cookies, Google aún puede pedir "Demuestra que eres tú" al abrir un servicio: se abre Calendar y la
  // sesión cuenta como lista solo cuando Calendar carga y se queda ahí, no por tener cookies.
  const signedIn = await hasGoogleSession(ctx);
  await page.goto(signedIn ? GOOGLE_LOGIN_TARGET : "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent(GOOGLE_LOGIN_TARGET) + (account ? `&Email=${encodeURIComponent(account)}` : ""));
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
}

/** Inicia sesión en una cuenta adicional, en su propio perfil, y comprueba que sea la que se dijo. */
async function loginExtra(email: string, a: Argv, dataDir?: string): Promise<void> {
  const store = await openSecretStore();
  await assertNewExtra(store, email, "navegador", dataDir);
  const known = (await loadGoogleExtras(dataDir)).some((x) => x.email === email && x.via === "navegador");
  const ctx = await openSharedBrowser({ headless: false, dataDir, channel: a.arg("--channel"), account: email });
  let who: string | undefined;
  let kept = false;
  try {
    await signIn(ctx, email);
    who = (await googleAccount(ctx))?.toLowerCase();
    if (who && who !== email) throw new LinkyError(`Entraste a Google como ${who}, no como ${email}. No se conectó: vuelve a intentarlo con esa cuenta.`, `npm run linky -- google login --account ${email}`);
    await keepExtra(store, email, "navegador", dataDir);
    kept = true;
  } finally {
    await ctx.close().catch(() => undefined);
    // Lo que no quedó conectado no deja una sesión guardada; tampoco una de otra cuenta.
    if (!kept && (!known || who)) {
      await rm(sharedBrowserProfileDir(dataDir, email), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
      await (known ? rememberGoogleSession(false, dataDir, undefined, email) : forgetGoogleSession(dataDir, email));
    }
  }
  printJson({ ok: true, googleSession: true, cuenta: email, adicional: true, lee: `${EXTRA_READS.navegador}, solo lectura`, ...(who ? {} : { aviso: "Google no dijo con qué cuenta entraste: comprueba que sea la correcta." }) });
}

/** Cada cuenta adicional con lo que se lee de ella y si funciona. */
async function extrasStatus(dataDir?: string) {
  const extras = await loadGoogleExtras(dataDir);
  if (!extras.length) return {};
  const store = await openSecretStore();
  return {
    cuentasAdicionales: await Promise.all(
      extras.map(async (x) => ({
        cuenta: x.email,
        lee: EXTRA_READS[x.via],
        estado: await probeExtra(store, x, { dataDir, browser: true }).then((ok) => (ok ? "ok" : `sin sesión: ${extraFix(x)}`), (e: unknown) => extraFailure(x, e).motivo),
      })),
    ),
  };
}

export async function runGoogleCommand(sub: string | undefined, a: Argv, dataDir?: string): Promise<void> {
  // Con --account es siempre esa cuenta adicional: sin un correo válido falla, nunca cae en la principal.
  if (a.has("--account") && (sub === "disconnect" || sub === "logout")) {
    printJson(await disconnectExtra(await openSecretStore(), a.arg("--account"), dataDir));
    return;
  }
  if (a.has("--account") && sub === "login") return loginExtra(accountEmail(a.arg("--account")), a, dataDir);

  if (sub === "connect") {
    const raw = process.env[GOOGLE_CODE_INPUT_ENV]?.trim();
    delete process.env[GOOGLE_CODE_INPUT_ENV];
    const client = googleClient();
    if (!client) throw new LinkyError("«Continuar con Google» no está configurado en esta instalación de Linky.");
    if (!raw) throw new LinkyError("La cuenta de Google se conecta desde la web de Linky: Conectores → Google → Continuar con Google.");
    const account = await connectGoogle(JSON.parse(raw) as Parameters<typeof connectGoogle>[0], client, { domain: process.env.LINKY_GOOGLE_DOMAIN?.trim() || undefined });
    const store = await openSecretStore();
    if (a.has("--extra")) await connectExtraOAuth(store, account, dataDir);
    else {
      await saveGoogleAccount(store, account);
      // La que era adicional pasa a ser la principal: no queda dos veces.
      await promoteExtra(store, account.email, dataDir);
    }
    printJson({ ok: true, cuenta: account.email, ...(a.has("--extra") ? { adicional: true, lee: `${EXTRA_READS.google}, solo lectura` } : {}) });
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
      printJson({ googleSession: await hasGoogleSession(ctx), ...(await extrasStatus(dataDir)) });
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
      await signIn(ctx);
      // Si era una cuenta adicional, pasa a ser la principal: no queda dos veces.
      if ((await loadGoogleExtras(dataDir)).length) {
        const who = await googleAccount(ctx);
        if (who) await promoteExtra(await openSecretStore(), who.toLowerCase(), dataDir);
      }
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
  status   ¿hay sesión de Google en el perfil de Linky?, y cada cuenta adicional con su estado

Cuentas adicionales (otra empresa, la personal): solo lectura de Calendar y Gmail, cada una con su sesión aparte. Ripor, Chat y
toda escritura siguen con la principal.
  login --account <correo>                  conecta otra cuenta (o renueva su sesión) en su propia ventana
  disconnect --account <correo>             la desconecta y borra su sesión; no toca las demás (igual: logout --account)
  calendar connect --extra                  de otra cuenta, solo el calendario, con su dirección secreta iCal`, sub);
}
