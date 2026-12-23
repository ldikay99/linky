/**
 * Excel guardado en Drive, editado en su sitio: el mismo archivo (id, permisos de compartido e historial de versiones), con su
 * formato, colores, combinadas, formatos condicionales, fórmulas y validaciones. El puente baja y sube el archivo con el permiso de la
 * persona; Linky lo lee y cambia solo las celdas aprobadas con su editor de Excel (documents/edit), en el hilo aislado.
 *
 * Al aplicar, en este orden:
 * 1. Se baja el archivo actual. Si no es el de la vista previa (md5 de Drive), o una celda o fila no dice lo que se vio, no se edita.
 * 2. Se cambia y se compara el libro nuevo con el actual, celda por celda en todas las pestañas: solo pueden cambiar las aprobadas.
 * 3. El script sube el archivo como versión nueva solo si Drive sigue teniendo el mismo (md5, bajo un candado común) y lo vuelve a bajar.
 * 4. Lo que quedó en Drive se compara otra vez con el anterior. Si cambió algo más o falta algo, se restaura la versión anterior, salvo
 *    que alguien haya guardado después: eso no se pisa nunca.
 * Lo comprobado (qué celdas cambiaron, antes y después) queda en el resultado.
 */
import { createHash } from "node:crypto";
import { ExcelSchemas, PUENTE, columnName, parseCell, type ExcelMeta, type RawValue, type SheetLimit, type SheetRead, type SheetReadRow } from "../../shared/puente.js";
import { setWorkbookCells, workbookGrid } from "../documents/edit/index.js";
import type { BookCell, BookSheet } from "../documents/edit/excel.js";
import { copyFormula, renameSheet, shiftFormula, shiftRef, type Shift } from "../documents/edit/refs.js";
import { expected, isExpected } from "../errors.js";
import type { UserRow } from "../store/db.js";
import type { Puente } from "./puente.js";
import { lookOf, type Shape, type Style } from "./filas.js";
import type { CellValue, Change } from "./sheets.js";

const MAX_COLUMNS = 150, MAX_ROWS = 500, SAMPLE = 15;
const MAX_ROW = 1_048_576, MAX_COL = 16_384;
/** El script tarda a lo sumo 6 minutos y Linky da por perdida una entrega a los 7: después de eso ya se sabe si subió. */
const UPLOAD_WAIT_MS = 8 * 60_000;
/** Errores del script antes de subir nada. */
const BEFORE_UPLOAD = new Set(["permiso", "limite", "sin_permiso", "no_excel", "es_hoja", "pesado", "ocupada", "no_abre", "sin_drive", "desconocida"]);
const XLSX_NAME = /\.xlsx$/i;
export const OLD_BRIDGE = "Para editar archivos de Excel en Drive hace falta la versión nueva del puente de Google: quien administra Linky la publica en Personas › Plataforma › Puente de Google y luego pulsas Volver a conectar Google.";
/** Lo que responde el script cuando el enlace es de una hoja de Google: se vincula como hoja. */
export const NATIVE_SHEET = /^Es una hoja de cálculo de Google/;

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
const md5 = (b: Buffer) => createHash("md5").update(b).digest("hex");
const a1 = (f: number, c: number) => `${columnName(c)}${f}`;
const cellAt = (s: BookSheet, f: number, c: number): BookCell | undefined => s.cells[`${f}:${c}`];
/** Lo que se ve en una celda. */
export const shown = (x?: BookCell) => (!x ? "" : (x.t ?? (typeof x.v === "object" ? x.v.fecha : String(x.v))));
const value = (x?: BookCell): RawValue => (x ? x.v : "");
const normFormula = (f: string) => f.replace(/^=/, "").replace(/\s+/g, "").toUpperCase();

type Loaded = { meta: ExcelMeta; bytes: Buffer; book: BookSheet[] };
type Box = { f1: number; c1: number; f2: number; c2: number; ref: string };
const boxOf = (ref: string): Box | null => {
  const [a, b = a] = ref.split(":").map((x) => parseCell(x));
  return a && b ? { f1: a.f, c1: a.c, f2: b.f, c2: b.c, ref } : null;
};
const mergesOf = (s: BookSheet) => s.merges.flatMap((m) => boxOf(m) ?? []);
const within = (m: Box, f: number, c: number) => f >= m.f1 && f <= m.f2 && c >= m.c1 && c <= m.c2;

/** Huella de una fila sin sus fórmulas, como la del script para las hojas de Google: si se movió o alguien la cambió, es otra. */
function rowPrint(s: BookSheet, f: number, cols: number): string {
  const parts: RawValue[] = Array.from({ length: cols }, (_, i) => {
    const x = cellAt(s, f, i + 1);
    return x?.f ? "" : value(x);
  });
  while (parts.length && parts[parts.length - 1] === "") parts.pop();
  return createHash("sha256").update(JSON.stringify(parts), "utf8").digest("base64url").slice(0, 22);
}
const widthOf = (s: BookSheet) => Math.min(MAX_COLUMNS, Math.max(1, s.cols));
const headersOf = (s: BookSheet, encabezado: number) => (encabezado ? Array.from({ length: widthOf(s) }, (_, i) => shown(cellAt(s, encabezado, i + 1))) : []);

/** La fila de encima de los títulos (los meses sobre las semanas): lo de una celda combinada vale para todas sus columnas. */
function aboveOf(s: BookSheet, encabezado: number): string[] {
  const up = encabezado - 1;
  if (up < 1) return [];
  const over = mergesOf(s).filter((m) => m.f1 === up);
  return Array.from({ length: Math.min(200, widthOf(s)) }, (_, i) => shown(cellAt(s, up, over.find((m) => i + 1 >= m.c1 && i + 1 <= m.c2)?.c1 ?? i + 1)));
}

