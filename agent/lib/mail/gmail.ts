/**
 * Correos del día como evidencia (enviados por la persona; opcional recibidos), por la API de Google o el Puente de Linky si
 * conectó su cuenta así y, si no, con la sesión de Google del perfil de Linky en headless. Solo lectura: asunto, personas, hora, fragmento y enlace al hilo.
 * Cada paso tiene su tiempo; las cargas lentas se reintentan con espera creciente y la sesión vencida o un cambio
 * de la página se informan sin reintentar. El navegador se cierra siempre.
 */
import { openSharedBrowser } from "../browser/shared.js";
import {
  asGoogleError,
  googleError,
  GoogleReadError,
  isSignedOutUrl,
  retryGoogle,
  stderrLog,
  waitReadyOrSignedOut,
  type BrowserDeps,
} from "../browser/googleRead.js";
import { hasGoogleSession } from "../chat/browser.js";
import { zonedToUtc } from "../calendar/ics.js";
import type { GoogleExtra } from "../google/accounts.js";
import { extraLink, googleLink, googleMailDay, googleMailSearch } from "../google/api.js";
import { bridgeMailDay, loadBridge } from "../google/bridge.js";
import { workTimeZone } from "../planning/schedule.js";

type Ctx = import("playwright-core").BrowserContext;
type Page = import("playwright-core").Page;

export type MailBox = "sent" | "received" | "all";

export type MailItem = { subject: string; people: string[]; time?: string; snippet?: string; url?: string };

/** Búsqueda de Gmail con límites exactos del día local (epoch en segundos). */
export function gmailDayQuery(dateYmd: string, box: MailBox, timeZone: string): string {
  const [y, m, d] = dateYmd.split("-").map(Number);
  const start = Math.floor(zonedToUtc(y, m, d, 0, 0, 0, timeZone) / 1000);
  const end = start + 86_400;
  // Solo operadores positivos: Gmail en headless no resuelve búsquedas con negativos (-in:…).
  const where = box === "sent" ? "in:sent " : box === "received" ? "in:inbox " : "";
  return `${where}after:${start} before:${end}`;
}

const MONTHS: Record<string, number> = {
  ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8,
  sep: 9, sept: 9, oct: 10, nov: 11, dic: 12, dec: 12,
};

