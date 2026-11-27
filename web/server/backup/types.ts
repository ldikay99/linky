/** Tipos del respaldo. Los mensajes de BackupError son para la persona que administra: no llevan rutas ni detalles internos. */
import type { BackupRows } from "../../shared/protocol.js";
import type { DatabaseConfig } from "../store/types.js";

export class BackupError extends Error {}
/** Otro respaldo está corriendo: no es una falla del respaldo y no se registra como tal. */
export class BusyError extends BackupError {}

export type Target = { kind: "sqlite"; dataDir: string } | { kind: "postgres"; dataDir: string; database: DatabaseConfig };

export type DbInspection = { filas: Record<string, number>; migracion: number };

export type ManifestFile = { grupo: "base" | "adjuntos" | "boveda"; ruta: string; bytes: number; sha256: string };

export type Manifest = {
  formato: 1;
  creadoEn: string;
  duracionMs: number;
  motor: "sqlite" | "postgres";
  /** Versión del esquema de la base respaldada (migración más reciente). */
  migracion: number;
  /** Filas por tabla (conteos). */
  filas: Record<string, number>;
  base: { archivo: string; bytes: number; sha256: string };
  adjuntos: { archivos: number; bytes: number };
  boveda: { archivos: number };
  archivos: ManifestFile[];
  /** Lo que el respaldo NO lleva y se guarda aparte. */
  noIncluye: string[];
};

export type Estado = {
  ultimoRespaldo?: { at: number; ok: boolean; nombre: string | null; bytes: number | null; duracionMs: number; error: string | null };
  ultimaPrueba?: { at: number; ok: boolean; nombre: string | null; filas: BackupRows | null; duracionMs: number; error: string | null };
};

export type BackupOptions = {
  /** Carpeta de los respaldos. */
  dir: string;
  /** Cuántos respaldos completos se conservan. */
  retain: number;
  now?: () => number;
};

/** Texto de un error para mostrar y registrar: los propios del respaldo tal cual; los del sistema, solo su código. */
export function reasonOf(e: unknown): string {
  if (e instanceof BackupError) return e.message;
  const code = (e as { code?: string } | null)?.code;
  return `Error inesperado${code ? ` (${code})` : ""}; el detalle está en el registro del servidor.`;
}
