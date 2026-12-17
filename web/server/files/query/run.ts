/**
 * Una consulta sobre todas las filas de una hoja: filtrar, cruzar con otra, agrupar, calcular, ordenar y mostrar. Corre en el hilo
 * aislado; al asistente solo vuelve el resultado, con cuántas filas se revisaron.
 */
import { Rejected } from "../extract/types.ts";
import { fold, letters, parseDate, parseNumber, toTable, type Column, type Raw, type Table, type Value } from "./table.ts";

export const FILTERS = ["igual", "distinto", "contiene", "no_contiene", "empieza", "termina", "mayor", "mayor_igual", "menor", "menor_igual", "entre", "en", "vacio", "no_vacio"] as const;
export const CALCS = ["suma", "cuenta", "unicos", "promedio", "mediana", "minimo", "maximo"] as const;
export const PERIODS = ["dia", "semana", "mes", "trimestre", "año"] as const;
export const JOINS = ["todas", "con_pareja", "sin_pareja"] as const;

export type Filter = { columna: string; es: (typeof FILTERS)[number]; valor?: string | number; valores?: Array<string | number> };
export type Query = {
  hoja?: string;
  encabezado?: number;
  columnas?: string[];
  filtros?: Filter[];
  cualquiera?: boolean;
  nuevas?: Array<{ nombre: string; expresion: string }>;
  agrupar?: Array<{ columna: string; por?: (typeof PERIODS)[number] }>;
  calcular?: Array<{ operacion: (typeof CALCS)[number]; columna?: string; nombre?: string; filtros?: Filter[] }>;
  ordenar?: Array<{ columna: string; sentido?: "asc" | "desc" }>;
  limite?: number;
  desde?: number;
  totales?: boolean;
  cruzar?: { hoja?: string; encabezado?: number; columna: string; con: string; traer?: string[]; tipo?: (typeof JOINS)[number] };
};

/** Un error que el asistente puede corregir: dice qué columnas u hojas hay. */
export class QueryError extends Error {}

const MAX_SHOWN = 200;
/** Lo que vuelve al asistente nunca pasa de aquí. */
const MAX_CHARS = 14_000;

const pick = <T extends { nombre: string }>(list: T[], wanted: string, what: string): number => {
  const w = fold(wanted);
  const names = list.map((c) => fold(c.nombre));
  let i = names.indexOf(w);
  if (i < 0 && /^[a-z]{1,2}$/i.test(wanted)) i = list.findIndex((_, k) => letters(k) === wanted.toUpperCase());
  if (i < 0) {
    const near = names.flatMap((n, k) => (n.includes(w) || (n && w.includes(n)) ? [k] : []));
    if (near.length === 1) i = near[0];
  }
  if (i < 0) throw new QueryError(`No hay ${what} «${wanted}». Hay: ${list.slice(0, 80).map((c) => c.nombre).join(" | ")}.`);
  return i;
};

export function sheetOf(raws: Raw[], wanted: string | undefined): Raw {
  if (!raws.length) throw new Rejected("damaged", "sin hojas");
  if (wanted) return raws[pick(raws.map((r) => ({ nombre: r.name })), wanted, "una hoja llamada")];
  // Sin decir cuál: la que tiene más filas con datos.
  return raws.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
}

// ---------------------------------------------------------------- valores

const iso = (d: Date) => {
  const s = d.toISOString();
  return s.endsWith("T00:00:00.000Z") ? s.slice(0, 10) : s.slice(0, 16).replace("T", " ");
};
/** Las sumas de decimales dejan restos (0,30000000000000004): se redondean donde ya no son datos. */
const tidy = (n: number) => (Number.isInteger(n) ? n : Number(n.toPrecision(13)));
const show = (v: Value): string | number | boolean | null => (v instanceof Date ? iso(v) : typeof v === "number" ? tidy(v) : typeof v === "string" && v.length > 300 ? `${v.slice(0, 300)}…` : v);
const rank = (v: Value) => (v === null ? 3 : typeof v === "number" ? 0 : v instanceof Date ? 1 : 2);
const compare = (a: Value, b: Value): number => {
  const [x, y] = [rank(a), rank(b)];
  if (x !== y) return x - y;
  if (x === 0) return (a as number) - (b as number);
  if (x === 1) return (a as Date).getTime() - (b as Date).getTime();
  return x === 2 ? String(a).localeCompare(String(b), "es", { numeric: true, sensitivity: "base" }) : 0;
};
const keyOf = (v: Value) => (v === null ? "" : v instanceof Date ? iso(v) : typeof v === "number" ? String(tidy(v)) : fold(String(v)));