/** "mié, 2 sept 2026, 18:02" / "Wed, Sep 2, 2026, 6:02 PM" → "2026-09-02" (fecha del título de la fila). */
export function gmailTitleYmd(title: string): string | undefined {
  // Sin el día de la semana del inicio ("mar," = martes, no marzo).
  const t = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/^\s*[a-z]{2,4}\.?,\s*/, "");
  const year = /\b(20\d{2})\b/.exec(t)?.[1];
  const month = /\b(ene|jan|feb|mar|abr|apr|may|jun|jul|ago|aug|sept|sep|oct|nov|dic|dec)[a-z]*\.?/.exec(t)?.[1];
  const rest = t.replace(/\b20\d{2}\b/, " ").replace(/\d{1,2}:\d{2}/g, " ");
  const day = /(?:^|[\s,])(\d{1,2})(?=[\s,]|$)/.exec(rest)?.[1];
  if (!year || !month || !day) return undefined;
  return `${year}-${String(MONTHS[month]).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** Tiempos por paso (ms). El total cabe en el tiempo máximo de `mail_day` y de `linky_day` con correos. */
export const GMAIL_TIMEOUTS = {
  /** Presupuesto total: carga + búsqueda + resultados, con reintentos. */
  totalMs: 100_000,
  /** Carga de Gmail hasta la caja de búsqueda, por intento. */
  loadAttemptMs: [35_000, 45_000],
  /** Espera antes del segundo intento (crece ×2 en los siguientes). */
  retryDelayMs: 2_000,
  /** Cada intento de aplicar la búsqueda (Gmail recién cargado a veces ignora el primer Enter). */
  searchTryMs: 6_000,
  searchTries: 4,
  /** Resultados estables (mismas filas en dos lecturas seguidas). */
  resultsMs: 20_000,
};

const INBOX_URL = "https://mail.google.com/mail/u/0/#inbox";

/** Qué pasó cuando la caja de búsqueda no apareció: sesión vencida, Gmail aún cargando o página distinta. */
async function diagnoseGmail(page: Page): Promise<GoogleReadError> {
  if (isSignedOutUrl(page.url())) return googleError("sesion", "Gmail");
  const state = await page
    .evaluate(() => {
      const loading = document.getElementById("loading");
      return {
        ready: document.readyState,
        loading: Boolean(loading && loading.offsetParent !== null),
      };
    })
    .catch(() => ({ ready: "loading", loading: true }));
  if (state.ready === "loading" || state.loading) return googleError("lenta", "Gmail", "la bandeja siguió cargando");
  return googleError("cambio", "Gmail", "sin caja de búsqueda");
}

/** Abre Gmail (carga en `loadMs` como máximo) y deja aplicada la búsqueda antes de `untilMs` (reloj absoluto). */
export async function openGmailSearch(page: Page, query: string, loadMs: number, untilMs = Infinity): Promise<void> {
  const deadline = Date.now() + loadMs;
  const left = () => Math.max(1_000, deadline - Date.now());
  await page.goto(INBOX_URL, { waitUntil: "domcontentloaded", timeout: left() }).catch((e) => {
    if (!isSignedOutUrl(page.url())) throw e;
  });
  const box = page.locator('input[name="q"]');
  const found = await waitReadyOrSignedOut(page, box, left());
  if (found === "sesion") throw googleError("sesion", "Gmail");
  if (found === "nada") throw await diagnoseGmail(page);
  // Abrir Gmail y buscar como una persona (la búsqueda directa por URL se queda cargando en headless).
  for (let i = 0; i < GMAIL_TIMEOUTS.searchTries && Date.now() < untilMs; i++) {
    await box.fill(query);
    await box.press("Enter");
    const searched = await page
      .waitForURL((u) => u.hash.startsWith("#search/"), { timeout: Math.max(1_000, Math.min(GMAIL_TIMEOUTS.searchTryMs, untilMs - Date.now())) })
      .then(() => true, () => false);
    if (searched) return;
    if (isSignedOutUrl(page.url())) throw googleError("sesion", "Gmail");
  }
  throw googleError("lenta", "Gmail", "la búsqueda no se aplicó");
}

/** Filas visibles del día pedido, cuando la vista se estabiliza (o "sin resultados"). */
async function readDayRows(page: Page, dateYmd: string, timeoutMs: number): Promise<MailItem[]> {
  const main = page.locator('[role="main"]');
  const read = () =>
    main.locator("tr.zA").evaluateAll((rows) =>
      // Gmail oculta (sin quitar) la vista anterior: solo filas visibles de la vista activa.
      rows.filter((r) => (r as HTMLElement).offsetParent !== null).map((r) => {
        const people = [...r.querySelectorAll("[email]")].map((e) => {
          const name = (e.getAttribute("name") ?? (e as HTMLElement).innerText ?? "").trim();
          const mail = e.getAttribute("email") ?? "";
          return name && name !== mail ? `${name} <${mail}>` : mail;
        });
        const legacy = r.querySelector("[data-legacy-thread-id]")?.getAttribute("data-legacy-thread-id");
        return {
          subject: ((r.querySelector(".bog") as HTMLElement | null)?.innerText ?? "").trim(),
          people: [...new Set(people)],
          time: r.querySelector(".xW span")?.getAttribute("title") ?? undefined,
          snippet: ((r.querySelector(".y2") as HTMLElement | null)?.innerText ?? "").replace(/^\s*[-–]\s*/, "").trim().slice(0, 160) || undefined,
          url: legacy ? `https://mail.google.com/mail/u/0/#all/${legacy}` : undefined,
        };
      }),
    );
  const start = Date.now();
  let last = "";
  if (timeoutMs < 3_000) throw googleError("lenta", "Gmail", "sin tiempo para leer los resultados");
  while (Date.now() - start < timeoutMs) {
    await page.waitForTimeout(800);
    const all = await read();
    // Solo filas cuya fecha es el día pedido: una vista vieja todavía en pantalla nunca contamina.
    const rows = all.filter((r) => r.time && gmailTitleYmd(r.time) === dateYmd);
    const none = await main.locator("td.TC:visible").count();
    const sig = `${all.length}|${rows.length}|${none}|${rows.map((r) => r.url).join(",")}`;
    if (sig === last && Date.now() - start > 2_000 && (all.length || none)) return rows;
    last = sig;
  }
  if (isSignedOutUrl(page.url())) throw googleError("sesion", "Gmail");
  throw googleError("lenta", "Gmail", "los resultados no terminaron de cargar");
}

async function requireSession(context: Ctx): Promise<void> {
  if (!(await hasGoogleSession(context))) {
    throw new GoogleReadError("sesion", "Gmail", "Gmail: no hay sesión de Google en el perfil de Linky. Ejecuta: npm run linky -- google login");
  }
}

