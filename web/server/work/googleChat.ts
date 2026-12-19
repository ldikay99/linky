/**
 * Google Chat para las automatizaciones y la «Revisión Azure»: publica en el espacio del equipo por su enlace (webhook), cada
 * mensaje en su hilo por una clave y firmado con el nombre de quien lo programó. Nunca reintenta a ciegas: lo que quedó
 * incierto se dice, se detiene ahí y no se vuelve a enviar.
 */
import { createHash } from "node:crypto";
import type { TeamReviewMessage, TeamReviewPublisher } from "../../../agent/lib/azure/teamReview.js";
import { postToSpace } from "../../../agent/lib/chat/webhook.js";
import type { UserRow } from "../store/db.js";

/** Un mensaje por publicar. `hilo`: la clave de su hilo (la misma clave responde en el mismo hilo). */
export type ChatOut = { para: string; texto: string; hilo?: string };
export type ChatSent = { para: string; estado: "enviado" | "no_enviado" | "incierto" | "repetido"; motivo?: string; clave: string };
/** Dónde publica: el espacio y por dónde. */
export type ChatTarget = { via: "enlace"; espacio: string };

/** Google acepta un mensaje por segundo por espacio en un enlace entrante. */
const PAUSE_MS = 1_100;
/** Lo ya publicado que se recuerda por automatización (para no repetirlo el mismo día). */
export const MAX_SENT_KEYS = 400;

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "x";

/** La huella de un mensaje de ese día en ese hilo: lo mismo no se publica dos veces. */
export const sentKey = (day: string, o: ChatOut) => createHash("sha256").update(`${day}\n${o.hilo ?? ""}\n${o.texto}`).digest("hex").slice(0, 24);

/** La revisión como mensajes del espacio: el de cada persona y el de cada líder en su propio hilo; el general, en el suyo. */
export function reviewOut(messages: TeamReviewMessage[], day: string): ChatOut[] {
  return messages.map((m) => {
    const who = m.tipo === "general" ? "general" : m.tipo === "lider" ? `lider-${slug(m.destinatario?.etiqueta ?? m.destinatario?.nombre ?? "")}` : slug(m.destinatario?.correo ?? m.destinatario?.nombre ?? "");
    return { para: m.tipo === "general" ? "Todo el equipo" : (m.destinatario?.nombre ?? ""), texto: m.texto, hilo: `revision-${day}-${who}`.slice(0, 64) };
  });
}

export type GoogleChat = ReturnType<typeof createGoogleChat>;

export function createGoogleChat(deps: { spaceOf: (u: UserRow) => Promise<{ url: string; name: string } | null>; fetch?: typeof fetch; pauseMs?: number }) {
  const pause = deps.pauseMs ?? PAUSE_MS;
  const wait = (ms: number) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  const signed = (u: UserRow, text: string) => (u.name ? `*${u.name}*\n${text}` : text);

  /** Dónde publicaría esta persona, o null si no tiene espacio conectado. */
  async function target(user: UserRow): Promise<ChatTarget | null> {
    const s = await deps.spaceOf(user);
    return s ? { via: "enlace", espacio: s.name || "Espacio de Google Chat" } : null;
  }

  /**
   * Publica en orden. `skip`: huellas ya publicadas (no se repiten). Si uno queda incierto, se detiene: los que siguen no se
   * envían y se dice por qué.
   */
  async function send(user: UserRow, day: string, list: ChatOut[], skip: Set<string> = new Set()): Promise<ChatSent[]> {
    const space = await deps.spaceOf(user);
    if (!space) throw new Error("Sin espacio de Google Chat conectado.");
    const out: ChatSent[] = [];
    let stop: string | null = null;
    for (const o of list) {
      const clave = sentKey(day, o);
      if (skip.has(clave)) {
        out.push({ para: o.para, estado: "repetido", clave });
        continue;
      }
      if (stop) {
        out.push({ para: o.para, estado: "no_enviado", motivo: stop, clave });
        continue;
      }
      if (out.some((x) => x.estado === "enviado")) await wait(pause);
      const r = await postToSpace(space.url, signed(user, o.texto), deps.fetch ?? fetch, { threadKey: o.hilo });
      out.push({ para: o.para, estado: r.estado, ...(r.motivo ? { motivo: r.motivo } : {}), clave });
      if (r.estado === "incierto") stop = "No se envió: el anterior quedó sin confirmar.";
      else if (r.estado === "no_enviado") stop = r.motivo ?? "Google Chat no lo aceptó.";
    }
    return out;
  }

  /** Lo que publicó, en palabras, una línea por mensaje que no quedó o quedó dudoso. */
  function words(sent: ChatSent[], espacio: string): string[] {
    const ok = sent.filter((x) => x.estado === "enviado").length;
    const lines = [`${ok} de ${sent.length} ${sent.length === 1 ? "mensaje publicado" : "mensajes publicados"} en «${espacio}».`];
    for (const x of sent) {
      if (x.estado === "repetido") lines.push(`${x.para || "Mensaje"}: ya estaba publicado hoy; no se repitió.`);
      if (x.estado === "incierto") lines.push(`${x.para || "Mensaje"}: no se sabe si llegó (${x.motivo ?? "Google Chat no respondió"}). Míralo en el espacio antes de repetirlo.`);
      if (x.estado === "no_enviado") lines.push(`${x.para || "Mensaje"}: ${x.motivo ?? "no se envió"}`);
    }
    return lines;
  }

  /** El publicador de la «Revisión Azure» de esta persona (`opts.hilo`: el día de la revisión). */
  const publisher = (user: UserRow): TeamReviewPublisher => ({
    async publish(messages, opts) {
      const day = opts?.hilo ?? new Date().toISOString().slice(0, 10);
      const sent = await send(user, day, reviewOut(messages, day));
      return sent.map((x) => ({ ok: x.estado === "enviado" || x.estado === "repetido", detalle: x.estado === "enviado" ? `${x.para}: publicado.` : `${x.para}: ${x.motivo ?? x.estado}` }));
    },
  });

  return { target, send, words, publisher };
}
