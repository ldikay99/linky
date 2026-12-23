/**
 * Fórmulas de las hojas de Excel: solo las que Linky entiende. Se leen con un analizador propio (nunca llegan tal cual al
 * archivo): lo que se escribe en el libro es lo que sale de volver a armar la fórmula desde su árbol, con funciones de una
 * lista cerrada, referencias a celdas y números. Sin llamadas externas, sin nombres definidos, sin macros ni DDE. Además
 * se calcula el valor para guardarlo junto a la fórmula, y así las vistas que no recalculan (vista previa, lectores) lo ven.
 */
import { colLetter, colNumber } from "../../shared/columns.ts";

export type Value = number | string | boolean | null;
export type Ref = { sheet: string | null; col: number; row: number };

type Node =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "ref"; r: Ref }
  | { t: "range"; a: Ref; b: Ref }
  | { t: "neg"; x: Node }
  | { t: "pct"; x: Node }
  | { t: "bin"; op: string; a: Node; b: Node }
  | { t: "fn"; name: string; args: Node[] };

export class FormulaError extends Error {}

const FUNCTIONS = new Set(["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "ROUND", "ABS", "IF"]);
const MAX_LEN = 300;
const MAX_DEPTH = 400;
const MAX_CELLS = 20_000;

type Tok = { k: "num" | "str" | "id" | "op" | "ref"; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new FormulaError(`número inválido en «${src.slice(i, i + 8)}»`);
      out.push({ k: "num", v: m[0] });
      i += m[0].length;
      continue;
    }
    if (ch === '"') {
      let s = "";
      i++;
      for (;;) {
        if (i >= src.length) throw new FormulaError("texto sin cerrar");
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        s += src[i++];
      }
      out.push({ k: "str", v: s });
      continue;
    }
    if (ch === "'") {
      // Hoja con espacios: 'Mi hoja'!A1
      const m = /^'((?:[^']|'')+)'!/.exec(src.slice(i));
      if (!m) throw new FormulaError("nombre de hoja inválido");
      out.push({ k: "ref", v: `${m[1].replace(/''/g, "'")}\u0000` });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const m = /^\$?[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i)) ?? /^\$[A-Za-z]+/.exec(src.slice(i));
      if (!m) throw new FormulaError(`símbolo no permitido «${ch}»`);
      let word = m[0];
      i += word.length;
      // Referencia absoluta con fila: $A$1
      const rest = /^\$?\d+/.exec(src.slice(i));
      if (rest && /^\$?[A-Za-z]{1,3}$/.test(word)) {
        word += rest[0];
        i += rest[0].length;
      }
      if (src[i] === "!") {
        out.push({ k: "ref", v: `${word}\u0000` });
        i++;
        continue;
      }
      out.push({ k: /^\$?[A-Za-z]{1,3}\$?\d+$/.test(word) ? "ref" : "id", v: word });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["<>", "<=", ">="].includes(two)) {
      out.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/^%(),:=<>".includes(ch)) {
      out.push({ k: "op", v: ch });
      i++;
      continue;
    }
    throw new FormulaError(`símbolo no permitido «${ch}»`);
  }
  return out;
}

function parseRef(tok: string, sheet: string | null): Ref {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(tok);
  if (!m) throw new FormulaError(`referencia inválida «${tok}»`);
  const col = colNumber(m[1].toUpperCase());
  const row = Number(m[2]);
  if (!col || col > 16_384 || row < 1 || row > 1_048_576) throw new FormulaError(`referencia fuera de la hoja «${tok}»`);
  return { sheet, col, row };
}