/** Un período («2026», «2026-03», «2026-03-05») como el tramo que cubre. */
function period(s: string): [number, number] | null {
  const m = /^(\d{4})(?:-(\d{1,2}))?$/.exec(s.trim());
  if (m) return m[2] ? [Date.UTC(Number(m[1]), Number(m[2]) - 1, 1), Date.UTC(Number(m[1]), Number(m[2]), 1) - 1] : [Date.UTC(Number(m[1]), 0, 1), Date.UTC(Number(m[1]) + 1, 0, 1) - 1];
  const d = parseDate(s);
  return d ? [d.getTime(), /:\d\d/.test(s) ? d.getTime() : d.getTime() + 86_399_999] : null;
}

function matcher(f: Filter, columns: Column[]): (r: Value[]) => boolean {
  const c = pick(columns, f.columna, "una columna llamada");
  const col = columns[c];
  if (!(FILTERS as readonly string[]).includes(f.es)) throw new QueryError(`«es» debe ser ${FILTERS.join(", ")}.`);
  if (f.es === "vacio") return (r) => r[c] === null;
  if (f.es === "no_vacio") return (r) => r[c] !== null;
  const given = f.es === "entre" || f.es === "en" ? (f.valores ?? (f.valor === undefined ? [] : String(f.valor).split(/\s*;\s*/))) : [f.valor ?? f.valores?.[0] ?? ""];
  if (!given.length || (f.es === "entre" && given.length < 2)) throw new QueryError(`El filtro de «${col.nombre}» necesita «valores».`);
  const texts = given.map((v) => fold(String(v)));
  const textual = /contiene|empieza|termina/.test(f.es);

  if (!textual && col.kind === "numero") {
    // Punto decimal y sin miles, como se pide; si no, como se escribe en español.
    const nums = given.map((v) => (typeof v === "number" ? v : Number.isFinite(Number(v)) && String(v).trim() ? Number(v) : parseNumber(String(v), ",")));
    if (nums.every((n) => n !== null)) return numeric(nums as number[], (r) => (typeof r[c] === "number" ? (r[c] as number) : null), f.es);
    if (/mayor|menor|entre/.test(f.es)) throw new QueryError(`«${col.nombre}» es de números y «${given.join(", ")}» no lo es.`);
  }
  if (!textual && col.kind === "fecha") {
    const spans = given.map((v) => period(String(v)));
    if (spans.some((s) => !s)) throw new QueryError(`«${col.nombre}» es de fechas: escribe el valor como AAAA-MM-DD, AAAA-MM o AAAA.`);
    const list = spans as Array<[number, number]>;
    const t = (r: Value[]) => (r[c] instanceof Date ? (r[c] as Date).getTime() : null);
    const inside = (v: number, [a, b]: [number, number]) => v >= a && v <= b;
    return (r) => {
      const v = t(r);
      if (v === null) return false;
      switch (f.es) {
        case "igual": return inside(v, list[0]);
        case "distinto": return !inside(v, list[0]);
        case "en": return list.some((s) => inside(v, s));
        case "mayor": return v > list[0][1];
        case "mayor_igual": return v >= list[0][0];
        case "menor": return v < list[0][0];
        case "menor_igual": return v <= list[0][1];
        default: return v >= list[0][0] && v <= list[1][1];
      }
    };
  }
  const text = (r: Value[]) => {
    const v = r[c];
    return v === null ? null : col.kind === "si_no" ? (v ? "si" : "no") : v instanceof Date ? iso(v) : fold(String(v));
  };
  const yes = (s: string) => (col.kind === "si_no" ? (/^(si|true|verdadero|1|yes)$/.test(s) ? "si" : "no") : s);
  const want = texts.map(yes);
  return (r) => {
    const v = text(r);
    if (v === null) return f.es === "distinto" || f.es === "no_contiene";
    switch (f.es) {
      case "igual": return v === want[0];
      case "distinto": return v !== want[0];
      case "en": return want.includes(v);
      case "contiene": return v.includes(want[0]);
      case "no_contiene": return !v.includes(want[0]);
      case "empieza": return v.startsWith(want[0]);
      case "termina": return v.endsWith(want[0]);
      case "mayor": return v > want[0];
      case "mayor_igual": return v >= want[0];
      case "menor": return v < want[0];
      case "menor_igual": return v <= want[0];
      default: return v >= want[0] && v <= want[1];
    }
  };
}

