/**
 * Reparte un Word en páginas midiendo el texto, como hace Word: renglón por renglón, con encabezados, pies, notas, columnas, filas
 * de título que se repiten y títulos que no se quedan solos al final de una hoja. Trabaja por ratos cortos: la primera página
 * se ve enseguida y la pantalla responde mientras llegan las demás.
 */
import type { DocItem, DocSection, VNode } from "../../../../shared/fileView";
import type { Painter } from "./nodes";

type Page = { frame: HTMLElement; sheet: HTMLElement; body: HTMLElement; flow: HTMLElement; notes: HTMLElement; section: DocSection; top: number; bottom: number; number: number; empty: boolean; cited: Set<string> };
const SLICE_MS = 14;
/** Menos que esto al final de una hoja no da para empezar una fila partida. */
const MIN_ROW = 48;
const pause = () => new Promise<void>((r) => setTimeout(r, 0));

export class Pager {
  private readonly root: HTMLElement;
  private readonly paint: Painter;
  private readonly onPages: (n: number) => void;
  private page: Page | null = null;
  private section: DocSection | null = null;
  private firstOfSection = true;
  private count = 0;
  private number = 0;
  private hard = true;
  private readonly noteNodes = new Map<string, VNode[]>();
  private stopped = false;
  private k = 1;

  constructor(root: HTMLElement, paint: Painter, onPages: (n: number) => void) {
    this.root = root;
    this.paint = paint;
    this.onPages = onPages;
  }
  stop() {
    this.stopped = true;
  }
  get pages() {
    return this.count;
  }

  async add(items: DocItem[]) {
    let t = performance.now();
    for (const it of items) {
      if (this.stopped) return;
      if ("s" in it) this.start(it.s);
      else {
        for (const n of it.n ?? []) this.noteNodes.set(n.id, n.b);
        this.place(it.b);
      }
      if (performance.now() - t > SLICE_MS) {
        await pause();
        t = performance.now();
      }
    }
  }
  finish() {
    if (this.page) this.close(this.page);
    for (const e of this.root.querySelectorAll('[data-f="pages"]')) e.textContent = String(this.count);
  }

  // ---- hojas
  private start(s: DocSection) {
    const p = this.page;
    this.section = s;
    this.firstOfSection = true;
    if (s.start !== undefined) this.number = s.start - 1;
    if (s.flow && p && p.section.w === s.w && p.section.h === s.h) {
      // Sigue en la misma hoja: las columnas de antes se reparten parejo y empieza otro tramo debajo.
      if (p.section.cols > 1) p.flow.style.cssText += ";height:auto;column-fill:balance";
      p.section = s;
      p.flow = this.flow(p, s);
      this.firstOfSection = false;
    } else this.turn(true);
  }

  private turn(hard: boolean): Page {
    if (this.page) this.close(this.page);
    const s = this.section!;
    this.number++;
    this.count++;
    this.hard = hard;
    const frame = document.createElement("div");
    frame.className = "frame";
    frame.style.setProperty("--w", String(s.w));
    frame.style.setProperty("--h", String(s.h));
    frame.dataset.page = String(this.count);
    frame.setAttribute("role", "group");
    frame.setAttribute("aria-label", `Página ${this.count}`);
    const sheet = document.createElement("div");
    sheet.className = "sheet";
    if (s.background) sheet.style.background = s.background;
    const body = document.createElement("div");
    body.className = "box";
    sheet.append(body);
    if (s.borders) {
      const b = document.createElement("div");
      b.className = "box";
      b.style.cssText = `inset:32px;border:${s.borders};pointer-events:none`;
      sheet.append(b);
    }
    frame.append(sheet);
    this.root.append(frame);
    this.k = sheet.getBoundingClientRect().width / s.w || 1;

    const which = s.first && this.firstOfSection ? "first" : s.evenOdd && this.number % 2 === 0 ? "even" : "default";
    const [mt, mr, mb, ml] = s.m;
    const edge = (nodes: VNode[] | undefined, side: "top" | "bottom", at: number) => {
      if (!nodes?.length) return 0;
      const e = document.createElement("div");
      e.className = "box edge";
      e.style.cssText = `left:${ml}px;right:${mr}px;${side}:${at}px`;
      for (const n of nodes) this.paint.build(n, e);
      sheet.insertBefore(e, body);
      this.tabs(e);
      return e.getBoundingClientRect().height / this.k;
    };
    const head = edge(s.head[which], "top", s.header);
    const foot = edge(s.foot[which], "bottom", s.footer);
    // Un encabezado o un pie más alto que su margen empuja el texto.
    const top = Math.max(mt, head ? s.header + head : 0);
    const bottom = s.h - Math.max(mb, foot ? s.footer + foot : 0);
    body.style.cssText = `left:${ml}px;top:${top}px;width:${s.w - ml - mr}px;height:${bottom - top}px`;
    const notes = document.createElement("div");
    notes.className = "notes";
    body.append(notes);
    const page: Page = { frame, sheet, body, flow: body, notes, section: s, top, bottom, number: this.number, empty: true, cited: new Set() };
    page.flow = this.flow(page, s);
    this.page = page;
    this.firstOfSection = false;
    this.onPages(this.count);
    return page;
  }

