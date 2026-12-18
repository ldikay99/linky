/**
 * Lo que puede ir como evidencia de una Task de Azure: fotos, videos (MP4, MOV, WebM) y documentos (PDF, Word, Excel,
 * PowerPoint, OpenDocument y CSV). El núcleo (agent/lib/azure/attachments.ts) decide por la extensión y revisa el
 * contenido; aquí se reconoce por el nombre para mostrarlo y para no ofrecer lo que el núcleo rechazaría.
 */
import type { FileKind } from "./protocol.js";

const BY_EXT: Record<string, { kind: FileKind; mediaType: string }> = {
  png: { kind: "image", mediaType: "image/png" },
  jpg: { kind: "image", mediaType: "image/jpeg" },
  jpeg: { kind: "image", mediaType: "image/jpeg" },
  gif: { kind: "image", mediaType: "image/gif" },
  webp: { kind: "image", mediaType: "image/webp" },
  mp4: { kind: "video", mediaType: "video/mp4" },
  mov: { kind: "video", mediaType: "video/quicktime" },
  webm: { kind: "video", mediaType: "video/webm" },
  pdf: { kind: "pdf", mediaType: "application/pdf" },
  docx: { kind: "word", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  doc: { kind: "word", mediaType: "application/msword" },
  odt: { kind: "word", mediaType: "application/vnd.oasis.opendocument.text" },
  xlsx: { kind: "sheet", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  xls: { kind: "sheet", mediaType: "application/vnd.ms-excel" },
  ods: { kind: "sheet", mediaType: "application/vnd.oasis.opendocument.spreadsheet" },
  csv: { kind: "sheet", mediaType: "text/csv" },
  pptx: { kind: "slides", mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  ppt: { kind: "slides", mediaType: "application/vnd.ms-powerpoint" },
  odp: { kind: "slides", mediaType: "application/vnd.oasis.opendocument.presentation" },
};

const extOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";

/** Tipo y clase de una evidencia por su nombre. Una foto en otro formato se convierte al subirla: cuenta como JPEG. */
export const evidenceType = (name: string): { kind: FileKind; mediaType: string } => BY_EXT[extOf(name)] ?? { kind: "image", mediaType: "image/jpeg" };

/** ¿Este adjunto de la conversación puede ir a una Task? Fotos y videos siempre; un documento, si su formato lo recibe Azure. */
export function taskEvidenceOk(kind: FileKind, name: string): boolean {
  if (kind === "image" || kind === "video") return true;
  if (kind === "audio" || kind === "email") return false;
  const t = BY_EXT[extOf(name)];
  return Boolean(t && t.kind !== "image" && t.kind !== "video");
}
