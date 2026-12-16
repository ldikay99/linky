/**
 * La fila de totales de una tabla o una hoja. Si se pidió y no vino, se agrega con sus sumas (en Excel, como fórmulas); si vino, se
 * respeta. En una tabla sin fórmulas, los totales que eran la suma de su columna se recalculan cuando cambian sus datos: un total
 * que no cuadra es peor que no tenerlo.
 */
import { colLetter } from "../../shared/documents.js";
import type { DocSpec, SheetSpec, TableSpec } from "./spec.js";

type Table = TableSpec | SheetSpec;
const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const formulasOf = (t: Table) => ("formulas" in t ? (t.formulas ?? []) : []);
const rowOf = (celda: string) => Number(/\d+/.exec(celda)![0]);

const sumOf = (rows: Table["filas"], j: number) => rows.reduce((n, r) => n + (typeof r[j] === "number" ? (r[j] as number) : 0), 0);
/** Una columna que se puede sumar: solo números, y no porcentajes ni fechas. */
const summable = (t: Table, j: number, rows: Table["filas"]) => {
  const f = t.columnas[j].formato;
  if (f === "texto" || f === "fecha" || f === "porcentaje") return false;
  const filled = rows.map((r) => r[j] ?? null).filter((v) => v !== null && v !== "");
  return filled.length > 0 && filled.every((v) => typeof v === "number");
};

/** ¿La última fila ya son los totales? Tiene fórmulas, dice «Total» o sus números son la suma de los de arriba. */
function present(t: Table): boolean {
  const last = t.filas.at(-1);
  if (!last) return false;
  const row = t.filas.length + 1;
  const formulas = formulasOf(t);
  if (formulas.some((f) => rowOf(f.celda) === row && !formulas.some((g) => rowOf(g.celda) === row - 1 && g.celda.replace(/\d+/, "") === f.celda.replace(/\d+/, "")))) return true;
  if (last.some((v) => typeof v === "string" && /^\W*(sub)?total/i.test(v))) return true;
  const body = t.filas.slice(0, -1);
  const numeric = t.columnas.flatMap((_, j) => (body.length > 1 && summable(t, j, body) && typeof last[j] === "number" ? [j] : []));
  return numeric.length > 0 && numeric.every((j) => near(last[j] as number, sumOf(body, j)));
}

/** Deja la fila de totales escrita de verdad, con su rótulo, para que agregar, ordenar o graficar sepan cuál es. */
export function ensureTotals(t: Table) {
  if (!t.totales || !t.filas.length) return;
  const label = (row: Array<string | number | null>) => {
    if (row.length && (row[0] === null || row[0] === "") && !summable(t, 0, t.filas.slice(0, -1))) row[0] = "Total";
  };
  const formulas = formulasOf(t);
  const below = t.filas.length + 2;
  if (formulas.length && Math.max(...formulas.map((f) => rowOf(f.celda))) === below) {
    t.filas.push(t.columnas.map(() => null));
    if (!formulas.some((f) => f.celda === `A${below}`)) label(t.filas.at(-1)!);
    return;
  }
  if (present(t)) return;
  const calculated = new Set(formulas.map((f) => f.celda.replace(/\d+/, "")));
  const cols = t.columnas.flatMap((c, j) => (summable(t, j, t.filas) || (calculated.has(colLetter(j + 1)) && c.formato !== "porcentaje") ? [j] : []));
  if (!cols.length) return;
  const sheet = "nombre" in t ? (t as SheetSpec) : null;
  const end = t.filas.length + 1;
  t.filas.push(t.columnas.map((_, j) => (cols.includes(j) && !sheet ? sumOf(t.filas, j) : null)));
  if (sheet) (sheet.formulas ??= []).push(...cols.map((j) => ({ celda: `${colLetter(j + 1)}${end + 1}`, formula: `SUM(${colLetter(j + 1)}2:${colLetter(j + 1)}${end})` })));
  label(t.filas.at(-1)!);
}

const tablesOf = (d: DocSpec): Table[] => [...(d.hojas ?? []), ...(d.secciones ?? []).flatMap((s) => s.bloques.flatMap((b) => (b.tipo === "tabla" ? [b] : []))), ...(d.diapositivas ?? []).flatMap((s) => (s.tabla ? [s.tabla] : []))];
export function ensureAllTotals(d: DocSpec): DocSpec {
  tablesOf(d).forEach(ensureTotals);
  return d;
}

/** Hace un cambio en los datos de una tabla y vuelve a sumar los totales que eran una suma. */
export function keepingTotals(t: Table, edit: () => void) {
  const sums = t.totales && !formulasOf(t).length && t.filas.length > 1 ? t.columnas.flatMap((c, j) => (typeof t.filas.at(-1)![j] === "number" && near(t.filas.at(-1)![j] as number, sumOf(t.filas.slice(0, -1), j)) ? [c] : [])) : [];
  const last = t.filas.at(-1);
  const before = last && [...last];
  edit();
  if (!sums.length || t.filas.at(-1) !== last) return;
  for (const c of sums) {
    const j = t.columnas.indexOf(c);
    // Si la persona cambió el total a mano, se respeta.
    if (j >= 0 && last![j] === before![j]) last![j] = Number(sumOf(t.filas.slice(0, -1), j).toPrecision(12));
  }
}
