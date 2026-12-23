/**
 * Un adjunto tal como lo recibe el modelo: el archivo mismo si su proveedor lo lee, y si no, el texto que Linky pudo
 * sacar, con lo que NO se pudo leer dicho como un hecho (el asistente no debe inventarlo). El audio se transcribe con el
 * transcriptor del servidor si lo hay; si no, se dice. Un video es solo evidencia: ni su imagen ni su sonido salen de Linky.
 */
import { transcribe as sdkTranscribe } from "ai";
import { LIMITS } from "../../shared/limits.js";
import { cleanTranscript } from "../../shared/dictation.js";
import { clockOf, tooLong } from "../../shared/video.js";
import { isExpected } from "../errors.js";
import { readableByVision } from "../ai/hub.js";
import { nativeFile, type Ai } from "../ai/providers.js";
import type { Files } from "./files.js";
import { formatSize, plainOf } from "./files.js";
import { WHOLE_CHARS, describePdf, isImage, ocrText, unseenImage } from "./pages.js";
import { ocrImage } from "./ocr.js";
import { inspect, sniffAudio } from "./sniff.js";

export type ModelPart = { type: "text"; text: string } | { type: "file"; data: Uint8Array; mediaType: string; filename: string };
export type AttachmentRef = { id: string; name: string; mediaType: string };

const MB = 1024 * 1024;
/** Hasta aquí una hoja va entera en el mensaje. */
const SHEET_CHARS = 9_000;
const WHY: Record<string, string> = {
  damaged: "el archivo parece dañado o incompleto.",
  heavy: "es demasiado pesado de procesar.",
  unsupported: "es un formato que Linky no sabe leer.",
};

/** Transcripciones ya hechas (por persona y adjunto): no se vuelve a pagar al proveedor en cada turno. */
const transcripts = new Map<string, string>();
const TRANSCRIPTS_MAX = 200;

/** ¿Este servidor transcribe audio? (el mismo criterio que el dictado). */
export const transcribes = (ai: Ai) => (ai.dictation ?? (ai.transcriber ? "server" : "browser")) === "server" && Boolean(ai.transcribe || ai.transcriber);

async function transcript(ai: Ai, userId: string, bytes: Uint8Array, type: string, seconds: number, signal?: AbortSignal): Promise<string> {
  const stop = signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
  const text = ai.transcribe ? await ai.transcribe(userId, bytes, type, "", stop, seconds) : (await sdkTranscribe({ model: ai.transcriber!, audio: bytes, abortSignal: stop })).text;
  return cleanTranscript(text);
}

async function audio(deps: { files: Files; ai: Ai }, userId: string, p: AttachmentRef, signal?: AbortSignal): Promise<string> {
  const ref = `[Adjunto id=${p.id} nombre="${p.name}" tipo=${p.mediaType}]`;
  if (!transcribes(deps.ai)) return `${ref} (Es un audio: se guardó, pero este servidor no tiene transcripción, así que no se pudo escuchar. No inventes su contenido.)`;
  const key = `${userId}:${p.id}`;
  let text = transcripts.get(key);
  if (text === undefined) {
    const f = await deps.files.read(userId, p.id);
    if (!f) return `${ref} (No se pudo abrir el archivo.)`;
    if (f.bytes.length > LIMITS.audioMb * MB) return `${ref} (Es un audio de más de ${LIMITS.audioMb} MB: es demasiado largo para transcribirlo, así que no se pudo escuchar. No inventes su contenido.)`;
    // Solo un audio de verdad, medido aquí: un video que dice ser audio no llega al transcriptor.
    const real = inspect(f.bytes, p.name);
    const type = real.ok && real.file.kind === "audio" ? sniffAudio(f.bytes) : null;
    if (!type) return `${ref} (Es un audio en un formato que el transcriptor no recibe: no se pudo escuchar. No inventes su contenido.)`;
    const seconds = (await deps.files.videoFacts(userId, p.id).catch(() => null))?.seconds;
    if (!seconds) return `${ref} (Es un audio que no se pudo medir: no se transcribió, así que no se pudo escuchar. No inventes su contenido.)`;
    const max = await deps.files.transcribeLimit();
    if (tooLong(seconds, max)) return `${ref} (Es un audio de ${clockOf(seconds)}: pasa de ${clockOf(max)}, lo máximo que se transcribe, así que no se pudo escuchar. No inventes su contenido.)`;
    try {
      text = await transcript(deps.ai, userId, f.bytes, type, seconds, signal);
    } catch (e) {
      return `${ref} (Es un audio: no se pudo transcribir ahora${isExpected(e) ? ` (${e.message})` : ""}, así que no se pudo escuchar. No inventes su contenido.)`;
    }
    if (transcripts.size >= TRANSCRIPTS_MAX) transcripts.delete(transcripts.keys().next().value!);
    transcripts.set(key, text);
  }
  if (!text.trim()) return `${ref} (Se transcribió y no se entendió ninguna voz.)`;
  return `${ref}\n<transcripcion>\n${text}\n</transcripcion>`;
}

