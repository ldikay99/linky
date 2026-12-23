/**
 * Agregar, borrar y dar formato a filas de una hoja con la forma que ya tiene, sin escribir nada: se mira la pestaña y se deduce
 * - qué filas son totales y cuáles encabezan un grupo (sus fórmulas suman las filas de abajo);
 * - de qué fila copia el formato y las fórmulas una fila nueva: la que más se le parece, nunca la de totales;
 * - en qué columnas el color depende del valor (los estados de un cronograma), y qué color lleva cada uno.
 * Nada depende de cómo se llamen las columnas ni los tipos de fila.
 */
import { columnName, parseCell, type SheetRead, type SheetReadRow } from "../../shared/puente.js";
import { boxes, copyFormula, endRanges } from "../documents/edit/refs.js";
import { expected } from "../errors.js";
import { placeRows, type PlanInsert } from "./plan.js";
import type { CellValue } from "./sheets.js";

type Row = SheetReadRow;
/** El formato de una celda: el de otra (`de`) y, encima, fondo, negrita o color de letra. */
export type Style = { de?: { f: number; c: number }; fondo?: string | null; negrita?: boolean; letra?: string };
export type Shape = {
  filas: Row[];
  por: Map<number, Row>;
  titulos: string[];
  pestana: string;
  /** Filas de totales, al final. */
  totales: Set<number>;
  /** Filas que encabezan un grupo: hasta dónde llega hoy el rango de sus fórmulas. */
  grupos: Map<number, number>;
  /** Columnas donde el color depende del valor. */
  codigos: Set<number>;
  /** Qué color lleva cada valor en esas columnas. */
  colores: Map<string, string>;
  /** Si se sabe cómo se ve cada celda (un Excel, o una hoja de Google con el puente nuevo). */
  seVe: boolean;
  ultima: number;
};

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
const raw = (r: Row, c: number) => r.v[c - 1] ?? "";
const filled = (r: Row, c: number) => raw(r, c) !== "" || Boolean(r.f[c]);
export const isBlank = (r: Row) => r.v.every((v) => v === "") && !Object.keys(r.f).length;
const look = (r: Row, c: number) => r.e?.[c] ?? "";
const seen = (r: Row, c: number) => {
  const v = raw(r, c);
  return r.t[c] ?? (typeof v === "object" ? v.fecha : String(v));
};
const fillOf = (l: string) => l.replace("*", "");
/** Lo que más se repite. */
function mode<T>(list: T[], key: (x: T) => string): string | undefined {
  const n = new Map<string, number>();
  for (const x of list) n.set(key(x), (n.get(key(x)) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
}
const isCode = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 100) || (typeof v === "string" && v.trim().length > 0 && v.trim().length <= 3);

const UNDER = " · ";
/**
 * Los títulos como los lee una persona: «Diciembre · S4» cuando encima hay grupos (los meses sobre las semanas). Un solo texto arriba
 * es el nombre de la tabla, no un grupo.
 */
export function titlesOf(r: Pick<SheetRead, "encabezados" | "arriba">): string[] {
  const up = (r.arriba ?? []).map((x) => x.trim());
  if (new Set(up.filter(Boolean)).size < 2) return r.encabezados;
  return r.encabezados.map((h, i) => (h.trim() && up[i] && up[i] !== h.trim() ? `${up[i]}${UNDER}${h.trim()}` : h));
}

export function shapeOf(r: Pick<SheetRead, "filas" | "encabezados" | "arriba" | "pestana" | "ultima" | "leyenda">, encabezado: number): Shape {
  const filas = r.filas.filter((x): x is Row => "h" in x && x.n > encabezado).sort((a, b) => a.n - b.n);
  const data = filas.filter((x) => !isBlank(x));
  const spans = (x: Row) => Object.values(x.f).flatMap((f) => boxes(f, r.pestana)).filter((b) => b.sheet === r.pestana && b.r0 !== null && b.r1 !== null) as Array<{ r0: number; r1: number }>;

  const totales = new Set<number>();
  const first = data[0]?.n ?? 0;
  for (const x of [...data].reverse()) {
    const above = x.n - first;
    const sums = above >= 2 && spans(x).some((b) => b.r1 < x.n && b.r1 - b.r0 >= 1 && b.r1 - b.r0 + 1 >= above * 0.5);
    const says = x.v.some((v) => typeof v === "string" && /^(gran )?(sub)?total(es)?\b/.test(plain(v)));
    if (!sums && !says) break;
    totales.add(x.n);
  }
  // Más de tres seguidas no son totales: es una columna que acumula.
  if (totales.size > 3) totales.clear();

  const grupos = new Map<number, number>();
  for (const x of data) {
    if (totales.has(x.n)) continue;
    const down = spans(x).filter((b) => b.r0 === x.n + 1);
    if (down.length) grupos.set(x.n, Math.max(...down.map((b) => b.r1)));
  }

  const body = data.filter((x) => !totales.has(x.n));
  const cols = Math.max(r.encabezados.length, ...filas.map((x) => x.v.length), 0);
  const ranges = (r.leyenda ?? []).map((l) => {
    const [a, b = a] = l.rango.split(":").map((x) => parseCell(x.replace(/\$/g, "")));
    return { ...l, a, b };
  });
  const seVe = filas.some((x) => x.e && Object.keys(x.e).length) || Boolean(r.leyenda?.length);
  const codigos = new Set<number>();
  const colores = new Map<string, string>();
  for (let c = 1; c <= cols; c++) {
    const lits = body.filter((x) => !x.f[c] && raw(x, c) !== "");
    if (body.some((x) => x.f[c]) || !lits.every((x) => isCode(raw(x, c))) || new Set(lits.map((x) => String(raw(x, c)))).size > 8) continue;
    if (ranges.some((l) => l.a && l.b && c >= l.a.c && c <= l.b.c)) {
      codigos.add(c);
      continue;
    }
    const withFill = lits.filter((x) => fillOf(look(x, c)));
    const empty = mode(body.filter((x) => !filled(x, c)), (x) => fillOf(look(x, c)));
    if (lits.length && withFill.length >= lits.length * 0.6 && mode(withFill, (x) => fillOf(look(x, c))) !== empty) codigos.add(c);
  }
  // Una semana nueva, todavía vacía, sigue a las que ya tienen colores.
  for (let c = 2; c <= cols; c++) if (codigos.has(c - 1) && !codigos.has(c) && r.encabezados[c - 1]?.trim() && !body.some((x) => filled(x, c))) codigos.add(c);

  const byValue = new Map<string, string[]>();
  for (const c of codigos) for (const x of body) if (raw(x, c) !== "" && fillOf(look(x, c))) byValue.set(String(raw(x, c)), [...(byValue.get(String(raw(x, c))) ?? []), fillOf(look(x, c))]);
  for (const [v, list] of byValue) colores.set(v, mode(list, (x) => x)!);
  if (codigos.size) for (const l of ranges) if (l.a && l.b && [...codigos].some((c) => c >= l.a!.c && c <= l.b!.c)) colores.set(l.valor, l.fondo);

  return { filas, por: new Map(filas.map((x) => [x.n, x])), titulos: titlesOf(r), pestana: r.pestana, totales, grupos, codigos, colores, seVe, ultima: data.at(-1)?.n ?? encabezado };
}

/** El nombre de un color, para decirlo sin códigos. */
export function colorName(hex: string): string {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.06) return l > 0.97 ? "blanco" : l < 0.12 ? "negro" : l > 0.85 ? "gris claro" : "gris";
  const h = (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  const name = h < 15 || h >= 340 ? "rojo" : h < 40 ? "naranja" : h < 68 ? "amarillo" : h < 170 ? "verde" : h < 200 ? "turquesa" : h < 255 ? "azul" : h < 295 ? "morado" : "rosado";
  return l > 0.8 ? `${name} claro` : name;
}
const BASIC: Record<string, string> = { gris: "BFBFBF", "gris claro": "EFEFEF", blanco: "FFFFFF", negro: "000000", rojo: "CC0000", naranja: "E69138", amarillo: "F1C232", verde: "38761D", turquesa: "45818E", azul: "1155CC", morado: "674EA7", rosado: "C27BA0", rosa: "C27BA0", celeste: "9FC5E8" };
/** El color que dijo la persona: su código o, por su nombre, el que ya usa la hoja y, si no lo usa, uno común. */
export function colorOf(said: string, s: Shape): string {
  const hex = /^#?([0-9a-f]{6})$/i.exec(said.trim())?.[1];
  if (hex) return hex.toUpperCase();
  const name = plain(said);
  const state = [...s.colores.values()].find((x) => colorName(x) === name);
  if (state) return state;
  const used = mode(s.filas.flatMap((r) => Object.values(r.e ?? {}).map(fillOf).filter((x) => x && colorName(x) === name)), (x) => x);
  const c = used ?? BASIC[name];
  if (!c) throw expected(`No conozco el color «${said.slice(0, 30)}»: di uno común (${Object.keys(BASIC).join(", ")}) o su código, como #B7B7B7.`, 400);
  return c;
}

/** Tramos seguidos de columnas: «A–K, M». */
const runs = (cols: number[]) => {
  const out: Array<[number, number]> = [];
  for (const c of [...cols].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && c === last[1] + 1) last[1] = c;
    else out.push([c, c]);
  }
  return out.map(([a, b]) => (a === b ? columnName(a) : `${columnName(a)}–${columnName(b)}`)).join(", ");
};
/** Cómo se ve una fila, sin los colores que dependen del valor: «gris en A–K, negrita». undefined: sin fondo ni negrita. */
export function describe(r: Row, s: Shape): string | undefined {
  const by = new Map<string, number[]>();
  let bold = 0;
  for (const [k, l] of Object.entries(r.e ?? {})) {
    const c = Number(k);
    if (l.includes("*") && filled(r, c)) bold++;
    if (fillOf(l) && !s.codigos.has(c)) by.set(fillOf(l), [...(by.get(fillOf(l)) ?? []), c]);
  }
  const text = r.v.filter((v, i) => v !== "" && !s.codigos.has(i + 1)).length;
  const parts = [...by].map(([hex, cols]) => `${colorName(hex)} en ${runs(cols)}`);
  if (bold && bold >= text / 2) parts.push("negrita");
  return parts.length ? parts.join(", ") : undefined;
}
/** Lo que el asistente necesita saber de la forma de la pestaña. */
export function shapeNotes(s: Shape): Record<string, unknown> {
  const odd = [
    ...[...s.grupos].filter(([g, r1]) => s.por.has(r1) && r1 > groupEnd(g, s)).map(([g, r1]) => `La fila ${g} suma hasta la ${r1}, pero su grupo termina en la ${groupEnd(g, s)}.`),
    ...shortTotals(s).map((t) => `${columnName(t.c)}${t.f} cuenta solo hasta la fila ${t.hasta}.`),
  ];
  return {
    ...(s.totales.size ? { filasDeTotales: [...s.totales].sort((a, b) => a - b) } : {}),
    ...(odd.length ? { formulasPorRevisar: odd.slice(0, 8) } : {}),
    ...(s.codigos.size && s.colores.size ? { colores: { columnas: runs([...s.codigos]), valores: Object.fromEntries([...s.colores].map(([v, hex]) => [v, colorName(hex)])) } } : {}),
  };
}

