/**
 * PDF: texto, listas, tablas y gráficas vectoriales (nítidas a cualquier zoom, con texto seleccionable). Cada tabla repite su
 * encabezado en la página siguiente, no parte una fila y, si cabe en una página, se queda entera. Las gráficas salen de la misma
 * geometría que la vista previa (shared/chartScene.ts). Letra Helvetica (viene con el PDF, no se incrusta nada).
 */
import PDFDocument from "pdfkit";
import { DOC_TEXT, SIGN, formatValue, imageBox, parseInline, type BlockIR, type DocIR, type ImageIR, type Lang, type Run, type SignerIR, type TableIR, type Theme } from "../../shared/documents.js";
import { chartScene, onTheme, type Scene } from "../../shared/chartScene.js";
import { fitDiagram, type DiagramIR } from "../../shared/diagram/index.js";
import { diagramScene } from "../../shared/diagram/scene.js";
import { CHART_SCALE, SLIDE, layoutSlide, type Para } from "../../shared/slides.js";
import { assetKey, type Asset, type Assets } from "./images/index.js";
import { chartBox, columnShares, figureRoom, pageOf, signRows, tableSize } from "./layout.js";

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

/** Parte un texto con negrita y cursiva en líneas, palabra por palabra. El ancho puede cambiar por renglón (al lado de una imagen). */
function wrap(doc: Doc, runs: Run[], size: number, room: number | ((line: number) => number), baseBold = false): Line[] {
  const words: Array<{ t: string; b: boolean; i: boolean; l?: string }> = [];
  for (const r of runs) {
    for (const part of pdfText(r.t).split(/(\n|[ \t]+)/)) {
      if (part) words.push({ t: part, b: baseBold || !!r.b, i: !!r.i, l: r.l });
    }
  }
  const lines: Line[] = [{ pieces: [], width: 0 }];
  let width = typeof room === "number" ? room : room(0);
  const measureLine = () => void (width = typeof room === "number" ? room : room(lines.length - 1));
  const w = (t: string, b: boolean, i: boolean) => doc.font(fontName(b, i)).fontSize(size).widthOfString(t);
  for (const word of words) {
    let line = lines[lines.length - 1];
    if (word.t === "\n") {
      lines.push({ pieces: [], width: 0 });
      measureLine();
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
      measureLine();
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
          measureLine();
        }
      }
      continue;
    }
    line.pieces.push({ t: text, b: word.b, i: word.i, l: word.l, x: line.width });
    line.width += ww;
  }
  return lines.filter((l, k) => l.pieces.length || k < lines.length - 1);
}

/** Dibuja una escena (gráfica o diagrama) con su esquina en un punto. */
function paintScene(pdf: Doc, scene: Scene, x0: number, y0: number, scale = 1) {
  pdf.save();
  pdf.translate(x0, y0);
  if (scale !== 1) pdf.scale(scale);
  for (const p of scene.items) {
    if (p.k === "rect") pdf.rect(p.x, p.y, p.w, p.h).fillColor(p.fill).fillOpacity(p.opacity ?? 1).fill().fillOpacity(1);
    else if (p.k === "line") pdf.moveTo(p.x1, p.y1).lineTo(p.x2, p.y2).lineWidth(p.w).strokeColor(p.stroke).stroke();
    else if (p.k === "circle") {
      pdf.circle(p.cx, p.cy, p.r);
      if (p.stroke) pdf.lineWidth(p.w ?? 1).fillAndStroke(p.fill, p.stroke);
      else pdf.fillColor(p.fill).fill();
    } else if (p.k === "path") {
      if (p.dash) pdf.dash(p.dash[0], { space: p.dash[1] ?? p.dash[0] });
      pdf.path(p.d);
      pdf.lineJoin("round");
      if (p.fill && p.stroke) pdf.lineWidth(p.w ?? 1).fillAndStroke(p.fill, p.stroke);
      else if (p.fill) pdf.fillColor(p.fill).fillOpacity(p.opacity ?? 1).fill().fillOpacity(1);
      else pdf.lineWidth(p.w ?? 1).strokeColor(p.stroke ?? "#000000").stroke();
      if (p.dash) pdf.undash();
    } else {
      const text = pdfText(p.text);
      pdf.font(p.bold ? "Helvetica-Bold" : "Helvetica").fontSize(p.size);
      const w = pdf.widthOfString(text);
      const x = p.anchor === "middle" ? p.x - w / 2 : p.anchor === "end" ? p.x - w : p.x;
      pdf.fillColor(p.fill).text(text, x, p.y - p.size * 0.78, { lineBreak: false });
    }
  }
  pdf.restore();
}