function parse(src: string): Node {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v?: string) => {
    const t = toks[p];
    if (!t || (v !== undefined && !(t.k === "op" && t.v === v))) throw new FormulaError(v ? `se esperaba «${v}»` : "fórmula incompleta");
    p++;
    return t;
  };
  const isOp = (v: string) => peek()?.k === "op" && peek()!.v === v;

  const primary = (): Node => {
    const t = peek();
    if (!t) throw new FormulaError("fórmula incompleta");
    if (t.k === "num") {
      p++;
      return { t: "num", v: Number(t.v) };
    }
    if (t.k === "str") {
      p++;
      return { t: "str", v: t.v };
    }
    if (t.k === "op" && t.v === "(") {
      p++;
      const x = expr(0);
      eat(")");
      return x;
    }
    if (t.k === "op" && (t.v === "-" || t.v === "+")) {
      p++;
      const x = expr(7);
      return t.v === "-" ? { t: "neg", x } : x;
    }
    if (t.k === "ref") {
      p++;
      let sheet: string | null = null;
      let tok = t.v;
      if (tok.endsWith("\u0000")) {
        sheet = tok.slice(0, -1);
        const next = peek();
        if (!next || next.k !== "ref" || next.v.endsWith("\u0000")) throw new FormulaError("falta la celda después del nombre de la hoja");
        p++;
        tok = next.v;
      }
      const a = parseRef(tok, sheet);
      if (isOp(":")) {
        p++;
        const n = peek();
        if (!n || n.k !== "ref" || n.v.endsWith("\u0000")) throw new FormulaError("rango inválido");
        p++;
        return { t: "range", a, b: parseRef(n.v, sheet) };
      }
      return { t: "ref", r: a };
    }
    if (t.k === "id") {
      p++;
      const name = t.v.toUpperCase();
      if (!isOp("(")) throw new FormulaError(`«${t.v}» no es una función ni una celda`);
      if (!FUNCTIONS.has(name)) throw new FormulaError(`la función ${name} no está permitida (usa ${[...FUNCTIONS].join(", ")})`);
      eat("(");
      const args: Node[] = [];
      if (!isOp(")")) {
        for (;;) {
          args.push(expr(0));
          if (isOp(",")) {
            p++;
            continue;
          }
          break;
        }
      }
      eat(")");
      return { t: "fn", name, args };
    }
    throw new FormulaError(`símbolo inesperado «${t.v}»`);
  };

  // Precedencia: comparación 1, suma 3, producto 4, potencia 6, unario 7.
  const BIN: Record<string, [number, boolean]> = { "=": [1, false], "<>": [1, false], "<": [1, false], ">": [1, false], "<=": [1, false], ">=": [1, false], "+": [3, false], "-": [3, false], "*": [4, false], "/": [4, false], "^": [6, true] };
  function expr(min: number): Node {
    let left = primary();
    for (;;) {
      if (isOp("%")) {
        p++;
        left = { t: "pct", x: left };
        continue;
      }
      const t = peek();
      const info = t?.k === "op" ? BIN[t.v] : undefined;
      if (!t || !info || info[0] < min) return left;
      p++;
      const right = expr(info[1] ? info[0] : info[0] + 1);
      left = { t: "bin", op: t.v, a: left, b: right };
    }
  }

  const root = expr(0);
  if (p < toks.length) throw new FormulaError(`sobra «${toks[p].v.replace(/\u0000/g, "!")}»`);
  return root;
}

const quoteSheet = (s: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);
const refText = (r: Ref) => `${r.sheet ? `${quoteSheet(r.sheet)}!` : ""}${colLetter(r.col)}${r.row}`;

/** La fórmula vuelta a escribir desde su árbol: es lo único que llega al archivo. */
function print(n: Node): string {
  switch (n.t) {
    case "num":
      return String(n.v);
    case "str":
      return `"${n.v.replace(/"/g, '""')}"`;
    case "ref":
      return refText(n.r);
    case "range":
      return `${refText(n.a)}:${colLetter(n.b.col)}${n.b.row}`;
    case "neg":
      return `-${print(n.x)}`;
    case "pct":
      return `${print(n.x)}%`;
    case "bin":
      return `(${print(n.a)}${n.op}${print(n.b)})`;
    case "fn":
      return `${n.name}(${n.args.map(print).join(",")})`;
  }
}