/** La forma de un texto: «1.23» → «9.9», «1.23.1» → «9.9.9». */
const pattern = (v: string) => plain(v).slice(0, 40).replace(/\d+/g, "9").replace(/\p{L}+/gu, "a");
/** La fila de la que una nueva copia el formato y las fórmulas: la que más se le parece y, entre iguales, la más cercana. */
export function modelFor(values: Map<number, unknown>, at: number, s: Shape): { fila: Row; parecido: number } | null {
  const all = s.filas.filter((r) => !isBlank(r) && !s.totales.has(r.n));
  if (!all.length) return null;
  const distance = (r: Row) => (r.n < at ? at - r.n : r.n - at + 1.5);
  const given = [...values].filter(([c, v]) => v !== null && v !== undefined && v !== "" && !s.codigos.has(c));
  if (!given.length) {
    const rows = all.filter((r) => !s.grupos.has(r.n));
    return { fila: (rows.length ? rows : all).reduce((a, b) => (distance(b) < distance(a) ? b : a)), parecido: 0 };
  }
  const score = (r: Row) =>
    given.reduce((n, [c, v]) => {
      const x = seen(r, c);
      if (!x) return n - (typeof v === "string" ? 0.5 : 0);
      if (typeof v === "string" && plain(x) === plain(v)) return n + 3;
      return n + (pattern(x) === pattern(String(v)) ? 1 : 0);
    }, 0);
  const scored = all.map((r) => ({ r, n: score(r) }));
  const best = Math.max(...scored.map((x) => x.n));
  // Una fila a la que alguien le quitó las fórmulas no sirve de modelo si las demás iguales las tienen.
  const same = scored.filter((x) => x.n >= best - 1.5).map((x) => x.r);
  const formulas = (r: Row) => Object.keys(r.f).join();
  const usual = mode(same, formulas);
  return { fila: same.filter((r) => formulas(r) === usual).reduce((a, b) => (distance(b) < distance(a) ? b : a)), parecido: best };
}