  private flow(p: Page, s: DocSection): HTMLElement {
    const f = document.createElement("div");
    f.className = "flow";
    p.body.insertBefore(f, p.notes);
    if (s.cols > 1) {
      const used = (f.getBoundingClientRect().top - p.body.getBoundingClientRect().top) / this.k;
      f.style.cssText = `column-count:${s.cols};column-gap:${s.gap}px;column-fill:auto;height:${Math.max(20, p.bottom - p.top - used)}px${s.colLine ? ";column-rule:1px solid #000" : ""}`;
    }
    return f;
  }

  /** Lo que solo se sabe con la hoja llena: los dibujos con lugar propio y los números de página. */
  private close(p: Page) {
    const paper = p.sheet.getBoundingClientRect();
    const [mt, mr, mb, ml] = p.section.m;
    const { w, h } = p.section;
    for (const e of p.sheet.querySelectorAll<HTMLElement>("[data-ax]")) {
      const d = e.dataset;
      const near = (e.closest("p,h1,h2,h3,h4,h5,h6,td") ?? e.parentElement!).getBoundingClientRect();
      const inCell = e.closest("td");
      const [ow, oh] = [Number(d.aw), Number(d.ah)];
      const across = d.rx === "page" ? [0, w] : /leftMargin|insideMargin/.test(d.rx!) ? [0, ml] : /rightMargin|outsideMargin/.test(d.rx!) ? [w - mr, w] : inCell ? [(near.left - paper.left) / this.k, (near.right - paper.left) / this.k] : [ml, w - mr];
      const down = d.ry === "page" ? [0, h] : d.ry === "topMargin" ? [0, mt] : d.ry === "bottomMargin" ? [h - mb, h] : d.ry === "margin" ? [mt, h - mb] : [(near.top - paper.top) / this.k, (near.bottom - paper.top) / this.k];
      const at = (v: string, [a, b]: number[], size: number) => (v === "center" ? (a + b - size) / 2 : v === "right" || v === "bottom" || v === "outside" ? b - size : v === "left" || v === "top" || v === "inside" ? a : a + Number(v));
      e.style.left = `${at(d.ax!, across, ow)}px`;
      e.style.top = `${at(d.ay!, down, oh)}px`;
      delete d.ax;
      p.sheet.append(e);
    }
    for (const e of p.sheet.querySelectorAll('[data-f="page"]')) e.textContent = String(p.number);
    p.frame.classList.add("done");
  }