/** Una imagen en su caja, recortada por los lados que sobren o en círculo. */
function placePicture(pdf: Doc, a: Asset, x: number, top: number, w: number, h: number, round = false) {
  const k = Math.max(w / a.width, h / a.height);
  pdf.save();
  if (round) pdf.circle(x + w / 2, top + h / 2, Math.min(w, h) / 2).clip();
  else pdf.rect(x, top, w, h).clip();
  pdf.image(a.bytes, x + (w - a.width * k) / 2, top + (h - a.height * k) / 2, { width: a.width * k, height: a.height * k });
  pdf.restore();
}

/** El archivo y sus páginas. `scale` encoge letra y espacios para que quepa en las páginas pedidas. */
/**
 * El fondo de una página con tema oscuro o de vidrio: color liso, o degradado con dos brillos suaves. Va antes de todo lo demás.
 */
function backdrop(pdf: Doc, th: Theme, w: number, h: number) {
  if (!th.tono || th.tono === "claro") return;
  if (th.tono === "vidrio" && th.fondo?.length) {
    const g = pdf.linearGradient(0, 0, w * 0.35, h);
    th.fondo.forEach((c, i, all) => g.stop(i / Math.max(1, all.length - 1), hex(c)));
    pdf.rect(0, 0, w, h).fill(g);
    for (const [x, y, r, c] of [[w * 0.12, h * 0.06, w * 0.42, th.series[1] ?? th.accent], [w * 0.95, h * 0.45, w * 0.36, th.series[2] ?? th.accent]] as const) pdf.circle(x, y, r).fillColor(hex(c)).fillOpacity(0.12).fill().fillOpacity(1);
  } else pdf.rect(0, 0, w, h).fillColor(hex(th.paper)).fill();
}

/** Tarjeta detrás de una figura: translúcida en vidrio; blanca bajo un diagrama, que conserva sus colores claros. */
function card(pdf: Doc, th: Theme, x: number, y: number, w: number, h: number, light = false) {
  if (!th.tono || th.tono === "claro") return;
  if (light || th.tono !== "vidrio") {
    pdf.roundedRect(x, y, w, h, 10).fillColor(light ? "#FFFFFF" : hex(th.zebra)).fill();
    return;
  }
  pdf.roundedRect(x, y, w, h, 10).fillColor("#FFFFFF").fillOpacity(0.07).fill().fillOpacity(1);
  pdf.roundedRect(x, y, w, h, 10).lineWidth(0.7).strokeColor("#FFFFFF").strokeOpacity(0.22).stroke().strokeOpacity(1);
}

