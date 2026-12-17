/**
 * La vista fiel de un archivo, por partes (ver shared/fileView.ts). Corre en el hilo aislado: cada parte sale comprimida apenas
 * está lista, y el servidor la guarda en memoria hasta que la interfaz la pide.
 */
import { gzipSync } from "node:zlib";
import { GRID_BLOCK, type GridEnd, type GridRow, type GridSheet, type VNode, type ViewPart } from "../../../shared/fileView.ts";
import { openEml } from "../extract/email.ts";
import { readIwork, readOdf } from "../extract/office.ts";
import { openMsg, readDoc, readPpt, readXls } from "../extract/ole.ts";
import { decodeText, guessSeparator, parseDelimited, readRtf } from "../extract/text.ts";
import { EVERY, Rejected, type Sheet } from "../extract/types.ts";
import { readGrid } from "./grid.ts";
import { htmlNodes } from "./html.ts";
import { Out, SVG, drawing, type Media } from "./out.ts";
import { readSlides } from "./slides.ts";
import { readWord } from "./word.ts";

/** Una parte lista: `type` es su tipo de contenido; los datos en JSON van comprimidos. */
export type Piece = { key: string; type: string; gzip: boolean; bytes: Uint8Array };
export type Emit = (p: Piece) => void;

const LINES = 2000;
const OLD = "Este formato antiguo se muestra solo con su texto, sin su diseño. Descárgalo para verlo como es.";