/** Qué filas puede tocar la persona (lo mismo que `permiso_` del script). */
function owners(s: BookSheet, limite: SheetLimit, encabezado: number): { can: (f: number) => boolean; column: number; value?: string } {
  if (limite.tipo === "todo") return { can: () => true, column: 0 };
  const column = headersOf(s, encabezado).map(plain).indexOf(plain(limite.columna)) + 1;
  if (!column) throw expected(`Ya no existe la columna «${limite.columna}» que dice de quién es cada fila.`, 409);
  const merged = mergesOf(s).filter((m) => column >= m.c1 && column <= m.c2);
  const owner = (f: number) => {
    const m = merged.find((x) => f >= x.f1 && f <= x.f2);
    return shown(cellAt(s, m ? m.f1 : f, m ? m.c1 : column));
  };
  return { can: (f) => f > encabezado && plain(owner(f)) === plain(limite.valor), column, value: limite.valor };
}

/** Una fila como la entrega el script de las hojas de Google. */
function rowOf(s: BookSheet, n: number, merges: Box[]): SheetReadRow {
  const cols = widthOf(s);
  const row: SheetReadRow = { n, h: rowPrint(s, n, cols), v: [], t: {}, f: {}, m: {} };
  for (let c = 1; c <= cols; c++) {
    const x = cellAt(s, n, c);
    const v = value(x);
    row.v.push(v);
    const text = shown(x);
    if (text !== String(v)) row.t[c] = text;
    if (x?.f) row.f[c] = x.f;
    const look = s.looks?.[`${n}:${c}`];
    if (look) (row.e ??= {})[c] = look;
    const m = merges.find((b) => within(b, n, c));
    if (m && (m.f1 !== n || m.c1 !== c)) row.m[c] = m.ref;
  }
  return row;
}

/** Lee filas de una pestaña: las pedidas (`filas`) o, desde `desde`, las de la persona que contienen lo que busca. */
export function readTab(s: BookSheet, titulo: string, tab: { encabezado: number; limite: SheetLimit }, q: { filas?: number[]; buscar?: string; desde?: number; cantidad?: number }): SheetRead {
  const allowed = owners(s, tab.limite, tab.encabezado);
  const merges = mergesOf(s);
  let wanted: number[] = [];
  let hayMas = false;
  if (q.filas) wanted = [...new Set(q.filas)].filter((f) => f >= 1 && f <= MAX_ROW).sort((a, b) => a - b).slice(0, MAX_ROWS);
  else {
    const words = plain(q.buscar ?? "").split(" ").filter(Boolean);
    for (let f = Math.max(q.desde ?? 1, tab.encabezado + 1); f <= s.rows; f++) {
      if (!allowed.can(f)) continue;
      const line = words.length ? plain(Array.from({ length: widthOf(s) }, (_, i) => shown(cellAt(s, f, i + 1))).join(" ")) : "";
      if (!words.every((w) => line.includes(w))) continue;
      if (wanted.length >= Math.min(MAX_ROWS, q.cantidad ?? 100)) {
        hayMas = true;
        break;
      }
      wanted.push(f);
    }
  }
  const filas = wanted.map((n) => {
    const row = rowOf(s, n, merges);
    return !allowed.can(n) && !row.v.every((v) => v === "") ? { n, ajena: true as const } : row;
  });
  return { titulo, pestana: s.name, zona: "", idioma: "", arriba: aboveOf(s, tab.encabezado), encabezados: headersOf(s, tab.encabezado), filas, ultima: s.rows, maxima: MAX_ROW, columnas: MAX_COL, hayMas, ...(s.leyenda ? { leyenda: s.leyenda.filter((l) => /^[0-9A-F]{6}$/.test(l.fondo)).slice(0, 300) } : {}) };
}

/** ¿La celda quedó como se aprobó? */
function matches(x: BookCell | undefined, want: CellValue): boolean {
  if (want.tipo === "vacio") return !x || (x.v === "" && !x.f);
  if (want.tipo === "formula") return Boolean(x?.f) && normFormula(x!.f!) === normFormula(String(want.valor));
  if (!x || x.f) return false;
  return JSON.stringify(x.v) === JSON.stringify(want.valor);
}
/** ¿La celda sigue como estaba en la vista previa? */
function wasBefore(x: BookCell | undefined, antes: Change["celdas"][number]["antes"]): boolean {
  if ((x?.f ?? "") !== (antes.formula ?? "")) return false;
  return Boolean(antes.formula) || JSON.stringify(value(x)) === JSON.stringify(antes.valor);
}

/** Lo que cambió entre dos versiones del libro, en todas las pestañas. Las fórmulas que solo dan otro resultado van aparte. */
export function diffBooks(before: BookSheet[], after: BookSheet[]): { cells: Array<{ hoja: string; gid: number; f: number; c: number; antes?: BookCell; despues?: BookCell }>; recalculadas: number; estructura: string[] } {
  const estructura: string[] = [];
  const cells: ReturnType<typeof diffBooks>["cells"] = [];
  let recalculadas = 0;
  if (before.map((s) => `${s.gid}:${s.name}`).join("|") !== after.map((s) => `${s.gid}:${s.name}`).join("|")) estructura.push("las pestañas");
  for (const a of before) {
    const b = after.find((x) => x.gid === a.gid);
    if (!b) continue;
    if ([...a.merges].sort().join() !== [...b.merges].sort().join()) estructura.push(`las celdas combinadas de «${a.name}»`);
    for (const key of new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])) {
      const x = a.cells[key], y = b.cells[key];
      if ((x?.f ?? "") !== (y?.f ?? "")) {
        if (!x?.f || !y?.f || normFormula(x.f) !== normFormula(y.f)) cells.push({ hoja: a.name, gid: a.gid, f: Number(key.split(":")[0]), c: Number(key.split(":")[1]), antes: x, despues: y });
        continue;
      }
      if (JSON.stringify(value(x)) === JSON.stringify(value(y))) continue;
      if (x?.f) recalculadas++;
      else cells.push({ hoja: a.name, gid: a.gid, f: Number(key.split(":")[0]), c: Number(key.split(":")[1]), antes: x, despues: y });
    }
  }
  return { cells, recalculadas, estructura };
}

