/**
 * PDF: texto, listas, tablas y gráficas vectoriales (nítidas a cualquier zoom, con texto seleccionable). Cada tabla repite su
 * encabezado en la página siguiente, no parte una fila y, si cabe en una página, se queda entera. Las gráficas salen de la misma
 * geometría que la vista previa (shared/chartScene.ts). Letra Helvetica (viene con el PDF, no se incrusta nada).
 */
import PDFDocument from "pdfkit";
import { DOC_TEXT, formatValue, parseInline, type BlockIR, type DocIR, type Lang, type Run, type TableIR } from "../../shared/documents.js";
import { chartScene } from "../../shared/chartScene.js";
import { chartBox, columnShares, pageOf, tableSize } from "./layout.js";

const hex = (rgb: string) => `#${rgb}`;

/** Lo que Helvetica del PDF puede escribir (Latin-1 y los signos de Windows-1252): lo demás se reemplaza o se quita. */
const CP1252_EXTRA = new Set([0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178]);
const SWAPS: Record<string, string> = { "→": "->", "←": "<-", "≥": ">=", "≤": "<=", "−": "-", "≠": "!=", "✓": "OK", "✔": "OK", "✗": "x", "✘": "x", "–": "–", " ": " ", " ": " ", " ": " ", "​": "" };

export function pdfText(s: string): string {
  let out = "";
  for (const ch of s.normalize("NFC")) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x09 || cp === 0x0a) out += ch;
    else if (cp >= 0x20 && cp <= 0x7e) out += ch;
    else if (cp >= 0xa0 && cp <= 0xff) out += ch;
    else if (CP1252_EXTRA.has(cp)) out += ch;
    else if (SWAPS[ch] !== undefined) out += SWAPS[ch];
    else if (cp === 0x00ad || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0xfeff) continue;
    else if (cp > 0x1f000 || (cp >= 0x2600 && cp <= 0x27bf)) continue; // emojis y símbolos sueltos
    else out += "?";
  }
  return out;
}

type Doc = InstanceType<typeof PDFDocument>;
type Piece = { t: string; b: boolean; i: boolean; l?: string; x: number };
type Line = { pieces: Piece[]; width: number };

const fontName = (b: boolean, i: boolean) => (b ? (i ? "Helvetica-BoldOblique" : "Helvetica-Bold") : i ? "Helvetica-Oblique" : "Helvetica");

/** Parte un texto con negrita y cursiva en líneas del ancho dado, palabra por palabra. */
function wrap(doc: Doc, runs: Run[], size: number, width: number, baseBold = false): Line[] {
  const words: Array<{ t: string; b: boolean; i: boolean; l?: string }> = [];
  for (const r of runs) {
    for (const part of pdfText(r.t).split(/(\n|[ \t]+)/)) {
      if (part) words.push({ t: part, b: baseBold || !!r.b, i: !!r.i, l: r.l });
    }
  }
  const lines: Line[] = [{ pieces: [], width: 0 }];
  const w = (t: string, b: boolean, i: boolean) => doc.font(fontName(b, i)).fontSize(size).widthOfString(t);
  for (const word of words) {
    let line = lines[lines.length - 1];
    if (word.t === "\n") {
      lines.push({ pieces: [], width: 0 });
      continue;
    }
    const space = /^[ \t]+$/.test(word.t);
    const text = space ? " " : word.t;
    const ww = w(text, word.b, word.i);
    if (space) {
      if (line.pieces.length) {
        line.pieces.push({ t: " ", b: word.b, i: word.i, l: word.l, x: line.width });
        line.width += ww;
      }
      continue;
    }
    if (line.width + ww > width && line.pieces.length) {
      // El espacio al final de la línea no cuenta
      while (line.pieces.length && line.pieces[line.pieces.length - 1].t === " ") line.width -= w(" ", false, false), line.pieces.pop();
      line = { pieces: [], width: 0 };
      lines.push(line);
    }
    // Palabra más larga que la línea: se corta
    if (ww > width) {
      let rest = text;
      while (rest) {
        let n = rest.length;
        while (n > 1 && w(rest.slice(0, n), word.b, word.i) > width - line.width) n--;
        line.pieces.push({ t: rest.slice(0, n), b: word.b, i: word.i, l: word.l, x: line.width });
        line.width += w(rest.slice(0, n), word.b, word.i);
        rest = rest.slice(n);
        if (rest) {
          line = { pieces: [], width: 0 };
          lines.push(line);
        }
      }
      continue;
    }
    line.pieces.push({ t: text, b: word.b, i: word.i, l: word.l, x: line.width });
    line.width += ww;
  }
  return lines.filter((l, k) => l.pieces.length || k < lines.length - 1);
}