export type Grid = {
  /** Valor de una celda de la hoja (o de otra) que no es fórmula; las fórmulas se piden con `formula`. */
  value(sheet: string | null, col: number, row: number): Value;
  /** Fórmula escrita en una celda, ya analizada (null si no tiene). */
  formula(sheet: string | null, col: number, row: number): Parsed | null;
  sheetExists(name: string): boolean;
};

export type Parsed = { text: string; node: Node };

/** Analiza una fórmula (con o sin «=»). Lanza FormulaError con una frase que el asistente puede corregir. */
export function parseFormula(src: string): Parsed {
  const s = src.trim().replace(/^=/, "");
  if (!s || s.length > MAX_LEN) throw new FormulaError(s ? `la fórmula pasa de ${MAX_LEN} caracteres` : "la fórmula está vacía");
  const node = parse(s);
  return { text: print(node), node };
}

type Num = number;

/**
 * Calcula una fórmula contra la cuadrícula. Detecta ciclos y errores (división entre cero, texto en una cuenta). `memo`
 * guarda lo ya calculado: compartido entre fórmulas, una columna de acumulados no repite el trabajo de la anterior.
 */
export function evaluate(f: Parsed, grid: Grid, self: { sheet: string; col: number; row: number }, memo: Map<string, Value> = new Map()): Value {
  const visiting = new Set<string>();
  let budget = MAX_CELLS;
  const key = (sheet: string | null, col: number, row: number) => `${(sheet ?? "").toLowerCase()}\u0000${col},${row}`;

  const cell = (sheet: string | null, col: number, row: number, depth: number): Value => {
    if (sheet !== null && !grid.sheetExists(sheet)) throw new FormulaError(`la hoja «${sheet}» no existe`);
    const k = key(sheet, col, row);
    const parsed = grid.formula(sheet, col, row);
    if (!parsed) return grid.value(sheet, col, row);
    if (memo.has(k)) return memo.get(k)!;
    if (visiting.has(k) || depth > MAX_DEPTH) throw new FormulaError(`${refText({ sheet, col, row })} se refiere a sí misma (ciclo)`);
    visiting.add(k);
    const v = run(parsed.node, sheet, depth + 1);
    visiting.delete(k);
    memo.set(k, v);
    return v;
  };

  const num = (v: Value, what: string): Num => {
    if (v === null) return 0;
    if (typeof v === "number") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    throw new FormulaError(`${what} tiene texto donde se esperaba un número`);
  };

  const cells = (n: Node, sheetCtx: string | null, depth: number): Value[] => {
    if (n.t === "range") {
      const sheet = n.a.sheet ?? sheetCtx;
      const [c0, c1] = [Math.min(n.a.col, n.b.col), Math.max(n.a.col, n.b.col)];
      const [r0, r1] = [Math.min(n.a.row, n.b.row), Math.max(n.a.row, n.b.row)];
      if ((c1 - c0 + 1) * (r1 - r0 + 1) > MAX_CELLS) throw new FormulaError("el rango es demasiado grande");
      const out: Value[] = [];
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
        if (--budget < 0) throw new FormulaError("la fórmula toca demasiadas celdas");
        out.push(cell(sheet, c, r, depth));
      }
      return out;
    }
    return [run(n, sheetCtx, depth)];
  };

  const run = (n: Node, sheetCtx: string | null, depth: number): Value => {
    switch (n.t) {
      case "num":
        return n.v;
      case "str":
        return n.v;
      case "ref":
        return cell(n.r.sheet ?? sheetCtx, n.r.col, n.r.row, depth);
      case "range":
        throw new FormulaError("un rango solo se usa dentro de una función (por ejemplo SUM)");
      case "neg":
        return -num(run(n.x, sheetCtx, depth), "la fórmula");
      case "pct":
        return num(run(n.x, sheetCtx, depth), "la fórmula") / 100;
      case "bin": {
        const a = run(n.a, sheetCtx, depth);
        const b = run(n.b, sheetCtx, depth);
        if (["=", "<>", "<", ">", "<=", ">="].includes(n.op)) {
          const [x, y] = typeof a === "string" || typeof b === "string" ? [String(a ?? ""), String(b ?? "")] : [num(a, "la comparación"), num(b, "la comparación")];
          return n.op === "=" ? x === y : n.op === "<>" ? x !== y : n.op === "<" ? x < y : n.op === ">" ? x > y : n.op === "<=" ? x <= y : x >= y;
        }
        const [x, y] = [num(a, "la fórmula"), num(b, "la fórmula")];
        if (n.op === "+") return x + y;
        if (n.op === "-") return x - y;
        if (n.op === "*") return x * y;
        if (n.op === "/") {
          if (y === 0) throw new FormulaError("divide entre cero");
          return x / y;
        }
        const r = x ** y;
        if (!Number.isFinite(r)) throw new FormulaError("la potencia no da un número");
        return r;
      }
      case "fn": {
        const need = (min: number, max: number) => {
          if (n.args.length < min || n.args.length > max) throw new FormulaError(`${n.name} recibe ${min === max ? min : `${min} a ${max}`} argumentos`);
        };
        if (n.name === "IF") {
          need(2, 3);
          const c = run(n.args[0], sheetCtx, depth);
          const truthy = typeof c === "boolean" ? c : typeof c === "number" ? c !== 0 : Boolean(c);
          return truthy ? run(n.args[1], sheetCtx, depth) : n.args[2] ? run(n.args[2], sheetCtx, depth) : false;
        }
        if (n.name === "ROUND") {
          need(1, 2);
          const x = num(run(n.args[0], sheetCtx, depth), "ROUND");
          const d = n.args[1] ? num(run(n.args[1], sheetCtx, depth), "ROUND") : 0;
          const f = 10 ** Math.max(-10, Math.min(10, Math.trunc(d)));
          return Math.sign(x) * Math.round(Math.abs(x) * f + Number.EPSILON) / f;
        }
        if (n.name === "ABS") {
          need(1, 1);
          return Math.abs(num(run(n.args[0], sheetCtx, depth), "ABS"));
        }
        need(1, 30);
        // SUM y compañía ignoran el texto y las celdas vacías, como Excel con rangos.
        const nums = n.args.flatMap((a) => cells(a, sheetCtx, depth)).filter((v): v is number => typeof v === "number");
        if (n.name === "SUM") return nums.reduce((s, x) => s + x, 0);
        if (n.name === "COUNT") return nums.length;
        if (!nums.length) {
          if (n.name === "AVERAGE") throw new FormulaError("AVERAGE no encontró números");
          return 0;
        }
        if (n.name === "AVERAGE") return nums.reduce((s, x) => s + x, 0) / nums.length;
        return n.name === "MIN" ? Math.min(...nums) : Math.max(...nums);
      }
    }
  };

  const v = run(f.node, self.sheet, 0);
  if (typeof v === "number" && !Number.isFinite(v)) throw new FormulaError("el resultado no es un número");
  return v;
}