function numeric(n: number[], get: (r: Value[]) => number | null, es: Filter["es"]): (r: Value[]) => boolean {
  const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;
  const [lo, hi] = [Math.min(...n), Math.max(...n)];
  return (r) => {
    const v = get(r);
    if (v === null) return es === "distinto";
    return es === "igual" ? same(v, n[0]) : es === "distinto" ? !same(v, n[0]) : es === "en" ? n.some((x) => same(v, x)) : es === "mayor" ? v > n[0] : es === "mayor_igual" ? v >= n[0] : es === "menor" ? v < n[0] : es === "menor_igual" ? v <= n[0] : v >= lo && v <= hi;
  };
}
const filter = (list: Filter[] | undefined, columns: Column[], any = false): ((r: Value[]) => boolean) => {
  const tests = (list ?? []).map((f) => matcher(f, columns));
  return tests.length ? (any ? (r) => tests.some((t) => t(r)) : (r) => tests.every((t) => t(r))) : () => true;
};

/** Una cuenta entre columnas: «[Cantidad] * [Precio]», con + - * / y paréntesis. Se interpreta aquí: nunca se ejecuta como código. */
export function expression(src: string, columns: Column[]): (r: Value[]) => number | null {
  const toks = src.match(/\[[^\]]+\]|\d+(?:\.\d+)?|[-+*/()]|\S/g) ?? [];
  type F = (r: Value[]) => number | null;
  let i = 0;
  const two = (a: F, b: F, op: (x: number, y: number) => number): F => (r) => {
    const [x, y] = [a(r), b(r)];
    const v = x === null || y === null ? null : op(x, y);
    return v !== null && Number.isFinite(v) ? v : null;
  };
  const atom = (depth: number): F => {
    const t = toks[i++];
    if (depth > 50) throw new QueryError("La expresión tiene demasiados paréntesis.");
    if (t === "(") {
      const f = sum(depth + 1);
      if (toks[i++] !== ")") throw new QueryError("Falta cerrar un paréntesis en la expresión.");
      return f;
    }
    if (t === "-") {
      const f = atom(depth + 1);
      return (r) => {
        const v = f(r);
        return v === null ? null : -v;
      };
    }
    if (t?.startsWith("[")) {
      const c = pick(columns, t.slice(1, -1), "una columna llamada");
      // Entre dos fechas, la resta da días.
      return (r) => (typeof r[c] === "number" ? (r[c] as number) : r[c] instanceof Date ? (r[c] as Date).getTime() / 86_400_000 : null);
    }
    if (t && /^\d/.test(t)) return () => Number(t);
    throw new QueryError("La expresión usa columnas entre corchetes, números, + - * / y paréntesis: por ejemplo [Cantidad] * [Precio].");
  };
  const product = (depth: number): F => {
    let f = atom(depth);
    while (toks[i] === "*" || toks[i] === "/") f = toks[i++] === "*" ? two(f, atom(depth), (a, b) => a * b) : two(f, atom(depth), (a, b) => a / b);
    return f;
  };
  function sum(depth: number): F {
    let f = product(depth);
    while (toks[i] === "+" || toks[i] === "-") f = toks[i++] === "+" ? two(f, product(depth), (a, b) => a + b) : two(f, product(depth), (a, b) => a - b);
    return f;
  }
  const f = sum(0);
  if (i < toks.length) throw new QueryError("La expresión no se entiende: usa columnas entre corchetes, números, + - * / y paréntesis.");
  return f;
}

/** Suma exacta al acumular muchos decimales (Neumaier). */
class Sum {
  private s = 0;
  private c = 0;
  add(v: number) {
    const t = this.s + v;
    this.c += Math.abs(this.s) >= Math.abs(v) ? this.s - t + v : v - t + this.s;
    this.s = t;
  }
  get value() {
    return this.s + this.c;
  }
}

