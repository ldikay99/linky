/**
 * Calendar y Gmail por la API de Google, con la cuenta que la persona conectó (oauth.ts). Solo lectura. Da lo mismo que
 * las lecturas con el navegador, así que quien las usa no distingue de dónde salieron.
 */
import { GoogleReadError, type GoogleSource } from "../browser/googleRead.js";
import { eventsOnDate, zonedToUtc, type DayEvent, type IcsEvent, type IcsTime } from "../calendar/ics.js";
import { mapLimited } from "../azure/http.js";
import { htmlToText } from "../azure/html.js";
import type { MailItem } from "../mail/gmail.js";
import { openSecretStore } from "../security/secretStore.js";
import { googleAccessToken, googleClient, GoogleAuthError, loadGoogleAccount, type GoogleAccount, type GoogleClient } from "./oauth.js";

export type GoogleLink = { account: GoogleAccount; client: GoogleClient; fetchImpl?: typeof fetch };

/** La cuenta conectada por OAuth (o esa adicional), o null: entonces se lee como siempre (navegador o dirección iCal). */
export async function googleLink(extra?: string): Promise<GoogleLink | null> {
  const client = googleClient();
  if (!client) return null;
  const account = await loadGoogleAccount(await openSecretStore(), extra).catch(() => null);
  return account ? { account, client } : null;
}

