/**
 * Lectura de Google (Calendar, Gmail) con el navegador de Linky: clasifica cada falla y reintenta solo lo que
 * vale la pena reintentar.
 *
 * - `sesion`: Google pide iniciar sesión (cookie ausente o vencida). No se reintenta: `google login`.
 * - `lenta`: la página o la descarga no llegaron a tiempo, o hubo un error de red. Se reintenta con espera creciente.
 * - `cambio`: la página cargó pero no tiene lo esperado (Google cambió la interfaz). No se reintenta.
 */
import { safeBrowserError } from "./shared.js";

export type GoogleFailure = "sesion" | "lenta" | "cambio";
export type GoogleSource = "Calendar" | "Gmail";

export class GoogleReadError extends Error {
  constructor(
    readonly kind: GoogleFailure,
    readonly source: GoogleSource,
    message: string,
  ) {
    super(message);
    this.name = "GoogleReadError";
  }
}

/** Avisos cortos para la persona, con el siguiente paso. */
export function googleFailureMessage(kind: GoogleFailure, source: GoogleSource, detail?: string): string {
  if (kind === "sesion") return `${source}: la sesión de Google venció. Ejecuta: npm run linky -- google login`;
  if (kind === "cambio") return `${source}: la página de Google cambió y Linky no la reconoce${detail ? ` (${detail})` : ""}. Revisa si hay actualización: npm run linky -- doctor`;
  return `${source}: Google no respondió a tiempo${detail ? ` (${detail})` : ""}. Reintenta en unos minutos.`;
}

export function googleError(kind: GoogleFailure, source: GoogleSource, detail?: string): GoogleReadError {
  return new GoogleReadError(kind, source, googleFailureMessage(kind, source, detail));
}

/** URL a la que Google manda cuando no hay sesión válida (inicio de sesión, verificación o página de producto). */
export function isSignedOutUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.hostname === "accounts.google.com") return true; // ServiceLogin, v3/signin, challenge, CookieMismatch…
  if (u.hostname === "workspace.google.com") return true; // páginas de producto para quien no tiene sesión
  if (/^(www\.)?google\.com$/.test(u.hostname) && /^\/(intl\/[^/]+\/)?(gmail|calendar)\/about/.test(u.pathname)) return true;
  if (u.hostname === "calendar.google.com" && /^\/calendar\/about/.test(u.pathname)) return true;
  return false;
}

/** Cuánto debe quedarse una página en inicio de sesión para contarlo como sesión vencida (exportado para pruebas). */
export const SIGNIN_SETTLE = { stableMs: 8_000, pollMs: 500 };

type UrlPage = { url(): string; waitForTimeout(ms: number): Promise<void> };

/**
 * `true` si la página se queda en inicio de sesión de Google durante `SIGNIN_SETTLE.stableMs`.
 * Google pasa por accounts.google.com un instante al renovar la sesión de cada servicio (Calendar, Gmail):
 * ese salto no es una sesión vencida. `false` al agotar `timeoutMs` o si `stop()` se cumple.
 */
export async function waitSignedOut(page: UrlPage, timeoutMs: number, stop?: () => boolean): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  let since: number | undefined;
  try {
    while (Date.now() < end && !stop?.()) {
      if (isSignedOutUrl(page.url())) {
        since ??= Date.now();
        if (Date.now() - since >= SIGNIN_SETTLE.stableMs) return true;
      } else since = undefined;
      await page.waitForTimeout(SIGNIN_SETTLE.pollMs);
    }
  } catch {
    /* página cerrada */
  }
  return false;
}

/**
 * Espera a que aparezca `ready` (lo que indica que el servicio cargó) o a que la página quede en inicio de sesión.
 * Devuelve "listo", "sesion" o "nada" (tiempo agotado sin ninguna de las dos).
 */
