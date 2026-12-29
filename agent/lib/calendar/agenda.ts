/**
 * Alternativa a la exportación: lee la vista del día de Google Calendar (la agenda que ve la persona).
 * Trae hora, título y respuesta de cada evento del calendario visible; no trae adjuntos, Meet ni enlaces.
 */
import { googleError, isSignedOutUrl, waitReadyOrSignedOut } from "../browser/googleRead.js";
import type { DayEvent } from "./ics.js";
import { chipUid } from "./uid.js";

type Ctx = import("playwright-core").BrowserContext;
type Page = import("playwright-core").Page;

/** Texto de un evento en la vista del día: descripción accesible (una línea) y texto visible (líneas). */
export type EventChip = { id?: string; desc: string; lines: string[] };

const ALL_DAY = /^(todo el d[ií]a|all day|d[ií]a completo)\b/i;
const MERIDIEM = "(a\\.?\\s?m\\.?|p\\.?\\s?m\\.?)";
const TOKEN = `(\\d{1,2})(?::(\\d{2}))?\\s?${MERIDIEM}?`;
const RANGE = new RegExp(`${TOKEN}\\s*(?:a|to|hasta|–|—|-)\\s*${TOKEN}`, "i");

function clean(s: string): string {
  return s.replace(/[   ]/g, " ").replace(/\s+/g, " ").trim();
}

