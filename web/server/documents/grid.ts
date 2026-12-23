/**
 * Tablas, hojas y datos de gráficas vistos como una misma cuadrícula (la fila 1 es el encabezado), para cambiar celdas, filas y
 * columnas igual en las tres. En un libro, lo que se corre arrastra sus fórmulas y sus gráficas.
 */
import { areaText, cellAreas, colLetter, colNumber } from "../../shared/documents.js";
import { shiftFormula } from "./formula.js";
import { label, same, type Piece } from "./pieces.js";
import type { ChartSpec, DocSpec, SheetSpec, TableSpec } from "./spec.js";

export type Cell = string | number | null;
export type Bad = (why: string) => never;

export type Grid = {
  /** La hoja de Excel, si lo es: lleva fórmulas y gráficas que se corren con ella. */
  sheet: SheetSpec | null;
  width(): number;
  rows(): Cell[][];
  totals: boolean;
  get(col: number, row: number): unknown;
  set(col: number, row: number, v: Cell): void;
  insertRows(at: number, rows: Cell[][]): void;
  dropRow(at: number): void;
  insertCol(at: number, head: Record<string, unknown>, values: Cell[]): void;
  dropCol(at: number): void;
};

export function grid(p: Piece, bad: Bad): Grid {
  const node = p.node as Record<string, unknown>;
  if (p.kind !== "doc" && Array.isArray(node.columnas) && Array.isArray(node.filas)) return tableGrid(node as unknown as TableSpec, p.kind === "hoja" ? p.node : null);
  if (typeof node.grafica === "string" && Array.isArray(node.series) && node.series.every((s) => typeof s === "object")) {
    const c = node as unknown as ChartSpec;
    if (c.grafica === "dispersion" || c.grafica === "histograma") return bad("para cambiar los datos de esta gráfica usa poner con «series»");
    return chartGrid(c, bad);
  }
  return bad(`${label(p)} no tiene filas ni columnas`);
}

function tableGrid(t: TableSpec, sheet: SheetSpec | null): Grid {
  const width = () => t.columnas.length;
  const pad = (r: Cell[]) => {
    while (r.length < width()) r.push(null);
    return r;
  };
  return {
    sheet,
    width,
    rows: () => t.filas.map((r) => pad(r)),
    totals: t.totales ?? false,
    get: (c, r) => (r === 1 ? t.columnas[c - 1]?.titulo : t.filas[r - 2]?.[c - 1]),
    set: (c, r, v) => {
      if (r === 1) t.columnas[c - 1].titulo = String(v ?? "");
      else {
        while (t.filas.length < r - 1) t.filas.push([]);
        pad(t.filas[r - 2])[c - 1] = v;
      }
    },
    insertRows: (at, rows) => void t.filas.splice(at, 0, ...rows.map(pad)),
    dropRow: (at) => void t.filas.splice(at, 1),
    insertCol: (at, head, values) => {
      t.filas.forEach((r, i) => pad(r).splice(at, 0, values[i] ?? null));
      t.columnas.splice(at, 0, head as TableSpec["columnas"][number]);
    },
    dropCol: (at) => {
      t.columnas.splice(at, 1);
      t.filas.forEach((r) => r.splice(at, 1));
    },
  };
}

/** Los datos de una gráfica: A son las categorías y, desde B, una columna por serie. */
function chartGrid(c: ChartSpec, bad: Bad): Grid {
  const cats = (c.categorias ??= []);
  const num = (v: Cell) => (v === "" || v === null ? null : typeof v === "number" ? v : bad(`«${String(v).slice(0, 30)}» no es un número`));
  return {
    sheet: null,
    width: () => c.series.length + 1,
    rows: () => cats.map((k, i) => [k, ...c.series.map((s) => s.valores[i] ?? null)]),
    totals: false,
    get: (col, r) => (r === 1 ? (col === 1 ? "Categoría" : c.series[col - 2]?.nombre) : col === 1 ? cats[r - 2] : c.series[col - 2]?.valores[r - 2]),
    set: (col, r, v) => {
      if (r > cats.length + 1) bad("la celda cae fuera de los datos de la gráfica: agrega la fila primero");
      if (r === 1) {
        if (col > 1) c.series[col - 2].nombre = String(v ?? "");
      } else if (col === 1) cats[r - 2] = String(v ?? "");
      else c.series[col - 2].valores[r - 2] = num(v);
    },
    insertRows: (at, rows) => {
      cats.splice(at, 0, ...rows.map((r) => String(r[0] ?? "")));
      c.series.forEach((s, j) => s.valores.splice(at, 0, ...rows.map((r) => num(r[j + 1] ?? null))));
    },
    dropRow: (at) => {
      cats.splice(at, 1);
      c.series.forEach((s) => s.valores.splice(at, 1));
    },
    insertCol: (at, head, values) => void c.series.splice(Math.max(0, at - 1), 0, { nombre: String(head.titulo ?? ""), valores: cats.map((_, i) => num(values[i] ?? null)) }),
    dropCol: (at) => void (at === 0 ? bad("las categorías no se pueden quitar") : c.series.splice(at - 1, 1)),
  };
}

