/**
 * Excel y CSV por hojas. Solo existen en pantalla las celdas que se ven: las filas se piden por bloques al llegar a ellas, así una
 * hoja de cientos de miles de filas se abre igual de rápido que una corta. Con teclado: flechas, Re Pág, Av Pág, Inicio y Fin
 * mueven la celda elegida, y su contenido completo se lee arriba.
 */
import { useEffect, useRef, useState } from "react";
import { MSG } from "../../../../shared/messages";
import { GRID_BLOCK, type GridCell, type GridEnd, type GridEnds, type GridHit, type GridPart, type GridRow, type GridRows, type GridSheet, type ViewPart } from "../../../../shared/fileView";
import { ApiError, api } from "../../api";
import { Spinner } from "../../ui/primitives";
import { clampZoom, keepPlace, mediaOf, onWidth, useGestures, type ViewProps } from "./load";
import { Painter, paperRoot } from "./nodes";

const HEAD_H = 22;
const MIN_COLS = 26, MIN_ROWS = 60;
const letters = (i: number): string => (i < 26 ? "" : letters(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

const CSS = `
:host{position:absolute;inset:0}
.body{position:absolute;inset:0;overflow:hidden;background:#fff;color:#000;font:14.67px/1.22 Calibri,Carlito,"Segoe UI",Arial,sans-serif}
.pane{position:absolute;overflow:hidden}
.layer{position:absolute;left:0;top:0;transform-origin:0 0}
.row{position:absolute;left:0;top:0}
.c{position:absolute;display:flex;align-items:flex-end;white-space:pre;padding:0 3px;overflow:visible}
.c>.t{rotate:var(--rot,0deg);min-width:0;max-width:100%;overflow:hidden;position:relative}
.c>.t.over{overflow:visible;flex:none;max-width:none}
.c.wrap{overflow:hidden}
.c.one{background-color:#fff}
.c>.t.spread{display:flex;justify-content:space-between;width:100%}
.c>.bar{position:absolute;left:1px;top:2px;bottom:2px;opacity:.45}
.c.hit{background-color:#ffe08a!important;color:#1b2430!important}
.c.on{background-color:#ff9f1c!important;color:#1b2430!important}
.v,.h{position:absolute;background:#e1e1e1}
.head{position:absolute;overflow:hidden;background:#e9ebef;color:#39424e;font:12px/1 "Segoe UI",Arial,sans-serif}
.head i{position:absolute;font-style:normal;display:flex;align-items:center;justify-content:center;border:0 solid #c9ced6}
.head i.pick{background:#cfe0f5;color:#12365f;font-weight:600}
.cols i{top:0;bottom:0;border-right-width:1px}
.rows i{left:0;right:0;border-bottom-width:1px}
.corner{position:absolute;left:0;top:0;background:#dfe2e7;border-right:1px solid #c9ced6;border-bottom:1px solid #c9ced6;z-index:3}
.cut{position:absolute;background:#9aa3af;z-index:4}
.sel{position:absolute;border:2px solid #1f5fa8;pointer-events:none;z-index:2}
.obj{position:absolute}
a{color:inherit;text-decoration:inherit}
`;

/** Altos y anchos de una hoja, con los propios de algunas filas y columnas. */
class Axis {
  private readonly at: number[] = [];
  private readonly sum: number[] = [];
  private readonly own: Map<number, number>;
  readonly size: number;
  readonly count: number;
  constructor(count: number, size: number, own: Map<number, number>) {
    this.count = count;
    this.size = size;
    this.own = own;
    let acc = 0;
    for (const k of [...own.keys()].sort((a, b) => a - b)) {
      acc += own.get(k)! - size;
      this.at.push(k);
      this.sum.push(acc);
    }
  }
  of(i: number) {
    return this.own.get(i) ?? this.size;
  }
  /** Dónde empieza la fila o la columna `i`. */
  start(i: number) {
    let [lo, hi] = [0, this.at.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.at[mid] < i) lo = mid + 1;
      else hi = mid;
    }
    return i * this.size + (lo ? this.sum[lo - 1] : 0);
  }
  /** Cuál hay en esa posición. */
  find(p: number) {
    let [lo, hi] = [0, this.count - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.start(mid) <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  get total() {
    return this.start(this.count);
  }
}

type Model = { sheet: GridSheet; end: GridEnd | null; rows: Map<number, Map<number, GridCell>>; heights: Map<number, number>; blocks: Map<number, "asked" | "here">; x: Axis; y: Axis; sel: [number, number]; scroll: [number, number]; merges: Map<number, Array<[number, number, number, number]>> };

export function GridView({ att, zoom, onScale, onZoom, onPages, onNotes, onReady, onFail, handle }: ViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const sizer = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const scale = useRef(1);
  const want = useRef(zoom);
  want.current = zoom;
  const [sheets, setSheets] = useState<GridSheet[] | null>(null);
  const [active, setActive] = useState(0);
  const engine = useRef<{ open(i: number): void; fit(): void } | null>(null);
  useGestures(scroller, scale, onZoom);

  useEffect(() => {
    const [box, pad] = [scroller.current!, sizer.current!];
    const stop = new AbortController();
    const media = mediaOf(att.id, stop.signal);
    const paint = new Painter(media.get);
    const root = paperRoot(host.current!, paint, CSS);
    let models: Model[] = [];
    let cur = 0;
    let ends: GridEnds | null = null;
    let hits: GridHit[] = [];
    let onHit = -1;
    let frame = 0;
    const m = () => models[cur];
    const div = (cls: string, css = "") => {
      const e = document.createElement("div");
      e.className = cls;
      if (css) e.style.cssText = css;
      return e;
    };

    const axes = (x: Model) => {
      const cols = new Map<number, number>();
      let widest = 0;
      for (const [a, b, w] of x.sheet.widths) for (let c = a; c <= Math.min(b, a + 2000); c++) if (w !== x.sheet.colW) cols.set(c, w);
      const usedC = Math.max(x.end?.cols ?? 0, x.sheet.cols);
      const usedR = Math.max(x.end?.rows ?? 0, x.sheet.rows);
      for (const c of cols.keys()) if (c < usedC) widest = Math.max(widest, c);
      x.x = new Axis(Math.max(MIN_COLS, usedC + (x.sheet.plain ? 0 : 2)), x.sheet.colW, cols);
      x.y = new Axis(Math.max(MIN_ROWS, usedR + (x.sheet.plain ? 0 : 5)), x.sheet.rowH, new Map([...x.heights].map(([r, h]) => [r, Math.max(0, h)])));
    };

    /** Encabezado de filas tan ancho como su número más largo. */
    const headW = () => 18 + String(m().y.count).length * 8;
    const resize = () => {
      const k = scale.current;
      pad.style.width = `${m().x.total * k + headW() * Math.min(1.4, Math.max(0.8, k))}px`;
      pad.style.height = `${m().y.total * k + HEAD_H * Math.min(1.4, Math.max(0.8, k))}px`;
    };
    const fit = () => {
      if (!models.length) return;
      const x = m();
      const used = x.x.start(Math.min(x.x.count, Math.max(1, x.end?.cols ?? x.sheet.cols)));
      const k = typeof want.current === "number" ? want.current : want.current === "width" ? clampZoom(Math.min(2.5, (box.clientWidth - headW() - 14) / Math.max(120, used))) : 1;
      keepPlace(box, scale.current, k, () => {
        scale.current = k;
        resize();
      });
      onScale(k);
      draw();
    };

    /** Al arrastrar la barra por una hoja enorme solo se piden las filas donde se va quedando, no todas las que pasan. */
    let near: number[] = [];
    let timer = 0;
    const soon = () => {
      if (timer || near.every((b) => m().blocks.has(b))) return;
      timer = window.setTimeout(() => {
        timer = 0;
        near.forEach(ask);
      }, 90);
    };
    const ask = (b: number) => {
      const i = cur;
      const x = models[i];
      if (b < 0 || x.blocks.has(b) || b * GRID_BLOCK >= x.y.count) return;
      x.blocks.set(b, "asked");
      void api.viewPart<GridRows>(att.id, `r${i}.${b}`, stop.signal).then(
        (d) => {
          x.blocks.set(b, "here");
          paint.putStyles(d.styles);
          take(x, d.rows);
          if (i === cur) draw();
        },
        () => x.blocks.delete(b),
      );
    };
    const take = (x: Model, rows: GridRow[]) => {
      let tall = false;
      for (const [r, h, cells] of rows) {
        x.rows.set(r, new Map(cells.map((c) => [c[0], c])));
        if (h && x.heights.get(r) !== h) {
          x.heights.set(r, h);
          tall = true;
        }
      }
      if (tall) {
        axes(x);
        if (x === m()) resize();
      }
    };

    const draw = () => {
      if (!frame) frame = requestAnimationFrame(paintNow);
    };

    const paintNow = () => {
      frame = 0;
      // Al cerrar, React suelta las referencias antes de limpiar este efecto: un cuadro ya pedido no debe tocar nada.
      const fixed = pin.current;
      if (!models.length || stop.signal.aborted || !fixed) return;
      const x = m();
      const k = scale.current;
      const hk = Math.min(1.4, Math.max(0.8, k));
      const [hw, hh] = [headW() * hk, HEAD_H * hk];
      const [vw, vh] = [box.clientWidth, box.clientHeight];
      // El dibujo se queda quieto en la ventana; lo que se mueve es lo que muestra.
      fixed.style.width = `${vw}px`;
      fixed.style.height = `${vh}px`;
      // Los paneles fijos nunca ocupan más de dos tercios de la pantalla (en un celular taparían todo).
      let [fr, fc] = x.sheet.freeze;
      if (x.y.start(fr) * k > vh * 0.66) fr = 0;
      if (x.x.start(fc) * k > vw * 0.66) fc = 0;
      const [fx, fy] = [x.x.start(fc), x.y.start(fr)];
      const [sx, sy] = [box.scrollLeft / k, box.scrollTop / k];
      const c0 = Math.max(fc, x.x.find(fx + sx));
      const c1 = Math.min(x.x.count - 1, x.x.find(fx + sx + (vw - hw) / k));
      const r0 = Math.max(fr, x.y.find(fy + sy));
      const r1 = Math.min(x.y.count - 1, x.y.find(fy + sy + (vh - hh) / k));
      near = Array.from({ length: Math.floor(r1 / GRID_BLOCK) - Math.floor(r0 / GRID_BLOCK) + 2 }, (_, i) => Math.floor(r0 / GRID_BLOCK) + i);
      if (fr) near.push(0);
      soon();

      const all: HTMLElement[] = [];
      const pane = (ra: number, rb: number, ca: number, cb: number, left: number, top: number, w: number, h: number, ox: number, oy: number) => {
        if (w <= 0 || h <= 0 || rb < ra || cb < ca) return;
        const p = div("pane", `left:${left}px;top:${top}px;width:${w}px;height:${h}px`);
        const l = div("layer", `transform:scale(${k}) translate(${-ox}px,${-oy}px)`);
        p.append(l);
        cells(l, x, ra, rb, ca, cb);
        all.push(p);
      };
      const [bw, bh] = [vw - hw - fx * k, vh - hh - fy * k];
      pane(r0, r1, c0, c1, hw + fx * k, hh + fy * k, bw, bh, fx + sx, fy + sy);
      if (fr) pane(0, fr - 1, c0, c1, hw + fx * k, hh, bw, fy * k, fx + sx, 0);
      if (fc) pane(r0, r1, 0, fc - 1, hw, hh + fy * k, fx * k, bh, 0, fy + sy);
      if (fr && fc) pane(0, fr - 1, 0, fc - 1, hw, hh, fx * k, fy * k, 0, 0);

      const heads = (cls: string, css: string, list: Array<[number, number, number]>, down: boolean) => {
        const e = div(`head ${cls}`, css);
        for (const [i, at, size] of list) {
          if (size <= 0) continue;
          const t = document.createElement("i");
          t.textContent = down ? String(i + 1) : letters(i);
          t.style.cssText = down ? `top:${at}px;height:${size}px;font-size:${12 * hk}px` : `left:${at}px;width:${size}px;font-size:${12 * hk}px`;
          if (i === x.sel[down ? 0 : 1]) t.className = "pick";
          e.append(t);
        }
        return e;
      };
      const span = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
      const cols = [...span(0, fc - 1).map((c): [number, number, number] => [c, x.x.start(c) * k, x.x.of(c) * k]), ...span(c0, c1).map((c): [number, number, number] => [c, (x.x.start(c) - sx) * k, x.x.of(c) * k])];
      const rows = [...span(0, fr - 1).map((r): [number, number, number] => [r, x.y.start(r) * k, x.y.of(r) * k]), ...span(r0, r1).map((r): [number, number, number] => [r, (x.y.start(r) - sy) * k, x.y.of(r) * k])];
      // Las fijas se dibujan al final, encima de las que pasan por debajo.
      all.push(heads("cols", `left:${hw}px;right:0;top:0;height:${hh}px;border-bottom:1px solid #c9ced6`, [...cols.slice(fc), ...cols.slice(0, fc)], false));
      all.push(heads("rows", `left:0;width:${hw}px;top:${hh}px;bottom:0;border-right:1px solid #c9ced6`, [...rows.slice(fr), ...rows.slice(0, fr)], true));
      all.push(div("corner", `width:${hw}px;height:${hh}px`));
      if (fr) all.push(div("cut", `left:0;right:0;top:${hh + fy * k - 1}px;height:1px`));
      if (fc) all.push(div("cut", `top:0;bottom:0;left:${hw + fx * k - 1}px;width:1px`));
      root.replaceChildren(...all);
      root.setAttribute("role", "table");
      root.setAttribute("aria-label", x.sheet.name);
      // Mientras se lee lo demás no se sabe cuántas filas hay: -1, como pide el estándar.
      root.setAttribute("aria-rowcount", String(Math.max(x.end?.rows ?? 0, x.sheet.rows) || -1));
      root.setAttribute("aria-colcount", String(Math.max(x.end?.cols ?? 0, x.sheet.cols)));
      read();
    };

    /** Las celdas de un tramo, con la cuadrícula debajo y los dibujos encima. */
    const cells = (into: HTMLElement, x: Model, ra: number, rb: number, ca: number, cb: number) => {
      const [x0, x1, y0, y1] = [x.x.start(ca), x.x.start(cb + 1), x.y.start(ra), x.y.start(rb + 1)];
      if (x.sheet.lines) {
        for (let c = ca; c <= cb; c++) if (x.x.of(c)) into.append(div("v", `left:${x.x.start(c + 1) - 1}px;top:${y0}px;width:1px;height:${y1 - y0}px`));
        for (let r = ra; r <= rb; r++) if (x.y.of(r)) into.append(div("h", `top:${x.y.start(r + 1) - 1}px;left:${x0}px;height:1px;width:${x1 - x0}px`));
      }
      const covered = new Set<string>();
      const spans = new Map<string, [number, number, number, number]>();
      for (let b = Math.floor(ra / GRID_BLOCK); b <= Math.floor(rb / GRID_BLOCK); b++)
        for (const g of x.merges.get(b) ?? []) {
          if (g[2] < ra || g[0] > rb || g[3] < ca || g[1] > cb) continue;
          spans.set(`${g[0]}:${g[1]}`, g);
          for (let r = Math.max(ra, g[0]); r <= Math.min(rb, g[2]); r++) for (let c = Math.max(ca, g[1]); c <= Math.min(cb, g[3]); c++) if (r !== g[0] || c !== g[1]) covered.add(`${r}:${c}`);
        }
      const marks = new Map(hits.length ? hits.filter((h) => h[0] === cur && h[1] >= ra && h[1] <= rb).map((h) => [`${h[1]}:${h[2]}`, hits.indexOf(h)]) : []);
      const one = (row: HTMLElement, r: number, c: number, cell: GridCell | undefined) => {
        const g = spans.get(`${r}:${c}`);
        const [w, h] = g ? [x.x.start(g[3] + 1) - x.x.start(c), x.y.start(g[2] + 1) - x.y.start(r)] : [x.x.of(c), x.y.of(r)];
        if (w <= 0 || h <= 0) return;
        const e = div(cell && cell[1] >= 0 ? `c s${cell[1]}` : "c", `left:${x.x.start(c) - 1}px;top:${x.y.start(r) - 1}px;width:${w + 1}px;height:${h + 1}px`);
        e.setAttribute("role", "cell");
        if (g) e.classList.add("wrap", "one");
        const hit = marks.get(`${r}:${c}`);
        if (hit !== undefined) e.classList.add(hit === onHit ? "on" : "hit");
        const [, , text, extra] = cell ?? [c, -1, ""];
        if (extra?.bar) e.append(div("bar", `width:${extra.bar[0]}%;background:${/^#[0-9A-F]{6}$/i.test(extra.bar[1]) ? extra.bar[1] : "#638EC6"}`));
        if (text || extra?.r) {
          const t = document.createElement(extra?.h && /^(https?:|mailto:)/i.test(extra.h) ? "a" : "span");
          if (t instanceof HTMLAnchorElement) {
            t.href = extra!.h!;
            t.target = "_blank";
            t.rel = "noopener noreferrer nofollow";
          }
          t.className = "t";
          if (extra?.r) for (const n of extra.r) paint.build(n, t);
          else if (text.includes("\u0001")) {
            t.classList.add("spread");
            for (const part of text.split("\u0001")) t.append(Object.assign(document.createElement("span"), { textContent: part }));
          } else t.textContent = text;
          if (extra?.n && cell![1] < 0) e.style.justifyContent = "flex-end";
          e.append(t);
          if (extra?.n && !x.sheet.plain) t.classList.add("num");
          if (!extra?.n && !g) {
            // Un texto que no cabe sigue sobre las celdas vacías de al lado, como en Excel.
            let free = c + 1;
            while (free < c + 40 && free < x.x.count && !x.rows.get(r)?.get(free)?.[2] && !covered.has(`${r}:${free}`)) free++;
            if (free > c + 1) {
              t.classList.add("over");
              t.dataset.room = String(x.x.start(free) - x.x.start(c) - 4);
            }
          }
        }
        row.append(e);
      };
      for (let r = ra; r <= rb; r++) {
        if (!x.y.of(r)) continue;
        const data = x.rows.get(r);
        const row = div("row");
        row.setAttribute("role", "row");
        row.setAttribute("aria-rowindex", String(r + 1));
        // Un texto largo que empieza más a la izquierda también se ve aquí.
        for (let c = ca - 1; data && c >= Math.max(0, ca - 12); c--) {
          const d = data.get(c);
          if (d?.[2]) {
            if (!d[3]?.n && !covered.has(`${r}:${c}`)) one(row, r, c, d);
            break;
          }
        }
        for (let c = ca; c <= cb; c++) {
          const d = data?.get(c);
          if (covered.has(`${r}:${c}`) || (!d && !spans.has(`${r}:${c}`) && !marks.has(`${r}:${c}`))) continue;
          one(row, r, c, d);
        }
        if (row.childElementCount) into.append(row);
      }
      // Una combinada que empieza fuera de lo que se ve.
      for (const [key, g] of spans)
        if (g[0] < ra || g[1] < ca) {
          const [r, c] = key.split(":").map(Number);
          one(into, r, c, x.rows.get(r)?.get(c));
        }
      for (const o of x.end?.objects ?? []) {
        const e = div("obj", `left:${x.x.start(o.from[0]) + o.from[1]}px;top:${x.y.start(o.from[2]) + o.from[3]}px;width:${o.size?.[0] ?? 0}px;height:${o.size?.[1] ?? 0}px`);
        paint.build(o.node, e);
        into.append(e);
      }
      const [sr, sc] = x.sel;
      if (sr >= ra && sr <= rb && sc >= ca && sc <= cb) into.append(div("sel", `left:${x.x.start(sc) - 1}px;top:${x.y.start(sr) - 1}px;width:${x.x.of(sc) + 1}px;height:${x.y.of(sr) + 1}px`));
      // Los textos que se salen se recortan donde empieza la siguiente celda con algo.
      requestAnimationFrame(() => {
        for (const t of into.querySelectorAll<HTMLElement>(".t.over")) if (t.offsetWidth > Number(t.dataset.room)) t.style.cssText += `;overflow:hidden;max-width:${t.dataset.room}px`;
        // Un número cortado se leería como otro: se pone ### como en Excel; el completo está arriba al elegir la celda.
        for (const t of into.querySelectorAll<HTMLElement>(".t.num")) {
          if (t.scrollWidth <= t.clientWidth + 1) continue;
          t.parentElement!.setAttribute("aria-label", t.textContent ?? "");
          t.textContent = "#".repeat(Math.max(2, Math.floor(t.clientWidth / 8)));
        }
      });
    };

    /** La celda elegida: su nombre y lo que dice, completo. */
    const read = () => {
      const x = m();
      const [r, c] = x.sel;
      const cell = x.rows.get(r)?.get(c);
      if (!bar.current) return;
      const [ref, text] = bar.current.children;
      ref.textContent = `${letters(c)}${r + 1}`;
      text.textContent = cell ? cell[2].replaceAll("\u0001", " ").trim() : "";
    };
    const select = (r: number, c: number) => {
      const x = m();
      x.sel = [Math.min(x.y.count - 1, Math.max(0, r)), Math.min(x.x.count - 1, Math.max(0, c))];
      bring(x.sel[0], x.sel[1]);
      read();
      draw();
    };
    /** Corre la hoja lo justo para que la celda se vea. */
    const bring = (r: number, c: number, center = false) => {
      const x = m();
      const k = scale.current;
      const hk = Math.min(1.4, Math.max(0.8, k));
      const [fx, fy] = [x.x.start(x.sheet.freeze[1]), x.y.start(x.sheet.freeze[0])];
      const [w, h] = [box.clientWidth - headW() * hk, box.clientHeight - HEAD_H * hk];
      const [l, t] = [(x.x.start(c) - fx) * k, (x.y.start(r) - fy) * k];
      const [cw, ch] = [x.x.of(c) * k, x.y.of(r) * k];
      if (r >= x.sheet.freeze[0]) {
        if (center) box.scrollTop = t - h / 2;
        else if (t < box.scrollTop) box.scrollTop = t;
        else if (t + ch > box.scrollTop + h - fy * k) box.scrollTop = t + ch - h + fy * k + 4;
      }
      if (c >= x.sheet.freeze[1]) {
        if (l < box.scrollLeft) box.scrollLeft = l;
        else if (l + cw > box.scrollLeft + w - fx * k) box.scrollLeft = Math.min(l, l + cw - w + fx * k + 4);
      }
    };

    const open = (i: number) => {
      if (models[cur]) models[cur].scroll = [box.scrollLeft, box.scrollTop];
      cur = i;
      resize();
      fit();
      [box.scrollLeft, box.scrollTop] = models[i].scroll;
      draw();
      onPages({ at: i + 1, of: models.length, unit: "Hoja" });
    };
    engine.current = { open, fit };

    const finish = (e: GridEnds) => {
      ends = e;
      paint.putStyles(e.styles);
      if (e.notes?.length) onNotes(e.notes);
      e.ends.forEach((d, i) => {
        const x = models[i];
        x.end = d;
        for (const [r, h] of d.heights) x.heights.set(r, h);
        for (const g of d.merges) for (let b = Math.floor(g[0] / GRID_BLOCK); b <= Math.floor(g[2] / GRID_BLOCK); b++) x.merges.set(b, [...(x.merges.get(b) ?? []), g]);
        axes(x);
      });
      resize();
      draw();
    };

    const key = (e: KeyboardEvent) => {
      if (!models.length || e.altKey) return;
      const x = m();
      const [r, c] = x.sel;
      const page = Math.max(1, Math.floor(box.clientHeight / (x.y.size * scale.current)) - 3);
      const last = Math.max(x.end?.rows ?? 0, x.sheet.rows) - 1;
      const lastC = Math.max(x.end?.cols ?? 0, x.sheet.cols) - 1;
      const far = e.ctrlKey || e.metaKey;
      const to: Record<string, [number, number]> = { ArrowUp: [far ? 0 : r - 1, c], ArrowDown: [far ? last : r + 1, c], ArrowLeft: [r, far ? 0 : c - 1], ArrowRight: [r, far ? lastC : c + 1], PageUp: [r - page, c], PageDown: [r + page, c], Home: [far ? 0 : r, 0], End: [far ? last : r, lastC] };
      if (!to[e.key]) return;
      if (far && /^Page/.test(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      select(...to[e.key]);
    };
    const click = (e: MouseEvent) => {
      if (!models.length || (e.composedPath()[0] as Element).closest?.("a")) return;
      const x = m();
      const k = scale.current;
      const hk = Math.min(1.4, Math.max(0.8, k));
      const v = box.getBoundingClientRect();
      const [px, py] = [(e.clientX - v.left - headW() * hk) / k, (e.clientY - v.top - HEAD_H * hk) / k];
      if (px < 0 || py < 0) return;
      const [fx, fy] = [x.x.start(x.sheet.freeze[1]), x.y.start(x.sheet.freeze[0])];
      let [r, c] = [x.y.find(py < fy ? py : py + box.scrollTop / k), x.x.find(px < fx ? px : px + box.scrollLeft / k)];
      const g = (x.merges.get(Math.floor(r / GRID_BLOCK)) ?? []).find((q) => r >= q[0] && r <= q[2] && c >= q[1] && c <= q[3]);
      if (g) [r, c] = [g[0], g[1]];
      x.sel = [r, c];
      draw();
    };
    box.addEventListener("scroll", draw, { passive: true });
    box.addEventListener("keydown", key);
    box.addEventListener("click", click);
    const off = onWidth(box, () => (want.current === "width" ? fit() : draw()));
    const tall = new ResizeObserver(draw);
    tall.observe(box);

    void (async () => {
      try {
        const p = await api.viewPart<ViewPart>(att.id, "0", stop.signal);
        if (p.kind !== "grid") return onFail(p.kind === "none" ? p.reason : MSG.fileOpen);
        const g = p as GridPart;
        paint.putStyles(g.styles);
        if (g.notes?.length) onNotes(g.notes);
        models = g.sheets.map((sheet) => {
          const x = { sheet, end: null, rows: new Map(), heights: new Map(), blocks: new Map(), sel: [sheet.freeze[0], 0], scroll: [0, 0], merges: new Map() } as unknown as Model;
          axes(x);
          return x;
        });
        const at = g.sheets[g.active]?.hidden ? Math.max(0, g.sheets.findIndex((s) => !s.hidden)) : g.active;
        setSheets(g.sheets);
        setActive(at);
        open(at);
        const first = await api.viewPart<GridRows>(att.id, `r${at}.0`, stop.signal);
        models[at].blocks.set(0, "here");
        paint.putStyles(first.styles);
        take(models[at], first.rows);
        draw();
        onReady();
        finish(await api.viewPart<GridEnds>(att.id, "end", stop.signal));
      } catch (e) {
        if (stop.signal.aborted) return;
        const reason = e instanceof ApiError && e.status !== 404 ? e.message : MSG.fileOpen;
        if (models.length) onNotes([reason]);
        else onFail(reason);
      }
    })();

    handle.current = {
      scroller: () => box,
      find: async (q) => {
        const r = await api.viewFind(att.id, q, stop.signal);
        hits = r.hits.filter((h) => !models[h[0]]?.sheet.hidden);
        onHit = -1;
        draw();
        return { n: hits.length, more: r.more };
      },
      show: (i) => {
        onHit = i;
        if (i < 0) hits = [];
        const h = hits[i];
        if (h) {
          if (h[0] !== cur) {
            setActive(h[0]);
            open(h[0]);
          }
          m().sel = [h[1], h[2]];
          if (!ends) axes(m());
          bring(h[1], h[2], true);
        }
        draw();
      },
    };
    return () => {
      stop.abort();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      off();
      tall.disconnect();
      box.removeEventListener("scroll", draw);
      box.removeEventListener("keydown", key);
      box.removeEventListener("click", click);
      media.free();
      handle.current = {};
      engine.current = null;
    };
  }, [att.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    engine.current?.fit();
  }, [zoom]);

  const tabs = (sheets ?? []).map((s, i) => ({ s, i })).filter(({ s }) => !s.hidden);
  const pick = (i: number) => {
    setActive(i);
    engine.current?.open(i);
  };
  return (
    <div className="v-grid">
      <div className="v-grid__bar" ref={bar} aria-live="polite">
        <b />
        <span />
      </div>
      <div className="v-grid__area">
        <div className="v-grid__scroll" ref={scroller} tabIndex={0} role="region" aria-label={sheets?.[active]?.name ?? att.name}>
          <div ref={sizer}>
            <div ref={pin} className="v-grid__pin">
              <div ref={host} />
            </div>
          </div>
        </div>
        {!sheets && (
          <div className="v-wait">
            <Spinner size={26} />
          </div>
        )}
      </div>
      {tabs.length > 1 && (
        <div className="v-sheet__tabs" role="tablist" aria-label="Hojas">
          {tabs.map(({ s, i }) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === active}
              tabIndex={i === active ? 0 : -1}
              className={i === active ? "is-on" : ""}
              onClick={() => pick(i)}
              onKeyDown={(e) => {
                const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (!d) return;
                e.preventDefault();
                e.stopPropagation();
                const at = (tabs.findIndex((t) => t.i === i) + d + tabs.length) % tabs.length;
                pick(tabs[at].i);
                (e.currentTarget.parentElement?.children[at] as HTMLElement | undefined)?.focus();
              }}
            >
              {s.tab && <i style={{ background: s.tab }} aria-hidden="true" />}
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
