/**
 * Google Calendar sin API keys, con la sesión de Google del perfil compartido de Linky, en headless.
 *
 * 1. Exportación oficial (Configuración → Importar y exportar): el ZIP se pide con la sesión del navegador y se
 *    lee en memoria. Trae todo (adjuntos, Meet, festivos). Reintentos acotados con espera creciente.
 * 2. Si la exportación no llega, la vista del día de Calendar: hora, título y respuesta, sin adjuntos ni Meet.
 * Sesión vencida corta todo de inmediato (no se reintenta). El navegador se cierra siempre.
 * Sin navegador o sin sesión de Google, la dirección secreta iCal de la persona si la conectó (ical.ts).
 * Con la cuenta conectada por «Continuar con Google» se usa su API y, sin ella, lo que trajo el Puente de Linky: nada de lo
 * anterior hace falta.
 * Con cuentas adicionales (solo lectura), el día trae las reuniones de todas: cada una se lee aparte y a la vez (merge.ts).
 */
import { openSharedBrowser } from "../browser/shared.js";
import {
  asGoogleError,
  googleError,
  GoogleReadError,
  isSignedOutUrl,
  looksLikeSignInHtml,
  retryGoogle,
  stderrLog,
  type BrowserDeps,
} from "../browser/googleRead.js";
import { hasGoogleSession } from "../chat/browser.js";
import { eventsOnDate, parseIcs, type DayEvent } from "./ics.js";
import { unzipEntries } from "./zip.js";
import { classifyEvent, type MeetingRules } from "./meetings.js";
import { openDayView, readDayViewEvents } from "./agenda.js";
import { holidayName } from "../ripor/holidays.js";
import { workTimeZone } from "../planning/schedule.js";
import { googleCalendarDays, googleLink, extraLink, type GoogleLink } from "../google/api.js";
import { extraFailure, loadGoogleExtras, type ExtraFailure, type GoogleExtra } from "../google/accounts.js";
import { lastGoogleSession } from "../browser/googleState.js";
import { bridgeCalendarDay, bridgeNotice, loadBridge } from "../google/bridge.js";
import { openSecretStore, type SecretStore } from "../security/secretStore.js";
import { fetchIcal, loadIcalAddress, type IcalAddress } from "./ical.js";
import { cachedCalendarDay, calendarCacheKey, rememberCalendarDay } from "./dayCache.js";
import { mergeCalendarDays, publicDay, type ExtraDay } from "./merge.js";

const EXPORT_URL = "https://calendar.google.com/calendar/exporticalzip";

type Ctx = import("playwright-core").BrowserContext;
type Page = import("playwright-core").Page;

export type CalendarFile = { name: string; ics: string };

/** Tiempos por paso (ms). El total cabe en el tiempo máximo de las herramientas MCP que leen Calendar. */
export const CALENDAR_TIMEOUTS = {
  /** Presupuesto total de la lectura (exportación + reintentos + vista del día). */
  totalMs: 110_000,
  /** Tiempo de cada intento de exportación (el ZIP de calendarios grandes tarda). */
  exportAttemptMs: [40_000, 50_000],
  /** Espera antes del segundo intento (crece ×2 en los siguientes). */
  retryDelayMs: 2_000,
  /** Reservado para la vista del día si la exportación no llega. */
  dayViewMs: 30_000,
};

/** Un intento de exportación: ZIP → archivos .ics; inicio de sesión → `sesion`; otra respuesta → `cambio`. */
export async function fetchCalendarExport(context: Ctx, timeoutMs: number): Promise<CalendarFile[]> {
  const res = await context.request.get(EXPORT_URL, { timeout: timeoutMs, maxRedirects: 10, failOnStatusCode: false });
  if (isSignedOutUrl(res.url()) || res.status() === 401) throw googleError("sesion", "Calendar");
  if (res.status() === 429 || res.status() >= 500) throw googleError("lenta", "Calendar", `HTTP ${res.status()}`);
  const body = await res.body();
  if (body.length > 3 && body[0] === 0x50 && body[1] === 0x4b) {
    return unzipEntries(body)
      .filter((e) => e.name.toLowerCase().endsWith(".ics"))
      .map((e) => ({ name: e.name.replace(/\.ics$/i, ""), ics: e.data.toString("utf8") }));
  }
  if (looksLikeSignInHtml(body.toString("utf8"))) throw googleError("sesion", "Calendar");
  throw googleError("cambio", "Calendar", `la exportación respondió HTTP ${res.status()} sin ZIP`);
}