export async function buildPdf(doc: IR, created: Date, deadline: number, k = 1, assets: Assets = new Map()): Promise<{ bytes: Buffer; pages: number }> {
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
  /** Imagen con el texto al lado: mientras dure su alto, los renglones son más angostos (y empiezan después de ella si va a la izquierda). */
  let float: { left: number; take: number; bottom: number } | null = null;
  const beside = (top: number, lead: number) => (float && top < float.bottom && top + lead > 0 ? float : null);
  const clearFloat = () => {
    if (float && y < float.bottom) y = float.bottom;
    float = null;
  };
  const newPage = () => {
    pdf.addPage();
    backdrop(pdf, PALETTE, PAGE.w, PAGE.h);
    y = M.top;
    float = null;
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
    const flow = () => {
      const start = y;
      return wrap(pdf, parseInline(text), size, float ? (i) => width - (beside(start + i * lead, lead)?.take ?? 0) : width, o.bold);
    };
    let lines = flow();
    const page = pdf.bufferedPageRange().count;
    need(Math.min(lines.length, 2) * lead + (o.keep ?? 0));
    // Si pasó a otra página, ya no está al lado de la imagen.
    if (pdf.bufferedPageRange().count !== page) lines = flow();
    for (const line of lines) {
      need(lead);
      const f = beside(y, lead);
      drawLines([line], (o.x ?? M.left) + (f?.left ?? 0), size, o.color ?? hex(PALETTE.ink), lead, o.align ?? "left", width - (f?.take ?? 0));
    }
    y += gap(o.after ?? 6);
  };

  const heading = (text: string, level: 1 | 2, next: BlockIR[] = []) => {
    const size = (level === 1 ? 17 : 13) * k;
    const lead = size * 1.25;
    const lines = wrap(pdf, parseInline(text), size, CW, true);
    // El título no se queda solo al pie: va con el comienzo de lo que sigue (una gráfica entera, o unas líneas).
    const reserve = ([b, ...rest]: BlockIR[]): number => (b?.tipo === "grafica" ? chartBox(b, PAGE, k).h + 60 * k : b?.tipo === "tabla" ? 92 * k : b?.tipo === "diagrama" ? fitDiagram(b, figureRoom(PAGE), { theme: PALETTE, lang }).h + 60 : b?.tipo === "imagen" ? imageBox(b, CW, figureRoom(PAGE).h).h + 24 : b?.tipo === "subtitulo" ? 34 * k + reserve(rest) : 52 * k);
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
      need(lead);
      const start = y;
      const lines = wrap(pdf, parseInline(it), size, float ? (i) => CW - 22 - (beside(start + i * lead, lead)?.take ?? 0) : CW - 22);
      need(Math.min(lines.length, 2) * lead);
      const marker = ordered ? `${n + 1}.` : "•";
      pdf.font("Helvetica-Bold").fontSize(size).fillColor(hex(ordered ? PALETTE.title : PALETTE.accent)).text(marker, M.left + (beside(y, lead)?.left ?? 0) + (ordered ? 2 : 6), y + (lead - size) / 2, { lineBreak: false });
      for (const line of lines) {
        need(lead);
        drawLines([line], M.left + 22 + (beside(y, lead)?.left ?? 0), size, hex(PALETTE.ink), lead, "left", CW - 22);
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
    const capH = (title ? 24 * k : 0) + (tb.fuente ? 18 * k : 0);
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

  const aligned = (a: string | undefined, w: number) => M.left + (a === "izquierda" ? 0 : a === "derecha" ? CW - w : (CW - w) / 2);
  const paint = (scene: Scene, x0: number, y0: number, scale = 1) => paintScene(pdf, scene, x0, y0, scale);

  const diagram = (d: DiagramIR) => {
    const { laid, w, h } = fitDiagram(d, figureRoom(PAGE), { theme: PALETTE, lang });
    need(h + (d.fuente ? 26 : 8) + (d.titulo ? 24 : 0));
    caption(d.titulo, 0);
    card(pdf, PALETTE, aligned(d.alinear, w) - 6, y - 4, w + 12, h + 8, true);
    paint(diagramScene(laid, PALETTE.tono && PALETTE.tono !== "claro" ? "FFFFFF" : PALETTE.paper), aligned(d.alinear, w), y, w / laid.width);
    y += h + 4;
  };

  const picture = (a: Asset, x: number, top: number, w: number, h: number, round = false) => placePicture(pdf, a, x, top, w, h, round);

  const image = (i: ImageIR) => {
    const a = assets.get(assetKey(i.archivo));
    if (!a) return;
    const room = figureRoom(PAGE);
    const { w, h } = imageBox(i, room.w, room.h);
    if (i.alrededor && w < CW * 0.75) {
      clearFloat();
      need(h + 8);
      const left = i.alinear === "izquierda";
      picture(a, left ? M.left : M.left + CW - w, y + 2, w, h, i.recorte === "circulo");
      float = { left: left ? w + 14 : 0, take: w + 14, bottom: y + h + 10 };
      return;
    }
    need(h + (i.pie ? 22 : 8) + 6);
    y += gap(6);
    picture(a, aligned(i.alinear, w), y, w, h, i.recorte === "circulo");
    y += h + 5;
    if (i.pie) paragraph(i.pie, { size: Math.max(7, 8.5 * k), color: hex(PALETTE.muted), after: 12, align: i.alinear === "izquierda" ? "left" : i.alinear === "derecha" ? "right" : "center" });
    else y += gap(8);
  };

  const signatures = (list: SignerIR[]) => {
    for (const row of signRows(list, PAGE)) {
      const text = (s: SignerIR) => [s.nombre, s.cargo, s.fecha].filter((x): x is string => !!x);
      const per = signRows(list, PAGE)[0].length;
      const col = Math.min(215, CW / per);
      const h = SIGN.space + 10 + Math.max(1, ...row.map((s) => text(s).length)) * SIGN.line;
      need(h + 14);
      y += 12;
      const line = y + SIGN.space;
      row.forEach((s, i) => {
        const x = M.left + i * col;
        const w = col - 18;
        const a = s.firma ? assets.get(assetKey(s.firma, true)) : undefined;
        if (a) {
          const z = Math.min(SIGN.space / a.height, (w - 12) / a.width);
          pdf.image(a.bytes, x + 6, line - a.height * z + 2, { width: a.width * z, height: a.height * z });
        }
        pdf.moveTo(x, line + 2).lineTo(x + w, line + 2).lineWidth(0.8).strokeColor(hex(PALETTE.ink)).stroke();
        const saved = y;
        y = line + 6;
        text(s).forEach((t, n) => {
          const bold = n === 0 && t === s.nombre;
          drawLines(wrap(pdf, [{ t }], bold ? 10 : 9, w, bold).slice(0, 2), x, bold ? 10 : 9, hex(bold ? PALETTE.ink : PALETTE.muted), SIGN.line);
        });
        y = saved;
      });
      y = line + (h - SIGN.space) + 2;
    }
    y += gap(8);
  };

  const chart = (b: Extract<BlockIR, { tipo: "grafica" }>) => {
    const { w: cw, h } = chartBox(b, PAGE, k);
    need(h + (b.fuente ? 26 : 8) + (b.titulo ? 24 : 0));
    caption(b.titulo, 0);
    card(pdf, PALETTE, aligned(b.alinear, cw) - 8, y - 4, cw + 16, h + 10);
    paint(onTheme(chartScene(b, cw, h, lang, measure), PALETTE), aligned(b.alinear, cw), y);
    y += h + 4;
  };

  // ---- portada o encabezado
  pdf.addPage();
  backdrop(pdf, PALETTE, PAGE.w, PAGE.h);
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
    clearFloat();
    if (s.titulo) heading(s.titulo, 1, s.bloques);
    for (const [i, b] of s.bloques.entries()) {
      await tick();
      // Solo el texto corrido va al lado de una imagen; lo demás empieza debajo de ella.
      if (b.tipo !== "lista" && !(b.tipo === "parrafo" && b.estilo === "normal")) clearFloat();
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
        case "diagrama":
          diagram(b);
          source(b.fuente);
          break;
        case "imagen":
          image(b);
          break;
        case "firmas":
          signatures(b.firmantes);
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

/** Una presentación en PDF: una página por lámina, igual a como se ve en PowerPoint, con el texto seleccionable. */
export async function buildDeckPdf(doc: DocIR, created: Date, deadline: number, assets: Assets = new Map()): Promise<Buffer> {
  const { theme, lang } = { theme: doc.tema, lang: doc.idioma };
  const pdf = new PDFDocument({ size: [SLIDE.w, SLIDE.h], margin: 0, autoFirstPage: false, compress: true, displayTitle: true, lang: lang === "es" ? "es-CO" : "en-US", info: { Title: pdfText(doc.titulo), Author: pdfText(doc.autor), Creator: pdfText(doc.autor), Producer: "PDF", CreationDate: created, ModDate: created } });
  const chunks: Buffer[] = [];
  pdf.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });
  const measure = (text: string, size: number, bold?: boolean) => pdf.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).widthOfString(pdfText(text));
  const write = (lines: Line[], x: number, y: number, w: number, size: number, color: string, align: "left" | "center" | "right", lead: number) => {
    lines.forEach((line, i) => {
      const shift = align === "right" ? w - line.width : align === "center" ? (w - line.width) / 2 : 0;
      for (const p of line.pieces) pdf.font(fontName(p.b, p.i)).fontSize(size).fillColor(hex(p.l ? theme.accent : color)).text(p.t, x + shift + p.x, y + i * lead + (lead - size) / 2, { lineBreak: false, ...(p.l ? { link: p.l, underline: true } : {}) });
    });
  };
  const flow = (p: Para, w: number) => wrap(pdf, p.runs.map((r) => ({ ...r, i: r.i || p.italic })), p.size, w, p.bold);
  for (const [i, s] of doc.diapositivas.entries()) {
    if (Date.now() > deadline) throw new Error("tiempo");
    await new Promise<void>((r) => setImmediate(r));
    const laid = layoutSlide(s, doc, i);
    pdf.addPage();
    pdf.rect(0, 0, SLIDE.w, SLIDE.h).fillColor(hex(laid.bg)).fill();
    for (const el of laid.els) {
      if (el.k === "box") pdf.rect(el.x, el.y, el.w, el.h).fillColor(hex(el.fill)).fill();
      else if (el.k === "text") {
        const set = el.paras.map((p) => {
          const indent = p.bullet ? 20 * (p.size / 18) : 0;
          return { p, indent, lines: flow(p, el.w - indent) };
        });
        const h = set.reduce((n, x, k) => n + (k ? (x.p.gap ?? 0) : 0) + x.lines.length * x.p.size * 1.2, 0);
        let y = el.anchor === "ctr" ? el.y + (el.h - h) / 2 : el.anchor === "b" ? el.y + el.h - h : el.y;
        set.forEach(({ p, indent, lines }, k) => {
          if (k) y += p.gap ?? 0;
          if (p.bullet) pdf.font("Helvetica-Bold").fontSize(p.size).fillColor(hex(p.bulletColor ?? p.color)).text(p.bullet, el.x + 2, y + p.size * 0.1, { lineBreak: false });
          write(lines, el.x + indent, y, el.w - indent, p.size, p.color, p.align ?? "left", p.size * 1.2);
          y += lines.length * p.size * 1.2;
        });
      } else if (el.k === "image") {
        const a = assets.get(assetKey(el.image.archivo));
        if (a) placePicture(pdf, a, el.x, el.y, el.w, el.h, el.round);
      } else if (el.k === "chart") {
        // La misma letra que en la lámina: se dibuja a escala para que se lea desde lejos.
        const k = CHART_SCALE;
        paintScene(pdf, onTheme(chartScene(el.chart, el.w / k, el.h / k, lang, measure), theme), el.x, el.y, k);
      } else if (el.k === "diagram") {
        const { laid: l } = fitDiagram(el.diagram, { w: el.w + 1, h: el.h + 1 }, { theme, lang, grow: 4 });
        paintScene(pdf, diagramScene(l, theme.paper), el.x, el.y, el.w / l.width);
      } else {
        const t = el.table;
        let y = el.y;
        const rows = [t.columnas.map((c) => c.titulo), ...t.filas.map((r) => t.columnas.map((c, j) => formatValue(r[j] ?? null, c.formato, c.decimales, lang)))];
        rows.forEach((r, n) => {
          const h = el.heights[n];
          const total = t.totales && n === rows.length - 1;
          const fill = n === 0 ? theme.head : total || n % 2 === 0 ? theme.zebra : null;
          if (fill) pdf.rect(el.x, y, el.w, h).fillColor(hex(fill)).fill();
          let x = el.x;
          r.forEach((v, j) => {
            const lines = wrap(pdf, parseInline(v), el.size, el.widths[j] - 14, n === 0 || total);
            const a = t.columnas[j].alinear;
            write(lines, x + 7, y + (h - lines.length * el.size * 1.2) / 2, el.widths[j] - 14, el.size, n === 0 ? theme.headInk : theme.ink, a === "derecha" ? "right" : a === "centro" ? "center" : "left", el.size * 1.2);
            x += el.widths[j];
          });
          y += h;
          pdf.moveTo(el.x, y).lineTo(el.x + el.w, y).lineWidth(0.5).strokeColor(hex(theme.lineSoft)).stroke();
        });
      }
    }
  }
  pdf.end();
  return done;
}

type IR = DocIR;
export type { Lang };