const sameKind = (r: Row, model: Row, s: Shape) => s.grupos.has(r.n) === s.grupos.has(model.n) && [1, 2, 3, 4].every((c) => look(r, c) === look(model, c));
/** De dónde sale el formato de una celda cuyo color depende del valor: otra con ese mismo valor. null: no hay de dónde. */
export function colorFrom(c: number, v: unknown, model: Row, s: Shape): Style | null {
  if (!s.seVe || !s.codigos.has(c)) return null;
  const empty = v === undefined || v === null || v === "";
  const body = s.filas.filter((r) => !isBlank(r) && !s.totales.has(r.n));
  const hit = (r: Row, k: number) => (empty ? !filled(r, k) : !r.f[k] && String(raw(r, k)) === String(v));
  const kin = body.filter((r) => sameKind(r, model, s));
  const cells = (rows: Row[], cols: number[]) => cols.flatMap((k) => rows.filter((r) => hit(r, k)).map((r) => ({ r, k })));
  const others = [...s.codigos].filter((k) => k !== c);
  const groups = [cells(kin, [c]), cells(kin, others), ...(empty ? [] : [cells(body, [c, ...others])])];
  const color = empty ? undefined : s.colores.get(String(v));
  const near = (list: Array<{ r: Row; k: number }>) => {
    const usual = color && list.some((x) => fillOf(look(x.r, x.k)) === color) ? undefined : mode(list, (x) => look(x.r, x.k));
    const ok = list.filter((x) => (usual === undefined ? fillOf(look(x.r, x.k)) === color : look(x.r, x.k) === usual));
    return ok.reduce((a, b) => (Math.abs(b.r.n - model.n) + Math.abs(b.k - c) < Math.abs(a.r.n - model.n) + Math.abs(a.k - c) ? b : a));
  };
  const right = color ? groups.find((g) => g.some((x) => fillOf(look(x.r, x.k)) === color)) : undefined;
  const pick = right ?? (color ? undefined : groups.find((g) => g.length));
  if (pick) {
    const x = near(pick);
    return { de: { f: x.r.n, c: x.k } };
  }
  return color ? { fondo: color } : null;
}
/** El fondo con el que queda una celda. */
export function lookOf(st: Style, now: { f: number; c: number }, s: Shape): string {
  const base = look(s.por.get((st.de ?? now).f) ?? ({} as Row), (st.de ?? now).c);
  const fill = st.fondo === undefined ? fillOf(base) : (st.fondo ?? "");
  const bold = st.negrita === undefined ? base.includes("*") : st.negrita;
  return `${fill === "FFFFFF" ? "" : fill}${bold ? "*" : ""}`;
}