  // ---- bloques
  private place(node: VNode) {
    const p = this.page ?? this.turn(true);
    const holder = document.createElement("div");
    this.paint.build(node, holder);
    const queue = [...holder.children] as HTMLElement[];
    let page = p;
    for (let guard = 0; queue.length && guard < 5000; guard++) {
      const b = queue.shift()!;
      if (b.dataset.brk && !page.empty) page = this.turn(true);
      delete b.dataset.brk;
      if (page.empty && b.dataset.sb !== undefined && page.flow === page.body.firstElementChild) b.style.marginTop = this.hard ? `${b.dataset.sb}px` : "0";
      page.flow.append(b);
      this.tabs(b);
      this.cite(page, b);

      // Un salto de página dentro del párrafo lo parte ahí.
      const cut = b.matches("[data-pg]") ? null : b.querySelector<HTMLElement>("[data-pg]");
      if (cut && b.tagName !== "TABLE") {
        const rest = splitAt(b, cut.parentNode!, [...cut.parentNode!.childNodes].indexOf(cut));
        rest.querySelector("[data-pg]")?.remove();
        if (rest.textContent?.replace(/​/g, "").trim() || rest.querySelector("img,svg,table,[data-pg]")) {
          rest.dataset.brk = "1";
          queue.unshift(rest);
        } else if (queue[0]) queue[0].dataset.brk = "1";
        else this.after = true;
      }
      if (this.fits(page, b)) {
        page.empty = false;
        continue;
      }
      const limit = this.limit(page);
      const rest = page.section.cols > 1 ? null : b.tagName === "TABLE" ? this.splitTable(b as HTMLTableElement, limit, page.empty) : b.dataset.lines && !page.empty ? null : this.splitLines(b, limit);
      if (rest) {
        this.recite(page);
        queue.unshift(rest);
        page.empty = false;
        page = this.turn(false);
        continue;
      }
      if (page.empty) {
        // No cabe en ninguna hoja: se deja aquí, nada se pierde.
        page.empty = false;
        page.sheet.style.overflow = "visible";
        if (queue.length) page = this.turn(false);
        continue;
      }
      // Pasa entero a la otra hoja, con los títulos que iban pegados a él.
      const moved = [b];
      let prev = b.previousElementSibling as HTMLElement | null;
      while (prev?.dataset.keep && prev.previousElementSibling) {
        moved.unshift(prev);
        prev = prev.previousElementSibling as HTMLElement | null;
      }
      for (const m of moved) m.remove();
      this.recite(page);
      queue.unshift(...moved);
      page = this.turn(false);
    }
    if (this.after) {
      this.after = false;
      this.turn(true);
    }
  }
  private after = false;

  private limit(p: Page): number {
    const n = p.notes.childElementCount ? p.notes.getBoundingClientRect().height : 0;
    return p.body.getBoundingClientRect().bottom - n + 0.75 * this.k;
  }
  private fits(p: Page, b: HTMLElement): boolean {
    const r = b.getBoundingClientRect();
    if (p.section.cols > 1) {
      const flow = p.flow.getBoundingClientRect();
      const boxes = b.getClientRects();
      const last = boxes[boxes.length - 1] ?? r;
      return last.right <= flow.right + 1 && last.bottom <= this.limit(p);
    }
    return r.bottom <= this.limit(p);
  }

  // ---- notas al pie
  private cite(p: Page, b: HTMLElement) {
    for (const r of b.querySelectorAll<HTMLElement>("[data-fn]")) {
      const id = r.dataset.fn!;
      const nodes = this.noteNodes.get(id);
      if (!nodes || p.cited.has(id)) continue;
      p.cited.add(id);
      const n = document.createElement("div");
      n.dataset.note = id;
      for (const x of nodes) this.paint.build(x, n);
      p.notes.append(n);
      this.tabs(n);
    }
  }
  /** Tras mover texto a otra hoja, se van con él las notas que citaba. */
  private recite(p: Page) {
    for (const n of [...p.notes.children] as HTMLElement[]) {
      const id = n.dataset.note!;
      if (![...p.body.querySelectorAll<HTMLElement>("[data-fn]")].some((r) => r.dataset.fn === id)) {
        n.remove();
        p.cited.delete(id);
      }
    }
  }

