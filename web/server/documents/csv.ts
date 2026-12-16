/**
 * CSV: una tabla en UTF-8 con BOM (Excel y las demás aplicaciones leen bien las tildes), campos entre comillas cuando hace
 * falta y fin de línea CRLF. Los números salen tal cual (sin separador de miles ni símbolo), para que cualquier programa
 * los lea. Un texto que empiece con = + - @ o tabulación se escribe con un apóstrofo delante: así Excel y Google Sheets
 * nunca lo toman por una fórmula (inyección de fórmulas).
 */
import type { DocIR, Scalar, SheetCellIR } from "../../shared/documents.js";

const TRIGGER = /^[=+\-@\t\r]/;

/** El texto de una celda sin que pueda ejecutarse como fórmula en una hoja de cálculo. */
export const safeCell = (s: string) => (TRIGGER.test(s) ? `'${s}` : s);

const field = (s: string, sep: string) => (new RegExp(`[${sep === "\t" ? "\\t" : sep}"\\r\\n]`).test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

const value = (c: SheetCellIR): Scalar => (c !== null && typeof c === "object" ? c.v : c);

export function buildCsv(doc: DocIR, separator: "," | ";" | "\t" = ",", index = 0): Buffer {
  const sheet = doc.hojas[index];
  const text = (v: Scalar) => (v === null ? "" : typeof v === "number" ? String(v) : safeCell(v));
  const lines = [sheet.columnas.map((c) => field(safeCell(c.titulo), separator)).join(separator)];
  for (const row of sheet.filas) lines.push(sheet.columnas.map((_, j) => field(text(value(row[j] ?? null)), separator)).join(separator));
  return Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8");
}