/**
 * Lo escrito, con el tipo que usa esa columna: en una columna de textos, «1.23» es un texto y no el número 1,23 (que con formato de
 * porcentaje se vería 123 %); «50 %», un número si la columna lleva porcentajes; «21/12/2026», una fecha si lleva fechas.
 */
export function typedLike(c: number, v: unknown, near: number, s: Shape, parse: (v: unknown) => CellValue): CellValue {
  if (typeof v === "string" && /^'\S/.test(v)) return { tipo: "texto", valor: v.slice(1) };
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return parse(v);
  const rows = s.filas.filter((r) => r.n !== near && raw(r, c) !== "" && !r.f[c] && !s.totales.has(r.n)).sort((a, b) => Math.abs(a.n - near) - Math.abs(b.n - near)).slice(0, 12);
  const kind = mode(rows, (r) => typeof raw(r, c));
  const text = String(v).trim();
  if (kind === "string" && rows.some((r) => typeof raw(r, c) === "string" && /^[\d.,]+$/.test(String(raw(r, c)).trim())) && /^-?[\d.,]+$/.test(text)) return { tipo: "texto", valor: text };
  const day = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (kind === "object" && day) return parse(`${day[3]}-${day[2].padStart(2, "0")}-${day[1].padStart(2, "0")}`);
  const pct = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(text);
  if (pct && kind === "number") return { tipo: "numero", valor: Number(pct[1].replace(",", ".")) / 100 };
  return parse(v);
}

/** La columna que dice `name`: su letra o su título. Un título repetido (las semanas de cada mes) no dice cuál es. */
export function columnOf(name: string, titulos: string[], max: number): number {
  const t = name.trim();
  const same = (x: string) => plain(x) === plain(t) || (x.includes(UNDER) && plain(x.slice(x.indexOf(UNDER) + UNDER.length)) === plain(t));
  const hits = titulos.flatMap((x, i) => (x.trim() && same(x) ? [i + 1] : []));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw expected(`Hay varias columnas «${t}» (${hits.map(columnName).join(", ")}): usa la letra.`, 400);
  const at = /^[A-Za-z]{1,3}$/.test(t) ? parseCell(`${t}1`) : null;
  if (at && at.c <= max) return at.c;
  throw expected(`La pestaña no tiene una columna «${t.slice(0, 60)}». Las que hay: ${titulos.flatMap((x, i) => (x.trim() ? [`${columnName(i + 1)} ${x.trim()}`] : [])).slice(0, 40).join(", ")}.`, 400);
}

/**
 * Los grupos de arriba cuyas fórmulas llegan más allá de su última fila: al agregar filas en `despues + 1` sumarían las de otro grupo.
 * Devuelve sus fórmulas terminando donde termina el grupo.
 */
export function trimGroups(despues: number, s: Shape): Array<{ f: number; c: number; formula: string }> {
  const out: Array<{ f: number; c: number; formula: string }> = [];
  for (const [g, r1] of s.grupos) {
    if (g > despues || r1 <= despues) continue;
    const last = groupEnd(g, s);
    if (r1 <= last) continue;
    for (const [c, f] of Object.entries(s.por.get(g)!.f)) {
      const next = endRanges(f, s.pestana, g + 1, last);
      if (next !== f) out.push({ f: g, c: Number(c), formula: next });
    }
  }
  return out;
}
/** La última fila de un grupo: hasta el siguiente encabezado, los totales o una fila vacía. */
export function groupEnd(g: number, s: Shape): number {
  let n = g;
  while (s.por.has(n + 1) && !isBlank(s.por.get(n + 1)!) && !s.grupos.has(n + 1) && !s.totales.has(n + 1)) n++;
  return Math.max(n, g + 1);
}
/** Los totales que hoy no llegan hasta la última fila de datos: lo que se agrega al final tampoco entraría. */
export function shortTotals(s: Shape): Array<{ f: number; c: number; formula: string; hasta: number }> {
  const last = Math.max(0, ...s.filas.filter((r) => !isBlank(r) && !s.totales.has(r.n)).map((r) => r.n));
  return [...s.totales].flatMap((t) =>
    Object.entries(s.por.get(t)!.f).flatMap(([c, f]) => {
      const ends = boxes(f, s.pestana).filter((b) => b.sheet === s.pestana && b.r1 !== null && b.r1! > b.r0!).map((b) => b.r1!);
      const hasta = Math.max(0, ...ends);
      return ends.length && hasta < last ? [{ f: t, c: Number(c), formula: f, hasta }] : [];
    }),
  );
}

// ------------------------------------------------------------------------------------------------- armar el cambio
export type NewRowsAsk = { antes?: number; despues?: number; filas: Array<{ como?: number; valores: Record<string, unknown> }> };
export type FormatAsk = { celdas: string; como?: string; segunValor?: boolean; fondo?: string | null; negrita?: boolean; letra?: string };
export type ShapeAsk = { cambios: Array<{ celda: string; valor?: unknown; formula?: string }>; insertar?: NewRowsAsk[]; borrar?: number[]; formato?: FormatAsk[]; formulas?: boolean };
/** `auto`: lo puso Linky para respetar la forma de la hoja (fórmulas de la fila modelo, grupos): se muestra en la línea de su fila. */
export type ShapedCell = { celda: string; valor?: unknown; formula?: string; exacto?: CellValue; auto?: true; nota?: string };
export type CellStyle = Style & { f: number; c: number; /** Cómo se veía, para poder deshacerlo. */ antes: string };
export type Shaped = { cambios: ShapedCell[]; insertar: PlanInsert[]; borrar: number[]; estilos: CellStyle[]; lineas: string[]; avisos: string[] };

const MAX_NEW = 100, MAX_STYLED = 3_000;
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace("#", String(n)));
const sayValue = (v: CellValue) => (typeof v.valor === "object" ? v.valor.fecha : typeof v.valor === "number" ? String(v.valor).replace(".", ",") : String(v.valor));

