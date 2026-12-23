/**
 * Plan de trabajo del área, sin escribir nada: compara la pestaña de la persona con sus HU y Tasks de Azure y dice qué cambiar.
 * - Cada HU es una fila de Hito (su número va en Observación); cada Task, una fila de Tarea debajo de su Hito («- Tarea: <número>»).
 * - Una Task sin fila: se usa una fila de Tarea vacía de su Hito o se inserta una nueva al final del bloque, con el formato y las
 *   fórmulas de otra fila de Tarea. Una HU sin Hito: igual, con una fila de Hito.
 * - Las semanas que dura la Task llevan el código de su estado (planeado, en curso, terminado; atrasado si su entrega ya pasó), y las
 *   del Hito, el de sus Tareas.
 * - Una fila escrita a mano con el título de la Task pero sin número recibe su Observación con el número.
 * Lo que no se sabe hacer sin adivinar queda en `notas`.
 */
import type { RawValue, SheetReadRow } from "../../shared/puente.js";
import { colNumber, fillPlanText, letterOf, plainText, weekColumn, type PlanFormat, type PlanRole } from "../../shared/plan.js";
import { copyFormula, endRanges, shiftFormula } from "../documents/edit/refs.js";
import type { Style } from "./filas.js";
import type { CellValue } from "./sheets.js";

export type PlanTask = { id: number; titulo: string; fase: string; inicio?: string; entrega?: string; hu?: number };
export type PlanHu = { id: number; titulo: string };
/**
 * Una fila nueva: la fila cuyo formato y fórmulas copia (`como`, en la pestaña de antes; `comoAhora`, al momento de insertarla).
 * `estilos`: columnas que toman el formato de otra celda (el color que corresponde a su valor), numerada al momento de insertarla.
 * `propias`: sus fórmulas son exactamente las de `formulas`, no las de la modelo. `hijos`: cuántas filas de su grupo van debajo.
 */
export type PlanNewRow = { como: number; comoAhora: number; valores: Record<string, CellValue>; formulas: Record<string, string>; estilos?: Record<string, Style>; propias?: true; /** Las que pidió la persona: las demás ya estaban en la hoja. */ pedidas?: number[]; vacia?: true; hijos?: number };
/**
 * Filas nuevas después de `despues`. `crecer`: solo crecen los rangos de fórmulas que empiezan antes de esa fila (un Hito nuevo no entra
 * en la suma de las Tareas del Hito de arriba, pero sí en el promedio de todos, que empieza en el primer Hito o antes). `extender`: las fórmulas que crecen, escritas (Google no lo hace solo).
 */
export type PlanInsert = { despues: number; crecer?: number; filas: PlanNewRow[]; extender: Array<{ f: number; c: number; formula: string }> };
export type PlanWork = { cambios: Array<{ celda: string; exacto: CellValue }>; insertar: PlanInsert[]; notas: string[] };

