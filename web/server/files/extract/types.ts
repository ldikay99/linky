/**
 * Contrato entre el servidor y el hilo que procesa archivos. Este directorio corre en un `worker_thread` cargado
 * directamente por Node (sin el transformador de pruebas): por eso solo importa paquetes, módulos de Node y sus propios
 * archivos con la extensión `.ts`, y usa únicamente sintaxis de TypeScript que se borra al cargar.
 */

/** Formatos de imagen que el servidor convierte a JPEG o PNG antes de guardar. */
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
  | { op: "derive"; bytes: Uint8Array; ext: string; mediaType: string; name: string };

/** damaged: ilegible o corrupto. heavy: pasa de los límites de tamaño o píxeles. unsupported: formato que no se sabe leer. */
export type Failure = "damaged" | "heavy" | "unsupported";

export type JobResult = { ok: true; converted: Converted } | { ok: true; derived: Derived } | { ok: false; failure: Failure; detail?: string };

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
export const MAX_XML_PART = 64 * 1024 * 1024;