/** El archivo y sus páginas. `scale` encoge letra y espacios para que quepa en las páginas pedidas. */
export async function buildPdf(doc: IR, created: Date, deadline: number, k = 1): Promise<{ bytes: Buffer; pages: number }> {
  const PALETTE = doc.tema;
  const PAGE = pageOf(doc, k < 0.9 ? 54 : 64, k < 0.9 ? 50 : 64, k < 0.9 ? 60 : 70);
  const M = { left: PAGE.side, right: PAGE.side, top: PAGE.top, bottom: PAGE.bottom };
  const CW = PAGE.textW;
  const BODY = 10.5 * k;
  const gap = (n: number) => n * k ** 1.6;
  const lang = doc.idioma;
  const t = DOC_TEXT[lang];
  const pdf = new PDFDocument({
    size: [PAGE.w, PAGE.h],
    margins: { top: M.top, left: M.left, right: M.right, bottom: M.bottom },
    bufferPages: true,
    autoFirstPage: false,
    compress: true,
    displayTitle: true,
    lang: lang === "es" ? "es-CO" : "en-US",
    info: { Title: pdfText(doc.titulo), Author: pdfText(doc.autor), Subject: pdfText(doc.subtitulo ?? ""), Creator: pdfText(doc.autor), Producer: "PDF", CreationDate: created, ModDate: created },
  });
  const chunks: Buffer[] = [];
  pdf.on("data", (c: Buffer) => chunks.push(c));
  let pages = 0;
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });

  let y = M.top;
  const limit = PAGE.h - M.bottom;
  let lastBreath = Date.now();
  /** Corta si se pasó el plazo o el tamaño, y cada tanto le devuelve el turno al servidor: un PDF largo no lo frena. */
  const tick = async () => {
    if (Date.now() > deadline) throw new Error("tiempo");
    if (pdf.bufferedPageRange().count > 400) throw new Error("demasiadas páginas");
    if (Date.now() - lastBreath > 20) {
      await new Promise<void>((r) => setImmediate(r));
      lastBreath = Date.now();
    }
  };
  const newPage = () => {
    pdf.addPage();
    y = M.top;
  };
  const need = (h: number) => {
    if (y + h > limit) newPage();
  };
  const measure = (text: string, size: number, bold?: boolean) => pdf.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).widthOfString(pdfText(text));

  const drawLines = (lines: Line[], x: number, size: number, color: string, lead: number, align: "left" | "right" | "center" = "left", width = CW) => {
    for (const line of lines) {
      const shift = align === "right" ? width - line.width : align === "center" ? (width - line.width) / 2 : 0;
      for (const p of line.pieces) {
        pdf.font(fontName(p.b, p.i)).fontSize(size).fillColor(p.l ? hex(PALETTE.accent) : color).text(p.t, x + shift + p.x, y + (lead - size) / 2, { lineBreak: false, ...(p.l ? { link: p.l, underline: true } : {}) });
      }
      y += lead;
    }
  };

  const paragraph = (text: string, o: { size?: number; color?: string; bold?: boolean; x?: number; width?: number; lead?: number; after?: number; keep?: number; align?: "left" | "right" | "center" } = {}) => {
    const size = o.size ?? BODY;
    const width = o.width ?? CW;
    const lead = o.lead ?? size * 1.45;
    const lines = wrap(pdf, parseInline(text), size, width, o.bold);
    need(Math.min(lines.length, 2) * lead + (o.keep ?? 0));
    for (const line of lines) {
      need(lead);
      drawLines([line], o.x ?? M.left, size, o.color ?? hex(PALETTE.ink), lead, o.align ?? "left", width);
    }
    y += gap(o.after ?? 6);
  };

  const heading = (text: string, level: 1 | 2, next: BlockIR[] = []) => {
    const size = (level === 1 ? 17 : 13) * k;
    const lead = size * 1.25;
    const lines = wrap(pdf, parseInline(text), size, CW, true);
    // El título no se queda solo al pie: va con el comienzo de lo que sigue (una gráfica entera, o unas líneas).
    const reserve = ([b, ...rest]: BlockIR[]): number => (b?.tipo === "grafica" ? chartBox(b, PAGE, k).h + 60 * k : b?.tipo === "tabla" ? 92 * k : b?.tipo === "subtitulo" ? 34 * k + reserve(rest) : 52 * k);
    const after = reserve(next);
    need(lines.length * lead + after);
    y += gap(level === 1 ? 14 : 8);
    drawLines(lines, M.left, size, hex(level === 1 ? PALETTE.title : PALETTE.ink), lead);
    if (level === 1) {
      pdf.moveTo(M.left, y + 2).lineTo(M.left + CW, y + 2).lineWidth(0.8).strokeColor(hex(PALETTE.line)).stroke();
      y += gap(10);
    } else y += gap(4);
  };

  /** El título de una tabla o gráfica va pegado a ella: si ella no cabe en lo que queda de la página, él tampoco. */
  const caption = (text: string | undefined, reserve: number) => {
    if (!text) return;
    paragraph(text, { size: BODY, bold: true, after: 5, keep: reserve });
  };
  const source = (text?: string) => {
    if (text) paragraph(`${t.source}: ${text}`, { size: Math.max(7, 8.5 * k), color: hex(PALETTE.muted), after: 12 });
    else y += gap(8);
  };

  const list = (items: string[], ordered: boolean) => {
    items.forEach((it, n) => {
      const size = BODY;
      const lead = size * 1.45;
      const lines = wrap(pdf, parseInline(it), size, CW - 22);
      need(Math.min(lines.length, 2) * lead);
      const marker = ordered ? `${n + 1}.` : "•";
      pdf.font("Helvetica-Bold").fontSize(size).fillColor(hex(ordered ? PALETTE.title : PALETTE.accent)).text(marker, M.left + (ordered ? 2 : 6), y + (lead - size) / 2, { lineBreak: false });
      for (const line of lines) {
        need(lead);
        drawLines([line], M.left + 22, size, hex(PALETTE.ink), lead, "left", CW - 22);
      }
      y += gap(2);
    });
    y += gap(6);
  };

  const callout = (text: string, note: boolean) => {
    const size = BODY;
    const lead = size * 1.45;
    const lines = wrap(pdf, parseInline(text), size, CW - 28);
    const h = lines.length * lead + 16;
    need(Math.min(h, 160));
    // Un cuadro que no cabe en lo que queda de la página se parte por líneas
    let from = 0;
    while (from < lines.length) {
      const room = Math.max(1, Math.floor((limit - y - 16) / lead));
      const part = lines.slice(from, from + room);
      const ph = part.length * lead + 16;
      pdf.rect(M.left, y, CW, ph).fillColor(hex(note ? PALETTE.note : PALETTE.callout)).fill();
      pdf.rect(M.left, y, 3, ph).fillColor(hex(note ? "B8A21E" : PALETTE.accent)).fill();
      y += 8;
      drawLines(part, M.left + 16, size, hex(note ? PALETTE.muted : PALETTE.ink), lead, "left", CW - 28);
      y += 8;
      from += part.length;
      if (from < lines.length) newPage();
    }
    y += 8;
  };

  const table = async (tb: TableIR, title?: string) => {
    const size = Math.max(6.2, (tableSize(tb) - 1) * Math.max(k, 0.85));
    const lead = size * 1.39;
    const pad = 5 * (size / 9) * k;
    const widths = columnShares(tb, lang, CW).map((s) => s * CW);
    const cellLines = (text: string, j: number, bold: boolean) => wrap(pdf, parseInline(text), size, widths[j] - pad * 2, bold);
    const head = tb.columnas.map((c, j) => cellLines(c.titulo, j, true));
    const headH = Math.max(...head.map((l) => l.length)) * lead + pad * 2;
    const rows: Array<{ cells: Line[][]; h: number; total: boolean }> = [];
    for (const [i, r] of tb.filas.entries()) {
      await tick();
      const total = tb.totales && i === tb.filas.length - 1;
      const cells = tb.columnas.map((c, j) => cellLines(formatValue(r[j] ?? null, c.formato, c.decimales, lang), j, total));
      rows.push({ cells, h: Math.max(1, ...cells.map((l) => l.length)) * lead + pad * 2, total });
    }
    const all = headH + rows.reduce((n, r) => n + r.h, 0);
    // Una tabla que cabe en una página se queda entera; si no, arranca con su encabezado y al menos dos filas.
    const capH = title ? 24 : 0;
    if (all + capH <= limit - M.top) need(all + capH);
    else need(headH + (rows[0]?.h ?? 0) + (rows[1]?.h ?? 0) + capH);
    caption(title, 0);
    const drawHead = () => {
      pdf.rect(M.left, y, CW, headH).fillColor(hex(PALETTE.head)).fill();
      let x = M.left;
      tb.columnas.forEach((c, j) => {
        const saved = y;
        y += pad;
        drawLines(head[j], x + pad, size, hex(PALETTE.headInk), lead, c.alinear === "derecha" ? "right" : c.alinear === "centro" ? "center" : "left", widths[j] - pad * 2);
        y = saved;
        x += widths[j];
      });
      y += headH;
    };
    drawHead();
    for (const [i, r] of rows.entries()) {
      await tick();
      if (y + r.h > limit) {
        newPage();
        drawHead();
      }
      if (r.total || i % 2 === 1) pdf.rect(M.left, y, CW, r.h).fillColor(hex(PALETTE.zebra)).fill();
      let x = M.left;
      tb.columnas.forEach((c, j) => {
        const saved = y;
        y += pad;
        drawLines(r.cells[j], x + pad, size, hex(PALETTE.ink), lead, c.alinear === "derecha" ? "right" : c.alinear === "centro" ? "center" : "left", widths[j] - pad * 2);
        y = saved;
        x += widths[j];
      });
      y += r.h;
      const last = i === rows.length - 1;
      pdf.moveTo(M.left, y).lineTo(M.left + CW, y).lineWidth(last || r.total ? 1.2 : 0.5).strokeColor(hex(last ? PALETTE.head : PALETTE.lineSoft)).stroke();
      if (r.total) pdf.moveTo(M.left, y - r.h).lineTo(M.left + CW, y - r.h).lineWidth(1).strokeColor(hex(PALETTE.ink)).stroke();
    }
    y += 6;
  };

  const chart = (b: Extract<BlockIR, { tipo: "grafica" }>) => {
    const { w: cw, h } = chartBox(b, PAGE, k);
    need(h + (b.fuente ? 26 : 8) + (b.titulo ? 24 : 0));
    caption(b.titulo, 0);
    const scene = chartScene(b, cw, h, lang, measure);
    pdf.save();
    pdf.translate(M.left + (b.alinear === "izquierda" ? 0 : b.alinear === "derecha" ? CW - cw : (CW - cw) / 2), y);
    for (const p of scene.items) {
      if (p.k === "rect") pdf.rect(p.x, p.y, p.w, p.h).fillColor(p.fill).fillOpacity(p.opacity ?? 1).fill().fillOpacity(1);
      else if (p.k === "line") pdf.moveTo(p.x1, p.y1).lineTo(p.x2, p.y2).lineWidth(p.w).strokeColor(p.stroke).stroke();
      else if (p.k === "circle") {
        pdf.circle(p.cx, p.cy, p.r);
        if (p.stroke) pdf.lineWidth(p.w ?? 1).fillAndStroke(p.fill, p.stroke);
        else pdf.fillColor(p.fill).fill();
      } else if (p.k === "path") {
        pdf.path(p.d);
        pdf.lineJoin("round");
        if (p.fill && p.stroke) pdf.lineWidth(p.w ?? 1).fillAndStroke(p.fill, p.stroke);
        else if (p.fill) pdf.fillColor(p.fill).fillOpacity(p.opacity ?? 1).fill().fillOpacity(1);
        else pdf.lineWidth(p.w ?? 1).strokeColor(p.stroke ?? "#000000").stroke();
      } else {
        const text = pdfText(p.text);
        pdf.font(p.bold ? "Helvetica-Bold" : "Helvetica").fontSize(p.size);
        const w = pdf.widthOfString(text);
        const x = p.anchor === "middle" ? p.x - w / 2 : p.anchor === "end" ? p.x - w : p.x;
        pdf.fillColor(p.fill).text(text, x, p.y - p.size * 0.78, { lineBreak: false });
      }
    }
    pdf.restore();
    y += h + 4;
  };

  // ---- portada o encabezado
  pdf.addPage();
  pdf.info.Keywords = "";
  if (doc.portada) {
    y = PAGE.landscape ? 150 : 230;
    pdf.rect(M.left, y, CW, 5).fillColor(hex(PALETTE.accent)).fill();
    y += 25;
    const tl = wrap(pdf, parseInline(doc.titulo), 34, CW, true);
    drawLines(tl, M.left, 34, hex(PALETTE.title), 42);
    y += 6;
    if (doc.subtitulo) paragraph(doc.subtitulo, { size: 16, color: hex(PALETTE.muted), lead: 22, after: 14 });
    for (const d of doc.portada.detalle) paragraph(d, { size: 12, color: hex(PALETTE.muted), after: 3 });
    if (doc.autoria) {
      y = PAGE.h - (PAGE.landscape ? 140 : 190);
      paragraph(`${t.by} ${doc.autor}`, { size: 12, after: 2 });
      paragraph(formatValue(doc.fecha, "fecha", 0, lang), { size: 11, color: hex(PALETTE.muted) });
    }
    newPage();
  } else {
    const tl = wrap(pdf, parseInline(doc.titulo), 26 * k, CW, true);
    drawLines(tl, M.left, 26 * k, hex(PALETTE.title), 32 * k);
    if (doc.subtitulo) paragraph(doc.subtitulo, { size: 14 * k, color: hex(PALETTE.muted), lead: 19 * k, after: 6 });
    if (doc.autoria) paragraph(`${t.by} ${doc.autor} · ${formatValue(doc.fecha, "fecha", 0, lang)}`, { size: 9.5 * k, color: hex(PALETTE.muted), after: 4 });
    pdf.moveTo(M.left, y).lineTo(M.left + CW, y).lineWidth(0.8).strokeColor(hex(PALETTE.line)).stroke();
    y += 6;
  }

  for (const s of doc.secciones) {
    await tick();
    if (s.titulo) heading(s.titulo, 1, s.bloques);
    for (const [i, b] of s.bloques.entries()) {
      await tick();
      switch (b.tipo) {
        case "parrafo":
          if (b.estilo === "normal") paragraph(b.texto, { align: b.alinear === "centro" ? "center" : b.alinear === "derecha" ? "right" : "left" });
          else callout(b.texto, b.estilo === "nota");
          break;
        case "subtitulo":
          heading(b.texto, 2, s.bloques.slice(i + 1));
          break;
        case "lista":
          list(b.items, b.ordenada);
          break;
        case "tabla":
          await table(b, b.titulo);
          source(b.fuente);
          break;
        case "grafica":
          chart(b);
          source(b.fuente);
          break;
        case "salto":
          newPage();
          break;
      }
    }
  }

  // ---- pie de página: título y «Página N de M», sin contar la portada
  const range = pdf.bufferedPageRange();
  pages = range.count;
  const first = doc.portada ? 1 : 0;
  const count = range.count - first;
  const short = pdfText(doc.titulo.length > 80 ? `${doc.titulo.slice(0, 79)}…` : doc.titulo);
  for (let i = first; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    pdf.page.margins.bottom = 0;
    const fy = PAGE.h - (k < 0.9 ? 38 : 46);
    pdf.moveTo(M.left, fy - 8).lineTo(M.left + CW, fy - 8).lineWidth(0.5).strokeColor(hex(PALETTE.line)).stroke();
    pdf.font("Helvetica").fontSize(8.5).fillColor(hex(PALETTE.muted));
    pdf.text(short, M.left, fy, { lineBreak: false });
    const label = `${t.page} ${i - first + 1} ${t.of} ${count}`;
    pdf.text(label, M.left + CW - pdf.widthOfString(label), fy, { lineBreak: false });
  }
  pdf.flushPages();
  pdf.end();
  return { bytes: await done, pages };
}

type IR = DocIR;
export type { Lang };