const shown = (r: SheetReadRow | undefined, c: number): string => {
  if (!r || !c) return "";
  const v = r.v[c - 1];
  return r.t[c] ?? (v === undefined || v === "" ? "" : typeof v === "object" ? v.fecha : String(v));
};
const hasId = (s: string, id: number) => new RegExp(`(?<!\\d)${id}(?!\\d)`).test(s);
const text = (s: string): CellValue => ({ tipo: "texto", valor: s });
const date = (ymd: string): CellValue => ({ tipo: "fecha", valor: { fecha: ymd } });
const codeValue = (s: string): CellValue => (/^\d{1,6}$/.test(s) ? { tipo: "numero", valor: Number(s) } : text(s));
const ymdOf = (v: RawValue | undefined): string | null => (v && typeof v === "object" ? v.fecha.slice(0, 10) : typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const same = (a: RawValue | undefined, b: CellValue) => JSON.stringify(a ?? "") === JSON.stringify(b.valor) || (b.tipo === "numero" && String(a) === String(b.valor));

type Block = { hito: SheetReadRow; tareas: SheetReadRow[]; end: number };

/** Qué hay que cambiar en la pestaña para que diga lo de Azure. `rows`: las filas de la pestaña bajo los títulos. */
export function planWork(f: PlanFormat, rows: SheetReadRow[], tasks: PlanTask[], hus: PlanHu[], ctx: { persona: string; today: string; tab: string }): PlanWork {
  const C = Object.fromEntries((Object.keys(f.columnas) as PlanRole[]).map((r) => [r, colNumber(f.columnas[r]!)])) as Partial<Record<PlanRole, number>>;
  const col = (r: PlanRole) => C[r] ?? 0;
  const sorted = [...rows].sort((a, b) => a.n - b.n);
  const byN = new Map(sorted.map((r) => [r.n, r]));
  const kind = (r: SheetReadRow) => {
    const t = plainText(shown(r, col("tipo")));
    return t === plainText(f.hito) ? "hito" : t === plainText(f.tarea) ? "tarea" : null;
  };
  // Bloques: cada Hito con las Tareas seguidas que tiene debajo.
  const blocks: Block[] = [];
  for (const r of sorted) {
    const k = kind(r);
    if (k === "hito") blocks.push({ hito: r, tareas: [], end: r.n });
    else if (k === "tarea" && blocks.length && blocks.at(-1)!.end === r.n - 1) {
      blocks.at(-1)!.tareas.push(r);
      blocks.at(-1)!.end = r.n;
    }
  }
  const allTasks = sorted.filter((r) => kind(r) === "tarea");
  const lastEnd = blocks.length ? Math.max(...blocks.map((b) => b.end)) : 0;
  const hitoModel = blocks[0]?.hito.n ?? 0;
  const notas: string[] = [];

  // Lo que va a quedar, celda por celda: lo de la pestaña con los cambios encima.
  const writes = new Map<string, CellValue>();
  const now = (n: number, c: number): RawValue => {
    const w = writes.get(`${n}:${c}`);
    return w ? w.valor : (byN.get(n)?.v[c - 1] ?? "");
  };
  const put = (n: number, c: number, v: CellValue) => {
    const r = byN.get(n);
    if (!c || r?.f[c]) return; // las fórmulas las calcula la hoja
    if (same(now(n, c), v)) return;
    if (!writes.has(`${n}:${c}`) && r && same(r.v[c - 1], v)) return;
    writes.set(`${n}:${c}`, v);
  };

  const codeOf = (t: PlanTask): string | null => {
    const late = t.entrega && t.entrega < ctx.today;
    if (t.fase === "entregado" || t.fase === "cerrado") return f.estados.terminado;
    if (t.fase === "en_curso") return late ? f.estados.atrasado : f.estados.en_curso;
    if (t.fase === "planeado") return late ? f.estados.atrasado : f.estados.planeado;
    return null;
  };
  /** Las columnas de semana que ocupa la Task. */
  const span = (t: PlanTask): number[] => {
    const a = t.inicio ?? t.entrega ?? (t.fase === "en_curso" ? ctx.today : undefined);
    const b = t.entrega ?? a;
    if (!a || !b || !f.semanas) return [];
    const [c1, c2] = [weekColumn(f, a < b ? a : b), weekColumn(f, a < b ? b : a)];
    if (c1 === null && c2 === null) {
      notas.push(`#${t.id}: su semana no está en las columnas de semanas de la hoja.`);
      return [];
    }
    const lo = c1 ?? colNumber(f.semanas.desde), hi = c2 ?? colNumber(f.semanas.hasta);
    return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
  };
  const weeksOf = (t: PlanTask) => Math.max(1, span(t).length);
  const responsable = (() => {
    const c = col("responsable");
    const seen = sorted.map((r) => shown(r, c)).filter(Boolean);
    return seen[0] ?? ctx.persona;
  })();

  /** Lo que lleva una fila de Tarea para esta Task. */
  const taskValues = (t: PlanTask, nivel: string): Record<number, CellValue> => {
    const v: Record<number, CellValue> = {};
    const set = (r: PlanRole, x: CellValue | null) => col(r) && x && (v[col(r)] = x);
    set("nivel", text(nivel));
    set("tarea", text(fillPlanText(f.textos.tarea, t)));
    set("observacion", text(fillPlanText(f.textos.observacion, t)));
    set("responsable", text(responsable));
    set("tipo", text(f.tarea));
    set("duracion", { tipo: "numero", valor: weeksOf(t) });
    set("inicio", t.inicio || t.entrega ? date((t.inicio ?? t.entrega)!) : null);
    set("fin", t.entrega || t.inicio ? date((t.entrega ?? t.inicio)!) : null);
    const code = codeOf(t);
    if (code) for (const c of span(t)) v[c] = codeValue(code);
    return v;
  };
  const hitoValues = (hu: PlanHu, nivel: string, list: PlanTask[]): Record<number, CellValue> => {
    const v: Record<number, CellValue> = {};
    const set = (r: PlanRole, x: CellValue | null) => col(r) && x && (v[col(r)] = x);
    const starts = list.map((t) => t.inicio ?? t.entrega).filter((x): x is string => Boolean(x)).sort();
    const ends = list.map((t) => t.entrega ?? t.inicio).filter((x): x is string => Boolean(x)).sort();
    set("nivel", text(nivel));
    set("tarea", text(fillPlanText(f.textos.hito, hu)));
    set("observacion", text(fillPlanText(f.textos.hitoObservacion, hu)));
    set("responsable", text(responsable));
    set("tipo", text(f.hito));
    set("inicio", starts[0] ? date(starts[0]) : null);
    set("fin", ends.at(-1) ? date(ends.at(-1)!) : null);
    for (const [c, code] of hitoWeeks(list.map((t) => ({ code: codeOf(t), cols: span(t) })))) v[c] = codeValue(code);
    return v;
  };
  /** El código de cada semana del Hito, según el de sus Tareas. */
  const hitoWeeks = (items: Array<{ code: string | null; cols: number[] }>): Map<number, string> => {
    const by = new Map<number, string[]>();
    for (const it of items) if (it.code) for (const c of it.cols) by.set(c, [...(by.get(c) ?? []), it.code]);
    return new Map([...by].map(([c, codes]) => [c, derive(codes)]));
  };
  const derive = (codes: string[]): string => {
    const e = f.estados;
    if (codes.includes(e.atrasado)) return e.atrasado;
    if (codes.every((x) => x === e.terminado)) return e.terminado;
    if (codes.every((x) => x === e.planeado)) return e.planeado;
    return e.en_curso;
  };
  const nextNivel = (base: string, k: number) => `${base}.${k}`;
  const nextHitoNivel = (() => {
    const levels = blocks.map((b) => shown(b.hito, col("nivel"))).filter((x) => /^\d+(\.\d+)*$/.test(x));
    let last = levels.at(-1) ?? "1.0";
    return () => {
      const p = last.split(".").map(Number);
      p[p.length - 1]++;
      last = p.join(".");
      return last;
    };
  })();
  const rowTaskId = (r: SheetReadRow) => /(?<!\d)(\d{4,})(?!\d)/.exec(shown(r, col("observacion")))?.[1];

  // Por HU, sus Tasks.
  const byHu = new Map<number, PlanTask[]>();
  for (const t of tasks) {
    if (t.fase === "removido") continue;
    if (!t.hu) {
      notas.push(`#${t.id} no está dentro de una HU: no va en el plan.`);
      continue;
    }
    byHu.set(t.hu, [...(byHu.get(t.hu) ?? []), t]);
  }
  // Tareas al final de un bloque (crecen los rangos del bloque) y Hitos nuevos al final del plan (no entran en el bloque de arriba).
  const inserts = new Map<string, { despues: number; hito: boolean; filas: PlanNewRow[] }>();
  const queue = (despues: number, como: number, valores: Record<number, CellValue>, hito: boolean) => {
    const model = byN.get(como);
    const v = Object.fromEntries(Object.entries(valores).filter(([c]) => !model?.f[Number(c)])) as Record<string, CellValue>;
    const key = `${despues}:${hito}`;
    const ins = inserts.get(key) ?? { despues, hito, filas: [] };
    ins.filas.push({ como, comoAhora: como, valores: v, formulas: {} });
    inserts.set(key, ins);
  };
  const usedPlaceholders = new Set<number>();

  for (const [huId, list] of byHu) {
    const hu = hus.find((h) => h.id === huId) ?? { id: huId, titulo: `HU ${huId}` };
    let block = blocks.find((b) => hasId(shown(b.hito, col("observacion")), huId) || hasId(shown(b.hito, col("tarea")), huId));
    const pending: PlanTask[] = [];
    for (const t of list) {
      const row = allTasks.find((r) => hasId(shown(r, col("observacion")), t.id));
      if (row) {
        updateTask(row, t);
        continue;
      }
      // Escrita a mano con su título y sin número: se le pone la Observación.
      const manual = block?.tareas.find((r) => !rowTaskId(r) && plainText(shown(r, col("tarea"))) === plainText(t.titulo) && plainText(t.titulo));
      if (manual) {
        usedPlaceholders.add(manual.n);
        put(manual.n, col("observacion"), text(fillPlanText(f.textos.observacion, t)));
        updateTask(manual, t);
        continue;
      }
      pending.push(t);
    }
    if (!pending.length) {
      if (block) updateHito(block, list);
      continue;
    }
    if (!block) {
      const spare = blocks.find((b) => !shown(b.hito, col("observacion")).trim() && !usedPlaceholders.has(b.hito.n));
      if (spare) {
        usedPlaceholders.add(spare.hito.n);
        const nivel = shown(spare.hito, col("nivel")) || nextHitoNivel();
        for (const [c, v] of Object.entries(hitoValues(hu, nivel, list))) put(spare.hito.n, Number(c), v);
        block = spare;
      }
    }
    if (block) {
      const b = block;
      const nivel = shown(b.hito, col("nivel"));
      let k = b.tareas.length;
      const model = b.tareas[0]?.n ?? allTasks[0]?.n;
      for (const t of pending) {
        const spare = b.tareas.find((r) => !String(now(r.n, col("observacion"))).trim() && !usedPlaceholders.has(r.n));
        if (spare) {
          usedPlaceholders.add(spare.n);
          const idx = b.tareas.indexOf(spare) + 1;
          for (const [c, v] of Object.entries(taskValues(t, shown(spare, col("nivel")) || nextNivel(nivel, idx)))) put(spare.n, Number(c), v);
        } else if (model) queue(b.end, model, taskValues(t, nextNivel(nivel, ++k)), false);
        else notas.push(`#${t.id}: la pestaña no tiene ninguna fila de Tarea de la que copiar el formato. Pídele a tu líder que la pestaña modelo tenga una.`);
      }
      updateHito(b, list, pending);
      continue;
    }
    // HU nueva en el plan: un Hito con sus Tareas, después del último bloque.
    const model = allTasks[0]?.n;
    if (!hitoModel || !model) {
      notas.push(`HU #${huId}: la pestaña no tiene una fila de Hito y una de Tarea de las que copiar el formato. Pídele a tu líder que la pestaña modelo las tenga.`);
      continue;
    }
    const nivel = nextHitoNivel();
    queue(lastEnd, hitoModel, hitoValues(hu, nivel, list), true);
    pending.forEach((t, i) => queue(lastEnd, model, taskValues(t, nextNivel(nivel, i + 1)), true));
  }

  function updateTask(row: SheetReadRow, t: PlanTask) {
    const a = t.inicio ?? t.entrega, b = t.entrega ?? t.inicio;
    if (a) put(row.n, col("inicio"), date(a));
    if (b) put(row.n, col("fin"), date(b));
    const code = codeOf(t);
    if (code) for (const c of span(t)) put(row.n, c, codeValue(code));
  }
  /** `nuevas`: las Tasks que van en filas nuevas del bloque. */
  function updateHito(b: Block, list: PlanTask[], nuevas: PlanTask[] = []) {
    // Las semanas del Hito, según lo que van a decir sus Tareas.
    if (f.semanas) {
      const lo = colNumber(f.semanas.desde), hi = colNumber(f.semanas.hasta);
      for (let c = lo; c <= hi; c++) {
        const codes = [...b.tareas.map((r) => String(now(r.n, c) ?? "")), ...nuevas.flatMap((t) => (span(t).includes(c) ? [codeOf(t) ?? ""] : []))].filter((x) => Object.values(f.estados).includes(x));
        if (codes.length) put(b.hito.n, c, codeValue(derive(codes)));
      }
    }
    const starts = [...b.tareas.map((r) => ymdOf(now(r.n, col("inicio")))), ...list.map((t) => t.inicio ?? t.entrega ?? null)].filter((x): x is string => Boolean(x)).sort();
    const ends = [...b.tareas.map((r) => ymdOf(now(r.n, col("fin")))), ...list.map((t) => t.entrega ?? t.inicio ?? null)].filter((x): x is string => Boolean(x)).sort();
    const hi = ymdOf(now(b.hito.n, col("inicio"))), hf = ymdOf(now(b.hito.n, col("fin")));
    if (starts[0] && col("inicio") && (!hi || starts[0] < hi)) put(b.hito.n, col("inicio"), date(starts[0]));
    if (ends.at(-1) && col("fin") && (!hf || ends.at(-1)! > hf)) put(b.hito.n, col("fin"), date(ends.at(-1)!));
  }

  // De abajo hacia arriba; en el mismo lugar, primero los Hitos nuevos (las Tareas del bloque de arriba quedan antes de ellos).
  const lastHito = blocks.at(-1)?.hito.n ?? 0;
  const insertar: PlanInsert[] = [...inserts.values()]
    .sort((a, b) => b.despues - a.despues || Number(b.hito) - Number(a.hito))
    .map((x) => ({ despues: x.despues, ...(x.hito && lastHito ? { crecer: lastHito + 1 } : {}), filas: x.filas, extender: [] }));
  placeRows(sorted, insertar, ctx.tab);
  const cambios = [...writes].map(([k, v]) => {
    const [n, c] = k.split(":").map(Number);
    return { celda: `${letterOf(c)}${n}`, exacto: v };
  });
  if (!f.semanas) notas.push("El formato no tiene columnas de semanas: los estados no se marcan.");
  return { cambios, insertar, notas: [...new Set(notas)] };
}

/** Al momento de insertar, las filas de abajo ya se corrieron por las inserciones anteriores (se insertan de abajo hacia arriba). */
export function placeRows(rows: SheetReadRow[], inserts: PlanInsert[], tab: string) {
  inserts.forEach((ins, k) => {
    const now = (n: number) => n + inserts.slice(0, k).reduce((m, prev) => m + (prev.despues + 1 <= n ? prev.filas.length : 0), 0);
    for (const r of ins.filas) {
      r.comoAhora = now(r.como);
      for (const x of Object.values(r.estilos ?? {})) if (x.de) x.de = { ...x.de, f: now(x.de.f) };
    }
  });
  withFormulas(rows, inserts, tab);
}

/**
 * Las fórmulas de las filas nuevas (copiadas de su fila modelo) y las que deben crecer para incluirlas, en el orden en que se
 * insertan. Excel las corre solo; para una hoja de Google van escritas en el cambio.
 */
function withFormulas(rows: SheetReadRow[], inserts: PlanInsert[], tab: string) {
  let fm = new Map<number, Map<number, string>>(rows.filter((r) => Object.keys(r.f).length).map((r) => [r.n, new Map(Object.entries(r.f).map(([c, x]) => [Number(c), x]))]));
  for (const ins of inserts) {
    const at = ins.despues + 1, n = ins.filas.length;
    const s = { sheet: tab, axis: "row" as const, at, n, ...(ins.crecer ? { crecer: ins.crecer } : {}) };
    const next = new Map<number, Map<number, string>>();
    for (const [r, cols] of fm) {
      const r2 = r >= at ? r + n : r;
      const m = new Map<number, string>();
      for (const [c, x] of cols) {
        const want = shiftFormula(x, tab, s);
        if (want !== shiftFormula(x, tab, s, false)) ins.extender.push({ f: r2, c, formula: want });
        m.set(c, want);
      }
      next.set(r2, m);
    }
    ins.filas.forEach((row, i) => {
      const model = row.comoAhora >= at ? row.comoAhora + n : row.comoAhora;
      // Una fila que encabeza un grupo suma las filas nuevas que van debajo de ella, no tantas como sumaba su modelo.
      const own = (x: string) => (row.hijos === undefined ? x : endRanges(x, tab, at + i + 1, at + i + Math.max(1, row.hijos)));
      if (!row.vacia) row.formulas = { ...Object.fromEntries([...(next.get(model) ?? [])].map(([c, x]) => [String(c), own(copyFormula(x, at + i - model, 0))])), ...row.formulas };
      next.set(at + i, new Map(Object.entries(row.formulas).map(([c, x]) => [Number(c), x])));
    });
    fm = next;
  }
}

/** Lo que dice una fila nueva, para la vista previa. */
export function newRowLine(r: PlanNewRow, titles: string[]): string {
  const parts = Object.entries(r.valores)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([c, v]) => `${titles[Number(c) - 1]?.trim() || letterOf(Number(c))}: ${typeof v.valor === "object" ? v.valor.fecha : String(v.valor)}`);
  return parts.join(" · ");
}