function to24(h: number, mer: string | undefined): number {
  if (!mer) return h;
  const pm = /^p/i.test(mer);
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "10:00 a. m. a 11:30 a. m." / "10am to 11:30am" / "10:00 – 11:30" → { start, end } en HH:MM. */
export function parseTimeRange(text: string): { start: string; end: string } | undefined {
  const m = RANGE.exec(clean(text));
  if (!m) return undefined;
  const [, h1, m1, mer1, h2, m2, mer2] = m;
  if (!m1 && !m2 && !mer1 && !mer2) return undefined; // "23 - 24" no es una hora
  let sh = Number(h1);
  let eh = Number(h2);
  // "10 a 11:30 a. m.": el primer extremo sin a. m./p. m. toma el del segundo si tiene sentido.
  const firstMer = mer1 ?? (mer2 && to24(sh, mer2) <= to24(eh, mer2) ? mer2 : undefined);
  sh = to24(sh, firstMer);
  eh = to24(eh, mer2 ?? mer1);
  if (sh > 23 || eh > 24) return undefined;
  return { start: `${pad(sh)}:${m1 ?? "00"}`, end: `${pad(eh)}:${m2 ?? "00"}` };
}

function responseOf(part: string): string | undefined {
  const p = part.toLowerCase();
  if (/^(rechazad[oa]|declined|no asistir[aá])$/.test(p)) return "DECLINED";
  if (/^(aceptad[oa]|accepted|asistir[aá]|going)$/.test(p)) return "ACCEPTED";
  if (/^(quiz[aá]s|tal vez|tentativ[oa]|maybe|tentative)$/.test(p)) return "TENTATIVE";
  if (/requiere confirmaci[oó]n|necesita respuesta|sin responder|needs rsvp|pendiente de respuesta/.test(p)) return "NEEDS-ACTION";
  return undefined;
}

/** Convierte un evento de la vista del día en DayEvent (sin adjuntos). `undefined` si no es un evento legible. */
export function parseEventChip(chip: EventChip): DayEvent | undefined {
  const desc = clean(chip.desc || chip.lines.join(", "));
  if (!desc) return undefined;
  const parts = desc.split(/,\s+/).map((p) => p.trim()).filter(Boolean);
  const idx = parts.findIndex((p) => ALL_DAY.test(p) || parseTimeRange(p));
  if (idx < 0 || idx + 1 >= parts.length) return undefined;
  const allDay = ALL_DAY.test(parts[idx]);
  const range = allDay ? undefined : parseTimeRange(parts[idx]);
  // Título: la línea visible (admite comas) si coincide con la descripción; si no, la parte que sigue a la hora.
  let title = parts[idx + 1];
  for (const raw of chip.lines) {
    const line = clean(raw.replace(RANGE, "")).replace(/^[,\s]+|[,\s]+$/g, "");
    if (line && !ALL_DAY.test(line) && desc.includes(line) && line.length > title.length) {
      title = line;
      break;
    }
  }
  const rest = desc.slice(desc.indexOf(title) + title.length).split(/,\s+/).map((p) => p.trim());
  const myResponse = rest.map(responseOf).find(Boolean);
  if (myResponse === "DECLINED") return undefined; // igual que la exportación: lo rechazado no aparece
  const minutes = range ? (() => {
    const [sh, sm] = range.start.split(":").map(Number);
    const [eh, em] = range.end.split(":").map(Number);
    const diff = eh * 60 + em - (sh * 60 + sm);
    return diff >= 0 ? diff : diff + 24 * 60;
  })() : 0;
  return {
    title,
    start: allDay ? "todo el día" : range!.start,
    end: allDay ? "" : range!.end,
    allDay,
    minutes,
    recurring: false,
    attachments: [],
    links: [],
    attendees: 0,
    myResponse,
  };
}

/** El evento tiene hora o "todo el día" reconocibles (aunque luego se descarte por rechazado). */
export function chipHasTime(chip: EventChip): boolean {
  const parts = clean(chip.desc || chip.lines.join(", ")).split(/,\s+/);
  return parts.some((p) => ALL_DAY.test(p) || Boolean(parseTimeRange(p)));
}

/** Eventos legibles, sin duplicados, ordenados (todo el día primero). */
export function eventsFromChips(chips: EventChip[]): DayEvent[] {
  const seen = new Set<string>();
  const out: DayEvent[] = [];
  for (const c of chips) {
    const e = parseEventChip(c);
    if (!e) continue;
    const key = c.id ?? `${e.start}|${e.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const uid = c.id && chipUid(c.id);
    out.push(uid ? { ...e, ref: { uid } } : e);
  }
  return out.sort((a, b) => (a.allDay === b.allDay ? a.start.localeCompare(b.start) : a.allDay ? -1 : 1));
}

export function dayViewUrl(dateYmd: string): string {
  const [y, m, d] = dateYmd.split("-").map(Number);
  return `https://calendar.google.com/calendar/u/0/r/day/${y}/${m}/${d}`;
}

/**
 * Abre la vista del día en una pestaña nueva y espera la cuadrícula. Abrirla también renueva la sesión de
 * Calendar cuando Google la pide (salto breve por accounts.google.com). Quien llama cierra la pestaña.
 * Falla con `sesion` si Google se queda pidiendo iniciar sesión, `cambio` si cargó sin la cuadrícula y `lenta`
 * si no terminó de cargar en `timeoutMs`.
 */
export async function openDayView(context: Ctx, dateYmd: string, timeoutMs: number): Promise<Page> {
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1_000, deadline - Date.now());
  const page = await context.newPage();
  try {
    await page.goto(dayViewUrl(dateYmd), { waitUntil: "domcontentloaded", timeout: left() }).catch((e) => {
      if (!isSignedOutUrl(page.url())) throw e;
    });
    const state = await waitReadyOrSignedOut(page, page.locator('[role="main"]').first(), left());
    if (state === "sesion") throw googleError("sesion", "Calendar");
    if (state === "nada") {
      if (isSignedOutUrl(page.url())) throw googleError("sesion", "Calendar");
      const ready = await page.evaluate(() => document.readyState).catch(() => "loading");
      throw googleError(ready === "loading" ? "lenta" : "cambio", "Calendar", "vista del día sin cuadrícula");
    }
    return page;
  } catch (e) {
    await page.close().catch(() => undefined);
    throw e;
  }
}

/** Lee los eventos de una vista del día ya abierta: espera dos lecturas iguales seguidas (máx. `timeoutMs`). */
export async function readDayViewEvents(page: Page, timeoutMs: number): Promise<DayEvent[]> {
  const read = () =>
    page.locator("[data-eventid]").evaluateAll((els) =>
      els.map((el) => {
        const e = el as HTMLElement;
        const sr = e.querySelector(".XuJrye")?.textContent ?? e.getAttribute("aria-label") ?? "";
        return { id: e.getAttribute("data-eventid") ?? undefined, desc: sr, lines: (e.innerText ?? "").split("\n") };
      }),
    );
  let last: string | undefined;
  let chips: EventChip[] = [];
  const startedAt = Date.now();
  const until = startedAt + Math.max(2_000, Math.min(timeoutMs, 12_000));
  while (Date.now() < until) {
    await page.waitForTimeout(700);
    chips = await read();
    const sig = chips.map((c) => `${c.id}|${c.desc}`).join("\n");
    // Un día vacío se acepta solo después de unos segundos (los eventos llegan tras la cuadrícula).
    if (sig === last && (chips.length || Date.now() - startedAt > 3_000)) break;
    last = sig;
  }
  // Hay eventos pero ninguno con hora legible: Google cambió el formato (no se devuelve un día vacío falso).
  if (chips.length && !chips.some(chipHasTime)) throw googleError("cambio", "Calendar", "eventos sin hora reconocible en la vista del día");
  return eventsFromChips(chips);
}

/** Vista del día completa (abrir, leer y cerrar). */
export async function readDayView(context: Ctx, dateYmd: string, timeoutMs: number): Promise<DayEvent[]> {
  const deadline = Date.now() + timeoutMs;
  const page = await openDayView(context, dateYmd, timeoutMs);
  try {
    return await readDayViewEvents(page, deadline - Date.now());
  } finally {
    await page.close().catch(() => undefined);
  }
}

