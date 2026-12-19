/**
 * Calendar y correos que trajo el «Puente de Linky» (google/puente, Apps Script): la web los recibe y los deja al comando en
 * un archivo cifrado con una llave que solo vive durante esa llamada. Así los comandos de siempre los leen sin navegador.
 */
import { readFile } from "node:fs/promises";
import { GoogleReadError, type GoogleSource } from "../browser/googleRead.js";
import { eventsOnDate, hhmm, type DayEvent, type IcsEvent } from "../calendar/ics.js";
import type { MailBox, MailItem } from "../mail/gmail.js";
import { openSecret, sealSecret } from "../security/vaultStore.js";

export const BRIDGE_FILE_ENV = "LINKY_PUENTE_FILE";
export const BRIDGE_KEY_ENV = "LINKY_PUENTE_KEY";
const NAME = "puente-de-google";

export type BridgeEvent = {
  id: string;
  titulo: string;
  /** De todo el día: `inicio` y `fin` son fechas (AAAA-MM-DD); si no, epoch en ms. */
  todo: boolean;
  inicio: number | string;
  fin: number | string;
  repite: boolean;
  respuesta?: string;
  organizador?: string;
  asistentes: number;
  meet?: string;
  lugar?: string;
  adjuntos: Array<{ url: string; titulo?: string; tipo?: string }>;
  enlaces: string[];
};
export type BridgeMail = { id: string; hilo: string; caja: "enviado" | "recibido"; asunto: string; personas: string[]; hora: number; /** Etiquetas de Gmail (puente 5 en adelante). */ etiquetas?: string[] };
export type BridgeSnapshot = {
  cuenta: string;
  /** Última vez que el puente habló con Linky (epoch en ms). */
  visto: number;
  /** Dejó de reportar: lo guardado puede estar viejo. */
  atrasado: boolean;
  /** Se actualiza por el navegador, mientras la persona tiene Linky abierta: atrasado no es una falla. */
  navegador?: boolean;
  /** Servicios que Google no dejó leer. */
  problemas: string[];
  calendario: Record<string, BridgeEvent[]>;
  correo: Record<string, BridgeMail[]>;
};

export const sealBridge = (key: Buffer, s: BridgeSnapshot): string => sealSecret(key, NAME, JSON.stringify(s));

/** Lo que trajo el puente, o null si la persona no lo conectó. */
export async function loadBridge(env: NodeJS.ProcessEnv = process.env): Promise<BridgeSnapshot | null> {
  const file = env[BRIDGE_FILE_ENV], key = env[BRIDGE_KEY_ENV];
  if (!file || !key) return null;
  return JSON.parse(openSecret(Buffer.from(key, "base64"), NAME, await readFile(file, "utf8"))) as BridgeSnapshot;
}

const stopped = (s: BridgeSnapshot) =>
  s.navegador ? "Google se actualiza mientras Linky está abierta; pulsa «Actualizar Google» en Conectores › Google." : "tu Google dejó de enviarle datos a Linky; vuelve a conectarlo en Conectores › Google.";

/** El día pedido; si el puente no lo ha traído, se dice por qué (nunca pasa por un día vacío). */
function dayOf<T>(s: BridgeSnapshot, source: GoogleSource, days: Record<string, T[]>, ymd: string): T[] {
  const day = days[ymd];
  if (day) return day;
  if (s.problemas.includes(source)) throw new GoogleReadError("sesion", source, `${source}: Google no dio permiso para leerlo. Vuelve a conectarlo en Conectores › Google y deja marcadas todas las casillas.`);
  throw s.atrasado
    ? new GoogleReadError("sesion", source, `${source}: ${stopped(s)}`)
    : new GoogleReadError("lenta", source, `${source}: ese día aún no ha llegado de Google. Linky ya lo pidió: vuelve a intentarlo en un minuto.`);
}

export const bridgeNotice = (s: BridgeSnapshot): string | undefined => (s.atrasado ? `Los datos pueden estar atrasados: ${stopped(s)}` : undefined);

export function bridgeCalendarDay(s: BridgeSnapshot, ymd: string, timeZone: string): DayEvent[] {
  const at = (v: number | string) => (typeof v === "number" ? { utcMs: v, allDay: false } : { utcMs: Date.parse(`${v}T00:00:00Z`), allDay: true });
  const wall: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  return dayOf(s, "Calendar", s.calendario, ymd).flatMap((e) => {
    const start = { ...at(e.inicio), wall };
    const one: IcsEvent = { uid: e.id, summary: e.titulo, location: e.lugar, start, end: { ...at(e.fin), wall }, exdates: [], ...(e.repite ? { recurrenceId: start.utcMs } : {}), attendees: [], organizer: e.organizador, meetUrl: e.meet, attachments: e.adjuntos.map((a) => ({ url: a.url, title: a.titulo, mime: a.tipo })) };
    return eventsOnDate([one], ymd, timeZone).map((d) => ({ ...d, links: e.enlaces.filter((u) => u !== e.meet && !e.adjuntos.some((a) => a.url === u)), attendees: e.asistentes, ...(e.respuesta ? { myResponse: e.respuesta } : {}) }));
  });
}

/** Uno por conversación (el más reciente), como los muestra la bandeja. */
export function bridgeMailDay(s: BridgeSnapshot, ymd: string, box: MailBox, timeZone: string): MailItem[] {
  const seen = new Set<string>();
  const want = { sent: "enviado", received: "recibido", all: null }[box];
  return dayOf(s, "Gmail", s.correo, ymd)
    .filter((m) => !want || m.caja === want)
    .sort((a, b) => b.hora - a.hora)
    .filter((m) => !seen.has(m.hilo) && seen.add(m.hilo))
    .map((m) => ({ subject: m.asunto, people: m.personas, time: `${ymd} ${hhmm(m.hora, timeZone)}`, url: `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(m.hilo)}` }));
}
