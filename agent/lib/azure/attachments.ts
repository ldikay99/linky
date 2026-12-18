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

/** Documentos: van como adjunto y con su enlace en la descripción. Sin macros ni ejecutables. */
const DOCUMENT_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".ppt": "application/vnd.ms-powerpoint",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".csv": "text/csv",
};

/** Lo que Azure DevOps recibe por adjunto: 60 MB. */
const AZURE_ATTACHMENT_BYTES = 60 * 1024 * 1024;

const videoPolicy = (policy: EvidencePolicy) => ({ allowed: policy.allowVideos ?? true, maxBytes: Math.min(policy.maxVideoBytes ?? AZURE_ATTACHMENT_BYTES, AZURE_ATTACHMENT_BYTES) });
const documentPolicy = (policy: EvidencePolicy) => ({ allowed: policy.allowDocuments ?? true, maxBytes: Math.min(policy.maxDocumentBytes ?? AZURE_ATTACHMENT_BYTES, AZURE_ATTACHMENT_BYTES) });

export const isVideoType = (contentType: string) => contentType.startsWith("video/");
export const isImageType = (contentType: string) => contentType.startsWith("image/");
/** Ni imagen ni video: Word, Excel, PowerPoint, PDF… */
export const isDocumentType = (contentType: string) => !isImageType(contentType) && !isVideoType(contentType);

/** Cómo se llama un adjunto por su nombre: Video, Documento o Imagen. */
export function attachmentKind(fileName: string): "Video" | "Documento" | "Imagen" {
  const ext = path.extname(fileName.split(/[?#]/)[0]).toLowerCase();
  return VIDEO_MIME[ext] ? "Video" : DOCUMENT_MIME[ext] ? "Documento" : "Imagen";
}

/** El contenido es lo que dice la extensión: PDF, Office u OpenDocument (zip), Office antiguo (OLE) o texto. */
function looksLike(ext: string, head: Uint8Array): boolean {
  const starts = (...b: number[]) => b.every((x, i) => head[i] === x);
  if (ext === ".pdf") return starts(0x25, 0x50, 0x44, 0x46);
  if ([".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp"].includes(ext)) return starts(0x50, 0x4b, 0x03, 0x04);
  if ([".doc", ".xls", ".ppt"].includes(ext)) return starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
  return !head.includes(0);
}

/** Una imagen, un video o un documento del equipo, listo para subirlo como evidencia. */
export async function prepareLocalAttachment(
  localPath: string,
  policy: EvidencePolicy,
): Promise<PreparedAttachment> {
  const ext = path.extname(localPath).toLowerCase();
  const video = VIDEO_MIME[ext];
  const document = DOCUMENT_MIME[ext];
  const st = await stat(localPath);
  let contentType: string;
  if (document) {
    const { allowed, maxBytes } = documentPolicy(policy);
    if (!allowed) throw new Error("La política no permite documentos.");
    if (!st.size) throw new Error("El documento está vacío.");
    if (st.size > maxBytes) throw new Error(`El documento pesa ${Math.ceil(st.size / 1024 / 1024)} MB y el máximo son ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
    contentType = document;
  } else if (video) {
    const { allowed, maxBytes } = videoPolicy(policy);
    if (!allowed) throw new Error("La política no permite videos.");
    if (st.size > maxBytes) throw new Error(`El video pesa ${Math.ceil(st.size / 1024 / 1024)} MB y el máximo son ${Math.floor(maxBytes / 1024 / 1024)} MB: comprímelo o recórtalo.`);
    contentType = video;
  } else {
    if (!policy.allowImages) throw new Error("La política no permite imágenes.");
    if (st.size > policy.maxImageBytes) throw new Error(`Imagen supera límite de ${policy.maxImageBytes} bytes`);
    contentType = EXT_MIME[ext];
    if (!contentType || !policy.allowedImageMime.includes(contentType)) throw new Error(`Tipo de archivo no permitido: ${ext || "(sin extensión)"}. Van imágenes, videos (MP4, MOV, WebM) o documentos (PDF, Word, Excel, PowerPoint, OpenDocument, CSV).`);
  }
  const buf = await readFile(localPath);
  if (document && !looksLike(ext, buf.subarray(0, 4096))) throw new Error(`El contenido no es un ${ext.slice(1).toUpperCase()}: revisa el archivo.`);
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