  // ---- tabulaciones
  /** Cada tabulación mide lo que falta hasta su tope; las de la derecha y el centro descuentan el texto que sigue. */
  private tabs(scope: HTMLElement) {
    const ps = [...(scope.matches("[data-tabs]") ? [scope] : []), ...scope.querySelectorAll<HTMLElement>("[data-tabs]")];
    for (const p of ps) {
      const marks = [...p.querySelectorAll<HTMLElement>("[data-tab]")].filter((m) => m.closest("[data-tabs]") === p);
      if (!marks.length) continue;
      const [def, ...own] = p.dataset.tabs!.split("|");
      const stops = own.map((s) => s.split(":")).map(([type, at, leader]) => ({ type, at: Number(at), leader }));
      const step = parseFloat(def) || 48;
      const css = getComputedStyle(p);
      const base = p.getBoundingClientRect().left - parseFloat(css.marginLeft) * this.k;
      const full = p.parentElement ? p.parentElement.getBoundingClientRect().width / this.k : 600;
      const indent = parseFloat(css.marginLeft);
      for (const [i, m] of marks.entries()) {
        const x = (m.getBoundingClientRect().left - base) / this.k;
        const kind = m.dataset.tab!;
        let stop = stops.find((s) => s.at > x + 0.5);
        if (kind === "right" || kind === "center") stop = { type: kind, at: kind === "right" ? full : full / 2, leader: "" };
        else if (parseFloat(css.textIndent) < 0 && x < indent - 0.5 && (!stop || stop.at > indent)) stop = { type: "left", at: indent, leader: "" };
        stop ??= { type: "left", at: (Math.floor((x + 0.5) / step) + 1) * step, leader: "" };
        let w = stop.at - x;
        if (stop.type === "right" || stop.type === "center" || stop.type === "decimal") {
          const r = document.createRange();
          r.setStartAfter(m);
          const next = marks[i + 1];
          if (next) r.setEndBefore(next);
          else r.setEnd(p, p.childNodes.length);
          const text = r.getBoundingClientRect().width / this.k;
          w -= stop.type === "center" ? text / 2 : text;
        }
        m.style.width = `${Math.max(1, w - 0.1)}px`;
        if (stop.leader && stop.leader !== "none") m.classList.add(stop.leader === "dot" || stop.leader === "middleDot" ? "dot" : stop.leader === "hyphen" ? "dash" : "line");
      }
    }
  }