async function requireSession(context: Ctx): Promise<void> {
  if (!(await hasGoogleSession(context))) {
    throw new GoogleReadError("sesion", "Calendar", "Calendar: no hay sesión de Google en el perfil de Linky. Ejecuta: npm run linky -- google login");
  }
}

/**
 * Exportación con reintentos. Si Google responde con inicio de sesión, `renew` abre Calendar en el navegador
 * (renueva la sesión del servicio o confirma que venció) y se pide de nuevo una sola vez.
 */
function exportWithRetries(context: Ctx, budgetMs: number, deps: BrowserDeps, renew: (timeoutMs: number) => Promise<unknown>): Promise<CalendarFile[]> {
  const t = CALENDAR_TIMEOUTS.exportAttemptMs;
  let renewed = false;
  const fetchOnce = async (timeoutMs: number) => {
    const deadline = Date.now() + timeoutMs;
    try {
      return await fetchCalendarExport(context, timeoutMs);
    } catch (e) {
      if (!(e instanceof GoogleReadError && e.kind === "sesion")) throw e;
      if (renewed) throw googleError("cambio", "Calendar", "la exportación pide iniciar sesión aunque Calendar abrió");
      await renew(Math.max(5_000, deadline - Date.now())); // lanza `sesion` si de verdad venció
      renewed = true;
      return fetchCalendarExport(context, Math.max(5_000, deadline - Date.now())).catch((again) => {
        if (again instanceof GoogleReadError && again.kind === "sesion") {
          throw googleError("cambio", "Calendar", "la exportación pide iniciar sesión aunque Calendar abrió");
        }
        throw again;
      });
    }
  };
  return retryGoogle(
    "Calendar",
    "exportación",
    {
      attempts: t.length,
      baseDelayMs: CALENDAR_TIMEOUTS.retryDelayMs,
      budgetMs,
      sleep: deps.sleep,
      now: deps.now,
      onRetry: ({ attempt, waitMs }) =>
        (deps.log ?? stderrLog)(`Calendar: la exportación no llegó (intento ${attempt}); reintento en ${Math.round(waitMs / 1000)} s.`),
    },
    (attempt, remaining) => fetchOnce(Math.min(t[attempt - 1], remaining)),
  );
}