/** Celdas cuyo color o negrita no es el que debía quedar. En las que se escribieron no cuenta: una vacía toma el formato de la de arriba. */
function lookDiff(want: BookSheet[], after: BookSheet[], gid: number, skip: Set<string>): string[] {
  return want.flatMap((w) => {
    const a = after.find((x) => x.gid === w.gid);
    if (!a || !w.looks || !a.looks) return [];
    return [...new Set([...Object.keys(w.looks), ...Object.keys(a.looks)])]
      .filter((k) => (w.looks![k] ?? "") !== (a.looks![k] ?? "") && !(w.gid === gid && skip.has(k)))
      .map((k) => `el formato de ${w.name}!${a1(Number(k.split(":")[0]), Number(k.split(":")[1]))}`);
  });
}

/** El libro nuevo tiene exactamente lo aprobado: ni una celda más, ni una menos. Devuelve lo comprobado o qué sobra y qué falta. */
export function checkOnly(change: Change, sheetGid: number, before: BookSheet[], after: BookSheet[]): { ok: true; verificado: string[]; recalculadas: number } | { ok: false; sobra: string[]; falta: string[] } {
  const d = diffBooks(before, after);
  d.cells.sort((x, y) => x.gid - y.gid || x.f - y.f || x.c - y.c);
  const approved = new Map(change.celdas.map((x) => [`${x.f}:${x.c}`, x]));
  const sheet = after.find((s) => s.gid === sheetGid);
  const sobra = [...d.estructura, ...d.cells.filter((x) => x.gid !== sheetGid || !approved.has(`${x.f}:${x.c}`)).map((x) => `${x.hoja}!${a1(x.f, x.c)}`)];
  sobra.push(...lookDiff(before, after, sheetGid, new Set(change.celdas.map((x) => `${x.f}:${x.c}`))));
  const falta = change.celdas.filter((x) => !sheet || !matches(cellAt(sheet, x.f, x.c), x.despues)).map((x) => a1(x.f, x.c));
  if (sobra.length || falta.length) return { ok: false, sobra, falta };
  const name = sheet!.name;
  const verificado = d.cells.map((x) => `${name}!${a1(x.f, x.c)}: ${x.antes?.f ?? (shown(x.antes) || "vacía")} → ${x.despues?.f ?? (shown(x.despues) || "vacía")}`);
  return { ok: true, verificado, recalculadas: d.recalculadas };
}

/**
 * El libro como debe quedar con un cambio que agrega o borra filas o da formato: las celdas aprobadas y, de abajo hacia arriba, las filas nuevas (las de
 * abajo se corren, las fórmulas que las nombran también, las nuevas copian las fórmulas de su fila modelo y los rangos que terminan
 * justo antes crecen según `crecer`); al final, sin las filas que se borran.
 */
export function expectedBook(change: Change, gid: number, before: BookSheet[]): BookSheet[] {
  const book = before.map((x) => ({ ...x, cells: { ...x.cells }, merges: [...x.merges], ...(x.looks ? { looks: { ...x.looks } } : {}) }));
  const sheet = book.find((x) => x.gid === gid);
  if (!sheet) return book;
  for (const x of change.celdas) {
    const key = `${x.f}:${x.c}`;
    if (x.despues.tipo === "vacio") delete sheet.cells[key];
    else sheet.cells[key] = x.despues.tipo === "formula" ? { v: "", f: String(x.despues.valor) } : { v: x.despues.valor };
  }
  const looks = sheet.looks;
  const setLook = (key: string, l: string) => {
    if (!looks) return;
    if (l) sheet.looks![key] = l;
    else delete sheet.looks![key];
  };
  // El formato se toma de como estaba la hoja antes del cambio.
  const seen = (cells: Record<string, string>, f: number, c: number) => ({ por: new Map([[f, { e: { [c]: cells[`${f}:${c}`] ?? "" } }]]) }) as unknown as Shape;
  const after = (cells: Record<string, string>, st: Style, f: number, c: number) => lookOf(st, { f, c }, seen(cells, (st.de ?? { f }).f, (st.de ?? { c }).c));
  if (looks) {
    const was = { ...looks };
    for (const x of change.estilos ?? []) setLook(`${x.f}:${x.c}`, after(was, x, x.f, x.c));
  }
  for (const ins of change.insertar ?? []) {
    const at = ins.despues + 1, n = ins.filas.length;
    const sh: Shift = { sheet: sheet.name, axis: "row", at, n, ...(ins.crecer ? { crecer: ins.crecer } : {}) };
    for (const b of book) for (const [k, x] of Object.entries(b.cells)) if (x.f) b.cells[k] = { ...x, f: shiftFormula(x.f, b.name, sh) };
    const moved: Record<string, BookCell> = {};
    for (const [k, x] of Object.entries(sheet.cells)) {
      const [f, c] = k.split(":").map(Number);
      moved[`${f >= at ? f + n : f}:${c}`] = x;
    }
    sheet.cells = moved;
    if (sheet.looks) sheet.looks = Object.fromEntries(Object.entries(sheet.looks).map(([k, l]) => {
      const [f, c] = k.split(":").map(Number);
      return [`${f >= at ? f + n : f}:${c}`, l];
    }));
    sheet.merges = sheet.merges.map((m) => shiftRef(m, sh) ?? m);
    sheet.rows += n;
    ins.filas.forEach((row, i) => {
      const r = at + i;
      const model = row.comoAhora >= at ? row.comoAhora + n : row.comoAhora;
      for (const [k, x] of Object.entries(sheet.cells)) {
        const [f, c] = k.split(":").map(Number);
        if (f === model && x.f && !row.propias) sheet.cells[`${r}:${c}`] = { v: "", f: copyFormula(x.f, r - model, 0) };
      }
      if (row.propias) for (const [c, f] of Object.entries(row.formulas)) sheet.cells[`${r}:${c}`] = { v: "", f };
      for (const [c, v] of Object.entries(row.valores)) if (v.tipo !== "vacio") sheet.cells[`${r}:${c}`] = { v: v.valor };
      if (sheet.looks) {
        const was = { ...sheet.looks };
        for (const [k, l] of Object.entries(was)) if (Number(k.split(":")[0]) === model) sheet.looks[`${r}:${k.split(":")[1]}`] = l;
        for (const [c, st] of Object.entries(row.estilos ?? {})) {
          const from = st.de ? { ...st, de: { ...st.de, f: st.de.f >= at ? st.de.f + n : st.de.f } } : { ...st, de: { f: model, c: Number(c) } };
          const l = after(was, from, r, Number(c));
          if (l) sheet.looks[`${r}:${c}`] = l;
          else delete sheet.looks[`${r}:${c}`];
        }
      }
    });
  }
  for (const f of afterInserts(change)) {
    const sh: Shift = { sheet: sheet.name, axis: "row", at: f, n: -1 };
    const up = <T>(cells: Record<string, T>) => Object.fromEntries(Object.entries(cells).flatMap(([k, x]) => {
      const [r, c] = k.split(":").map(Number);
      return r === f ? [] : [[`${r > f ? r - 1 : r}:${c}`, x]];
    })) as Record<string, T>;
    sheet.cells = up(sheet.cells);
    if (sheet.looks) sheet.looks = up(sheet.looks);
    for (const b of book) for (const [k, x] of Object.entries(b.cells)) if (x.f) b.cells[k] = { ...x, f: shiftFormula(x.f, b.name, sh) };
    sheet.merges = sheet.merges.flatMap((m) => shiftRef(m, sh) ?? []);
    sheet.rows--;
  }
  return book;
}