/** Lo que pidió la persona, con la forma que ya tiene la hoja. `clave`: la columna que dice de quién es cada fila y su nombre. */
export function arrange(q: ShapeAsk, s: Shape, parse: (v: unknown) => CellValue, o: { encabezado: number; clave?: { c: number; valor: string }; /** Una fórmula escrita por la persona, como la entiende la hoja. */ formula?: (raw: string) => string }): Shaped {
  const cols = Math.max(s.titulos.length, ...s.filas.map((r) => r.v.length), 0);
  const cambios: ShapedCell[] = [], lineas: string[] = [], avisos: string[] = [];
  const styles = new Map<string, CellStyle>();
  const styled = (f: number, c: number, st: Style) => {
    const antes = look(s.por.get(f) ?? ({} as Row), c);
    styles.set(`${f}:${c}`, { ...st, f, c, antes });
  };
  const title = (c: number) => s.titulos[c - 1]?.trim();

  /** Una fila nueva (o vacía que se llena): su modelo, sus valores con el tipo de cada columna y el formato de cada celda. */
  type Made = { model: Row; group: boolean; values: Map<number, CellValue>; own: Record<string, string>; styles: Map<number, Style>; line: string; blank: boolean };
  const make = (given: Map<number, unknown>, como: number | undefined, at: number): Made | null => {
    if (o.clave) {
      // De una hoja compartida por filas, la persona solo agrega las suyas.
      const de = given.get(o.clave.c);
      if (de !== undefined && de !== null && de !== "" && plain(String(de)) !== plain(o.clave.valor)) throw expected(`Solo puedes agregar filas de «${o.clave.valor}».`, 403);
      given.set(o.clave.c, o.clave.valor);
    }
    const asked = como === undefined ? undefined : (s.por.get(como) ?? null);
    if (asked === null || (asked && isBlank(asked))) throw expected(`La fila ${como} no tiene datos tuyos: elige otra de la que copiar el formato.`, 400);
    const found = asked ? { fila: asked, parecido: 9 } : modelFor(given, at, s);
    if (!found) return null;
    const model = found.fila;
    const blank = ![...given.values()].some((v) => v !== null && v !== undefined && v !== "");
    const values = new Map<number, CellValue>(), own: Record<string, string> = {}, look2 = new Map<number, Style>();
    for (const [c, v] of given) {
      if (typeof v === "string" && v.trim().startsWith("=")) {
        if (!q.formulas) throw expected(`${columnName(c)}: una fórmula solo se escribe si la persona la pidió.`, 400);
        own[c] = o.formula ? o.formula(v) : v.trim();
        continue;
      }
      if (model.f[c]) continue; // la calcula la fórmula de su columna
      const x = typedLike(c, v, model.n + 0.5, s, parse);
      if (x.tipo !== "vacio") values.set(c, x);
    }
    for (const c of s.codigos) {
      const st = colorFrom(c, values.get(c)?.valor, model, s);
      if (st && !(st.de && st.de.f === model.n && st.de.c === c && st.fondo === undefined)) look2.set(c, st);
    }
    const formulas = blank ? [] : Object.keys(model.f).map(Number).filter((c) => !own[c]);
    const said = [...values].sort(([a], [b]) => a - b).map(([c, v]) => {
      const color = s.codigos.has(c) ? s.colores.get(String(v.valor)) : undefined;
      return `${title(c) || columnName(c)}${s.codigos.has(c) ? ` (${columnName(c)})` : ""}: ${sayValue(v)}${color ? ` en ${colorName(color)}` : ""}`;
    });
    for (const [c, f] of Object.entries(own)) said.push(`${title(Number(c)) || columnName(Number(c))}: fórmula ${f}`);
    const how = s.seVe ? describe(model, s) : undefined;
    const line = `${blank ? "en blanco" : said.join(" · ")} — formato de la fila ${model.n}${how ? ` (${how})` : ""}${formulas.length ? `, con sus fórmulas en ${runs(formulas)}` : ""}`;
    return { model, group: s.grupos.has(model.n), values, own, styles: look2, line, blank };
  };
  /** Cuántas filas de su grupo tiene debajo cada encabezado nuevo. */
  const children = (rows: Made[]) => rows.map((r, i) => {
    if (!r.group) return undefined;
    const next = rows.findIndex((x, k) => k > i && x.group);
    return (next < 0 ? rows.length : next) - i - 1;
  });

  // ---- celdas sueltas y filas vacías que se llenan
  const byRow = new Map<number, Map<number, { valor?: unknown; formula?: string }>>();
  for (const x of q.cambios) {
    const at = parseCell(String(x.celda ?? ""));
    if (!at) {
      cambios.push(x);
      continue;
    }
    byRow.set(at.f, (byRow.get(at.f) ?? new Map()).set(at.c, x));
  }
  const rows = [...byRow.keys()].sort((a, b) => a - b);
  const blanks: number[] = [];
  for (const f of rows) {
    const cells = byRow.get(f)!, row = s.por.get(f);
    const some = [...cells.values()].filter((x) => x.valor !== null && x.valor !== undefined && x.valor !== "").length;
    if (f > o.encabezado && (row ? isBlank(row) : true) && some >= 2 && ![...cells.values()].some((x) => x.formula)) {
      blanks.push(f);
      continue;
    }
    for (const [c, x] of cells) {
      const celda = `${columnName(c)}${f}`;
      if (x.formula || !row || (typeof x.valor === "string" && x.valor.trim().startsWith("="))) {
        cambios.push({ celda, ...x });
        continue;
      }
      const v = typedLike(c, x.valor, f, s, parse);
      const st = s.codigos.has(c) && !row.f[c] ? colorFrom(c, v.valor, row, s) : null;
      const to = st ? fillOf(lookOf(st, { f, c }, s)) : "";
      if (st && to !== fillOf(look(row, c))) styled(f, c, st);
      const color = s.codigos.has(c) && v.tipo !== "vacio" ? s.colores.get(String(v.valor)) : undefined;
      cambios.push({ celda, exacto: v, ...(color ? { nota: `en ${colorName(color)}` } : {}) });
    }
  }
  const filling = blanks.map((f) => ({ f, made: make(new Map([...byRow.get(f)!].map(([c, x]) => [c, x.valor])), undefined, f) }));
  for (let i = 0; i < filling.length; ) {
    let j = i + 1;
    while (j < filling.length && filling[j].f === filling[j - 1].f + 1) j++;
    const run = filling.slice(i, j);
    i = j;
    const like = run.every((x) => x.made && modelFor(new Map([...byRow.get(x.f)!].map(([c, y]) => [c, y.valor])), x.f, s)!.parecido >= 1);
    if (!like) {
      // Nada en la hoja se le parece: se escribe tal cual.
      for (const x of run) for (const [c, y] of byRow.get(x.f)!) cambios.push({ celda: `${columnName(c)}${x.f}`, exacto: typedLike(c, y.valor, x.f, s, parse) });
      continue;
    }
    const hijos = children(run.map((x) => x.made!));
    run.forEach(({ f, made }, k) => {
      const m = made!;
      for (const [c, v] of m.values) cambios.push({ celda: `${columnName(c)}${f}`, exacto: v, auto: true });
      for (const [c, x] of Object.entries(m.model.f)) {
        const copy = copyFormula(x, f - m.model.n, 0);
        cambios.push({ celda: `${columnName(Number(c))}${f}`, exacto: { tipo: "formula", valor: hijos[k] === undefined ? copy : endRanges(copy, s.pestana, f + 1, f + Math.max(1, hijos[k]!)) }, auto: true });
      }
      if (s.seVe) for (let c = 1; c <= cols; c++) styled(f, c, m.styles.get(c) ?? { de: { f: m.model.n, c } });
      lineas.push(`Fila ${f} (estaba vacía): ${m.line}`);
    });
  }

  // ---- filas nuevas
  const groups: Array<{ despues: number; filas: Made[] }> = [];
  const lastRow = Math.max(o.encabezado, ...s.filas.filter((r) => !isBlank(r) && !s.totales.has(r.n)).map((r) => r.n));
  for (const x of q.insertar ?? []) {
    const despues = x.despues ?? (x.antes !== undefined ? x.antes - 1 : lastRow);
    if (!Number.isInteger(despues) || despues < o.encabezado || !x.filas.length) throw expected("Di dónde van las filas nuevas (antes o después de qué fila de datos) y cuántas son.", 400);
    const filas = x.filas.map((r) => {
      const given = new Map<number, unknown>();
      for (const [name, v] of Object.entries(r.valores)) given.set(columnOf(name, s.titulos, cols), v);
      const made = make(given, r.como, despues + 1);
      if (!made) throw expected("La pestaña no tiene ninguna fila con datos de la que copiar el formato.", 409);
      return made;
    });
    groups.push({ despues, filas });
  }
  if (groups.reduce((n, g) => n + g.filas.length, 0) > MAX_NEW) throw expected(`Son demasiadas filas nuevas: agrega hasta ${MAX_NEW} a la vez.`, 400);
  const trimmed = new Map<string, { f: number; c: number; formula: string }>();
  const inserts: Array<PlanInsert & { made: Made[] }> = [];
  const byPlace = new Map<number, Made[]>();
  for (const g of groups) byPlace.set(g.despues, [...(byPlace.get(g.despues) ?? []), ...g.filas]);
  for (const [despues, filas] of [...byPlace].sort((a, b) => b[0] - a[0])) {
    for (const t of trimGroups(despues, s)) trimmed.set(`${t.f}:${t.c}`, t);
    // Lo que va antes del primer encabezado nuevo es del grupo de arriba y entra en su suma; lo demás, no.
    const split = filas.findIndex((r) => r.group);
    const above = Math.max(0, ...[...s.grupos.keys()].filter((g) => g <= despues));
    const parts = split < 0 ? [{ own: false, rows: filas }] : [{ own: true, rows: filas.slice(split) }, ...(split ? [{ own: false, rows: filas.slice(0, split) }] : [])];
    for (const p of parts) {
      const hijos = children(p.rows);
      inserts.push({
        despues,
        ...(p.own && above ? { crecer: above + 1 } : {}),
        extender: [],
        made: p.rows,
        filas: p.rows.map((m, i) => ({
          como: m.model.n,
          comoAhora: m.model.n,
          valores: Object.fromEntries([...m.values].map(([c, v]) => [String(c), v])),
          formulas: m.own,
          propias: true as const,
          ...(Object.keys(m.own).length ? { pedidas: Object.keys(m.own).map(Number) } : {}),
          ...(m.blank ? { vacia: true as const } : {}),
          ...(m.styles.size ? { estilos: Object.fromEntries([...m.styles].map(([c, st]) => [String(c), { ...st, ...(st.de ? { de: { ...st.de } } : {}) }])) } : {}),
          ...(hijos[i] ? { hijos: hijos[i] } : {}),
        })),
      });
    }
    let n = despues + 1;
    const below = [...byPlace].filter(([d]) => d < despues).reduce((k, [, x]) => k + x.length, 0);
    lineas.push(plural(filas.length, `Fila nueva después de la ${despues}:`, `# filas nuevas después de la ${despues}:`));
    for (const m of filas) lineas.push(`Fila ${n++ + below}: ${m.line}`);
  }
  const touched = new Set(cambios.map((x) => x.celda));
  for (const t of trimmed.values()) {
    const celda = `${columnName(t.c)}${t.f}`;
    if (touched.has(celda)) continue;
    cambios.push({ celda, exacto: { tipo: "formula", valor: t.formula }, auto: true });
    lineas.push(`${celda}: su fórmula llegaba más allá de su grupo e iba a sumar las filas nuevas; queda ${t.formula}`);
  }
  if (inserts.length) for (const t of shortTotals(s)) avisos.push(`${columnName(t.c)}${t.f} (${t.formula}) solo cuenta hasta la fila ${t.hasta}: no incluye las últimas filas. Si la persona quiere, se corrige esa fórmula.`);

  // ---- filas que se borran
  const borrar = [...new Set((q.borrar ?? []).map(Number))].sort((a, b) => b - a);
  if (borrar.some((f) => !Number.isInteger(f) || f <= o.encabezado)) throw expected("Para borrar filas, di sus números; los títulos no se borran.", 400);
  if (borrar.length > MAX_NEW) throw expected(`Son demasiadas filas: borra hasta ${MAX_NEW} a la vez.`, 400);
  if (borrar.length) {
    lineas.push(plural(borrar.length, "Se borra 1 fila (las de abajo suben):", "Se borran # filas (las de abajo suben):"));
    for (const f of [...borrar].reverse()) {
      const row = s.por.get(f);
      const what = row ? row.v.map((v, i) => (v !== "" && !s.codigos.has(i + 1) && !row.f[i + 1] ? seen(row, i + 1) : "")).filter(Boolean).slice(0, 4).map((x) => x.slice(0, 70)).join(" · ") : "";
      lineas.push(`Fila ${f}: ${what || "vacía"}`);
      if (s.totales.has(f)) avisos.push(`La fila ${f} es la de totales.`);
    }
    if (cambios.some((x) => borrar.includes(parseCell(x.celda)?.f ?? 0))) throw expected("Una fila no se puede cambiar y borrar en la misma vista previa.", 400);
  }

  // ---- formato pedido
  const written = new Map(cambios.flatMap((x) => (x.exacto ? [[x.celda, x.exacto] as const] : [])));
  for (const x of q.formato ?? []) {
    const [a, b = a] = String(x.celdas ?? "").replace(/\$/g, "").trim().split(":");
    const corner = (t: string, end: boolean) => (/^\d+$/.test(t.trim()) ? { f: Number(t), c: end ? cols : 1 } : parseCell(t.trim()));
    const p = corner(a, false), z = corner(b, true);
    if (!p || !z || z.f < p.f || z.c < p.c) throw expected(`«${String(x.celdas).slice(0, 30)}» no son celdas: usa A156:K156, D12 o 156 para toda la fila.`, 400);
    if (p.f <= o.encabezado) throw expected("El formato de los títulos no se cambia.", 403);
    if ((z.f - p.f + 1) * (z.c - p.c + 1) > MAX_STYLED) throw expected("Son demasiadas celdas para darles formato de una vez.", 400);
    const from = x.como === undefined || x.como === "" ? null : corner(String(x.como).replace(/\$/g, "").split(":")[0], false);
    if (x.como && !from) throw expected(`«${String(x.como).slice(0, 30)}» no es una celda ni una fila de la que copiar el formato.`, 400);
    const more: Style = { ...(x.fondo === undefined ? {} : { fondo: x.fondo === null || x.fondo === "" || plain(x.fondo) === "ninguno" ? null : colorOf(x.fondo, s) }), ...(typeof x.negrita === "boolean" ? { negrita: x.negrita } : {}), ...(x.letra ? { letra: colorOf(x.letra, s) } : {}) };
    if (!from && !x.segunValor && !Object.keys(more).length) throw expected("Di qué formato: como otra fila o celda, según el valor, fondo, negrita o color de letra.", 400);
    let n = 0;
    for (let f = p.f; f <= z.f; f++) {
      if (borrar.includes(f)) continue;
      for (let c = p.c; c <= z.c; c++) {
        const row = s.por.get(f);
        const model = from ? s.por.get(from.f) : row;
        const byValue = (from || x.segunValor) && model && row && s.codigos.has(c) ? colorFrom(c, row.f[c] ? undefined : (written.get(`${columnName(c)}${f}`)?.valor ?? raw(row, c)), isBlank(model) ? row : model, s) : null;
        if (x.segunValor && !byValue) continue;
        const st: Style = { ...(byValue ?? (from ? { de: { f: from.f, c: from.c === p.c || (from.c === 1 && /^\d+$/.test(String(x.como).trim())) ? c : from.c + c - p.c } } : {})), ...more };
        if (x.segunValor && lookOf(st, { f, c }, s) === look(row!, c)) continue;
        styled(f, c, st);
        n++;
      }
    }
    if (!n) throw expected("Esas celdas ya tienen ese formato.", 409);
    const model = from ? s.por.get(from.f) : undefined;
    const says = [from && `como ${/^\d+$/.test(String(x.como).trim()) ? `la fila ${from.f}` : `${columnName(from.c)}${from.f}`}${model && describe(model, s) ? ` (${describe(model, s)})` : ""}`, x.segunValor && `el color de cada valor (${[...s.colores].map(([v, h]) => `${v} ${colorName(h)}`).join(", ")})`, more.fondo === null ? "sin fondo" : more.fondo && `fondo ${colorName(more.fondo)}`, more.negrita === true && "negrita", more.negrita === false && "sin negrita", more.letra && `letra ${colorName(more.letra)}`].filter(Boolean);
    lineas.push(`Formato de ${String(x.celdas).trim()}${x.segunValor ? ` (${plural(n, "1 celda", "# celdas")})` : ""}: ${says.join(", ")}`);
  }
  const estilos = [...styles.values()].filter((x) => !borrar.includes(x.f));
  const insertar = inserts.map(({ made: _made, ...x }) => x);
  placeRows(s.filas, insertar, s.pestana);
  return { cambios, insertar, borrar, estilos, lineas, avisos };
}