/** Calendario principal = el que se llama como la cuenta (correo), no grupos/festivos/importados. `account`: la cuenta, si se sabe. */
export function primaryCalendar(files: CalendarFile[], account?: string): CalendarFile | undefined {
  const own = account && files.find((f) => f.name.toLowerCase() === account);
  if (own) return own;
  return files.find((f) => /^[^#\s]+@[^#\s]+\.[a-z]{2,}$/i.test(f.name) && !/calendar\.google\.com$/i.test(f.name));
}

export function isHolidayCalendar(name: string): boolean {
  return /#holiday@|holiday|festivo/i.test(name);
}

export type CalendarDay = {
  dateYmd: string;
  timeZone: string;
  account?: string;
  /** reunion: true = confirmada, false = ignorada, null = sin confirmar (preguntar a la persona). */
  events: Array<DayEvent & { calendar: string; reunion: boolean | null; /** Con cuentas adicionales: de cuáles viene (la misma reunión en dos sale una vez). */ cuentas?: string[] }>;
  holidays: string[];
  calendars: string[];
  /** De dónde salió: exportación completa, dirección iCal o vista del día (sin adjuntos, Meet ni enlaces). */
  fuente?: "google" | "puente" | "exportacion" | "ical" | "vista del día";
  /** Qué faltó y por qué, cuando no se usó la exportación. */
  aviso?: string;
  /** Los demás días pedidos (`otherDays`): salen de la misma lectura; la vista del día no los trae. */
  otros?: CalendarDay[];
  /** Solo con cuentas adicionales: cada cuenta y si se pudo leer. Con `ok: false`, sus reuniones faltan; con `motivo` y `ok: true`, solo las de algunos días. */
  cuentas?: Array<{ cuenta: string; principal?: true; ok: boolean; motivo?: string }>;
};

export function calendarDay(
  files: CalendarFile[],
  dateYmd: string,
  opts?: { timeZone?: string; allCalendars?: boolean; rules?: MeetingRules; account?: string },
): CalendarDay {
  const tz = opts?.timeZone ?? workTimeZone();
  const primary = primaryCalendar(files, opts?.account);
  const account = primary?.name;
  const holidays: string[] = [];
  const events: CalendarDay["events"] = [];
  for (const f of files) {
    const day = eventsOnDate(parseIcs(f.ics, tz), dateYmd, tz, account);
    if (isHolidayCalendar(f.name)) {
      holidays.push(...day.map((e) => e.title));
      continue;
    }
    if (!opts?.allCalendars && f !== primary) continue;
    events.push(...day.map((e) => ({ ...e, calendar: f.name, reunion: opts?.rules ? classifyEvent(e.title, opts.rules) : null })));
  }
  return { dateYmd, timeZone: tz, account, events, holidays, calendars: files.map((f) => f.name), fuente: "exportacion" };
}

/** El día desde la dirección iCal: su calendario y los festivos de Colombia. */
export function calendarDayFromIcal(
  ics: string,
  address: IcalAddress,
  dateYmd: string,
  opts?: { timeZone?: string; rules?: MeetingRules },
): CalendarDay {
  const day = calendarDay([{ name: address.calendarId, ics }], dateYmd, { ...opts, allCalendars: true });
  const holiday = holidayName(dateYmd);
  return { ...day, holidays: holiday ? [holiday] : [], fuente: "ical" };
}

const withOthers = (day: CalendarDay, input: ReadInput, read: (d: string) => CalendarDay): CalendarDay => (input.otherDays?.length ? { ...day, otros: input.otherDays.map(read) } : day);

export type CalendarDeps = BrowserDeps & {
  /** Dirección iCal guardada (por defecto, la del almacén de secretos de la persona). */
  icalAddress?: () => Promise<IcalAddress | null>;
  fetch?: typeof fetch;
  /** Cuenta conectada por OAuth (por defecto, la de la persona; con otras dependencias simuladas, ninguna). */
  google?: () => Promise<GoogleLink | null>;
  /** Almacén con la clave del día guardado unos minutos (sin dependencias simuladas, el de la persona). */
  dayCache?: SecretStore;
  /** Cuentas adicionales (por defecto, las registradas; con otras dependencias simuladas, ninguna). */
  extras?: () => Promise<GoogleExtra[]>;
};

type ReadInput = {
  dateYmd: string;
  dataDir?: string;
  rules?: MeetingRules;
  allCalendars?: boolean;
  timeZone?: string;
  mode?: "auto" | "vista";
  /** Más días de la misma lectura (para clasificar reuniones de varias semanas). */
  otherDays?: string[];
  /** Sin las cuentas adicionales (lo que solo se hace con la principal, como bajar adjuntos de Drive). */
  soloPrincipal?: boolean;
  deps?: CalendarDeps;
};

const extrasOf = async (input: ReadInput): Promise<GoogleExtra[]> =>
  input.soloPrincipal ? [] : input.deps ? ((await input.deps.extras?.()) ?? []) : loadGoogleExtras(input.dataDir);

/**
 * El día de Calendar con las reuniones de la cuenta principal y las de las adicionales. Si falla la principal, falla igual que con una
 * sola cuenta (`GoogleReadError`); si falla una adicional, el día lo dice en `cuentas` y `aviso`, y sigue con las demás.
 */
export const readCalendarDay = (input: ReadInput): Promise<CalendarDay> => withExtras(input, readMainDay(input)) as Promise<CalendarDay>;

/** Lee las adicionales a la vez que la principal (cada una con su perfil) y las une. Sin ninguna, el día sale como siempre. */
async function withExtras(input: ReadInput, reading: Promise<CalendarDay | null>, reads: (x: GoogleExtra) => boolean = () => true): Promise<CalendarDay | null> {
  const failed: ExtraFailure[] = [];
  const extras = extrasOf(input).then((all) =>
    Promise.all(all.filter(reads).map((x): Promise<ExtraDay | null> => readExtraDay(input, x).then((day) => ({ cuenta: x.email, day }), (e: unknown) => (failed.push(extraFailure(x, e)), null)))),
  );
  const [main, others] = await Promise.allSettled([reading, extras]);
  if (main.status === "rejected") throw main.reason;
  if (others.status === "rejected") throw others.reason;
  if (!main.value) return null;
  if (!others.value.length) return publicDay(main.value);
  const known = main.value.account ?? (await lastGoogleSession(input.dataDir))?.cuenta;
  return publicDay(mergeCalendarDays(main.value, others.value.filter((x) => x !== null), failed, known));
}

/** Una cuenta adicional, por la forma en que se conectó. Nunca usa la sesión, el permiso ni la dirección de la principal. */
async function readExtraDay(input: ReadInput, x: GoogleExtra): Promise<CalendarDay> {
  let day: CalendarDay;
  if (x.via === "google") day = await daysByLink(await extraLink(x.email, "Calendar"), input);
  else if (x.via === "ical") {
    const address = await loadIcalAddress(await openSecretStore(), x.email);
    if (!address) throw googleError("sesion", "Calendar");
    day = icalDays(await fetchIcal(address.url, { fetch: input.deps?.fetch }), address, input);
  } else day = await readWithCache(input, x.email);
  // Su perfil quedó con otra cuenta: esas reuniones no son de quien dicen ser.
  if (day.account && day.account.toLowerCase() !== x.email) throw new Error(`su sesión es ahora de ${day.account}: conéctala de nuevo`);
  return day;
}

/**
 * La cuenta principal con la mejor fuente disponible: exportación (con reintentos) y, si no llega, la vista del día.
 * `mode: "vista"` salta la exportación. Sin navegador o sin sesión de Google, la dirección iCal si está conectada.
 * Lanza `GoogleReadError` con un aviso corto si ninguna fuente sirve.
 */
async function readMainDay(input: ReadInput): Promise<CalendarDay> {
  const api = await readByApi(input).catch((e) => readIcalInstead(e, input));
  if (api) return api;
  return readWithCache(input).catch((e) => {
    if (e instanceof CannotOpen || (e instanceof GoogleReadError && e.kind === "sesion")) return readIcalInstead(e instanceof CannotOpen ? e.cause : e, input);
    throw e;
  });
}

/** El navegador no abrió (distinto de una lectura que falló): la principal pasa a la dirección iCal. */
class CannotOpen extends Error {}

/** Con el navegador, en el perfil principal o en el de esa cuenta adicional. */
async function readWithCache(input: ReadInput, account?: string): Promise<CalendarDay> {
  const deps = input.deps ?? {};
  // Lo leído con el navegador hace unos minutos sirve igual (dayCache.ts); con dependencias simuladas, solo si traen su almacén.
  const cache = input.deps ? (deps.dayCache ?? null) : await openSecretStore().catch(() => null);
  const key = calendarCacheKey({ ...input, account });
  const now = deps.now ?? Date.now;
  const saved = cache ? await cachedCalendarDay(cache, input.dataDir, key, input.rules, now()) : null;
  if (saved) return saved;
  let context: Ctx;
  try {
    context = await (deps.openBrowser ?? openSharedBrowser)({ headless: true, dataDir: input.dataDir, ...(account ? { account } : {}) });
  } catch (e) {
    throw account ? e : new CannotOpen("", { cause: e });
  }
  const day = await readWithBrowser(context, input, account);
  if (cache) await rememberCalendarDay(cache, input.dataDir, key, day, now());
  return day;
}

function icalDays(ics: string, address: IcalAddress, input: ReadInput): CalendarDay {
  const read = (d: string) => calendarDayFromIcal(ics, address, d, { timeZone: input.timeZone, rules: input.rules });
  return withOthers(read(input.dateYmd), input, read);
}

function apiDay(input: ReadInput, d: string, account: string, events: DayEvent[], fuente: "google" | "puente"): CalendarDay {
  const holiday = holidayName(d);
  return { dateYmd: d, timeZone: input.timeZone ?? workTimeZone(), account, events: events.map((e) => ({ ...e, calendar: account, reunion: input.rules ? classifyEvent(e.title, input.rules) : null })), holidays: holiday ? [holiday] : [], calendars: [account], fuente };
}

async function daysByLink(link: GoogleLink, input: ReadInput): Promise<CalendarDay> {
  const days = await googleCalendarDays(link, [input.dateYmd, ...(input.otherDays ?? [])], input.timeZone ?? workTimeZone());
  const read = (d: string) => apiDay(input, d, link.account.email, days.get(d) ?? [], "google");
  return withOthers(read(input.dateYmd), input, read);
}

/** El día con la API de Google o con lo que trajo el puente; null si la persona no conectó su cuenta así. */
async function readByApi(input: ReadInput): Promise<CalendarDay | null> {
  const link = await (input.deps ? (input.deps.google?.() ?? null) : googleLink());
  if (link) return daysByLink(link, input);
  const bridge = input.deps ? null : await loadBridge();
  if (!bridge) return null;
  const read = (d: string) => apiDay(input, d, bridge.cuenta, bridgeCalendarDay(bridge, d, input.timeZone ?? workTimeZone()), "puente");
  const aviso = bridgeNotice(bridge);
  return { ...read(input.dateYmd), ...(aviso ? { aviso } : {}), ...(input.otherDays?.length ? { otros: input.otherDays.filter((d) => bridge.calendario[d]).map(read) } : {}) };
}

/** El día sin abrir el navegador (API de Google o dirección iCal), con las adicionales que tampoco lo necesitan; null si la persona no conectó ninguna. */
export const readCalendarDayNoBrowser = (input: ReadInput): Promise<CalendarDay | null> => withExtras(input, readMainDayNoBrowser(input), (x) => x.via !== "navegador");

async function readMainDayNoBrowser(input: ReadInput): Promise<CalendarDay | null> {
  const api = await readByApi(input).catch((e) => readIcalInstead(e, input));
  if (api) return api;
  const load = input.deps?.icalAddress ?? (async () => loadIcalAddress(await openSecretStore()));
  const address = await load().catch(() => null);
  if (!address) return null;
  const ics = await fetchIcal(address.url, { fetch: input.deps?.fetch });
  return icalDays(ics, address, input);
}

async function readIcalInstead(browserError: unknown, input: ReadInput): Promise<CalendarDay> {
  const load = input.deps?.icalAddress ?? (async () => loadIcalAddress(await openSecretStore()));
  const address = await load().catch(() => null);
  if (!address) throw browserError;
  const ics = await fetchIcal(address.url, { fetch: input.deps?.fetch });
  return icalDays(ics, address, input);
}

async function readWithBrowser(context: Ctx, input: ReadInput, account?: string): Promise<CalendarDay> {
  const deps = input.deps ?? {};
  const now = deps.now ?? Date.now;
  const start = now();
  const remaining = () => CALENDAR_TIMEOUTS.totalMs - (now() - start);
  // Vista del día: se abre a lo sumo una vez y sirve para renovar la sesión de Calendar y como alternativa.
  let view: Page | undefined;
  const ensureView = async (timeoutMs: number) => (view ??= await openDayView(context, input.dateYmd, timeoutMs));
  try {
    await requireSession(context);
    let exportError: GoogleReadError | undefined;
    if (input.mode !== "vista") {
      try {
        const files = await exportWithRetries(context, remaining() - CALENDAR_TIMEOUTS.dayViewMs, deps, ensureView);
        const opts = { timeZone: input.timeZone, allCalendars: input.allCalendars, rules: input.rules, account };
        return withOthers(calendarDay(files, input.dateYmd, opts), input, (d) => calendarDay(files, d, opts));
      } catch (e) {
        exportError = asGoogleError(e, "Calendar", "exportación");
        if (exportError.kind === "sesion") throw exportError;
        (deps.log ?? stderrLog)(`Calendar: la exportación no llegó (${exportError.kind === "lenta" ? "tiempo agotado" : "respuesta no reconocida"}); leyendo la vista del día.`);
      }
    }
    let events: DayEvent[];
    try {
      const page = await ensureView(Math.max(5_000, remaining()));
      events = await readDayViewEvents(page, Math.max(2_000, remaining()));
    } catch (e) {
      const viewError = asGoogleError(e, "Calendar", "vista del día");
      if (!exportError || viewError.kind === "sesion") throw viewError;
      const kind = exportError.kind === "lenta" && viewError.kind === "lenta" ? "lenta" : "cambio";
      throw googleError(kind, "Calendar", "exportación y vista del día");
    }
    const holiday = holidayName(input.dateYmd);
    return {
      dateYmd: input.dateYmd,
      timeZone: input.timeZone ?? workTimeZone(),
      events: events.map((e) => ({ ...e, calendar: "vista del día", reunion: input.rules ? classifyEvent(e.title, input.rules) : null })),
      holidays: holiday ? [holiday] : [],
      calendars: [],
      fuente: "vista del día",
      aviso:
        `${exportError ? "La exportación de Calendar no llegó; " : ""}reuniones leídas de la vista del día, ` +
        "sin adjuntos, Meet ni enlaces. Festivos según el calendario de Colombia.",
    };
  } finally {
    await view?.close().catch(() => undefined);
    await context.close().catch(() => undefined);
  }
}
