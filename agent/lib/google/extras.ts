/**
 * Conectar, revisar y desconectar una cuenta de Google adicional (accounts.ts). Lo de cada una (perfil, permiso o dirección) se crea y se
 * borra por su lado: nada de esto toca la cuenta principal ni las demás.
 */
import { rm } from "node:fs/promises";
import { forgetGoogleSession, lastGoogleSession, rememberGoogleSession } from "../browser/googleState.js";
import { openSharedBrowser, sharedBrowserProfileDir } from "../browser/shared.js";
import { forgetCalendarDays } from "../calendar/dayCache.js";
import { calendarDayFromIcal } from "../calendar/export.js";
import { clearIcalAddress, fetchIcal, loadIcalAddress, parseIcalAddress, probeIcal, saveIcalAddress } from "../calendar/ical.js";
import { googleAccount, hasGoogleSession } from "../chat/browser.js";
import { todayYmd } from "../planning/dates.js";
import type { SecretStore } from "../security/secretStore.js";
import { accountEmail, forgetGoogleExtra, loadGoogleExtras, saveGoogleExtra, type ExtraVia, type GoogleExtra } from "./accounts.js";
import { loadBridge } from "./bridge.js";
import { deleteGoogleAccount, disconnectGoogle, googleAccessToken, googleClient, loadGoogleAccount, saveGoogleAccount, type GoogleAccount } from "./oauth.js";

/** Con qué correos está conectada la cuenta principal, por cada forma (el primero es el que más se usa). Vacío: aún no se sabe. */
export async function mainAccounts(store: SecretStore, dataDir?: string): Promise<string[]> {
  const known = await Promise.all([
    loadGoogleAccount(store).then((a) => a?.email),
    loadBridge().then((b) => b?.cuenta),
    lastGoogleSession(dataDir).then((s) => s?.cuenta),
    loadIcalAddress(store).then((a) => a?.calendarId),
  ].map((p) => p.catch(() => undefined)));
  return [...new Set(known.filter((x) => x !== undefined).map((x) => x.toLowerCase()))];
}

/** Falla si es la principal (sus reuniones y correos ya se leen con ella) o si ya está conectada de una forma que lee más. */
export async function assertNewExtra(store: SecretStore, email: string, via: ExtraVia, dataDir?: string): Promise<void> {
  if ((await mainAccounts(store, dataDir)).includes(email)) throw new Error(`${email} ya es tu cuenta principal: conecta aquí otra distinta.`);
  const known = (await loadGoogleExtras(dataDir)).find((x) => x.email === email);
  if (via === "ical" && known && known.via !== "ical") throw new Error(`${email} ya está conectada con su sesión, que lee también los correos. Desconéctala antes si quieres dejar solo el calendario.`);
}

/** Guarda la cuenta. Si estaba conectada de otra forma, lo de esa forma se borra. */
export async function keepExtra(store: SecretStore, email: string, via: ExtraVia, dataDir?: string): Promise<void> {
  const before = (await loadGoogleExtras(dataDir)).find((x) => x.email === email);
  await saveGoogleExtra(email, via, dataDir);
  if (before && before.via !== via) await wipe(store, before, dataDir, false);
}

export async function connectExtraIcal(store: SecretStore, raw: string, dataDir?: string): Promise<{ cuenta: string; eventosHoy: number }> {
  const address = parseIcalAddress(raw);
  const email = accountEmail(address.calendarId);
  await assertNewExtra(store, email, "ical", dataDir);
  // Se lee una vez antes de guardarla, igual que la principal.
  const day = calendarDayFromIcal(await fetchIcal(address.url), address, todayYmd());
  await saveIcalAddress(store, address.url, email);
  await keepExtra(store, email, "ical", dataDir);
  return { cuenta: email, eventosHoy: day.events.length };
}

export async function connectExtraOAuth(store: SecretStore, account: GoogleAccount, dataDir?: string): Promise<void> {
  await assertNewExtra(store, account.email, "google", dataDir);
  await saveGoogleAccount(store, account, account.email);
  await keepExtra(store, account.email, "google", dataDir);
}

