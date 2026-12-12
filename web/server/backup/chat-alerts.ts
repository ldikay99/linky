/**
 * Aviso de las alertas de la plataforma a un espacio de Google Chat (webhook entrante, opcional).
 * Cada alerta nueva se avisa una vez; cuando se resuelve, un mensaje corto. El estado (ids y niveles, sin datos de
 * personas) se guarda en un archivo de la carpeta de datos, así que un reinicio no repite avisos.
 * La dirección del webhook es un secreto: no se registra, no se devuelve por la API y los errores no la incluyen.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PlatformAlert } from "../../shared/protocol.js";

export const CHAT_ALERT_ID = "alertas-chat";
/** Tiempo máximo de cada llamada al webhook. */
export const CHAT_TIMEOUT_MS = 10_000;
/** Tras un fallo no se vuelve a intentar antes de este tiempo. */
export const CHAT_RETRY_MS = 15 * 60_000;

const STATE_FILE = "alertas-chat.json";
const HOST = "chat.googleapis.com";
const PATH = /^\/v1\/spaces\/[A-Za-z0-9_-]+\/messages\/?$/;
const RANK = { info: 0, atencion: 1, critico: 2 } as const;
const LABEL = { critico: "CRÍTICO", atencion: "ATENCIÓN", info: "AVISO" } as const;

/** Devuelve la dirección normalizada o lanza un error sin el valor recibido. */
export function parseChatWebhook(raw: string): string {
  const bad = () => new Error("LINKY_WEB_ALERTAS_CHAT_WEBHOOK debe ser una dirección https de un webhook de Google Chat (chat.googleapis.com/v1/spaces/…/messages).");
  const value = raw.trim();
  if (!URL.canParse(value)) throw bad();
  const u = new URL(value);
  if (u.protocol !== "https:" || u.hostname !== HOST || u.port || u.username || u.password || u.hash || !PATH.test(u.pathname)) throw bad();
  return u.href;
}

type Sent = Record<string, { nivel: PlatformAlert["nivel"]; titulo: string }>;
type Log = { warn(o: unknown, m?: string): void };
type Fetch = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

export function createChatAlerts(opts: { webhook: string | null; dataDir: string; now: () => number; fetch?: Fetch; log?: () => Log | undefined }) {
  const file = path.join(opts.dataDir, STATE_FILE);
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  let sent: Sent | null = null;
  let failure: { motivo: string; at: number } | null = null;
  let busy = false;

  async function load(): Promise<Sent> {
    if (sent) return sent;
    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      sent = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Sent) : {};
    } catch {
      sent = {};
    }
    return sent;
  }

  async function save(next: Sent) {
    sent = next;
    await mkdir(opts.dataDir, { recursive: true, mode: 0o700 });
    const tmp = path.join(opts.dataDir, `.alertas-chat-${randomBytes(6).toString("hex")}`);
    await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
    await rename(tmp, file);
  }

  function fail(motivo: string) {
    failure = { motivo, at: opts.now() };
    opts.log?.()?.warn({ motivo }, "no se pudo avisar por Google Chat");
  }

  /** Un mensaje; devuelve null si llegó, o el motivo (nunca la dirección ni el cuerpo de la respuesta). */
  async function post(text: string): Promise<string | null> {
    try {
      const r = await doFetch(opts.webhook!, {
        method: "POST",
        headers: { "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ text }),
        redirect: "error",
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      return r.ok ? null : `Google Chat respondió ${r.status}`;
    } catch (e) {
      const name = (e as Error | undefined)?.name;
      return name === "TimeoutError" || name === "AbortError" ? "Google Chat no respondió a tiempo" : "No se pudo conectar con Google Chat";
    }
  }

  const persist = (next: Sent) => save(next).catch(() => undefined);

  return {
    get enabled() {
      return opts.webhook !== null;
    },
    /** Alerta de la plataforma por un aviso que no se pudo entregar (o null). */
    failureAlert(): PlatformAlert | null {
      if (!opts.webhook || !failure) return null;
      return {
        id: CHAT_ALERT_ID,
        nivel: "atencion",
        titulo: "No se pudo avisar por Google Chat",
        detalle: `${failure.motivo}. Revisa LINKY_WEB_ALERTAS_CHAT_WEBHOOK; se reintenta cada ${CHAT_RETRY_MS / 60_000} minutos.`,
      };
    },
    /** Compara las alertas de ahora con las ya avisadas y envía lo que falte. Nunca lanza. */
    async sync(current: PlatformAlert[]): Promise<void> {
      if (!opts.webhook || busy) return;
      busy = true;
      try {
        const prev = await load();
        const live = current.filter((a) => a.nivel !== "info" && a.id !== CHAT_ALERT_ID);
        const fresh = live.filter((a) => !prev[a.id] || RANK[a.nivel] > RANK[prev[a.id]!.nivel]);
        const cleared = Object.entries(prev).filter(([id]) => !live.some((a) => a.id === id));
        const next: Sent = { ...prev };
        // Una alerta que baja de nivel no se vuelve a avisar: solo se actualiza el registro.
        for (const a of live) if (prev[a.id] && !fresh.includes(a)) next[a.id] = { nivel: a.nivel, titulo: a.titulo };

        if (!fresh.length && !cleared.length) {
          failure = null;
          if (JSON.stringify(next) !== JSON.stringify(prev)) await persist(next);
          return;
        }
        if (failure && opts.now() - failure.at < CHAT_RETRY_MS) return;

        if (fresh.length) {
          const motivo = await post(`Linky, plataforma del servidor. ${fresh.length === 1 ? "Alerta nueva" : "Alertas nuevas"}:\n${fresh.map((a) => `• [${LABEL[a.nivel]}] ${a.titulo}`).join("\n")}\nDetalle en Personas → Plataforma.`);
          if (motivo) return fail(motivo);
          for (const a of fresh) next[a.id] = { nivel: a.nivel, titulo: a.titulo };
          await persist(next);
        }
        if (cleared.length) {
          const motivo = await post(`Linky, plataforma del servidor. ${cleared.length === 1 ? "Alerta resuelta" : "Alertas resueltas"}:\n${cleared.map(([, v]) => `• ${v.titulo}`).join("\n")}`);
          if (motivo) return fail(motivo);
          for (const [id] of cleared) delete next[id];
          await persist(next);
        }
        failure = null;
      } catch {
        // Un fallo del aviso nunca debe tumbar el servidor ni la revisión de la plataforma.
        fail("No se pudo preparar el aviso a Google Chat");
      } finally {
        busy = false;
      }
    },
  };
}

export type ChatAlerts = ReturnType<typeof createChatAlerts>;
