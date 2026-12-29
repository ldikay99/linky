/**
 * UN perfil de navegador para todo Linky (Google, Ripor, Google Chat, Azure web), fuera del repo.
 * La persona inicia sesión en Google una vez; Ripor ("Iniciar con Google") y Chat reutilizan esa sesión,
 * así que los re-logins pueden hacerse en headless sin abrir ventanas. Cookies cifradas por el SO (perfil Chrome).
 * Una cuenta de Google adicional (solo lectura) tiene su propio perfil al lado: nunca comparte cookies con el principal.
 */
import { access, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { linkyDataDir } from "../security/paths.js";
import { errorLine } from "../security/redact.js";
import { accountId } from "./paths.js";

export function sharedBrowserProfileDir(dataDir?: string, account?: string): string {
  return path.join(linkyDataDir(dataDir), "browser-profiles", account ? `google-${accountId(account)}` : "linky");
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/** Migra el perfil anterior de Google Chat (si existe) al perfil compartido. */
async function migrateLegacyProfile(dataDir?: string): Promise<void> {
  const shared = sharedBrowserProfileDir(dataDir);
  const legacy = path.join(linkyDataDir(dataDir), "browser-profiles", "google-chat");
  if (!(await exists(shared)) && (await exists(legacy))) await rename(legacy, shared).catch(() => undefined);
}

/** En un servidor para otras personas nunca se abre un navegador: todo lo que lo intente recibe este error. */
export class NoBrowserError extends Error {
  constructor() {
    super("Este servidor no abre navegadores: conecta tu cuenta en Conectores › Google o usa esta función desde Linky en tu equipo.");
    this.name = "NoBrowserError";
  }
}
export const browserForbidden = (): boolean => process.env.LINKY_NO_BROWSER === "1";

/**
 * Registro de navegadores abiertos por ESTE proceso: si el proceso se interrumpe (Ctrl+C, kill, error no
 * capturado), se cierran antes de salir. Así Linky nunca deja navegadores zombis.
 */
const openContexts = new Set<{ close(): Promise<unknown> }>();
let exitHooksInstalled = false;

async function closeAllContexts(): Promise<void> {
  await Promise.all([...openContexts].map((c) => c.close().catch(() => undefined)));
  openContexts.clear();
}

function installExitHooks(): void {
  if (exitHooksInstalled) return;
  exitHooksInstalled = true;
  const onSignal = (code: number) => () => {
    void closeAllContexts().finally(() => process.exit(code));
    setTimeout(() => process.exit(code), 5_000).unref(); // no quedar colgado si el cierre falla
  };
  process.once("SIGINT", onSignal(130));
  process.once("SIGTERM", onSignal(143));
  process.once("SIGHUP", onSignal(129));
  process.once("uncaughtException", (e) => {
    process.stderr.write(`${errorLine(e)}\n`);
    onSignal(1)();
  });
  process.once("beforeExit", () => void closeAllContexts());
}

/** Registra un navegador/contexto para cerrarlo si el proceso se interrumpe. Devuelve la función para soltarlo. */
export function trackForExit(c: { close(): Promise<unknown> }): () => void {
  installExitHooks();
  openContexts.add(c);
  return () => void openContexts.delete(c);
}

/** De qué carpeta de datos (y cuenta adicional, si no es la principal) es cada navegador abierto, para anotar ahí lo que se ve en él. */
export const contextDataDir = new WeakMap<object, { dataDir?: string; account?: string }>();

export function openBrowserCount(): number {
  return openContexts.size;
}

/**
 * Turno del perfil dentro de este proceso: un perfil persistente solo admite un navegador a la vez, así que si
 * dos trabajos en paralelo (p. ej. renovar Ripor y leer Calendar) lo piden, el segundo espera a que se cierre
 * el primero en lugar de fallar. Quien abre debe cerrar (todos los usos lo hacen en `finally`). Cada perfil tiene su turno.
 */
const profileTurns = new Map<string, Promise<void>>();
function waitProfileTurn(dir: string): Promise<() => void> {
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const before = profileTurns.get(dir) ?? Promise.resolve();
  profileTurns.set(dir, before.then(() => mine));
  return before.then(() => release);
}

const isProfileBusy = (e: unknown) => /ProcessSingleton|already in use|SingletonLock/i.test(String((e as Error)?.message));

/** `account`: el perfil de una cuenta adicional; sin él, el de siempre. */
export async function openSharedBrowser(opts: { headless: boolean; dataDir?: string; channel?: string; busyWaitMs?: number; account?: string }) {
  if (browserForbidden()) throw new NoBrowserError();
  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    throw new Error("playwright-core no está instalado (dependencia opcional). Ejecuta `npm install`.");
  }
  if (!opts.account) await migrateLegacyProfile(opts.dataDir);
  const dir = sharedBrowserProfileDir(opts.dataDir, opts.account);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const release = await waitProfileTurn(dir);
  // Otro proceso de Linky (otra IA, el MCP) puede estar usándolo: esperar un poco antes de rendirse.
  const deadline = Date.now() + (opts.busyWaitMs ?? 45_000);
  try {
    for (;;) {
      try {
        const context = await launchShared(pw, dir, opts);
        context.on("close", release);
        contextDataDir.set(context, { dataDir: opts.dataDir, account: opts.account });
        return context;
      } catch (e) {
        if (!isProfileBusy(e) || Date.now() > deadline) throw e;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  } catch (e) {
    release();
    if (isProfileBusy(e)) {
      throw new Error("El navegador de Linky ya está abierto (otro proceso lo usa). Si no hay nada en curso: npm run linky -- cleanup");
    }
    throw e;
  }
}

async function launchShared(pw: typeof import("playwright-core"), dir: string, opts: { headless: boolean; channel?: string }) {
  // Chrome → Edge → Chromium de Playwright (Linux sin Chrome: `npx playwright-core install chromium`).
  const channels: Array<string | undefined> = opts.channel ? [opts.channel] : ["chrome", "msedge", undefined];
  let lastError: unknown;
  for (const channel of channels) {
    try {
      installExitHooks();
      const context = await pw.chromium.launchPersistentContext(dir, {
        headless: opts.headless,
        channel,
        viewport: opts.headless ? { width: 1366, height: 900 } : null,
        // Google/Microsoft bloquean el login si ven el flag de automatización.
        ignoreDefaultArgs: ["--enable-automation"],
        args: ["--disable-blink-features=AutomationControlled"],
      });
      openContexts.add(context);
      context.on("close", () => openContexts.delete(context));
      return context;
    } catch (e) {
      lastError = e;
      if (isProfileBusy(e)) throw e;
    }
  }
  throw new Error(
    `No se pudo abrir Chrome/Edge ni Chromium (${errorLine(lastError)}). Instala Google Chrome o ejecuta: npx playwright-core install chromium`,
  );
}

/**
 * Error de navegador SIN registros de llamada: Playwright adjunta cabeceras (incluidas cookies de sesión)
 * a sus errores de red. Nunca propagar ni imprimir esos registros.
 */
export function safeBrowserError(e: unknown, context: string): Error {
  return new Error(`${context}: ${errorLine(e, 200)}`);
}
