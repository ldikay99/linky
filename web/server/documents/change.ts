/**
 * Cambios sobre un documento ya hecho, sin volver a escribirlo: cada cambio dice qué pieza toca (por su referencia o su nombre) y
 * qué le hace; lo demás queda igual. Trabaja sobre el pedido (DocSpec), así que el resultado se valida y se arma como cualquier
 * otro. Cada cambio deja una línea con lo que había y lo que quedó, para mostrársela a la persona.
 */
import { areaText, cellAreas, colLetter, colNumber, plain } from "../../shared/documents.js";
import { grid, shiftAll, type Bad, type Cell, type Grid } from "./grid.js";
import { SpecError } from "./resolve.js";
import { fillFormula } from "./formula.js";
import { addNode, dropNode, linkEnds, linkName, nodeOf } from "./graph.js";
import { FIELD, SLOTS, WHAT, diagramOf, label, fold, pieces, same, settle, short, show, titleOf, type Drawing, type Piece, type Section, type SheetChart, type Slot } from "./pieces.js";
import { SPEC_KEYS, type BlockSpec, type DocSpec, type DiagramSpec, type SheetSpec, type SlideSpec, type TableSpec } from "./spec.js";
import { ensureTotals, keepingTotals } from "./totals.js";

export const ACTIONS = ["poner", "quitar", "agregar", "mover", "reemplazar", "celdas", "ordenar"] as const;
export type Change = { accion: (typeof ACTIONS)[number]; en?: string; a?: string; antes?: boolean; valores?: Record<string, unknown>; buscar?: string; reemplazo?: string };