function aggregate(op: (typeof CALCS)[number], c: number, rows: Value[][]): Value {
  if (op === "cuenta") return c < 0 ? rows.length : rows.reduce((n, r) => n + (r[c] === null ? 0 : 1), 0);
  if (op === "unicos") return new Set(rows.flatMap((r) => (r[c] === null ? [] : [keyOf(r[c])]))).size;
  if (op === "minimo" || op === "maximo") {
    let best: Value = null;
    for (const r of rows) {
      const v = r[c];
      if (v !== null && (best === null || (op === "minimo" ? compare(v, best) < 0 : compare(v, best) > 0))) best = v;
    }
    return best;
  }
  if (op === "mediana") {
    const n = rows.flatMap((r) => (typeof r[c] === "number" ? [r[c] as number] : [])).sort((a, b) => a - b);
    return n.length ? (n.length % 2 ? n[(n.length - 1) / 2] : (n[n.length / 2 - 1] + n[n.length / 2]) / 2) : null;
  }
  const s = new Sum();
  let n = 0;
  for (const r of rows) {
    if (typeof r[c] !== "number") continue;
    s.add(r[c] as number);
    n++;
  }
  return op === "suma" ? s.value : n ? s.value / n : null;
}

function bucket(v: Value, por: (typeof PERIODS)[number] | undefined): Value {
  if (!por || !(v instanceof Date)) return v;
  const [y, m, d] = [v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()];
  if (por === "año") return String(y);
  if (por === "mes") return `${y}-${String(m + 1).padStart(2, "0")}`;
  if (por === "trimestre") return `${y}-T${Math.floor(m / 3) + 1}`;
  // La semana se nombra por su lunes.
  const day = por === "semana" ? d - ((v.getUTCDay() + 6) % 7) : d;
  return new Date(Date.UTC(y, m, day)).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- la consulta

export type Answer = Record<string, unknown>;

export function runQuery(raws: Raw[], q: Query, other?: { raws: Raw[]; name: string }): Answer {
  const raw = sheetOf(raws, q.hoja);
  const t = toTable(raw, q.encabezado, q.totales);
  const notes = [...t.notes];
  const reviewed = t.rows.length;
  let columns = t.columns;
  let rows = t.rows;
  let at = t.at;

  if (q.cruzar) ({ rows, columns, at } = join(q.cruzar, t, other?.raws ?? raws, notes));
  for (const n of q.nuevas ?? []) {
    const f = expression(n.expresion, columns);
    columns = [...columns, { nombre: n.nombre, kind: "numero", raras: 0 }];
    rows = rows.map((r) => [...r, f(r)]);
  }
  const test = filter(q.filtros, columns, q.cualquiera);
  const hit = rows.flatMap((r, i) => (test(r) ? [i] : []));
  const found = hit.map((i) => rows[i]);

  const head: Answer = { hoja: raw.name, filas_revisadas: reviewed, hoja_completa: !t.cut, filas_que_cumplen: found.length };
  if (t.header > 1) head.encabezado_en_la_fila = t.header;
  const limit = Math.max(1, Math.min(MAX_SHOWN, Math.trunc(q.limite ?? 50)));
  const from = Math.max(0, Math.trunc(q.desde ?? 0));

  let names: string[];
  let list: Value[][];
  let totals: Answer | undefined;
  if (q.agrupar?.length || q.calcular?.length) {
    const by = (q.agrupar ?? []).map((g) => ({ c: pick(columns, g.columna, "una columna llamada"), por: g.por }));
    const calc = (q.calcular?.length ? q.calcular : [{ operacion: "cuenta" as const }]).map((k) => {
      if (!(CALCS as readonly string[]).includes(k.operacion)) throw new QueryError(`«operacion» debe ser ${CALCS.join(", ")}.`);
      const c = k.columna ? pick(columns, k.columna, "una columna llamada") : -1;
      if (c < 0 && k.operacion !== "cuenta") throw new QueryError(`«${k.operacion}» necesita una columna.`);
      if (c >= 0 && /suma|promedio|mediana/.test(k.operacion) && columns[c].kind !== "numero") throw new QueryError(`«${columns[c].nombre}» no es una columna de números (es de ${columns[c].kind}).`);
      return { ...k, c, test: k.filtros?.length ? filter(k.filtros, columns) : null, name: k.nombre || (c < 0 ? "cuenta" : `${k.operacion} de ${columns[c].nombre}`) };
    });
    const groups = new Map<string, { key: Value[]; rows: Value[][] }>();
    for (const r of found) {
      const key = by.map((b) => bucket(r[b.c], b.por));
      const k = JSON.stringify(key.map(keyOf));
      const g = groups.get(k);
      if (g) g.rows.push(r);
      else groups.set(k, { key, rows: [r] });
    }
    const line = (rs: Value[][]) => calc.map((k) => aggregate(k.operacion, k.c, k.test ? rs.filter(k.test) : rs));
    names = [...by.map((b) => columns[b.c].nombre), ...calc.map((k) => k.name)];
    list = by.length ? [...groups.values()].map((g) => [...g.key, ...line(g.rows)]) : [line(found)];
    if (by.length) {
      head.grupos = list.length;
      // El total sale de todas las filas, no de las que se muestran: así nadie lo suma a mano.
      totals = Object.fromEntries(line(found).map((v, i) => [calc[i].name, show(v)]));
    }
    const plain = names.map((nombre) => ({ nombre }));
    const order = q.ordenar?.length ? q.ordenar.map((o) => ({ c: pick(plain, o.columna, "una columna del resultado llamada"), d: o.sentido === "desc" ? -1 : 1 })) : by.map((_, c) => ({ c, d: 1 }));
    list.sort((a, b) => sorted(a, b, order));
  } else {
    const cols = q.columnas?.length ? q.columnas.map((c) => pick(columns, c, "una columna llamada")) : columns.map((_, i) => i);
    names = ["fila", ...cols.map((c) => columns[c].nombre)];
    const order = (q.ordenar ?? []).map((o) => ({ c: pick(columns, o.columna, "una columna llamada"), d: o.sentido === "desc" ? -1 : 1 }));
    const idx = order.length ? [...hit].sort((a, b) => sorted(rows[a], rows[b], order) || a - b) : hit;
    list = idx.slice(from, from + limit).map((i) => [at[i], ...cols.map((c) => rows[i][c])]);
    return answer(head, names, list, idx.length, from, notes);
  }
  const all = list.length;
  return answer(head, names, list.slice(from, from + limit), all, from, notes, totals);
}

const sorted = (a: Value[], b: Value[], order: Array<{ c: number; d: number }>) => {
  for (const { c, d } of order) {
    // Los vacíos van al final en los dos sentidos.
    if (a[c] === null || b[c] === null) {
      if (a[c] !== b[c]) return a[c] === null ? 1 : -1;
      continue;
    }
    const v = compare(a[c], b[c]) * d;
    if (v) return v;
  }
  return 0;
};

function answer(head: Answer, columnas: string[], list: Value[][], total: number, from: number, notes: string[], totals?: Answer): Answer {
  let filas = list.map((r) => r.map(show));
  let size = 0;
  const fits = filas.findIndex((r) => (size += JSON.stringify(r).length + 1) > MAX_CHARS);
  if (fits >= 0) filas = filas.slice(0, Math.max(1, fits));
  const missing = total - from - filas.length;
  return {
    ...head,
    columnas,
    filas,
    ...(totals ? { total_de_todas_las_filas: totals } : {}),
    ...(missing > 0 ? { faltan_por_mostrar: missing, siguiente_desde: from + filas.length } : {}),
    ...(notes.length ? { avisos: [...new Set(notes)] } : {}),
  };
}

/** Une cada fila con la que tiene el mismo valor en la otra hoja. */
function join(j: NonNullable<Query["cruzar"]>, t: Table, raws: Raw[], notes: string[]): { rows: Value[][]; columns: Column[]; at: number[] } {
  const o = toTable(sheetOf(raws, j.hoja), j.encabezado);
  const [a, b] = [pick(t.columns, j.columna, "una columna llamada"), pick(o.columns, j.con, "en la otra hoja una columna llamada")];
  const bring = j.traer?.length ? j.traer.map((c) => pick(o.columns, c, "en la otra hoja una columna llamada")) : o.columns.flatMap((_, i) => (i === b ? [] : [i]));
  const index = new Map<string, Value[]>();
  let twice = 0;
  for (const r of o.rows) {
    const k = keyOf(r[b]);
    if (!k) continue;
    if (index.has(k)) twice++;
    else index.set(k, r);
  }
  const taken = new Set(t.columns.map((c) => fold(c.nombre)));
  const columns = [...t.columns, ...bring.map((c) => ({ ...o.columns[c], nombre: taken.has(fold(o.columns[c].nombre)) ? `${o.columns[c].nombre} (${o.name})` : o.columns[c].nombre }))];
  const rows: Value[][] = [];
  const at: number[] = [];
  let alone = 0;
  t.rows.forEach((r, i) => {
    const m = index.get(keyOf(r[a]));
    if (!m) alone++;
    if (m ? j.tipo === "sin_pareja" : j.tipo === "con_pareja") return;
    rows.push([...r, ...bring.map((c) => m?.[c] ?? null)]);
    at.push(t.at[i]);
  });
  notes.push(`Cruce con «${o.name}» (${o.rows.length} filas revisadas) por «${o.columns[b].nombre}»: ${t.rows.length - alone} filas con pareja y ${alone} sin pareja.`);
  if (twice) notes.push(`En «${o.name}» hay ${twice} ${twice === 1 ? "fila que repite" : "filas que repiten"} un valor de «${o.columns[b].nombre}»: se usó la primera de cada uno.`);
  return { rows, columns, at };
}

// ---------------------------------------------------------------- de qué trata el archivo

/** Las hojas con sus columnas y unas filas de ejemplo. `whole`: cabe entera y va completa. */
export function describe(raws: Raw[], budget: number): { text: string; whole: boolean } {
  const tables = raws.map((r) => ({ raw: r, t: toTable(r) }));
  const cells = (r: Value[]) => r.map((v) => (v === null ? "" : String(show(v)).replace(/[\t\n]+/g, " "))).join("\t").trimEnd();
  // Entera si cabe: tal como está en el archivo, con lo que haya encima del encabezado.
  let size = 0;
  const full = raws.map((r) => {
    const lines: string[] = [];
    for (let i = 0; i < r.rows.length && size <= budget; i++) {
      const l = cells(r.rows[i] ?? []);
      if (!l) continue;
      lines.push(l);
      size += l.length + 1;
    }
    return `# ${r.name}\n${lines.join("\n")}`;
  });
  if (size <= budget && !raws.some((r) => r.cut)) return { text: full.join("\n\n"), whole: true };
  const each = Math.max(700, Math.floor(budget / 2 / Math.max(1, tables.length)));
  const parts = tables.slice(0, 20).map(({ raw, t }) => {
    if (!t.rows.length) return `# ${raw.name}\n(sin filas de datos)`;
    const cols = t.columns.slice(0, 60).map((c, i) => {
      const vals = t.rows.map((r) => r[i]).filter((v) => v !== null);
      const some = new Map<string, Value>();
      for (const v of vals) {
        if (some.size > 12) break;
        some.set(keyOf(v), v);
      }
      const about =
        c.kind === "numero" || c.kind === "fecha" ? `de ${show(aggregate("minimo", 0, vals.map((v) => [v])))} a ${show(aggregate("maximo", 0, vals.map((v) => [v])))}` : some.size && some.size <= 12 ? `valores: ${[...some.values()].map((v) => String(show(v)).slice(0, 40)).join(", ")}` : "";
      return `- ${c.nombre} (${{ numero: "número", fecha: "fecha", texto: "texto", si_no: "sí/no", vacia: "vacía" }[c.kind]}${c.pct ? ", porcentaje" : ""}${about ? `; ${about}` : ""}${vals.length < t.rows.length ? `; ${t.rows.length - vals.length} vacías` : ""})`;
    });
    const sample: string[] = [];
    let n = 0;
    for (const r of t.rows) {
      const l = cells(r);
      if (n + l.length > each || sample.length >= 8) break;
      sample.push(l);
      n += l.length;
    }
    return [`# ${raw.name}: ${t.rows.length} filas de datos, encabezado en la fila ${t.header}`, ...cols, ...(t.notes.length ? [`Avisos: ${t.notes.join(" ")}`] : []), `Primeras ${sample.length} filas, solo de ejemplo:`, ...sample].join("\n");
  });
  if (tables.length > 20) parts.push(`Y ${tables.length - 20} hojas más: ${tables.slice(20).map((x) => x.raw.name).join(", ")}.`);
  return { text: parts.join("\n\n"), whole: false };
}
