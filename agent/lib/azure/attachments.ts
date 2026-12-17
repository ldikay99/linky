import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { sha256Hex } from "../security/hash.js";
import type { EvidencePolicy } from "../types.js";

export type PreparedAttachment = {
  fileName: string;
  contentType: string;
  bytes: Uint8Array;
  localPath: string;
  byteLength: number;
};

const EXT_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Los que abre cualquier equipo. Lo demás se exporta a MP4 (la web lo hace sola). */
const VIDEO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

/** Lo que Azure DevOps recibe por adjunto: 60 MB. */
const AZURE_ATTACHMENT_BYTES = 60 * 1024 * 1024;

const videoPolicy = (policy: EvidencePolicy) => ({ allowed: policy.allowVideos ?? true, maxBytes: Math.min(policy.maxVideoBytes ?? AZURE_ATTACHMENT_BYTES, AZURE_ATTACHMENT_BYTES) });

export const isVideoType = (contentType: string) => contentType.startsWith("video/");

/** Una imagen o un video del equipo, listo para subirlo como evidencia. */
export async function prepareLocalAttachment(
  localPath: string,
  policy: EvidencePolicy,
): Promise<PreparedAttachment> {
  const ext = path.extname(localPath).toLowerCase();
  const video = VIDEO_MIME[ext];
  const st = await stat(localPath);
  let contentType: string;
  if (video) {
    const { allowed, maxBytes } = videoPolicy(policy);
    if (!allowed) throw new Error("La política no permite videos.");
    if (st.size > maxBytes) throw new Error(`El video pesa ${Math.ceil(st.size / 1024 / 1024)} MB y el máximo son ${Math.floor(maxBytes / 1024 / 1024)} MB: comprímelo o recórtalo.`);
    contentType = video;
  } else {
    if (!policy.allowImages) throw new Error("La política no permite imágenes.");
    if (st.size > policy.maxImageBytes) throw new Error(`Imagen supera límite de ${policy.maxImageBytes} bytes`);
    contentType = EXT_MIME[ext];
    if (!contentType || !policy.allowedImageMime.includes(contentType)) throw new Error(`Tipo de imagen no permitido: ${ext || "(sin extensión)"}`);
  }
  const buf = await readFile(localPath);
  return {
    fileName: path.basename(localPath),
    contentType,
    bytes: new Uint8Array(buf),
    localPath,
    byteLength: buf.byteLength,
  };
}

export function attachmentRelationPatch(attachmentUrl: string, comment?: string): {
  op: string;
  path: string;
  value: { rel: string; url: string; attributes?: { comment?: string } };
} {
  return {
    op: "add",
    path: "/relations/-",
    value: {
      rel: "AttachedFile",
      url: attachmentUrl,
      attributes: comment ? { comment } : undefined,
    },
  };
}

/**
 * Marcador oculto para reconciliar sin duplicar. Guarda un HASH de la clave (que incluye la fecha),
 * así la descripción nunca contiene fechas.
 */
export function clientKeyToken(clientKey: string): string {
  return sha256Hex(clientKey, 16);
}

/** Prefijo neutro del marcador (lo que se busca en la descripción); sin el nombre de la herramienta. */
export const CLIENT_KEY_MARKER_PREFIX = "ref=";

export function linkyClientKeyMarker(clientKey: string): string {
  return `<!--${CLIENT_KEY_MARKER_PREFIX}${clientKeyToken(clientKey)}-->`;
}

export function extractClientKeyFromHtml(html: string): string | null {
  const m = html.match(/<!--(?:ref|linky:k)=([0-9a-f]+)-->/);
  return m?.[1] ?? null;
}
