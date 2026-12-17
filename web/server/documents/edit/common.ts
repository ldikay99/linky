/** Lo que comparten los editores de Word, Excel y PowerPoint: referencias, textos partidos en tramos y propiedades en su orden. */
import { colLetter, colNumber as number } from "../../../shared/columns.ts";
import type { Node, XmlEditor } from "./xmlEdit.ts";

export type Change = { accion: string; en?: string; a?: string; antes?: boolean; valores?: Record<string, unknown>; buscar?: string; reemplazo?: string };
export type Look = Record<string, unknown>;
export type NewImage = { bytes: Uint8Array; type: "png" | "jpeg"; width: number; height: number; name: string };
/**
 * Algo nuevo ya armado por los generadores de Linky (una tabla, una gráfica, un diagrama, una imagen) para coserlo en el archivo: su
 * XML, las partes que trae y cómo se relacionan. Los ids son provisionales: se cambian por unos libres al pegarlo.
 */
export type Fragment = {
  body: string;
  said: string;
  ns: Record<string, string>;
  rels: Array<{ id: string; type: string; target: string; external?: boolean; /** Parte de la que sale (por defecto, el cuerpo). */ from?: string }>;
  parts: Array<{ name: string; bytes: Uint8Array; type: string; /** Su tipo va por nombre, no por extensión. */ override?: boolean }>;
  styles?: Record<string, string>;
  image?: NewImage;
  /** Los datos nuevos de una gráfica de Word o PowerPoint: reemplazan su libro incrustado. */
  workbook?: Uint8Array;
  /** Datos de una gráfica que no están tal cual en la hoja (ordenados, agrupados): van en una hoja aparte. */
  helper?: { name: string; columns: string[]; rows: Array<Array<string | number | null>> };
  /** Una lámina nueva: su clase decide el diseño de la plantilla; `body` trae lo que no es texto. */
  slide?: { layout: string; titulo: string; lines: string[]; notas?: string };
};

export const short = (s: string, n = 60) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
export const quote = (s: string) => `«${s}»`;
export const xmlText = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export { colLetter };
export const colNumber = (letters: string) => number(letters.toUpperCase());
export function cellRef(raw: string): { col: number; row: number } | null {
  const m = /^\s*\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})\s*$/.exec(raw);
  return m ? { col: colNumber(m[1]), row: Number(m[2]) } : null;
}

export type Segment = { node: Node; text: string };
export const runSegments = (e: XmlEditor, nodes: Node[]): Segment[] => nodes.map((node) => ({ node, text: e.text(node) }));

/**
 * Reemplaza un texto que puede estar partido en varios tramos de formato: lo nuevo queda con el formato de donde empezaba y los demás
 * tramos solo pierden su pedazo. Devuelve cuántas veces.
 */
export function spliceText(e: XmlEditor, segs: Segment[], from: string, to: string, exact: boolean, make: (text: string, node: Node) => string): number {
  const full = segs.map((s) => s.text).join("");
  const re = new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), exact ? "g" : "gi");
  const hits = [...full.matchAll(re)].filter((m) => m[0].length);
  if (!hits.length) return 0;
  const starts: number[] = [];
  segs.reduce((n, s) => (starts.push(n), n + s.text.length), 0);
  const next = segs.map((s) => s.text);
  for (const m of [...hits].reverse()) {
    const [a, b] = [m.index, m.index + m[0].length];
    let placed = false;
    segs.forEach((s, i) => {
      const [lo, hi] = [starts[i], starts[i] + s.text.length];
      if (hi <= a || lo >= b) return;
      const [x, y] = [Math.max(a, lo) - lo, Math.min(b, hi) - lo];
      next[i] = next[i].slice(0, x) + (placed ? "" : to) + next[i].slice(y);
      placed = true;
    });
  }
  segs.forEach((s, i) => next[i] !== s.text && e.replace(s.node, make(next[i], s.node)));
  return hits.length;
}

/** Pone propiedades dentro de su contenedor en el orden que el formato exige, sin tocar las que ya había. */
export function applyFormat(e: XmlEditor, owner: Node, box: string, values: Record<string, string | null>, order: string[]) {
  const own = owner.child(box);
  const have = own ? own.children.map((c) => ({ name: c.name, xml: e.outer(c) })) : [];
  for (const [name, xml] of Object.entries(values)) {
    const i = have.findIndex((h) => h.name === name);
    if (i >= 0) xml === null ? have.splice(i, 1) : (have[i].xml = xml);
    else if (xml !== null) have.push({ name, xml });
  }
  const rank = (n: string) => (order.indexOf(n) < 0 ? order.length : order.indexOf(n));
  have.sort((a, b) => rank(a.name) - rank(b.name));
  const xml = `<${box}${own?.attrs ?? ""}>${have.map((h) => h.xml).join("")}</${box}>`;
  if (own) e.replace(own, xml);
  else e.prepend(owner, xml);
}