/** Las filas que se borran, de abajo hacia arriba, con el número que tienen después de agregar las nuevas. */
export const afterInserts = (c: Pick<Change, "borrar" | "insertar">): number[] => [...(c.borrar ?? [])].sort((a, b) => b - a).map((f) => f + (c.insertar ?? []).reduce((n, x) => n + (x.despues < f ? x.filas.length : 0), 0));

/** Con filas nuevas, borradas o con otro formato: el libro quedó exactamente como `expectedBook`, salvo los resultados de las fórmulas. */
export function checkPlan(change: Change, gid: number, before: BookSheet[], after: BookSheet[]): { ok: true; verificado: string[]; recalculadas: number } | { ok: false; sobra: string[]; falta: string[] } {
  const want = expectedBook(change, gid, before);
  const sobra: string[] = [], falta: string[] = [];
  if (want.map((x) => `${x.gid}:${x.name}`).join("|") !== after.map((x) => `${x.gid}:${x.name}`).join("|")) sobra.push("las pestañas");
  let recalculadas = 0;
  for (const w of want) {
    const a = after.find((x) => x.gid === w.gid);
    if (!a) continue;
    if ([...w.merges].sort().join() !== [...a.merges].sort().join()) sobra.push(`las celdas combinadas de «${w.name}»`);
    for (const key of new Set([...Object.keys(w.cells), ...Object.keys(a.cells)])) {
      const x = w.cells[key], y = a.cells[key];
      const [f, c] = key.split(":").map(Number);
      const where = `${w.name}!${a1(f, c)}`;
      if (x?.f || y?.f) {
        if (!x?.f || !y?.f || normFormula(x.f) !== normFormula(y.f)) (x?.f ? falta : sobra).push(where);
        else if (JSON.stringify(value(x)) !== JSON.stringify(value(y))) recalculadas++;
        continue;
      }
      if (JSON.stringify(value(x)) !== JSON.stringify(value(y))) (value(x) !== "" ? falta : sobra).push(where);
    }
  }
  // Donde se escribió sin pedir un formato, una celda vacía toma el de la de arriba: ahí no se compara.
  const dressed = new Set((change.estilos ?? []).map((x) => `${x.f}:${x.c}`));
  const moved = (f: number) => {
    const g = f + (change.insertar ?? []).reduce((n, x) => n + (x.despues < f ? x.filas.length : 0), 0);
    return g - afterInserts(change).filter((x) => x < g).length;
  };
  sobra.push(...lookDiff(want, after, gid, new Set(change.celdas.filter((x) => !dressed.has(`${x.f}:${x.c}`)).map((x) => `${moved(x.f)}:${x.c}`))));
  if (sobra.length || falta.length) return { ok: false, sobra, falta };
  const name = after.find((x) => x.gid === gid)?.name ?? "";
  const added = (change.insertar ?? []).reduce((n, x) => n + x.filas.length, 0);
  const verificado = [...change.celdas.map((x) => `${name}!${a1(x.f, x.c)}: ${x.antes.formula ?? (x.antes.tipo === "vacio" ? "vacía" : typeof x.antes.valor === "object" ? x.antes.valor.fecha : String(x.antes.valor))} → ${typeof x.despues.valor === "object" ? x.despues.valor.fecha : String(x.despues.valor) || "vacía"}`), ...(added ? [`${name}: ${added === 1 ? "1 fila nueva" : `${added} filas nuevas`}, con su formato y sus fórmulas`] : []), ...(change.borrar?.length ? [`${name}: ${change.borrar.length === 1 ? "1 fila borrada" : `${change.borrar.length} filas borradas`}`] : []), ...(change.estilos?.length ? [`${name}: formato de ${change.estilos.length} ${change.estilos.length === 1 ? "celda" : "celdas"}`] : [])];
  return { ok: true, verificado, recalculadas };
}