/** Abre el navegador, ejecuta `work` con reintentos acotados y cierra siempre. */
async function withGmail<T>(dataDir: string | undefined, deps: BrowserDeps, work: (page: Page, attempt: number, remainingMs: number) => Promise<T>, account?: string): Promise<T> {
  const context = await (deps.openBrowser ?? openSharedBrowser)({ headless: true, dataDir, ...(account ? { account } : {}) });
  try {
    await requireSession(context);
    const page = context.pages()[0] ?? (await context.newPage());
    return await retryGoogle(
      "Gmail",
      "carga",
      {
        attempts: GMAIL_TIMEOUTS.loadAttemptMs.length,
        baseDelayMs: GMAIL_TIMEOUTS.retryDelayMs,
        budgetMs: GMAIL_TIMEOUTS.totalMs,
        sleep: deps.sleep,
        now: deps.now,
        onRetry: ({ attempt, waitMs, error }) =>
          (deps.log ?? stderrLog)(`${error.message.replace(/ Reintenta.*$/, "")} Intento ${attempt + 1} en ${Math.round(waitMs / 1000)} s.`),
      },
      (attempt, remaining) => work(page, attempt, remaining),
    );
  } catch (e) {
    throw asGoogleError(e, "Gmail", "lectura");
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** El permiso con que se lee: el de esa cuenta adicional o el de la principal; null: con el navegador. */
const linkFor = async (extra: GoogleExtra | undefined, deps: BrowserDeps | undefined) => (extra ? (extra.via === "google" ? extraLink(extra.email, "Gmail") : null) : deps ? null : googleLink());

/** Los correos del día de la cuenta principal o, con `extra`, solo los de esa cuenta adicional (todas juntas: mail/accounts.ts). */
export async function gmailDay(input: { dateYmd: string; box?: MailBox; timeZone?: string; dataDir?: string; deps?: BrowserDeps; extra?: GoogleExtra }): Promise<MailItem[]> {
  const tz = input.timeZone ?? workTimeZone();
  const query = gmailDayQuery(input.dateYmd, input.box ?? "sent", tz);
  const link = await linkFor(input.extra, input.deps);
  if (link) return googleMailDay(link, query, (input.box ?? "sent") === "sent", tz);
  const bridge = input.deps || input.extra ? null : await loadBridge();
  if (bridge) return bridgeMailDay(bridge, input.dateYmd, input.box ?? "sent", tz);
  return withGmail(input.dataDir, input.deps ?? {}, async (page, attempt, remaining) => {
    const until = Date.now() + remaining;
    await openGmailSearch(page, query, Math.min(GMAIL_TIMEOUTS.loadAttemptMs[attempt - 1], remaining), until);
    return readDayRows(page, input.dateYmd, Math.min(GMAIL_TIMEOUTS.resultsMs, until - Date.now()));
  }, input.extra?.email);
}

/**
 * Busca en Gmail y abre cada resultado para leer su cuerpo (solo lectura). Pensado para correos
 * de sistema (p. ej. avisos de Azure), con límite de mensajes.
 */
export async function gmailSearchMessages(input: {
  query: string;
  max?: number;
  dataDir?: string;
  deps?: BrowserDeps;
  extra?: GoogleExtra;
}): Promise<Array<{ subject: string; received?: string; body: string }>> {
  const link = await linkFor(input.extra, input.deps);
  if (link) return googleMailSearch(link, input.query, input.max ?? 10, workTimeZone());
  return withGmail(input.dataDir, input.deps ?? {}, async (page, attempt, remaining) => {
    await openGmailSearch(page, input.query, Math.min(GMAIL_TIMEOUTS.loadAttemptMs[attempt - 1], remaining), Date.now() + remaining);
    const rows = page.locator('[role="main"] tr.zA:visible');
    const found = await Promise.race([
      rows.first().waitFor({ timeout: 25_000 }).then(() => true),
      page.locator("td.TC:visible").first().waitFor({ timeout: 25_000 }).then(() => false),
    ]).catch(() => false);
    if (!found) return [];
    await page.waitForTimeout(1_000);
    const out: Array<{ subject: string; received?: string; body: string }> = [];
    const n = Math.min(await rows.count(), input.max ?? 10);
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      const subject = ((await row.locator(".bog").innerText().catch(() => "")) || "").trim();
      const received = (await row.locator(".xW span[title]").getAttribute("title").catch(() => null)) ?? undefined;
      await row.click();
      const bodyLoc = page.locator(".a3s:visible").last();
      await bodyLoc.waitFor({ timeout: 15_000 }).catch(() => undefined);
      out.push({ subject, received, body: (await bodyLoc.innerText().catch(() => "")).replace(/\r/g, "") });
      await page.goBack().catch(() => undefined);
      await rows.first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    }
    return out;
  }, input.extra?.email);
}
