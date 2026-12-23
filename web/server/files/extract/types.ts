/**
 * Contrato entre el servidor y el hilo que procesa archivos. Este directorio corre en un `worker_thread` cargado
 * directamente por Node (sin el transformador de pruebas): por eso solo importa paquetes, módulos de Node y sus propios
 * archivos con la extensión `.ts`, y usa únicamente sintaxis de TypeScript que se borra al cargar.
 */

import type { OcrLook } from "./ocrImages.ts";
import type { PdfImage, PdfRead } from "./pdf.ts";
import type { Query } from "../query/run.ts";
import type { VideoFacts } from "./video.ts";

/** Formatos de imagen que el servidor convierte a JPEG o PNG antes de guardar. */
import type { PageInfo } from "../../../shared/fileView.ts";

export type ImageFamily = "heic" | "avif" | "tiff" | "bmp" | "ico" | "raw";

export type Sheet = { name: string; rows: string[][]; truncated: boolean };

/** Lo que se pudo leer de un documento, para el modelo y para la vista previa. */
export type Derived = {
  /** Texto corrido. */
  text?: string;
  /** Word con formato (la interfaz lo sanea antes de mostrarlo). */
  html?: string;
  sheets?: Sheet[];
  /** Vista previa que trae el archivo (Pages, Numbers, Keynote): una imagen o un PDF. */
  preview?: { mediaType: string; bytes: Uint8Array };
  /** Lo que NO se pudo leer, dicho tal cual: el asistente lo recibe como un hecho. */
  notes: string[];
  truncated?: boolean;
};

export type Converted = { bytes: Uint8Array; mediaType: "image/jpeg" | "image/png"; ext: "jpg" | "png"; width: number; height: number; note: string };

export type Job =
  | { op: "convert"; bytes: Uint8Array; family: ImageFamily; fromExt: string }
  | { op: "derive"; bytes: Uint8Array; ext: string; mediaType: string; name: string }
  /** Vista fiel por partes: manda cada una apenas está (view/view.ts) y al final `{ ok: true, done: true }`. */
  | { op: "view"; bytes: Uint8Array; ext: string }
  /** Duración y tamaño de un video (extract/video.ts): no se reproduce ni se le sacan cuadros. */
  | { op: "video"; bytes: Uint8Array }
  /** Cuánto dura un audio (extract/audio.ts). */
  | { op: "audio"; bytes: Uint8Array }
  /** PDF por páginas (extract/pdf.ts): su texto o, con `draw`, la imagen de esas páginas. */
  | { op: "pdf"; bytes: Uint8Array; draw?: number[] }
  /** Una imagen para el lector de texto (extract/ocrImages.ts): cómo está la luz y, con `prepare`, enderezada y girada. */
  | { op: "ocr"; bytes: Uint8Array; prepare: boolean }
  /** Consulta de una hoja (query/) o, sin `query`, de qué trata. `bytes`: el archivo o, si `ready`, sus tablas ya leídas. */
  | { op: "query"; bytes: Uint8Array; ext: string; name: string; ready: boolean; query?: Query; budget?: number; other?: { bytes: Uint8Array; ext: string; name: string; ready: boolean } }
  | { op: "page"; bytes: Uint8Array; /** Huella del guion de Linky. */ trusted: string };

/** damaged: ilegible o corrupto. heavy: pasa de los límites de tamaño o píxeles. unsupported: formato que no se sabe leer. */
export type Failure = "damaged" | "heavy" | "unsupported";

export type JobResult =
  | { ok: true; page: { info: PageInfo; html: string } }
  | { ok: true; video: VideoFacts }
  | { ok: true; seconds: number }
  | { ok: true; look: OcrLook }
  | { ok: true; converted: Converted } | { ok: true; derived: Derived } | { ok: true; done: true } | { ok: true; pdf: PdfRead } | { ok: true; images: PdfImage[] } | { ok: true; answer: string; whole?: boolean; tables?: Uint8Array; otherTables?: Uint8Array } | { ok: false; failure: "question"; detail: string } | { ok: false; failure: Failure; detail?: string };

/** Error con motivo: los lectores lo lanzan y el hilo lo traduce a un `Failure`. */
export class Rejected extends Error {
  failure: Failure;
  constructor(failure: Failure, detail?: string) {
    super(detail ?? failure);
    this.failure = failure;
  }
}

/** Topes de proceso (pensados para un servidor pequeño; una foto de 48 MP de iPhone cabe). */
export const MAX_PIXELS = 50_000_000;
export const MAX_SIDE = 2560;
export const MAX_TEXT_CHARS = 400_000;
export const MAX_ROWS = 2000;
export const MAX_COLS = 60;
export const MAX_SHEETS = 30;
/** Cuánto se lee de cada hoja: para el asistente basta el comienzo; la vista y las consultas leen todas las filas. */
export type Limits = { rows: number; cols: number };
export const BRIEF: Limits = { rows: MAX_ROWS, cols: MAX_COLS };
export const EVERY: Limits = { rows: 1_048_576, cols: 16_384 };
export const MAX_XML_PART = 64 * 1024 * 1024;