export type TabChange = { accion: "copiar"; modelo: number; antes: string; nombre: string } | { accion: "renombrar"; gid: number; antes: string; nombre: string } | { accion: "borrar"; gid: number; antes: string };

/** Después de crear, renombrar o borrar una pestaña: solo cambió eso. El resultado: la pestaña como quedó, o qué está mal. */
export function checkTabs(op: TabChange, before: BookSheet[], after: BookSheet[]): { ok: true; gid: number; nombre: string } | { ok: false; motivo: string } {
  const sameCells = (a: BookSheet, b: BookSheet, from?: string, to?: string) => {
    if ([...a.merges].sort().join() !== [...b.merges].sort().join()) return false;
    for (const key of new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])) {
      const x = a.cells[key], y = b.cells[key];
      if (x?.f || y?.f) {
        if (!x?.f || !y?.f || normFormula(from ? renameSheet(x.f, from, to!) : x.f) !== normFormula(y.f)) return false;
      } else if (JSON.stringify(value(x)) !== JSON.stringify(value(y))) return false;
    }
    return true;
  };
  const target = op.accion === "copiar" ? op.modelo : op.gid;
  const source = before.find((x) => x.gid === target);
  if (!source) return { ok: false, motivo: "Esa pestaña ya no está en el archivo." };
  const kept = before.filter((x) => !(op.accion === "borrar" && x.gid === op.gid));
  for (const b of kept) {
    const a = after.find((x) => x.gid === b.gid);
    const name = op.accion === "renombrar" && b.gid === op.gid ? op.nombre : b.name;
    if (!a || a.name !== name || !sameCells(b, a, op.accion === "renombrar" ? op.antes : undefined, op.accion === "renombrar" ? op.nombre : undefined)) return { ok: false, motivo: `La pestaña «${b.name}» no quedó igual.` };
  }
  const fresh = after.filter((x) => !before.some((b) => b.gid === x.gid));
  if (op.accion !== "copiar") {
    if (fresh.length || after.length !== kept.length) return { ok: false, motivo: "Cambiaron otras pestañas." };
    return { ok: true, gid: target, nombre: op.accion === "renombrar" ? op.nombre : source.name };
  }
  if (fresh.length !== 1 || fresh[0].name !== op.nombre || after.length !== before.length + 1) return { ok: false, motivo: "La pestaña nueva no quedó." };
  if (!sameCells(source, fresh[0])) return { ok: false, motivo: "La pestaña nueva no quedó igual a la modelo." };
  return { ok: true, gid: fresh[0].gid, nombre: fresh[0].name };
}

/** Lo que se escribe en la celda, como lo entiende el editor de Excel. */
function toExcel(x: CellValue): unknown {
  if (x.tipo === "vacio") return null;
  if (x.tipo === "fecha") {
    const f = (x.valor as { fecha: string }).fecha;
    return f.length > 10 ? Date.parse(`${f}Z`) / 86_400_000 + 25_569 : f;
  }
  return x.valor;
}

type Outcome = { status: "hecha" | "cambio" | "rechazada" | "incierta"; result: Record<string, unknown> };

export type Excel = ReturnType<typeof createExcel>;