/** Las referencias que usa una fórmula (para validar que apunten dentro del libro). */
/** Lo que suma una fórmula que solo suma (SUM o «a+b»), por zonas. Null si hace otra cosa o solo copia una celda. */
export function addends(f: Parsed): Array<{ sheet: string | null; c1: number; r1: number; c2: number; r2: number }> | null {
  const out: Array<{ sheet: string | null; c1: number; r1: number; c2: number; r2: number }> = [];
  const walk = (n: Node): boolean => {
    if (n.t === "ref") return out.push({ sheet: n.r.sheet, c1: n.r.col, r1: n.r.row, c2: n.r.col, r2: n.r.row }) > 0;
    if (n.t === "range") return out.push({ sheet: n.a.sheet, c1: Math.min(n.a.col, n.b.col), r1: Math.min(n.a.row, n.b.row), c2: Math.max(n.a.col, n.b.col), r2: Math.max(n.a.row, n.b.row) }) > 0;
    if (n.t === "bin") return n.op === "+" && walk(n.a) && walk(n.b);
    return n.t === "fn" && n.name === "SUM" && n.args.every(walk);
  };
  return f.node.t !== "ref" && f.node.t !== "range" && walk(f.node) ? out : null;
}

export function refsOf(f: Parsed): Ref[] {
  const out: Ref[] = [];
  const walk = (n: Node) => {
    if (n.t === "ref") out.push(n.r);
    else if (n.t === "range") out.push(n.a, n.b);
    else if (n.t === "neg" || n.t === "pct") walk(n.x);
    else if (n.t === "bin") (walk(n.a), walk(n.b));
    else if (n.t === "fn") n.args.forEach(walk);
  };
  walk(f.node);
  return out;
}