  // ---- cortes
  /** Parte un párrafo por el último renglón que cabe; null si no conviene (quedaría un renglón solo). */
  private splitLines(p: HTMLElement, limit: number): HTMLElement | null {
    if (p.querySelector("table,[data-ax]") || !p.textContent) return null;
    const r = document.createRange();
    r.selectNodeContents(p);
    const lines: Array<{ top: number; bottom: number }> = [];
    for (const b of [...r.getClientRects()].sort((x, y) => x.top - y.top)) {
      if (b.height < 1) continue;
      const l = lines[lines.length - 1];
      if (l && b.top < l.bottom - (l.bottom - l.top) * 0.4) l.bottom = Math.max(l.bottom, b.bottom);
      else lines.push({ top: b.top, bottom: b.bottom });
    }
    let keep = lines.filter((l) => l.bottom <= limit).length;
    if (lines.length - keep === 1 && lines.length > 3) keep--; // ni un renglón solo arriba de la otra hoja
    if (keep < Math.min(2, lines.length - 1) || keep < 1 || keep >= lines.length) return null;
    const edge = (lines[keep - 1].bottom + lines[keep].top) / 2;
    const texts: Text[] = [];
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if ((walk.currentNode as Text).length) texts.push(walk.currentNode as Text);
    const below = (t: Text, i: number) => {
      r.setStart(t, i);
      r.setEnd(t, i + 1);
      const b = r.getBoundingClientRect();
      return b.height > 0 && b.top + b.height / 2 > edge;
    };
    for (const t of texts) {
      if (!below(t, t.length - 1)) continue;
      let [lo, hi] = [0, t.length - 1];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (below(t, mid)) hi = mid;
        else lo = mid + 1;
      }
      return splitAt(p, t, lo);
    }
    return null;
  }

  /** Deja las filas que caben y devuelve otra tabla con las demás, con las filas de título repetidas. */
  private splitTable(t: HTMLTableElement, limit: number, empty: boolean): HTMLTableElement | null {
    const rows = [...t.rows];
    let heads = 0;
    while (heads < rows.length && rows[heads].dataset.hd) heads++;
    if (heads === rows.length) heads = 0;
    let i = rows.findIndex((r) => r.getBoundingClientRect().bottom > limit);
    if (i < 0) return null;
    let rest: HTMLTableRowElement | null = null;
    const row = rows[i];
    const room = (limit - row.getBoundingClientRect().top) / this.k;
    const tall = row.getBoundingClientRect().height > limit - this.page!.body.getBoundingClientRect().top;
    if (i >= heads && room > MIN_ROW && (tall || !row.dataset.whole) && ![...row.cells].some((c) => c.rowSpan > 1)) rest = this.splitRow(row, limit);
    if (!rest) {
      // Una celda combinada no se corta por la mitad.
      for (let j = 0; j < i; j++) for (const c of rows[j].cells) if (c.rowSpan > 1 && j + c.rowSpan > i) i = j;
      if (i <= heads) {
        if (!empty) return null;
        i = heads + 1;
      }
      if (i >= rows.length) return null;
    }
    const other = t.cloneNode(false) as HTMLTableElement;
    other.style.marginTop = "0";
    const cols = t.querySelector(":scope > colgroup");
    if (cols) other.append(cols.cloneNode(true));
    const body = document.createElement("tbody");
    other.append(body);
    for (const r of rows.slice(0, heads)) body.append(r.cloneNode(true));
    if (rest) body.append(rest);
    for (const r of rows.slice(rest ? i + 1 : i)) body.append(r);
    return other;
  }

  /** Una fila más alta que lo que queda: cada celda se parte por donde va el texto. */
  private splitRow(row: HTMLTableRowElement, limit: number): HTMLTableRowElement | null {
    const other = row.cloneNode(false) as HTMLTableRowElement;
    other.style.height = "auto";
    let moved = false;
    let kept = false;
    for (const c of row.cells) {
      const d = c.cloneNode(false) as HTMLElement;
      const kids = [...c.children] as HTMLElement[];
      const at = kids.findIndex((k) => k.getBoundingClientRect().bottom > limit - 2);
      if (at >= 0) {
        const part = /^(P|H\d)$/.test(kids[at].tagName) ? this.splitLines(kids[at], limit - 2) : null;
        if (part) d.append(part);
        d.append(...kids.slice(part ? at + 1 : at));
        moved = true;
        if (part || at > 0) kept = true;
      } else kept = kept || kids.length > 0;
      if (!d.childNodes.length) d.append(document.createElement("p"));
      other.append(d);
    }
    if (moved && kept) {
      row.style.height = "auto";
      return other;
    }
    // No quedó nada útil arriba: la fila vuelve a estar completa.
    [...other.cells].forEach((d, i) => {
      if (d.textContent || d.querySelector("img,svg,table")) row.cells[i].append(...d.childNodes);
    });
    return null;
  }
}

/** Lo que sigue desde ese punto, en un párrafo nuevo con el mismo estilo. */
function splitAt(p: HTMLElement, node: Node, at: number): HTMLElement {
  const r = document.createRange();
  r.setStart(node, at);
  r.setEnd(p, p.childNodes.length);
  const rest = p.cloneNode(false) as HTMLElement;
  rest.append(r.extractContents());
  rest.style.marginTop = "0";
  rest.style.textIndent = "0";
  delete rest.dataset.sb;
  p.style.marginBottom = "0";
  // Un párrafo justificado que sigue en otra hoja llega hasta el borde en su último renglón de aquí.
  if (getComputedStyle(p).textAlign === "justify") p.style.textAlignLast = "justify";
  return rest;
}
