/**
 * Referencias de Excel dentro de fórmulas ajenas: se corren al insertar o quitar filas y columnas sin entender la fórmula completa,
 * así funcionan también las que usan funciones que Linky no calcula. Los textos, los nombres y otros libros no se tocan.
 */
import { colLetter, colNumber } from "./common.ts";

export type Shift = { sheet: string; axis: "row" | "col"; /** Primera fila o columna que se corre. */ at: number; /** Cuántas: negativo si se quitan. */ n: number; /** Al insertar, solo crecen los rangos que empiezan antes de esta fila o columna. */ crecer?: number };
/** Si un rango que termina justo donde se inserta crece: siempre, nunca o solo si empieza antes de cierta fila o columna. */
export type Grow = boolean | number;
/** De un cuadro de celdas: las que sean null son «toda la fila» o «toda la columna». */
export type Box = { c0: number | null; r0: number | null; c1: number | null; r1: number | null };

// Texto · [tabla o libro] · 'hoja con espacios'! u hoja! · referencia
const TOKEN = /"(?:[^"]|"")*"|((?:'(?:[^']|'')+'|[A-Za-z_À-ɏ][\w.À-ɏ]*)!)?(?<![\w.$À-ɏ])(\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6}(?::\$?[A-Za-z]{1,3}\$?[1-9]\d{0,6})?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?[1-9]\d{0,6}:\$?[1-9]\d{0,6})(?![\w.(!À-ɏ])|\[[^\]]*\](?:[^!'"(),\s]*!\$?[A-Za-z]{1,3}\$?\d+)?/g;
const END = /^(\$?)([A-Za-z]{0,3})(\$?)(\d*)$/;

type End = { cAbs: string; col: number | null; rAbs: string; row: number | null };
function end(s: string): End {
  const m = END.exec(s)!;
  // «$5» es una fila fija: el signo quedó del lado de la columna.
  return m[2] ? { cAbs: m[1], col: colNumber(m[2]), rAbs: m[3], row: m[4] ? Number(m[4]) : null } : { cAbs: "", col: null, rAbs: m[1] || m[3], row: m[4] ? Number(m[4]) : null };
}
const print = (e: End) => `${e.col === null ? "" : `${e.cAbs}${colLetter(e.col)}`}${e.row === null ? "" : `${e.rAbs}${e.row}`}`;

export const sheetName = (raw: string) => raw.replace(/!$/, "").replace(/^'([\s\S]*)'$/, "$1").replace(/''/g, "'");
export const quoteSheet = (s: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && !/^[A-Za-z]{1,3}\d+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);

/** Un rango después de insertar o quitar. null: todo lo que nombraba se quitó. `grow`: si termina justo donde se inserta, lo incluye. */
export function shiftSpan(lo: number, hi: number, s: Pick<Shift, "at" | "n">, grow: Grow = false): [number, number] | null {
  if (s.n > 0) {
    if (grow !== false && hi === s.at - 1 && lo < hi && (grow === true || lo < grow)) return [lo, hi + s.n];
    return [lo >= s.at ? lo + s.n : lo, hi >= s.at ? hi + s.n : hi];
  }
  const gone = -s.n;
  const last = s.at + gone - 1;
  if (lo >= s.at && hi <= last) return null;
  return [lo > last ? lo - gone : Math.min(lo, s.at), hi > last ? hi - gone : hi >= s.at ? s.at - 1 : hi];
}

/** Corre una referencia suelta («B2», «$A$1:C9», «A:A»). */
export function shiftRef(ref: string, s: Shift, grow: Grow = false): string | null {
  const [a, b] = ref.split(":");
  const x = end(a);
  const y = b === undefined ? null : end(b);
  const k = s.axis;
  if (x[k] === null) return ref;
  if (!y) {
    const r = shiftSpan(x[k]!, x[k]!, s);
    return r && print({ ...x, [k]: r[0] });
  }
  if (y[k] === null) return ref;
  const flip = x[k]! > y[k]!;
  const r = shiftSpan(Math.min(x[k]!, y[k]!), Math.max(x[k]!, y[k]!), s, grow);
  return r && `${print({ ...x, [k]: r[flip ? 1 : 0] })}:${print({ ...y, [k]: r[flip ? 0 : 1] })}`;
}