export function createExcel(deps: { puente: Puente }) {
  const { puente } = deps;
  /** Lo último bajado de cada archivo, por persona: si Drive dice que no cambió (md5), no se baja otra vez. */
  const cache = new Map<string, Loaded>();
  const remember = (key: string, v: Loaded) => {
    cache.delete(key);
    cache.set(key, v);
    while (cache.size > 6) cache.delete(cache.keys().next().value!);
  };

  const ask = (user: UserRow, body: Record<string, unknown>, signal?: AbortSignal) =>
    puente.ask(user, "hoja_leer", body, signal).catch((e: Error) => Promise.reject(isExpected(e) && /versión anterior/.test(e.message) ? expected(OLD_BRIDGE, 409) : e));

  const open = async (meta: ExcelMeta, contenido: string | undefined): Promise<Loaded> => {
    if (!contenido) throw expected("Google no entregó el archivo. Intenta de nuevo.", 409);
    const bytes = Buffer.from(contenido, "base64");
    if (md5(bytes) !== meta.md5) throw expected("El archivo llegó incompleto desde Drive. Intenta de nuevo.", 409);
    return { meta, bytes, book: await workbookGrid(XLSX_NAME.test(meta.nombre) ? meta.nombre : `${meta.nombre}.xlsx`, bytes) };
  };

  /** El archivo como está ahora en Drive. */
  async function load(user: UserRow, archivo: string, signal?: AbortSignal): Promise<Loaded> {
    const key = `${user.id}:${archivo}`;
    const had = cache.get(key);
    const r = ExcelSchemas.bajar.parse(await ask(user, { op: "excel_bajar", archivo, ...(had ? { conocida: had.meta.md5 } : {}) }, signal));
    const now = r.igual && had?.meta.md5 === r.meta.md5 ? { ...had, meta: r.meta } : await open(r.meta, r.contenido);
    remember(key, now);
    return now;
  }

  /** Para vincularlo: nombre y pestañas con sus primeras filas (lo mismo que `hoja_info` de una hoja de Google). */
  async function info(user: UserRow, archivo: string, signal?: AbortSignal) {
    const { meta, book } = await load(user, archivo, signal);
    return {
      titulo: meta.nombre,
      pestanas: book
        .filter((s) => !s.hidden)
        .slice(0, 60)
        .map((s) => ({ gid: s.gid, nombre: s.name, filas: s.rows, columnas: widthOf(s), muestra: Array.from({ length: Math.min(SAMPLE, s.rows) }, (_, i) => Array.from({ length: widthOf(s) }, (_, j) => shown(cellAt(s, i + 1, j + 1)).slice(0, 300))) })),
    };
  }

  /** Filas de una pestaña, y con qué versión del archivo se leyeron. */
  async function read(user: UserRow, archivo: string, tab: { gid: number; encabezado: number; limite: SheetLimit }, q: Parameters<typeof readTab>[3], signal?: AbortSignal): Promise<SheetRead & { md5: string }> {
    const { meta, book } = await load(user, archivo, signal);
    const s = book.find((x) => x.gid === tab.gid);
    if (!s) throw expected("Esa pestaña ya no existe en el archivo.", 409);
    return { ...readTab(s, meta.nombre, tab, q), md5: meta.md5 };
  }

  /**
   * ¿Las celdas, las filas y lo que se pidió comprobar siguen como en la vista previa? (lo mismo que revisa el script de las hojas de
   * Google antes de escribir). null: sí.
   */
  function stillAsSeen(c: Change, s: BookSheet): { status: "cambio" | "rechazada"; motivo: string; celdas?: string[] } | null {
    const titles = headersOf(s, c.encabezado);
    if (Object.entries(c.titulos).some(([col, t]) => (titles[Number(col) - 1] ?? "") !== t)) return { status: "cambio", motivo: "Las columnas del archivo cambiaron de lugar o de nombre." };
    const above = c.arriba ? aboveOf(s, c.encabezado) : [];
    if (Object.entries(c.arriba ?? {}).some(([col, t]) => (above[Number(col) - 1] ?? "") !== t)) return { status: "cambio", motivo: "Lo que va encima de los títulos (como el mes) cambió." };
    let allowed: ReturnType<typeof owners>;
    try {
      allowed = owners(s, c.limite, c.encabezado);
    } catch (e) {
      return { status: "rechazada", motivo: (e as Error).message };
    }
    const merges = mergesOf(s);
    const changed: string[] = [];
    for (const x of c.celdas) {
      const empty = rowOf(s, x.f, merges).v.every((v) => v === "");
      const takes = empty && c.celdas.some((y) => y.f === x.f && y.c === allowed.column && plain(String(y.despues.valor)) === plain(allowed.value ?? ""));
      if (x.f <= c.encabezado || !(allowed.can(x.f) || takes)) return { status: "rechazada", motivo: `La celda ${a1(x.f, x.c)} está fuera de lo que puedes cambiar.` };
      const m = merges.find((b) => within(b, x.f, x.c));
      if (m && (m.f1 !== x.f || m.c1 !== x.c)) return { status: "rechazada", motivo: `La celda ${a1(x.f, x.c)} está combinada (${m.ref}).` };
      if ((cellAt(s, x.f, x.c)?.f || x.despues.tipo === "formula") && !c.formulas) return { status: "rechazada", motivo: `La celda ${a1(x.f, x.c)} tiene una fórmula.` };
      if (!wasBefore(cellAt(s, x.f, x.c), x.antes)) changed.push(a1(x.f, x.c));
    }
    for (const f of c.borrar ?? []) if (f <= c.encabezado || !(allowed.can(f) || rowOf(s, f, merges).v.every((v) => v === ""))) return { status: "rechazada", motivo: `La fila ${f} está fuera de lo que puedes borrar.` };
    for (const [f, h] of Object.entries(c.huellas)) if (rowPrint(s, Number(f), widthOf(s)) !== h) changed.push(`fila ${f}`);
    for (const v of c.verificar ?? []) if (!expectedIn(cellAt(s, v.f, v.c), v.valor)) changed.push(`${a1(v.f, v.c)} (debía decir «${v.valor}»)`);
    return changed.length ? { status: "cambio", motivo: "El archivo ya no dice lo que se vio en la vista previa.", celdas: [...new Set(changed)] } : null;
  }

  /** Sube el libro nuevo y trae lo que quedó en Drive. */
  async function upload(user: UserRow, archivo: string, base: string, bytes: Buffer): Promise<{ status: "subida"; after: Loaded; revision?: string } | Outcome> {
    const id = await puente.send(user, "hoja_leer", { op: "excel_subir", archivo, base, md5: md5(bytes) }, { contenido: bytes.toString("base64") });
    const t = await puente.wait(user, id, UPLOAD_WAIT_MS);
    const error = (t?.result as { error?: { clase: string; texto: string } } | null)?.error;
    if (t?.status === "hecha" && !error) {
      const r = ExcelSchemas.subir.parse(t.result);
      if (r.estado === "cambio") return { status: "cambio", result: { motivo: `${r.meta.quien ? `${r.meta.quien} guardó` : "Alguien guardó"} el archivo justo antes de subirlo: no se subió nada. Prepara el cambio otra vez.` } };
      try {
        return { status: "subida", after: await open(r.meta, r.contenido), revision: r.subida?.revision };
      } catch {
        return { status: "subida", after: await load(user, archivo), revision: r.subida?.revision };
      }
    }
    if (error && BEFORE_UPLOAD.has(error.clase)) return { status: "rechazada", result: { motivo: error.clase === "desconocida" ? OLD_BRIDGE : error.texto } };
    // Sin respuesta: se mira, sin escribir, qué tiene Drive ahora.
    try {
      const now = ExcelSchemas.bajar.parse(await ask(user, { op: "excel_bajar", archivo, conocida: md5(bytes) }));
      if (now.meta.md5 === base) return { status: "rechazada", result: { motivo: "Google no alcanzó a subir el archivo. No cambió nada." } };
      if (now.meta.md5 === md5(bytes)) return { status: "subida", after: await load(user, archivo), revision: now.meta.revision };
    } catch {
      // abajo
    }
    return { status: "incierta", result: { motivo: "Google no confirmó si subió el archivo: mira en Drive su historial de versiones antes de repetirlo." } };
  }

  /** Vuelve a dejar en Drive la versión anterior, si lo último sigue siendo lo que subió Linky. */
  async function restore(user: UserRow, archivo: string, si: string, base: Loaded): Promise<boolean> {
    const id = await puente.send(user, "hoja_leer", { op: "excel_restaurar", archivo, si, md5: base.meta.md5 }, { contenido: base.bytes.toString("base64") });
    const t = await puente.wait(user, id, UPLOAD_WAIT_MS);
    const r = t?.status === "hecha" ? ExcelSchemas.restaurar.safeParse(t.result) : null;
    return Boolean(r?.success && r.data.estado === "restaurada" && r.data.meta.md5 === base.meta.md5);
  }

  /** El libro con el cambio, ya comprobado, sin subir nada; o por qué no se puede. */
  async function edit(base: Loaded, sheet: BookSheet, c: Change): Promise<{ edited: Loaded; pending: number; check: typeof checkPlan } | { motivo: string }> {
    let edited: Loaded;
    let pending = 0;
    const styles = (x: Style) => ({ ...(x.de ? { de: a1(x.de.f, x.de.c) } : {}), ...(x.fondo !== undefined ? { fondo: x.fondo } : {}), ...(x.negrita !== undefined ? { negrita: x.negrita } : {}), ...(x.letra ? { letra: x.letra } : {}) });
    try {
      const edits = [
        // El formato primero: se copia de como estaba la hoja.
        ...(c.estilos?.length ? [{ accion: "vestir", en: sheet.name, valores: { celdas: Object.fromEntries(c.estilos.map((x) => [a1(x.f, x.c), styles(x)])) } }] : []),
        ...(c.celdas.length ? [{ accion: "celdas", en: sheet.name, valores: { celdas: Object.fromEntries(c.celdas.map((x) => [a1(x.f, x.c), x.copiada && x.despues.tipo === "formula" ? { copiada: String(x.despues.valor) } : toExcel(x.despues)])), ...(c.insertar?.length || c.estilos?.length ? { heredar: false } : {}) } }] : []),
        // Las filas nuevas, de abajo hacia arriba, con el formato y las fórmulas de su fila modelo.
        ...(c.insertar ?? []).map((ins) => ({
          accion: "agregar",
          en: sheet.name,
          valores: {
            filas: ins.filas.map((r) => Object.fromEntries(Object.entries(r.valores).map(([col, v]) => [columnName(Number(col)), toExcel(v)]))),
            lugar: ins.despues + 1,
            como: ins.filas.map((r) => r.comoAhora),
            detalle: ins.filas.map((r) => ({ ...(r.propias ? { formulas: Object.fromEntries(Object.entries(r.formulas).map(([col, f]) => [col, r.pedidas?.includes(Number(col)) ? f : { copiada: f }])) } : {}), ...(r.estilos ? { estilos: Object.fromEntries(Object.entries(r.estilos).map(([col, x]) => [col, styles(x.de ? x : { ...x, de: { f: r.comoAhora, c: Number(col) } })])) } : {}) })),
            ...(ins.crecer ? { crecer: ins.crecer } : {}),
          },
        })),
        ...(c.borrar?.length ? [{ accion: "quitar", en: sheet.name, valores: { filas: afterInserts(c) } }] : []),
      ];
      const r = await setWorkbookCells(base.meta.nombre, base.bytes, edits);
      pending = r.pending;
      edited = { meta: base.meta, bytes: r.bytes, book: await workbookGrid(base.meta.nombre, r.bytes) };
    } catch (e) {
      return { motivo: `No se pudo armar el cambio: ${isExpected(e) ? (e as Error).message : "el archivo tiene una forma que Linky no cambia sin riesgo"}. No se subió nada.` };
    }
    if (edited.bytes.length > PUENTE.maxExcelBytes) return { motivo: "El archivo quedaría demasiado grande para subirlo por el puente. No se subió nada." };
    const check = c.insertar?.length || c.borrar?.length || c.estilos?.length ? checkPlan : checkOnly;
    const local = check(c, c.gid, base.book, edited.book);
    if (!local.ok) return { motivo: `El cambio tocaba más de lo aprobado (${[...local.sobra, ...local.falta].slice(0, 5).join(", ")}). No se subió nada.` };
    return { edited, pending, check };
  }

  /** Arma el cambio sin subirlo, antes de mostrarlo: lo que no se pueda hacer se dice en la vista previa y no después de permitirlo. */
  async function rehearse(user: UserRow, c: Change): Promise<string | null> {
    const base = cache.get(`${user.id}:${c.archivo}`);
    const sheet = base?.book.find((x) => x.gid === c.gid);
    if (!base || !sheet || base.meta.md5 !== c.excel?.md5) return null;
    const r = await edit(base, sheet, c);
    return "motivo" in r ? r.motivo.replace(" No se subió nada.", "") : null;
  }

  /** Aplica un cambio aprobado. Nunca lanza: todo termina en un estado con su motivo. */
  async function apply(user: UserRow, c: Change): Promise<Outcome> {
    let base: Loaded;
    try {
      base = await load(user, c.archivo);
    } catch (e) {
      return { status: "rechazada", result: { motivo: isExpected(e) ? (e as Error).message : "No se pudo leer el archivo en Drive." } };
    }
    const sheet = base.book.find((s) => s.gid === c.gid);
    if (!sheet) return { status: "cambio", result: { motivo: "Esa pestaña ya no está en el archivo." } };
    const seen = stillAsSeen(c, sheet);
    if (base.meta.md5 !== c.excel!.md5) {
      const who = base.meta.quien ? `${base.meta.quien} lo guardó` : "Alguien lo guardó";
      return { status: "cambio", result: { motivo: `El archivo cambió desde la vista previa (${who}${seen?.celdas ? `; cambió ${seen.celdas.slice(0, 5).join(", ")}` : " en otra parte"}). No se editó: prepara el cambio otra vez.`, ...(seen?.celdas ? { celdas: seen.celdas } : {}) } };
    }
    if (seen) return { status: seen.status, result: { motivo: seen.motivo, ...(seen.celdas ? { celdas: seen.celdas } : {}) } };

    const made = await edit(base, sheet, c);
    if ("motivo" in made) return { status: "rechazada", result: { motivo: made.motivo } };
    const { edited, pending, check } = made;

    const up = await upload(user, c.archivo, base.meta.md5, edited.bytes);
    if (up.status !== "subida") return up;
    remember(`${user.id}:${c.archivo}`, up.after);
    const after = check(c, c.gid, base.book, up.after.book);
    const notes = [...(pending ? [`${pending} ${pending === 1 ? "fórmula se calcula" : "fórmulas se calculan"} al abrir el archivo en Excel.`] : [])];
    if (after.ok) return { status: "hecha", result: { verificado: after.verificado, recalculadas: after.recalculadas, version: up.after.meta.revision, ...(notes.length ? { avisos: notes } : {}) } };

    const odd = [...after.sobra, ...after.falta.map((x) => `${x} no quedó`)].slice(0, 8);
    // Alguien guardó después de Linky: devolver la versión anterior borraría su trabajo.
    if (up.revision && up.after.meta.revision && up.revision !== up.after.meta.revision) {
      if (!after.falta.length) {
        const now = up.after.book.find((x) => x.gid === c.gid)!;
        const verificado = c.celdas.map((x) => `${sheet.name}!${a1(x.f, x.c)}: ${x.antes.formula ?? (shown(cellAt(sheet, x.f, x.c)) || "vacía")} → ${cellAt(now, x.f, x.c)?.f ?? (shown(cellAt(now, x.f, x.c)) || "vacía")}`);
        return { status: "hecha", result: { verificado, avisos: [...notes, `Después, otra persona guardó el archivo y cambió ${odd.join(", ")}.`] } };
      }
      return { status: "incierta", result: { motivo: `Después de subirlo, otra persona guardó el archivo y lo aprobado no está completo (${odd.join(", ")}). No se restauró para no borrar su trabajo: mira el archivo.` } };
    }
    if (await restore(user, c.archivo, up.after.meta.md5, base)) {
      cache.delete(`${user.id}:${c.archivo}`);
      return { status: "rechazada", result: { motivo: `Al revisar el archivo después de subirlo había diferencias con lo aprobado (${odd.join(", ")}): se restauró la versión anterior.`, celdas: odd } };
    }
    return { status: "incierta", result: { motivo: `Al revisar el archivo después de subirlo había diferencias con lo aprobado (${odd.join(", ")}) y no se pudo restaurar la versión anterior: ábrelo en Drive › Historial de versiones.` } };
  }

  /** Crea (copia de la modelo), renombra o borra una pestaña, comprobado antes de subir y otra vez en Drive. */
  async function tabs(user: UserRow, archivo: string, op: TabChange): Promise<{ gid: number; nombre: string }> {
    const base = await load(user, archivo);
    const target = base.book.find((x) => x.gid === (op.accion === "copiar" ? op.modelo : op.gid));
    if (!target) throw expected("Esa pestaña ya no está en el archivo.", 409);
    if (target.name !== op.antes) throw expected(`La pestaña ahora se llama «${target.name}»: vuelve a vincular la hoja.`, 409);
    const edit = op.accion === "copiar" ? { accion: "copiar", en: target.name, valores: { nombre: op.nombre } } : op.accion === "renombrar" ? { accion: "poner", en: target.name, valores: { nombre: op.nombre } } : { accion: "quitar", en: target.name };
    let bytes: Buffer;
    try {
      bytes = (await setWorkbookCells(base.meta.nombre, base.bytes, [edit])).bytes;
    } catch (e) {
      throw expected(`No se pudo ${op.accion === "copiar" ? "crear" : op.accion} la pestaña: ${isExpected(e) ? (e as Error).message : "el archivo tiene una forma que Linky no cambia sin riesgo"}. No se subió nada.`, 409);
    }
    const local = checkTabs(op, base.book, await workbookGrid(base.meta.nombre, bytes));
    if (!local.ok) throw expected(`${local.motivo} No se subió nada.`, 409);
    if (bytes.length > PUENTE.maxExcelBytes) throw expected("El archivo quedaría demasiado grande para subirlo por el puente. No se subió nada.", 409);
    const up = await upload(user, archivo, base.meta.md5, bytes);
    if (up.status !== "subida") throw expected(String(up.result.motivo ?? "No se subió nada."), 409);
    remember(`${user.id}:${archivo}`, up.after);
    const after = checkTabs(op, base.book, up.after.book);
    if (after.ok) return { gid: after.gid, nombre: after.nombre };
    if (await restore(user, archivo, up.after.meta.md5, base)) {
      cache.delete(`${user.id}:${archivo}`);
      throw expected(`Al revisar el archivo después de subirlo: ${after.motivo} Se restauró la versión anterior.`, 409);
    }
    throw expected(`Al revisar el archivo después de subirlo: ${after.motivo} No se pudo restaurar la versión anterior: ábrelo en Drive › Historial de versiones.`, 409);
  }

  return { info, read, apply, rehearse, stillAsSeen, tabs };
}

/** ¿La celda dice lo esperado? Se compara lo que se ve y el valor, sin tildes ni mayúsculas. */
export function expectedIn(x: BookCell | undefined, want: string): boolean {
  const w = plain(want);
  const v = value(x);
  return plain(shown(x)) === w || plain(typeof v === "object" ? v.fecha : String(v)) === w || (typeof v === "number" && want.trim() !== "" && Number(want.trim().replace(",", ".")) === v);
}