/** Aplica los cambios en orden sobre una copia. Las referencias son las del documento antes de empezar (o las de lo recién agregado). */
export function applyChanges(original: DocSpec, changes: Change[]): { spec: DocSpec; done: string[] } {
  const spec = structuredClone(original);
  const before = pieces(spec);
  const done: string[] = [];

  const find = (ref: string | undefined, at: number): Piece => {
    const raw = (ref ?? "doc").trim() || "doc";
    const now = pieces(spec);
    const alive = (p?: Piece) => p && [...now.values()].find((q) => q.node === p.node);
    const key = raw.toLowerCase().replace(/\s+/g, "").replace(/^(d\d+)\.g1?$/, "$1.grafica").replace(/^(d\d+)\.t1?$/, "$1.tabla");
    const hit = alive(before.get(key)) ?? now.get(key);
    if (hit) return hit;
    const named = [...now.values()].filter((p) => titleOf(p) && same(titleOf(p)!, raw));
    if (named.length === 1) return named[0];
    const list = [...now.keys()].filter((k) => k !== "doc");
    throw new SpecError(`cambio ${at + 1}: no existe «${raw}». Este documento tiene: ${list.slice(0, 40).join(", ")}${list.length > 40 ? "…" : ""}.`);
  };

  const apply = (c: Change, at: number) => {
    const bad: Bad = (why) => {
      throw new SpecError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    const values = c.valores ?? {};
    switch (c.accion) {
      case "poner":
        if (!Object.keys(values).length) bad("falta «valores» con los campos que cambian");
        {
          // Unas celdas de una hoja (h1!B2:D4): cómo se ven.
          const m = /^(.+?)!([^!]+)$/.exec((c.en ?? "").trim());
          const { rango, celda, celdas, ...rest } = values;
          const cells = m?.[2] ?? rango ?? celda ?? celdas;
          const p = find(m ? m[1].replace(/^'|'$/g, "") : c.en, at);
          if (p.kind === "hoja" && (m || cells !== undefined || STYLE.some((k) => k in values))) done.push(dressCells(p, cells, m ? values : rest, bad));
          else done.push(...put(p, values, bad));
        }
        break;
      case "quitar": {
        const p = find(c.en, at);
        const d = diagramOf(p);
        if (d && (values.enlace || values.nodos)) done.push(...dropFromDiagram(d, values, bad));
        else if (Array.isArray(values.filas) || Array.isArray(values.columnas)) done.push(dropCells(spec, grid(p, bad), p, values, bad));
        else if (p.kind === "nodo") done.push(dropNode(p.diagram, p.node));
        else {
          if (p.kind === "doc") bad("di qué pieza se quita");
          done.push(`${label(p)}: se quitó`);
          remove(p);
        }
        break;
      }
      case "agregar":
        // «a» dice a dónde va lo que se mueve; en lo que se agrega significa lo mismo.
        done.push(add(spec, find(c.en ?? c.a, at), values, c.antes ?? false, bad));
        break;
      case "mover":
        if (!c.a) bad("falta «a»: a dónde va");
        done.push(move(spec, find(c.en, at), find(c.a, at), c.antes ?? false, bad));
        break;
      case "reemplazar": {
        if (!c.buscar) bad("falta «buscar»");
        const p = find(c.en, at);
        const n = replaceText(p.node, c.buscar!, c.reemplazo ?? "");
        if (!n) bad(`no aparece «${short(c.buscar!)}»${p.kind === "doc" ? " en el documento" : ` en ${label(p)}`}`);
        done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${n} ${n === 1 ? "vez" : "veces"})`);
        break;
      }
      case "celdas": {
        const cells = (values.celdas && typeof values.celdas === "object" ? values.celdas : values) as Record<string, unknown>;
        if (!Object.keys(cells).length) bad('falta «valores» con cada celda y su valor, por ejemplo {"B3": 25}');
        done.push(...setCells(find(c.en, at), cells, bad));
        break;
      }
      case "ordenar":
        done.push(sortRows(find(c.en, at), values, bad));
        break;
      default:
        bad(`acción no válida (${ACTIONS.join(", ")})`);
    }
  };
  changes.forEach((c, at) => {
    try {
      // Al cambiar los datos de una tabla, sus totales siguen siendo la suma.
      const data = c.accion === "celdas" || ((c.accion === "agregar" || c.accion === "quitar") && Array.isArray(c.valores?.filas));
      const node = data ? (find(c.en, at).node as unknown as TableSpec) : null;
      if (node && Array.isArray(node.columnas) && Array.isArray(node.filas)) keepingTotals(node, () => apply(c, at));
      else apply(c, at);
    } catch (e) {
      // Una pieza con otra forma de la esperada (un texto donde va una lista): se dice cuál, no se cae.
      if (e instanceof TypeError) throw new SpecError(`cambio ${at + 1} (${c.accion}): «valores» no tiene la forma de esa pieza`);
      throw e;
    }
  });
  return { spec, done };
}

// ---- poner y quitar
/** El antes y el después en palabras: «, de A a B», «: B» si no había nada, «: se quitó» si ya no queda. */
const shift = (old: unknown, now: unknown) => (empty(now) ? ": se quitó" : empty(old) ? `: ${show(now)}` : `, de ${show(old)} a ${show(now)}`);
const empty = (v: unknown) => v === undefined || v === null || v === "";

const STYLE = ["fondo", "color", "negrita"];
/** Color y negrita de unas celdas de una hoja hecha aquí. */
function dressCells(p: Extract<Piece, { kind: "hoja" }>, cells: unknown, v: Record<string, unknown>, bad: Bad): string {
  const areas = typeof cells === "string" ? cellAreas(cells) : null;
  if (!areas) return bad("di en qué celdas, por ejemplo en: h1!A2:D2 (o h1!D:D para toda la columna)");
  const extra = Object.keys(v).filter((k) => !STYLE.includes(k) && k !== "valor");
  if (extra.length || !STYLE.some((k) => k in v)) return bad(`en unas celdas se cambia fondo, color (de la letra) y negrita${extra.length ? `, no ${extra.map((k) => `«${k}»`).join(", ")}` : ""}; lo que dicen, con la acción celdas; el formato de número y la alineación, en «columnas» de la hoja`);
  const celdas = areas.map(areaText).join(",");
  const { valor, ...look } = v;
  const list = (p.node.estilos ??= []);
  const old = list.findIndex((s) => s.celdas === celdas && s.valor === valor);
  const was = old >= 0 ? list.splice(old, 1)[0] : {};
  list.push({ ...was, celdas, ...(valor === undefined || valor === null ? {} : { valor }), ...look } as (typeof list)[number]);
  const said = STYLE.filter((k) => k in v).map((k) => (k === "negrita" ? (v.negrita ? "negrita" : "sin negrita") : v[k] === null ? `sin ${FIELD[k] ?? k}` : `${k === "color" ? "letra" : k} ${show(v[k])}`));
  return `${label(p)}, ${celdas}${valor === undefined || valor === null ? "" : ` donde dice «${short(String(valor), 30)}»`}: ${said.join(", ")}`;
}

function put(p: Piece, values: Record<string, unknown>, bad: Bad): string[] {
  const node = p.node as Record<string, unknown>;
  // Lo que una hoja no tiene se dice: contarlo como hecho sería falso.
  const none = p.kind === "hoja" ? Object.keys(values).filter((k) => !SPEC_KEYS.sheet.includes(k)) : [];
  if (none.length) bad(`una hoja no lleva ${none.map((k) => `«${k}»`).join(", ")}: lleva ${SPEC_KEYS.sheet.join(", ")} (la fila 1 ya queda fija y con filtro)`);
  const out: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    const old = node[k];
    if (v === null || v === undefined) delete node[k];
    else node[k] = v;
    if (JSON.stringify(old) !== JSON.stringify(v ?? undefined)) out.push(`${label(p)}: ${FIELD[k] ?? k}${shift(old, v)}`);
  }
  // Unos colores nuevos mandan sobre los anteriores, vengan de una paleta, de una lista o de una serie.
  if (values.colores && !values.paleta) delete node.paleta;
  if (values.paleta && !values.colores) delete node.colores;
  const chartish = typeof node.grafica === "string";
  if (chartish && (values.colores || values.paleta) && !values.series && Array.isArray(node.series)) for (const s of node.series) if (s && typeof s === "object") delete (s as { color?: string }).color;
  if (chartish && typeof values.grafica === "string") settle(node, values);
  if (values.totales === true && Array.isArray(node.filas)) ensureTotals(node as unknown as TableSpec);
  return out.length ? out : [`${label(p)}: ya estaba así`];
}

function remove(p: Piece) {
  if (p.kind === "parte") delete p.slide[p.slot];
  else if (p.kind !== "doc" && p.kind !== "nodo") (p.list as unknown[]).splice((p.list as unknown[]).indexOf(p.node), 1);
}

// ---- agregar y mover
function insert<T>(list: T[], item: T, near: T | null, before: boolean) {
  const i = near === null ? -1 : list.indexOf(near);
  if (i >= 0) list.splice(before ? i : i + 1, 0, item);
  else if (before) list.unshift(item);
  else list.push(item);
}

/** La pieza puede venir envuelta en su nombre ({"hoja": {…}}): es la misma pieza. */
const WRAP = new Set(["hoja", "seccion", "bloque", "diapositiva", "grafica", "tabla", "diagrama", "imagen"]);
function unwrap(v: Record<string, unknown>): Record<string, unknown> {
  const [only, ...more] = Object.keys(v);
  const inner = v[only];
  if (more.length || !WRAP.has(only) || !inner || typeof inner !== "object" || Array.isArray(inner)) return v;
  return only === "tabla" || only === "diagrama" || only === "imagen" ? { tipo: only, ...inner } : (inner as Record<string, unknown>);
}

function add(spec: DocSpec, p: Piece, wrapped: Record<string, unknown>, before: boolean, bad: Bad): string {
  const graph = diagramOf(p);
  if (graph && (wrapped.nodo || wrapped.enlace || (wrapped.texto && !wrapped.tipo))) return addToDiagram(graph, p.kind === "nodo" ? p : null, wrapped, before, bad);
  const v = unwrap(wrapped);
  // Filas o columnas en una tabla, una hoja o los datos de una gráfica.
  if ((Array.isArray(v.filas) && !v.columnas && !v.nombre && !v.tipo) || v.columna) return addCells(spec, grid(p, bad), p, v, bad);
  const name = String(v.titulo ?? v.nombre ?? v.texto ?? "");
  const said = (what: string) => `${what}${name ? ` «${short(plain(name), 40)}»` : ""}: se agregó`;
  if (spec.hojas?.length) {
    const sheet = p.kind === "hoja" ? p.node : p.kind === "graficaHoja" ? p.sheet : null;
    if (typeof v.grafica === "string") {
      const target = sheet ?? spec.hojas[0];
      insert((target.graficas ??= []), v as SheetChart, p.kind === "graficaHoja" ? p.node : null, before);
      return said(`Gráfica en «${target.nombre}»`);
    }
    if (v.tipo === "imagen" || v.tipo === "diagrama") {
      const target = sheet ?? (p.kind === "dibujo" ? p.sheet : spec.hojas[0]);
      insert((target.dibujos ??= []), v as Drawing, p.kind === "dibujo" ? p.node : null, before);
      return said(`${WHAT[v.tipo]} en «${target.nombre}»`);
    }
    if (typeof v.nombre !== "string") return bad("una hoja nueva lleva «nombre» (y, si tiene datos, «columnas» y «filas»)");
    insert(spec.hojas, { columnas: [], filas: [], ...v } as unknown as SheetSpec, sheet, before && sheet !== null);
    return said("Hoja");
  }
  if (spec.diapositivas?.length) {
    const slide = p.kind === "diapositiva" ? p.node : p.kind === "parte" ? p.slide : null;
    const part = (SLOTS as readonly unknown[]).includes(v.tipo) ? (v.tipo as Slot) : typeof v.grafica === "string" ? "grafica" : v.columnas && !v.titulo ? "tabla" : null;
    if (slide && part) {
      const { tipo: _t, ...rest } = v;
      for (const s of SLOTS) delete slide[s];
      (slide as Record<string, unknown>)[part] = rest;
      return said(`${WHAT[part]} en «${short(slide.titulo, 30)}»`);
    }
    // Antes de todo sigue siendo después de la portada.
    const first = spec.diapositivas[0];
    if (before && (!slide || slide === first) && first.diseno === "portada" && v.diseno !== "portada") insert(spec.diapositivas, v as SlideSpec, first, false);
    else insert(spec.diapositivas, v as SlideSpec, slide, before);
    return said("Diapositiva");
  }
  if (Array.isArray(v.bloques)) {
    const s = p.kind === "seccion" ? p.node : p.kind === "bloque" ? p.section : null;
    insert((spec.secciones ??= []), v as Section, s, before);
    return said("Sección");
  }
  const block = typeof v.tipo !== "string" && typeof v.grafica === "string" ? { tipo: "grafica", ...v } : v;
  if (typeof block.tipo !== "string") return bad("«valores» debe ser un bloque con su «tipo», una sección con «bloques», o filas");
  const list = p.kind === "bloque" ? p.list : p.kind === "seccion" ? p.node.bloques : spec.secciones?.at(-1)?.bloques;
  if (!list) return bad("no hay una sección donde ponerlo");
  // Una imagen con el texto al lado acompaña a lo que sigue: junto a un párrafo, va justo antes de él.
  const beside = block.tipo === "imagen" && block.alrededor === true && p.kind === "bloque" && p.node.tipo === "parrafo";
  insert(list, block as BlockSpec, p.kind === "bloque" ? p.node : null, before || beside);
  return said(WHAT[block.tipo] ?? "Bloque");
}

/** Un nodo o una flecha dentro de un diagrama. */
function addToDiagram(d: DiagramSpec, near: Extract<Piece, { kind: "nodo" }> | null, v: Record<string, unknown>, before: boolean, bad: Bad): string {
  if (v.enlace && typeof v.enlace === "object") {
    const ends = linkEnds(d, v.enlace as Record<string, unknown>, bad);
    const link = { ...(v.enlace as object), de: ends.de.id, a: ends.a.id };
    (d.enlaces ??= []).push(link);
    return `${linkName(d, link)}: se agregó`;
  }
  return addNode(d, (v.nodo && typeof v.nodo === "object" ? v.nodo : v) as Record<string, unknown>, near?.node ?? null, before, bad);
}

function dropFromDiagram(d: DiagramSpec, v: Record<string, unknown>, bad: Bad): string[] {
  if (Array.isArray(v.nodos)) return v.nodos.map((x) => dropNode(d, nodeOf(d, String(x)) ?? bad(`no hay un nodo «${String(x)}»`)));
  const { de, a } = linkEnds(d, v.enlace as Record<string, unknown>, bad);
  const link = d.enlaces?.find((e) => e.de === de.id && e.a === a.id) ?? bad("esa flecha no existe");
  const name = linkName(d, link);
  d.enlaces!.splice(d.enlaces!.indexOf(link), 1);
  return [`${name}: se quitó`];
}

function move(spec: DocSpec, p: Piece, to: Piece, before: boolean, bad: Bad): string {
  const name = label(p);
  if (p.kind === "doc") return bad("di qué pieza se mueve");
  if (p.kind === "nodo") return bad("los nodos se acomodan solos: cambia sus flechas (agregar o quitar «enlace»)");
  if (p.kind === "dibujo") {
    const sheet = to.kind === "hoja" ? to.node : to.kind === "dibujo" || to.kind === "graficaHoja" ? to.sheet : bad("se mueve a una hoja, por ejemplo h2");
    remove(p);
    if (sheet !== p.sheet) delete p.node.ubicacion;
    insert((sheet.dibujos ??= []), p.node, to.kind === "dibujo" ? to.node : null, before);
    return `${name}: ahora en la hoja «${sheet.nombre}»`;
  }
  if (p.node === to.node) return bad("ya está ahí");
  const where = to.kind === "doc" ? (before ? "al comienzo" : "al final") : `${before ? "antes de" : to.kind === "seccion" || to.kind === "hoja" ? "a" : "después de"} ${label(to)}`;
  if (p.kind === "graficaHoja") {
    const sheet = to.kind === "hoja" ? to.node : to.kind === "graficaHoja" ? to.sheet : bad("una gráfica de Excel se mueve a una hoja, por ejemplo h2");
    remove(p);
    const g = p.node;
    if (sheet !== p.sheet) {
      // Sigue tomando los datos de su hoja aunque se vea en otra.
      g.hoja ??= p.sheet.nombre;
      if (same(g.hoja, sheet.nombre)) delete g.hoja;
      delete g.ubicacion;
    }
    insert((sheet.graficas ??= []), g, to.kind === "graficaHoja" ? to.node : null, before);
    return `${name}: ahora en la hoja «${sheet.nombre}»`;
  }
  if (p.kind === "bloque") {
    const list = to.kind === "seccion" ? to.node.bloques : to.kind === "bloque" ? to.list : to.kind === "doc" ? (before ? spec.secciones![0] : spec.secciones!.at(-1)!).bloques : bad("un bloque se mueve a una sección o junto a otro bloque");
    remove(p);
    insert(list, p.node, to.kind === "bloque" ? to.node : null, before);
  } else if (p.kind === "parte") {
    const slide = to.kind === "diapositiva" ? to.node : to.kind === "parte" ? to.slide : bad("se mueve a una diapositiva, por ejemplo d4");
    if (slide[p.slot] && slide !== p.slide) return bad(`la diapositiva de destino ya tiene una ${p.slot}`);
    remove(p);
    (slide as Record<string, unknown>)[p.slot] = p.node;
  } else {
    if (to.kind !== "doc" && to.kind !== p.kind) return bad("se mueve junto a otra pieza igual");
    remove(p);
    insert(p.list as unknown[], p.node, to.kind === "doc" ? null : to.node, before);
  }
  return `${name}: se movió ${where}`;
}

// ---- filas, columnas y celdas
const isCell = (v: unknown): v is Cell => v === null || typeof v === "string" || typeof v === "number";

function addCells(spec: DocSpec, g: Grid, p: Piece, v: Record<string, unknown>, bad: Bad): string {
  if (v.columna) {
    const head = typeof v.columna === "string" ? { titulo: v.columna } : (v.columna as Record<string, unknown>);
    const asked = typeof v.lugar === "string" ? colNumber(v.lugar.toUpperCase()) : 0;
    const at = asked ? Math.min(asked - 1, g.width()) : g.width();
    const values = Array.isArray(v.datos) ? (v.datos as unknown[]).map((x) => (isCell(x) ? x : bad("cada dato debe ser texto o número"))) : [];
    if (typeof v.formula === "string" && !g.sheet) return bad("las fórmulas son de las hojas de Excel: aquí manda los datos ya calculados");
    if (g.sheet) shiftAll(spec, g.sheet, "col", at + 1, 1, bad);
    g.insertCol(at, head, values);
    // La fórmula se escribe para la fila 2 y baja por las demás, como al arrastrarla en Excel.
    if (typeof v.formula === "string") for (let r = 2; r <= g.rows().length + 1; r++) (g.sheet!.formulas ??= []).push({ celda: `${colLetter(at + 1)}${r}`, formula: fillFormula(v.formula, r - 2) });
    return `${label(p)}: se agregó la columna «${short(String(head.titulo ?? ""), 40)}»`;
  }
  const rows = (v.filas as unknown[]).map((r) => (Array.isArray(r) ? r.map((x) => (isCell(x) ? x : bad("cada celda debe ser texto o número"))) : bad("«filas» es una lista de filas, cada una con sus celdas")));
  if (!rows.length) return bad("«filas» está vacía");
  // Sin lugar, al final; si la última fila son los totales, antes de ellos.
  const end = g.rows().length - (g.totals && g.rows().length ? 1 : 0);
  const at = typeof v.lugar === "number" ? Math.min(Math.max(0, v.lugar - 2), g.rows().length) : end;
  if (g.sheet) shiftAll(spec, g.sheet, "row", at + 2, rows.length, bad);
  g.insertRows(at, rows);
  // Una columna calculada sigue calculada en las filas nuevas, como en una tabla de Excel.
  const above = g.sheet?.formulas?.filter((f) => Number(/\d+/.exec(f.celda)![0]) === at + 1) ?? [];
  for (const f of at > 0 ? above : []) {
    const letters = /^[A-Z]+/.exec(f.celda)![0];
    rows.forEach((r, i) => {
      if ((r[colNumber(letters) - 1] ?? null) === null) g.sheet!.formulas!.push({ celda: `${letters}${at + 2 + i}`, formula: fillFormula(f.formula, i + 1) });
    });
  }
  return `${label(p)}: ${rows.length === 1 ? `se agregó la fila «${short(rows[0].filter((x) => x !== null && x !== "").join(" · "), 50)}»` : `se agregaron ${rows.length} filas`}`;
}

function dropCells(spec: DocSpec, g: Grid, p: Piece, v: Record<string, unknown>, bad: Bad): string {
  const said: string[] = [];
  if (Array.isArray(v.filas)) {
    const rows = [...new Set(v.filas.map(Number))].sort((a, b) => b - a);
    for (const r of rows) {
      if (!Number.isInteger(r) || r < 2 || r > g.rows().length + 1) bad(`la fila ${r} no existe (van de la 2 a la ${g.rows().length + 1})`);
      if (g.sheet) shiftAll(spec, g.sheet, "row", r, -1, bad);
      g.dropRow(r - 2);
    }
    said.push(rows.length === 1 ? `la fila ${rows[0]}` : `${rows.length} filas`);
  }
  if (Array.isArray(v.columnas)) {
    const at = (raw: unknown) => {
      const s = String(raw).trim();
      const n = colNumber(s.toUpperCase());
      if (n && n <= g.width()) return n;
      for (let c = 1; c <= g.width(); c++) if (same(String(g.get(c, 1) ?? ""), s)) return c;
      return bad(`la columna «${s}» no existe`);
    };
    for (const c of [...new Set(v.columnas.map(at))].sort((a, b) => b - a)) {
      said.push(`la columna «${short(String(g.get(c, 1) ?? colLetter(c)), 30)}»`);
      if (g.sheet) shiftAll(spec, g.sheet, "col", c, -1, bad);
      g.dropCol(c - 1);
    }
  }
  return `${label(p)}: se quitó ${said.join(" y ")}`;
}

function setCells(p: Piece, cells: Record<string, unknown>, bad: Bad): string[] {
  const g = grid(p, bad);
  const out: string[] = [];
  for (const [raw, v] of Object.entries(cells)) {
    const ref = raw.trim().toUpperCase();
    const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
    if (!m) return bad(`«${raw}» no es una celda, por ejemplo B3 (la fila 1 es el encabezado)`);
    const [col, row] = [colNumber(m[1]), Number(m[2])];
    if (col > g.width()) return bad(`${ref} cae fuera de las ${g.width()} columnas`);
    if (!isCell(v)) return bad(`el valor de ${ref} debe ser texto o número`);
    const sheet = g.sheet;
    const formula = sheet?.formulas?.find((f) => f.celda === ref);
    const old = formula ? `=${formula.formula}` : (g.get(col, row) ?? null);
    if (old === v) continue;
    if (sheet?.formulas) sheet.formulas = sheet.formulas.filter((f) => f !== formula);
    if (typeof v === "string" && v.startsWith("=") && sheet && row > 1) {
      g.set(col, row, null);
      (sheet.formulas ??= []).push({ celda: ref, formula: v.slice(1) });
    } else g.set(col, row, v);
    if (sheet?.formulas && !sheet.formulas.length) delete sheet.formulas;
    out.push(`${label(p)}, ${ref}${shift(old, v)}`);
  }
  if (!out.length) return [`${label(p)}: ya estaba así`];
  return out.length > 6 ? [...out.slice(0, 5), `${label(p)}: y ${out.length - 5} celdas más`] : out;
}

function sortRows(p: Piece, v: Record<string, unknown>, bad: Bad): string {
  const g = grid(p, bad);
  const want = String(v.columna ?? "").trim();
  const letter = colNumber(want.toUpperCase());
  let col = letter <= g.width() ? letter : 0;
  for (let c = 1; !col && c <= g.width(); c++) if (same(String(g.get(c, 1) ?? ""), want)) col = c;
  if (!col) return bad("di por qué columna, con su letra o su nombre");
  const down = !/^(menor|asc|a)/.test(fold(String(v.orden ?? "menor")));
  const all = g.rows().map((r) => [...r]);
  const body = g.totals ? all.slice(0, -1) : all;
  const order = body
    .map((_, i) => i)
    .sort((a, b) => {
      const [x, y] = [body[a][col - 1] ?? "", body[b][col - 1] ?? ""];
      if (x === "" || y === "") return x === y ? 0 : x === "" ? 1 : -1;
      const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "es", { numeric: true });
      return down ? -d : d;
    });
  const sheet = g.sheet;
  if (sheet?.formulas) {
    const own = sheet.formulas.filter((f) => Number(/\d+/.exec(f.celda)![0]) <= body.length + 1);
    if (own.some((f) => colNumber(/^[A-Z]+/.exec(f.celda)![0]) === col)) return bad("esa columna son fórmulas: ordena por una columna con datos");
    const moved = new Map(order.map((from, to) => [from + 2, to + 2]));
    sheet.formulas = sheet.formulas.map((f) => {
      const m = /^([A-Z]+)(\d+)$/.exec(f.celda)!;
      const to = own.includes(f) ? moved.get(Number(m[2])) : undefined;
      // Una fórmula que mira su propia fila viaja con ella.
      return to === undefined ? f : { celda: `${m[1]}${to}`, formula: fillFormula(f.formula, to - Number(m[2]), Number(m[2])) };
    });
  }
  // El color de una fila viaja con ella; el de una zona de varias filas se queda donde está.
  if (sheet?.estilos) {
    const to = new Map(order.map((from, i) => [from + 2, i + 2]));
    for (const s of sheet.estilos) s.celdas = cellAreas(s.celdas)!.map((a) => areaText(a.r1 === a.r2 && to.has(a.r1) ? { ...a, r1: to.get(a.r1)!, r2: to.get(a.r1)! } : a)).join(",");
  }
  order.forEach((from, to) => body[from].forEach((x, j) => g.set(j + 1, to + 2, x)));
  return `${label(p)}: ordenada por «${short(String(g.get(col, 1) ?? colLetter(col)), 30)}», de ${down ? "mayor a menor" : "menor a mayor"}`;
}

// ---- reemplazar texto
const TEXT_KEYS = new Set(["columnas", "cifras", "cita", "valor", "nota", "autor", "conclusion", "notas", "nodos", "enlaces", "firmantes", "cargo", "pie", "campos", "titulo", "subtitulo", "texto", "items", "puntos", "detalle", "nombre", "fuente", "categorias", "ejeX", "ejeY", "ejeY2", "filas"]);
/** Campos que solo son cadenas sueltas cuando nombran algo visible (en una gráfica de hoja, «categorias» es una letra). */
const ONLY_LISTS = new Set(["categorias"]);

function replaceText(node: unknown, from: string, to: string): number {
  const run = (flags: string) => {
    const re = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    let n = 0;
    const walk = (x: unknown, inside: boolean): unknown => {
      if (typeof x === "string") return inside ? x.replace(re, () => (n++, to)) : x;
      if (Array.isArray(x)) x.forEach((v, i) => (x[i] = walk(v, inside && !(v && typeof v === "object" && !Array.isArray(v)))));
      else if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) (x as Record<string, unknown>)[k] = walk(v, TEXT_KEYS.has(k) && !(typeof v === "string" && ONLY_LISTS.has(k)));
      return x;
    };
    walk(node, false);
    return n;
  };
  // Primero tal cual; si no aparece, sin distinguir mayúsculas.
  return run("g") || run("gi");
}
