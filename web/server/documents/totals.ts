/**
 * La fila de totales de una tabla o una hoja. Si se pidió y no vino, se agrega con sus sumas (en Excel, como fórmulas); si vino, se
 * respeta. En una tabla sin fórmulas, los totales que eran la suma de su columna se recalculan cuando cambian sus datos: un total
 * que no cuadra es peor que no tenerlo.
 */
import { colLetter, colNumber } from "../../shared/documents.js";
import { addends, parseFormula } from "./formula.js";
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

type Sum = { celda: string; formula: string; col: number; row: number; areas: Array<{ c1: number; r1: number; c2: number; r2: number }> };
/** Las celdas de una hoja que solo suman otras de ella misma: subtotales y totales. */
function sums(t: Table): Sum[] {
  return formulasOf(t).flatMap((f) => {
    try {
      const areas = addends(parseFormula(f.formula));
      const own = "nombre" in t ? t.nombre.toLowerCase() : "";
      if (!areas?.length || areas.some((a) => a.sheet && a.sheet.toLowerCase() !== own)) return [];
      return [{ ...f, col: colNumber(/^[A-Z]+/i.exec(f.celda)![0].toUpperCase()), row: rowOf(f.celda), areas }];
    } catch {
      return []; // Una fórmula mal escrita la explica quien la resuelve.
    }
  });
}
/** Pasos que se gastan como mucho en revisar un documento: con miles de fórmulas, lo que falte se deja como vino. */
const STEPS = 3_000_000;
type Work = { left: number };
/**
 * Una suma de la columna entre esas zonas sin contar dos veces: un subtotal cuenta y lo que ya suma, no. Null si no hay subtotales.
 * `end` es la última fila con datos. Cada zona se marca en sus extremos y la columna se recorre una sola vez.
 */
function rootSum(col: number, zones: Array<{ r1: number; r2: number }>, end: number, all: Sum[], work: Work): string | null {
  const marks = (list: Array<{ r1: number; r2: number }>) => {
    const at = new Int32Array(end + 2);
    for (const z of list) if (z.r1 <= end && z.r2 >= z.r1) at[z.r1]++, at[Math.min(z.r2, end) + 1]--;
    for (let r = 1; r <= end; r++) at[r] += at[r - 1];
    return at;
  };
  work.left -= end + all.length;
  if (work.left < 0) return null;
  const inside = marks(zones);
  const subs = all.filter((s) => s.col === col && s.row <= end && inside[s.row] > 0);
  if (!subs.length) return null;
  const parts = subs.flatMap((s) => s.areas.filter((a) => col >= a.c1 && col <= a.c2));
  work.left -= end + parts.length;
  if (work.left < 0) return null;
  const covered = marks(parts);
  const runs: Array<[number, number]> = [];
  let twice = false;
  for (let r = 1; r <= end; r++) {
    if (inside[r] <= 0) continue;
    if (covered[r] > 0) {
      twice = true;
      continue;
    }
    const last = runs.at(-1);
    if (last && last[1] === r - 1) last[1] = r;
    else runs.push([r, r]);
  }
  if (!twice) return null;
  const L = colLetter(col);
  return `SUM(${runs.map(([a, b]) => (a === b ? `${L}${a}` : `${L}${a}:${L}${b}`)).join(",")})`;
}

/** Los totales que cuentan dos veces lo mismo (un subtotal y además lo que ese subtotal ya suma), con la fórmula que sí cuadra. */
export function doubleCounts(d: DocSpec): string[] {
  const work: Work = { left: STEPS };
  return (d.hojas ?? []).flatMap((h) => {
    const all = sums(h);
    if (all.length < 2) return [];
    return all.flatMap((s) => {
      const cols = new Set(s.areas.flatMap((a) => (a.c1 === a.c2 ? [a.c1] : [])));
      for (const col of cols) {
        const right = rootSum(col, s.areas.filter((a) => a.c1 === col && a.c2 === col), h.filas.length + 1, all, work);
        if (right) return [`Hoja «${h.nombre}», ${s.celda}: «${s.formula.replace(/^=/, "")}» cuenta dos veces, porque suma subtotales junto con las filas que esos subtotales ya suman. Usa ${cols.size === 1 && right.length < 280 ? right : "solo los subtotales"}.`];
      }
      return [];
    });
  });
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
  const all = sheet ? sums(sheet) : [];
  const work: Work = { left: STEPS };
  const whole = (j: number) => `SUM(${colLetter(j + 1)}2:${colLetter(j + 1)}${end})`;
  if (sheet) (sheet.formulas ??= []).push(...cols.map((j) => ({ celda: `${colLetter(j + 1)}${end + 1}`, formula: [rootSum(j + 1, [{ r1: 2, r2: end }], end, all, work)].find((f) => f && f.length < 300) ?? whole(j) })));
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