/** Borra lo que la conectaba. `true`: Google confirmó que esa sesión o ese permiso ya no sirve. */
async function wipe(store: SecretStore, x: GoogleExtra, dataDir: string | undefined, atGoogle = true): Promise<boolean> {
  if (x.via === "google") return (await disconnectGoogle(store, fetch, x.email)).revoked;
  if (x.via === "ical") {
    await clearIcalAddress(store, x.email);
    return true;
  }
  const closed = atGoogle && (await signOut(x.email, dataDir));
  await rm(sharedBrowserProfileDir(dataDir, x.email), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await forgetGoogleSession(dataDir, x.email);
  return closed;
}

/** Cierra la sesión en Google con su perfil. Sin navegador o sin red no se puede, pero el perfil igual se borra. */
async function signOut(email: string, dataDir?: string): Promise<boolean> {
  const ctx = await openSharedBrowser({ headless: true, dataDir, account: email }).catch((e: Error) => {
    if (/ya está abierto/.test(e.message)) throw e; // otro proceso la está leyendo: no se borra su perfil debajo
    return null;
  });
  if (!ctx) return false;
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto("https://accounts.google.com/Logout", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    return !(await hasGoogleSession(ctx));
  } catch {
    return false;
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export async function disconnectExtra(store: SecretStore, raw: string | undefined, dataDir?: string): Promise<{ ok: true; cuenta: string; mensaje: string }> {
  const email = accountEmail(raw);
  const all = await loadGoogleExtras(dataDir);
  const x = all.find((a) => a.email === email);
  if (!x && (await mainAccounts(store, dataDir)).includes(email))
    throw new Error(`${email} es tu cuenta principal, no una adicional: la usan Ripor, Google Chat y todo lo que Linky escribe. ${process.env.LINKY_SECRET_ACTOR === "web" ? "Se desconecta en Conectores › Google." : "Se desconecta con: npm run linky -- google logout"}`);
  if (!x) throw new Error(`No hay una cuenta adicional ${email}.${all.length ? ` Conectadas: ${all.map((a) => a.email).join(", ")}.` : ""}`);
  const closed = await wipe(store, x, dataDir);
  await forgetGoogleExtra(email, dataDir);
  await forgetCalendarDays(dataDir);
  const later = x.via === "navegador" ? "Google no respondió: cierra esa sesión en myaccount.google.com/device-activity." : "Google no respondió: quita el permiso en myaccount.google.com/permissions.";
  return { ok: true, cuenta: email, mensaje: `${email} desconectada: Linky ya no la lee.${closed ? "" : ` ${later}`}` };
}

/** Pasó a ser la principal: se borra lo que la conectaba como adicional sin quitar el permiso en Google (es el mismo). */
export async function promoteExtra(store: SecretStore, email: string, dataDir?: string): Promise<void> {
  const x = (await loadGoogleExtras(dataDir)).find((a) => a.email === email);
  if (!x) return;
  if (x.via === "google") await deleteGoogleAccount(store, email);
  else await wipe(store, x, dataDir, false);
  await forgetGoogleExtra(email, dataDir);
}

export const EXTRA_READS = { navegador: "Calendar y Gmail", google: "Calendar y Gmail", ical: "solo Calendar" } as const satisfies Record<ExtraVia, string>;

/**
 * Comprueba que la cuenta se pueda leer; lanza si no. Con `browser: false`, una cuenta del navegador devuelve lo último que se vio
 * de ella (`null`: nunca se ha visto).
 */
export async function probeExtra(store: SecretStore, x: GoogleExtra, opts: { dataDir?: string; browser: boolean }): Promise<boolean | null> {
  if (x.via === "google") {
    const account = await loadGoogleAccount(store, x.email), client = googleClient();
    if (!account || !client) return false;
    await googleAccessToken(account, client);
    return true;
  }
  if (x.via === "ical") {
    const address = await loadIcalAddress(store, x.email);
    if (!address) return false;
    await probeIcal(address.url);
    return true;
  }
  if (!opts.browser) return (await lastGoogleSession(opts.dataDir, x.email))?.ok ?? null;
  const ctx = await openSharedBrowser({ headless: true, dataDir: opts.dataDir, account: x.email });
  try {
    const ok = await hasGoogleSession(ctx);
    const who = ok ? await googleAccount(ctx) : undefined;
    // El perfil quedó con otra cuenta: para esta es como no tener sesión.
    if (who && who.toLowerCase() !== x.email) {
      await rememberGoogleSession(false, opts.dataDir, undefined, x.email);
      return false;
    }
    return ok;
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