const mapRefs = (formula: string, fn: (ref: string, sheet: string | null, prefix: string) => string) =>
  formula.replace(TOKEN, (whole, prefix: string | undefined, ref: string | undefined) => (ref ? fn(ref, prefix ? sheetName(prefix) : null, prefix ?? "") : whole));

/**
 * La fórmula después de correr las celdas de una hoja. `own`: la hoja donde está escrita. `grow`: un rango que termina justo donde se
 * inserta crece (como lo deja Linky en un Excel); sin él, como lo hace Google Sheets.
 */
export function shiftFormula(formula: string, own: string, s: Shift, grow: Grow = s.crecer ?? true): string {
  return mapRefs(formula, (ref, sheet, prefix) => {
    if ((sheet ?? own).toLowerCase() !== s.sheet.toLowerCase()) return prefix + ref;
    const r = shiftRef(ref, s, grow);
    return r === null ? `${prefix}#REF!` : prefix + r;
  });
}

/** La fórmula copiada a otra celda: se corren las referencias que no están fijas con $. */
export function copyFormula(formula: string, rows: number, cols: number): string {
  if (!rows && !cols) return formula;
  const move = (s: string) => {
    const e = end(s);
    if (e.row !== null && !e.rAbs) e.row = Math.max(1, e.row + rows);
    if (e.col !== null && !e.cAbs) e.col = Math.max(1, e.col + cols);
    return print(e);
  };
  return mapRefs(formula, (ref, _s, prefix) => prefix + ref.split(":").map(move).join(":"));
}

/** Los rangos de la misma hoja que empiezan en la fila `from` pasan a terminar en `to`: el grupo que suma una fila de encabezado. */
export function endRanges(formula: string, own: string, from: number, to: number): string {
  return mapRefs(formula, (ref, sheet, prefix) => {
    const [a, b] = ref.split(":");
    const x = end(a), y = b === undefined ? null : end(b);
    if (!y || x.row !== from || y.row === null || (sheet ?? own).toLowerCase() !== own.toLowerCase()) return prefix + ref;
    return `${prefix}${a}:${print({ ...y, row: Math.max(from, to) })}`;
  });
}

/** Cambia el nombre de una hoja donde una fórmula la nombra. */
export function renameSheet(formula: string, from: string, to: string): string {
  return formula.replace(/"(?:[^"]|"")*"|('(?:[^']|'')+'|[A-Za-z_À-ɏ][\w.À-ɏ]*)!/g, (m, s: string | undefined) => (s && sheetName(s).toLowerCase() === from.toLowerCase() ? `${quoteSheet(to)}!` : m));
}

/** Los cuadros de celdas que usa una fórmula, con su hoja. */
export function boxes(formula: string, own: string): Array<Box & { sheet: string }> {
  const out: Array<Box & { sheet: string }> = [];
  mapRefs(formula, (ref, sheet, prefix) => {
    out.push({ sheet: sheet ?? own, ...box(ref) });
    return prefix + ref;
  });
  return out;
}
export function box(ref: string): Box {
  const [a, b] = ref.split(":");
  const x = end(a);
  const y = b === undefined ? x : end(b);
  const sort = (p: number | null, q: number | null): [number | null, number | null] => (p !== null && q !== null && p > q ? [q, p] : [p, q]);
  const [c0, c1] = sort(x.col, y.col);
  const [r0, r1] = sort(x.row, y.row);
  return { c0, r0, c1, r1 };
}
export const inside = (b: Box, col: number, row: number) => (b.c0 === null || (col >= b.c0 && col <= b.c1!)) && (b.r0 === null || (row >= b.r0 && row <= b.r1!));