export async function waitReadyOrSignedOut(page: UrlPage, ready: { waitFor(o: { timeout: number }): Promise<unknown> }, timeoutMs: number): Promise<"listo" | "sesion" | "nada"> {
  let done = false;
  const r = await Promise.race([
    ready.waitFor({ timeout: timeoutMs }).then(
      () => "listo" as const,
      () => "nada" as const,
    ),
    waitSignedOut(page, timeoutMs, () => done).then((out) => (out ? ("sesion" as const) : new Promise<never>(() => undefined))),
  ]);
  done = true;
  return r;
}

/** HTML de una página de inicio de sesión de Google (cuando la redirección no cambia la URL final). */
export function looksLikeSignInHtml(html: string): boolean {
  return /accounts\.google\.com\/(ServiceLogin|v3\/signin|signin)|identifierId|name="Email"/i.test(html.slice(0, 200_000));
}

/** Clasifica un error cualquiera del navegador (tiempo agotado, red) como falla de Google. */
export function asGoogleError(e: unknown, source: GoogleSource, step: string): GoogleReadError {
  if (e instanceof GoogleReadError) return e;
  const msg = String((e as Error)?.message ?? e);
  if (/Timeout|timed out|net::ERR_|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket hang up/i.test(msg)) return googleError("lenta", source, step);
  // La página navegó a mitad de una lectura (Google recargó): transitorio.
  if (/Execution context was destroyed|frame was detached|Navigation interrupted/i.test(msg)) return googleError("lenta", source, step);
  if (/Target (page, context or browser )?closed|has been closed/i.test(msg)) return googleError("lenta", source, `${step}: el navegador se cerró`);
  return new GoogleReadError("cambio", source, safeBrowserError(e, `${source} (${step})`).message);
}

export type RetryPolicy = {
  /** Intentos totales (incluido el primero). */
  attempts: number;
  /** Espera antes del 2.º intento; cada intento siguiente la multiplica por `factor`. */
  baseDelayMs: number;
  factor?: number;
  /** Tiempo total disponible (ms) desde que empieza la lectura. */
  budgetMs: number;
  /** Tiempo mínimo para que valga la pena otro intento. */
  minAttemptMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onRetry?: (info: { attempt: number; waitMs: number; error: GoogleReadError }) => void;
};

/** Dobles para pruebas: abrir el navegador, esperar, reloj y avisos de progreso (stderr por defecto). */
export type BrowserDeps = {
  openBrowser?: (o: { headless: boolean; dataDir?: string; account?: string }) => Promise<import("playwright-core").BrowserContext>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (m: string) => void;
};

export const stderrLog = (m: string) => void process.stderr.write(`${m}\n`);

export const realSleep =(ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Reintentos acotados con espera creciente. Solo reintenta fallas `lenta`; `sesion` y `cambio` salen de inmediato.
 * `fn` recibe el número de intento (1…) y el tiempo que le queda dentro del presupuesto.
 */
export async function retryGoogle<T>(source: GoogleSource, step: string, policy: RetryPolicy, fn: (attempt: number, remainingMs: number) => Promise<T>): Promise<T> {
  const now = policy.now ?? Date.now;
  const sleep = policy.sleep ?? realSleep;
  const factor = policy.factor ?? 2;
  const minAttempt = policy.minAttemptMs ?? 5_000;
  const start = now();
  let wait = policy.baseDelayMs;
  let last: GoogleReadError | undefined;
  for (let attempt = 1; attempt <= policy.attempts; attempt++) {
    const remaining = policy.budgetMs - (now() - start);
    if (remaining < minAttempt) break;
    try {
      return await fn(attempt, remaining);
    } catch (e) {
      last = asGoogleError(e, source, step);
      if (last.kind !== "lenta" || attempt === policy.attempts) throw last;
      if (policy.budgetMs - (now() - start) - wait < minAttempt) throw last;
      policy.onRetry?.({ attempt, waitMs: wait, error: last });
      await sleep(wait);
      wait = Math.round(wait * factor);
    }
  }
  throw last ?? googleError("lenta", source, step);
}