export function view(bytes: Uint8Array, ext: string, emit: Emit): void {
  const json = (key: string, data: unknown) => emit({ key, type: "application/json; charset=utf-8", gzip: true, bytes: gzipSync(JSON.stringify(data), { level: 3 }) });
  const media = (m: Media) => emit({ key: m.key, type: m.type, gzip: false, bytes: m.bytes });
  let n = 0;
  const part = (p: ViewPart) => json(String(n++), p);
  /** Los avisos salen una vez, en la parte donde aparecen. */
  const notes = (out: Out) => {
    const t = out.takeNotes();
    return t.length ? { notes: t } : {};
  };

  switch (ext) {
    case "docx":
      readWord(bytes, media, (out) => (items, more) => part({ kind: "doc", styles: out.takeStyles(), items, more, ...notes(out) }));
      return;
    case "pptx":
      readSlides(bytes, media, (w, h, total, out) => ({ slides: (slides, more) => part({ kind: "slides", w, h, total, styles: out.takeStyles(), slides, more, ...notes(out) }) }));
      return;
    case "xlsx":
      readGrid(bytes, media, (sheets, active, out) => {
        part({ kind: "grid", styles: out.stylesOf(sheets.flatMap((s) => s.widths.map((w) => w[3]))), sheets, active, ...notes(out) });
        return {
          block: (s, b, rows) => json(`r${s}.${b}`, { styles: out.stylesOf(rows.flatMap((r) => r[2].map((c) => c[1])), rows.flatMap((r) => r[2].flatMap((c) => c[3]?.r ?? []))), rows }),
          end: (ends) => json("end", { styles: out.stylesOf([], ends.flatMap((e) => e.objects.map((o) => o.node))), ends, ...notes(out) }),
        };
      });
      return;
    case "csv":
    case "tsv": {
      const text = decodeText(bytes);
      if (text === null) throw new Rejected("damaged", "no es texto");
      return plain([parseDelimited(text, guessSeparator(text, ext === "csv" ? "," : "\t"), "Datos", EVERY)], []);
    }
    case "xls": {
      const d = readXls(bytes, EVERY);
      return plain(d.sheets ?? [], ["El Excel antiguo (.xls) se muestra con sus datos, sin colores ni gráficas."]);
    }
    case "ods":
      return plain(readOdf(bytes, ext, EVERY).sheets ?? [], ["Se muestra con sus datos, sin colores ni gráficas."]);
    case "eml":
    case "msg": {
      const m = ext === "eml" ? openEml(bytes) : openMsg(bytes);
      const out = new Out(media);
      const made = m.html ? htmlNodes(m.html.slice(0, 12_000_000), out) : null;
      if (made?.blocked) out.note(`${made.blocked === 1 ? "Una imagen del correo está" : `${made.blocked} imágenes del correo están`} en internet y no se ${made.blocked === 1 ? "carga" : "cargan"}.`);
      if (made?.cut) out.note("El correo es muy largo: se muestra su comienzo.");
      part({ kind: "mail", head: m.head, text: m.text.slice(0, 2_000_000), files: m.files, ...(made?.body.length ? { body: made.body, styles: out.takeStyles() } : {}), ...notes(out) });
      return;
    }
    case "svg": {
      const clean = drawing(bytes);
      if (!clean) throw new Rejected("damaged", "no es un SVG");
      media({ key: "m0", type: SVG, bytes: clean.slice() });
      part({ kind: "none", reason: "" });
      return;
    }
    case "doc":
    case "ppt":
    case "rtf":
    case "odt":
    case "odp": {
      const d = ext === "doc" ? readDoc(bytes) : ext === "ppt" ? readPpt(bytes) : ext === "rtf" ? readRtf(bytes) : readOdf(bytes, ext);
      paper(d.text ?? "", ext === "rtf" || ext.startsWith("od") ? "Se muestra solo con su texto, sin su diseño. Descárgalo para verlo como es." : OLD);
      return;
    }
    case "pages":
    case "numbers":
    case "key": {
      const d = readIwork(bytes, ext);
      if (d.preview) media({ key: "m0", type: d.preview.mediaType, bytes: d.preview.bytes.slice() });
      part(d.preview ? { kind: "none", reason: d.notes.join(" ") } : { kind: "none", reason: d.notes[0] ?? "No se puede mostrar." });
      return;
    }
    case "xlsb":
      part({ kind: "none", reason: "El Excel binario (.xlsb) no se puede mostrar aquí. Guárdalo como .xlsx o descárgalo." });
      return;
    default: {
      const text = decodeText(bytes);
      if (text === null) throw new Rejected("unsupported", "no es texto");
      const lines = text.split(/\r\n?|\n/);
      for (let i = 0; i < Math.max(1, lines.length); i += LINES) part({ kind: "text", from: i, lines: lines.slice(i, i + LINES), language: ext || "txt", more: i + LINES < lines.length });
    }
  }

  /** Datos sin formato, en la misma rejilla de Excel. */
  function plain(sheets: Sheet[], notesOf: string[]) {
    const list = sheets.filter((s) => s.rows.length).length ? sheets : [{ name: "Datos", rows: [[""]], truncated: false }];
    const heads = list.map((s): GridSheet => {
      const cols = s.rows.reduce((m, r) => Math.max(m, r.length), 0);
      const wide = Array.from({ length: Math.min(cols, 400) }, () => 6);
      for (const r of s.rows.slice(0, 300)) r.forEach((v, j) => j < wide.length && (wide[j] = Math.max(wide[j], Math.min(44, v.length))));
      return { name: s.name, rows: s.rows.length, cols, rowH: 20, colW: 64, widths: wide.map((w, j) => [j, j, Math.round(w * 7.2 + 12), -1]), freeze: [0, 0], lines: true, plain: true };
    });
    part({ kind: "grid", styles: {}, sheets: heads, active: 0, ...(notesOf.length ? { notes: notesOf } : {}) });
    list.forEach((s, si) => {
      for (let b = 0; b * GRID_BLOCK < s.rows.length; b++) {
        const rows = s.rows.slice(b * GRID_BLOCK, (b + 1) * GRID_BLOCK).map((r, i): GridRow => [b * GRID_BLOCK + i, 0, r.flatMap((v, c) => (v === "" ? [] : [NUMBER.test(v.trim()) ? [c, -1, v, { n: 1 as const }] : [c, -1, v]]))]);
        json(`r${si}.${b}`, { rows });
      }
    });
    json("end", { styles: {}, ends: list.map((s, i): GridEnd => ({ rows: s.rows.length, cols: heads[i].cols, heights: [], merges: [], objects: [], ...(s.truncated ? { cut: true } : {}) })) });
  }

  /** Un texto corrido en hojas de papel: se ve como documento aunque no se conozca su diseño. */
  function paper(text: string, note: string) {
    const style = "margin:0;min-height:1em;line-height:1.35;font-size:14.67px;white-space:pre-wrap;overflow-wrap:break-word;";
    const paras = text.split("\n");
    if (!text.trim()) return part({ kind: "none", reason: "No se encontró texto para mostrar. Puedes descargarlo." });
    const section = { w: 816, h: 1056, m: [96, 96, 96, 96] as [number, number, number, number], header: 48, footer: 48, cols: 1, gap: 48, head: {}, foot: {} };
    const STEP = 400;
    for (let i = 0; i < paras.length; i += STEP) {
      const items = paras.slice(i, i + STEP).map((p) => ({ b: ["p", 0, 0, p || "​"] as VNode }));
      part({ kind: "doc", styles: i ? [] : [style], items: i ? items : [{ s: section }, ...items], more: i + STEP < paras.length, ...(i ? {} : { notes: [note] }) });
    }
  }
}

/** Un número escrito en español o en inglés, con moneda o porcentaje: en la rejilla va a la derecha. */
const NUMBER = /^-?(?:[$€£]\s*)?-?\d{1,3}(?:[.,\s]?\d{3})*(?:[.,]\d+)?\s*%?$/;
