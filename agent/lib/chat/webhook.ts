/**
 * Google Chat sin navegador: el enlace entrante (webhook) de un espacio. Solo envía; Linky no puede leer el espacio con él.
 * El enlace es un secreto: lo guarda cifrado la web y llega al comando por el entorno de esa llamada. Nunca sale en los
 * registros, en los errores ni en los archivos: ahí solo va el espacio, sin la llave.
 */
const HOST = "chat.googleapis.com";
const PATH = /^\/v1\/(spaces\/[A-Za-z0-9_-]+)\/messages\/?$/;
const TIMEOUT_MS = 15_000;

export const CHAT_WEBHOOK_ENV = "LINKY_CHAT_WEBHOOK";
export const CHAT_SPACE_ENV = "LINKY_CHAT_SPACE";
export const CHAT_AUTHOR_ENV = "LINKY_CHAT_AUTHOR";

export type ChatWebhook = { url: string; /** Dirección del espacio sin la llave: identifica el destino. */ space: string; title: string; author: string };

/** La dirección normalizada si es un enlace entrante de Google Chat; si no, null. */
export function chatWebhookUrl(raw: string): string | null {
  const value = raw.trim();
  if (!URL.canParse(value)) return null;
  const u = new URL(value);
  return u.protocol === "https:" && u.hostname === HOST && !u.port && !u.username && !u.password && !u.hash && PATH.test(u.pathname) ? u.href : null;
}

export function chatWebhook(env: NodeJS.ProcessEnv = process.env): ChatWebhook | null {
  const url = env[CHAT_WEBHOOK_ENV] ? chatWebhookUrl(env[CHAT_WEBHOOK_ENV]) : null;
  if (!url) return null;
  return { url, space: `https://${HOST}/v1/${PATH.exec(new URL(url).pathname)![1]}`, title: env[CHAT_SPACE_ENV]?.trim() || "Espacio de Google Chat", author: env[CHAT_AUTHOR_ENV]?.trim() || "" };
}

/** El mensaje como se verá: con el nombre de la persona, porque Google lo muestra a nombre del enlace. */
export const signed = (w: ChatWebhook, text: string) => (w.author ? `*${w.author}*\n${text}` : text);

/** `enviado`, `no_enviado` (Google lo rechazó) o `incierto` (no se sabe si llegó: no se repite a ciegas). */
export async function postToSpace(url: string, text: string, doFetch: typeof fetch = fetch): Promise<{ estado: "enviado" | "no_enviado" | "incierto"; motivo?: string }> {
  try {
    const r = await doFetch(url, { method: "POST", headers: { "content-type": "application/json; charset=UTF-8" }, body: JSON.stringify({ text }), redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (r.ok) return { estado: "enviado" };
    if (r.status >= 500) return { estado: "incierto", motivo: `Google Chat respondió ${r.status}.` };
    return { estado: "no_enviado", motivo: r.status === 429 ? "Google Chat recibió demasiados mensajes seguidos: intenta en un minuto." : "Google Chat no aceptó el enlace del espacio: puede que lo hayan borrado. Crea otro y conéctalo en Conectores › Google Chat." };
  } catch {
    return { estado: "incierto", motivo: "Google Chat no respondió." };
  }
}