async function get<T>(link: GoogleLink, source: GoogleSource, url: string): Promise<T> {
  const doFetch = link.fetchImpl ?? fetch;
  let last = "";
  for (let i = 0; i < 3; i++) {
    let res: Response;
    try {
      const token = await googleAccessToken(link.account, link.client, doFetch);
      res = await doFetch(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (e instanceof GoogleAuthError && e.kind === "vencida") throw new GoogleReadError("sesion", source, `${source}: ${e.message}`);
      last = "sin conexión";
      await new Promise((r) => setTimeout(r, 400 * 2 ** i));
      continue;
    }
    if (res.ok) return (await res.json()) as T;
    if (res.status === 401) throw new GoogleReadError("sesion", source, `${source}: tu permiso de Google ya no sirve; vuelve a conectar tu cuenta.`);
    const reason = ((await res.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? "";
    // 403 también es "demasiadas consultas": eso sí se reintenta.
    if (res.status === 403 && !/rate|quota/i.test(reason)) throw new GoogleReadError("sesion", source, `${source}: Google no dio permiso para leerlo. Vuelve a conectar tu cuenta y deja marcadas todas las casillas.`);
    if (res.status < 500 && res.status !== 429 && res.status !== 403) throw new GoogleReadError("cambio", source, `${source}: Google respondió HTTP ${res.status}.`);
    last = `HTTP ${res.status}`;
    await new Promise((r) => setTimeout(r, 400 * 2 ** i));
  }
  throw new GoogleReadError("lenta", source, `${source}: Google no respondió (${last}). Reintenta en unos minutos.`);
}

// ------------------------------------------------------------------------------------------------------- Calendar

type ApiTime = { date?: string; dateTime?: string; timeZone?: string };
type ApiEvent = {
  id: string;
  iCalUID?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: ApiTime;
  end?: ApiTime;
  recurringEventId?: string;
  organizer?: { email?: string };
  attendees?: Array<{ email?: string; self?: boolean; responseStatus?: string }>;
  hangoutLink?: string;
  attachments?: Array<{ fileUrl: string; title?: string; mimeType?: string }>;
};
const PARTSTAT: Record<string, string> = { accepted: "ACCEPTED", declined: "DECLINED", tentative: "TENTATIVE", needsAction: "NEEDS-ACTION" };

function timeOf(t: ApiTime | undefined): IcsTime | undefined {
  if (t?.date) {
    const [y, m, d] = t.date.split("-").map(Number);
    return { utcMs: Date.UTC(y, m - 1, d), allDay: true, wall: [y, m, d, 0, 0, 0] };
  }
  const utcMs = Date.parse(t?.dateTime ?? "");
  return Number.isNaN(utcMs) ? undefined : { utcMs, allDay: false, wall: [0, 0, 0, 0, 0, 0] };
}

/** El permiso de una cuenta adicional; si ya no está, es una sesión por volver a conectar (nunca un día vacío). */
export async function extraLink(email: string, source: GoogleSource): Promise<GoogleLink> {
  const link = await googleLink(email);
  if (!link) throw new GoogleReadError("sesion", source, `${source}: no hay permiso guardado de ${email}.`);
  return link;
}

/** Los días pedidos del calendario principal, con una sola consulta (las recurrencias ya vienen desplegadas). */
export async function googleCalendarDays(link: GoogleLink, days: string[], timeZone: string): Promise<Map<string, DayEvent[]>> {
  const sorted = [...days].sort();
  const at = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return zonedToUtc(y, m, d, 0, 0, 0, timeZone);
  };
  const base = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", maxResults: "2500", timeMin: new Date(at(sorted[0])).toISOString(), timeMax: new Date(at(sorted[sorted.length - 1]) + 86_400_000).toISOString() });
  const events: IcsEvent[] = [];
  for (let page: string | undefined = ""; page !== undefined; ) {
    const r: { items?: ApiEvent[]; nextPageToken?: string } = await get(link, "Calendar", `https://www.googleapis.com/calendar/v3/calendars/primary/events?${base}${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
    for (const e of r.items ?? []) {
      const start = timeOf(e.start);
      if (!start) continue;
      events.push({
        uid: e.iCalUID ?? e.id,
        summary: e.summary ?? "(sin título)",
        description: e.description ? htmlToText(e.description) : undefined,
        location: e.location,
        status: e.status?.toUpperCase(),
        start,
        end: timeOf(e.end),
        exdates: [],
        ...(e.recurringEventId ? { recurrenceId: start.utcMs } : {}),
        attendees: (e.attendees ?? []).map((a) => ({ email: (a.self ? link.account.email : (a.email ?? "")).toLowerCase(), partstat: PARTSTAT[a.responseStatus ?? ""] })),
        organizer: e.organizer?.email,
        meetUrl: e.hangoutLink,
        attachments: (e.attachments ?? []).map((a) => ({ url: a.fileUrl, title: a.title, mime: a.mimeType })),
      });
    }
    page = r.nextPageToken;
  }
  return new Map(days.map((d) => [d, eventsOnDate(events, d, timeZone, link.account.email)]));
}

// ---------------------------------------------------------------------------------------------------------- Gmail

type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
type ApiMessage = { id: string; threadId: string; internalDate?: string; snippet?: string; payload?: Part & { headers?: Array<{ name: string; value: string }> } };
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const header = (m: ApiMessage, name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
/** Con la misma forma que muestra Gmail ("mié, 2 sept 2026, 18:02"), que es la que entienden los demás lectores. */
const when = (m: ApiMessage, timeZone: string) =>
  m.internalDate ? new Intl.DateTimeFormat("es-CO", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Number(m.internalDate)) : undefined;

async function search(link: GoogleLink, query: string, max: number, format: "metadata" | "full"): Promise<ApiMessage[]> {
  const list = await get<{ messages?: Array<{ id: string }> }>(link, "Gmail", `${GMAIL}?${new URLSearchParams({ q: query, maxResults: String(max) })}`);
  const headers = format === "metadata" ? "&metadataHeaders=Subject&metadataHeaders=To&metadataHeaders=From&metadataHeaders=Cc" : "";
  return mapLimited(list.messages ?? [], (m) => get<ApiMessage>(link, "Gmail", `${GMAIL}/${encodeURIComponent(m.id)}?format=${format}${headers}`));
}

/** Correos de una búsqueda, uno por conversación (el más reciente), como los muestra la bandeja. */
export async function googleMailDay(link: GoogleLink, query: string, sent: boolean, timeZone: string): Promise<MailItem[]> {
  const seen = new Set<string>();
  return (await search(link, query, 100, "metadata"))
    .filter((m) => !seen.has(m.threadId) && seen.add(m.threadId))
    .map((m) => ({
      subject: header(m, "subject"),
      people: (sent ? [header(m, "to"), header(m, "cc")] : [header(m, "from")]).flatMap((v) => v.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)).map((p) => p.trim()).filter(Boolean),
      time: when(m, timeZone),
      snippet: htmlToText(m.snippet ?? "").slice(0, 160) || undefined,
      url: `https://mail.google.com/mail/u/0/#all/${m.threadId}`,
    }));
}

function textOf(p: Part | undefined): string {
  const all = (q: Part): Part[] => [q, ...(q.parts ?? []).flatMap(all)];
  const parts = p ? all(p).filter((x) => x.body?.data) : [];
  const pick = parts.find((x) => x.mimeType === "text/plain") ?? parts.find((x) => x.mimeType === "text/html");
  const raw = pick ? Buffer.from(pick.body!.data!, "base64url").toString("utf8") : "";
  return (pick?.mimeType === "text/html" ? htmlToText(raw) : raw).replace(/\r/g, "");
}

export async function googleMailSearch(link: GoogleLink, query: string, max: number, timeZone: string): Promise<Array<{ subject: string; received?: string; body: string }>> {
  return (await search(link, query, max, "full")).map((m) => ({ subject: header(m, "subject"), received: when(m, timeZone), body: textOf(m.payload) }));
}