/** Corre fórmulas y gráficas de todo el libro cuando entran (n > 0) o salen (n < 0) filas o columnas de una hoja. */
export function shiftAll(spec: DocSpec, sheet: SheetSpec, axis: "row" | "col", at: number, n: number, bad: Bad) {
  const gone = (v: number) => n < 0 && v >= at && v < at - n;
  const to = (v: number) => (v >= at ? v + n : v);
  for (const h of spec.hojas ?? []) {
    const own = h === sheet;
    h.formulas = h.formulas?.flatMap((f) => {
      const m = /^([A-Z]+)(\d+)$/.exec(f.celda)!;
      let [col, row] = [colNumber(m[1]), Number(m[2])];
      const was = row;
      if (own && gone(axis === "row" ? row : col)) return [];
      if (own) [col, row] = axis === "row" ? [col, to(row)] : [to(col), row];
      const formula = shiftFormula(f.formula, { sheet: sheet.nombre, own, axis, at, n, ...(own ? { row: was } : {}) });
      if (formula === null) return bad(`la fórmula de ${f.celda} en «${h.nombre}» usa una celda que se quita: cámbiala primero`);
      return [{ celda: `${colLetter(col)}${row}`, formula }];
    });
    if (!h.formulas?.length) delete h.formulas;
    if (own && h.estilos) {
      h.estilos = h.estilos.flatMap((s) => {
        const areas = (cellAreas(s.celdas) ?? []).flatMap((a) => {
          const [from, end] = axis === "row" ? [a.r1, a.r2] : [a.c1, a.c2];
          if (end === Infinity) return [a];
          // El color de un estado también cubre lo que se agrega justo al final.
          const grows = n > 0 && (end >= at || (axis === "row" && s.valor !== undefined && end === at - 1 && end > from));
          const [x, y] = n > 0 ? [to(from), grows ? end + n : end] : [from >= at - n ? from + n : Math.min(from, at), end >= at - n ? end + n : Math.min(end, at - 1)];
          return y < x ? [] : [axis === "row" ? { ...a, r1: x, r2: y } : { ...a, c1: x, c2: y }];
        });
        return areas.length ? [{ ...s, celdas: areas.map(areaText).join(",") }] : [];
      });
      if (!h.estilos.length) delete h.estilos;
    }
    for (const g of h.graficas ?? []) {
      if (!(g.hoja ? same(g.hoja, sheet.nombre) : own)) continue;
      if (axis === "row") {
        if (g.desde && g.desde > at) g.desde = to(g.desde);
        if (g.hasta) g.hasta = n > 0 ? (g.hasta >= at - 1 ? g.hasta + n : g.hasta) : g.hasta >= at ? Math.max(at - 1, g.hasta + n) : g.hasta;
        continue;
      }
      const letter = (l: string) => colLetter(to(colNumber(l)));
      const keep = (ls: string[]) => ls.filter((l) => !gone(colNumber(l))).map(letter);
      if (gone(colNumber(g.categorias))) bad(`la gráfica «${g.titulo ?? ""}» usa esa columna como categorías: cámbiala o quítala primero`);
      g.categorias = letter(g.categorias);
      g.series = keep(g.series);
      if (!g.series.length) bad(`la gráfica «${g.titulo ?? ""}» se queda sin datos: quítala primero`);
      if (g.lineas) g.lineas = keep(g.lineas);
      if (g.segundoEje) g.segundoEje = keep(g.segundoEje);
    }
  }
}