/**
 * La fórmula después de insertar o quitar filas o columnas: las referencias que quedan más allá se corren, y el rango de filas de un
 * total que termina justo donde se insertan otras las incluye (sigue sumando todo). null: apunta a una celda que se quitó.
 * `own`: la fórmula está en la hoja que cambia (`row`: en qué fila); si no, solo se tocan sus referencias a esa hoja.
 */
export function shiftFormula(text: string, o: { sheet: string; own: boolean; axis: "row" | "col"; at: number; n: number; row?: number }): string | null {
  const f = parseFormula(text);
  const hits = (r: Ref) => (r.sheet === null ? o.own : r.sheet.toLowerCase() === o.sheet.toLowerCase());
  const removed = (v: number) => o.n < 0 && v >= o.at && v < o.at - o.n;
  let lost = false;
  const move = (r: Ref): Ref => {
    if (!hits(r)) return r;
    const v = r[o.axis];
    if (removed(v)) lost = true;
    return v >= o.at ? { ...r, [o.axis]: Math.max(1, v + o.n) } : r;
  };
  const walk = (n: Node): Node => {
    switch (n.t) {
      case "ref":
        return { ...n, r: move(n.r) };
      case "range": {
        const sheet = n.a.sheet;
        if (!hits({ ...n.a, sheet })) return n;
        const [lo, hi] = [Math.min(n.a[o.axis], n.b[o.axis]), Math.max(n.a[o.axis], n.b[o.axis])];
        if (o.n > 0) {
          const grows = o.axis === "row" && hi === o.at - 1 && (lo < hi || o.row === o.at);
          const to = hi >= o.at || grows ? hi + o.n : hi;
          return { ...n, a: { ...n.a, [o.axis]: lo >= o.at ? lo + o.n : lo }, b: { ...n.b, [o.axis]: to } };
        }
        const gone = -o.n;
        const end = o.at + gone - 1;
        if (lo >= o.at && hi <= end) lost = true;
        const from = lo > end ? lo - gone : Math.min(lo, o.at);
        const to = hi > end ? hi - gone : hi >= o.at ? o.at - 1 : hi;
        return { ...n, a: { ...n.a, [o.axis]: Math.max(1, from) }, b: { ...n.b, [o.axis]: Math.max(1, to) } };
      }
      case "neg":
      case "pct":
        return { ...n, x: walk(n.x) };
      case "bin":
        return { ...n, a: walk(n.a), b: walk(n.b) };
      case "fn":
        return { ...n, args: n.args.map(walk) };
      default:
        return n;
    }
  };
  const node = walk(f.node);
  return lost ? null : print(node);
}

/** La fórmula copiada `rows` filas más abajo, como al arrastrarla. `only`: solo se corren las referencias a esa fila. */
export function fillFormula(text: string, rows: number, only?: number): string {
  if (!rows) return text.replace(/^=/, "");
  const f = parseFormula(text);
  const move = (r: Ref): Ref => (only === undefined || (r.sheet === null && r.row === only) ? { ...r, row: Math.max(1, r.row + rows) } : r);
  const walk = (n: Node): Node => {
    switch (n.t) {
      case "ref":
        return { ...n, r: move(n.r) };
      case "range":
        return { ...n, a: move(n.a), b: move(n.b) };
      case "neg":
      case "pct":
        return { ...n, x: walk(n.x) };
      case "bin":
        return { ...n, a: walk(n.a), b: walk(n.b) };
      case "fn":
        return { ...n, args: n.args.map(walk) };
      default:
        return n;
    }
  };
  return print(walk(f.node));
}