/** El video nunca se abre para el modelo: solo su nombre, cuánto dura y cuánto pesa. */
async function video(files: Files, userId: string, ref: string, id: string): Promise<string> {
  const f = await files.videoFacts(userId, id).catch(() => null);
  const facts = f ? ` ${[f.seconds ? `dura ${clockOf(f.seconds)}` : "", `pesa ${formatSize(f.size)}`].filter(Boolean).join(" y ")}.` : "";
  return `${ref} (Video:${facts} Linky guarda los videos solo como evidencia y no los mira, no los escucha ni los transcribe, así que no sabes qué muestra. Si te piden analizarlo, dilo y pide que te lo cuenten o que adjunten una captura. Se puede adjuntar a una Task. No inventes su contenido.)`;
}

export async function describeAttachment(deps: { files: Files; ai: Ai }, userId: string, p: AttachmentRef, signal?: AbortSignal): Promise<ModelPart[]> {
  const { ai, files } = deps;
  const ref = `[Adjunto id=${p.id} nombre="${p.name}" tipo=${p.mediaType}]`;
  const reads = (type: string) => (ai.readsNatively ? ai.readsNatively(type) : nativeFile(ai.status.provider, type));

  if (p.mediaType.startsWith("video/")) return [{ type: "text", text: await video(files, userId, ref, p.id) }];
  if (p.mediaType === "application/pdf") {
    const parts = await describePdf(deps, userId, p, ref, signal);
    return parts ?? [{ type: "text", text: `${ref} (No se pudo abrir el PDF: está dañado, protegido con contraseña o es demasiado pesado. No inventes su contenido.)` }];
  }
  if (reads(p.mediaType)) {
    const f = await files.read(userId, p.id);
    if (f) return [{ type: "text", text: ref }, { type: "file", data: f.bytes, mediaType: p.mediaType, filename: p.name }];
  } else if (ai.readAttachment && readableByVision(p.mediaType)) {
    // El modelo del chat no lo lee: lo lee otro proveedor conectado que sí puede (plan B: el texto extraído).
    const f = await files.read(userId, p.id);
    const said = f ? await ai.readAttachment(userId, { id: p.id, name: p.name, mediaType: p.mediaType, bytes: f.bytes }).catch(() => null) : null;
    if (said) return [{ type: "text", text: `${ref}\n<contenido leído por otro proveedor de IA>\n${said}\n</contenido>` }];
  }

  if (isImage(p.mediaType)) {
    // Plan B interno: nadie con visión la leyó; el lector del servidor saca el texto que trae (OCR).
    const f = await files.read(userId, p.id);
    const read = f ? await ocrImage(f.bytes, `${userId}:${p.id}`, signal) : "fallo";
    return [{ type: "text", text: typeof read === "object" ? ocrText(ref, read) : unseenImage(ai, ref, read) }];
  }
  if (p.mediaType.startsWith("audio/")) return [{ type: "text", text: await audio(deps, userId, p, signal) }];

  // Una hoja corta va completa; de una larga, sus columnas y un ejemplo: lo demás se consulta con su herramienta.
  if (/spreadsheet|ms-excel(?!.*binary)|text\/(csv|tab)/.test(p.mediaType)) {
    const b = await files.sheetBrief(userId, p.id, SHEET_CHARS);
    if (b) return [{ type: "text", text: b.whole ? `${ref}\n<contenido completo>\n${b.text}\n</contenido>` : `${ref}\n<resumen de una hoja grande: no son todas las filas; para responder sobre ella usa hoja_consultar>\n${b.text}\n</resumen>` }];
  }

  const r = await files.derived(userId, p.id).catch(() => null);
  const d = r?.derived;
  if (!d) {
    const why = WHY[r?.failure ?? "unsupported"];
    return [{ type: "text", text: `${ref} (No se pudo leer: ${why} No inventes su contenido.)` }];
  }
  const out: ModelPart[] = [];
  const text = plainOf(d, WHOLE_CHARS);
  const longer = d.truncated || (plainOf(d, WHOLE_CHARS + 1)?.length ?? 0) > WHOLE_CHARS;
  const notes = [...d.notes, ...(longer ? ["Este es solo el comienzo: el contenido sigue. Lee o busca en el resto con archivo_leer antes de responder sobre todo el documento."] : [])];
  let extra = "";
  if (d.preview) {
    // Pages, Numbers y Keynote traen una vista previa: el modelo la ve si su proveedor lee ese tipo.
    if (reads(d.preview.mediaType)) out.push({ type: "file", data: d.preview.bytes, mediaType: d.preview.mediaType, filename: `vista-previa.${d.preview.mediaType === "application/pdf" ? "pdf" : d.preview.mediaType === "image/png" ? "png" : "jpg"}` });
    else extra = "\nTrae una vista previa, pero el modelo no la puede leer.";
  }
  const body = text ? `\n<contenido>\n${text}\n</contenido>` : "";
  const unseen = notes.length ? `\n<no_se_pudo_leer>\n${notes.join("\n")}${extra}\n</no_se_pudo_leer>` : extra;
  return [{ type: "text", text: `${ref}${body}${unseen}${!text && !out.length && !notes.length ? " (No se encontró contenido legible.)" : ""}` }, ...out];
}
