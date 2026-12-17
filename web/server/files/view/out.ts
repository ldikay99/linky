/** Lo que sale de un conversor: nodos, estilos repetidos una sola vez e imágenes del paquete por número. */
import type { StyleMap, VAttrs, VElem, VNode } from "../../../shared/fileView.ts";
import { safeCss } from "../../../shared/markup.ts";
import { decodeText } from "../extract/text.ts";
import type { Pack } from "./pack.ts";
import { cleanSvg } from "./svg.ts";

export type Css = Record<string, string | number | undefined | null | false>;

/** Un valor que viene del archivo (una fuente, un color) nunca puede cerrar la regla ni pedir una dirección. */
const safe = (v: string) => !v.includes(";") && safeCss(v);
export const px = (n: number) => `${Math.round(n * 100) / 100}px`;

export type Media = { key: string; type: string; bytes: Uint8Array };

const IMAGE_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", jfif: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml" };
const MAX_MEDIA = 60 * 1024 * 1024;
export const SVG = "image/svg+xml";
/** Un SVG ajeno, escrito de nuevo solo con lo que dibuja. */
export function drawing(bytes: Uint8Array): Uint8Array | null {
  const clean = cleanSvg(decodeText(bytes) ?? "");
  return clean ? Buffer.from(clean, "utf8") : null;
}

export class Out {
  private readonly styles = new Map<string, number>();
  private readonly list: string[] = [];
  private sent = 0;
  private readonly media = new Map<string, string | null>();
  private mediaBytes = 0;
  private ids = 0;
  private readonly notes = new Set<string>();
  private readonly onMedia: (m: Media) => void;
  constructor(onMedia: (m: Media) => void) {
    this.onMedia = onMedia;
  }

  style(css: Css): number {
    let s = "";
    for (const k in css) {
      const v = css[k];
      if (v === undefined || v === null || v === false || v === "") continue;
      const t = String(v);
      if (safe(t)) s += `${k}:${t};`;
    }
    if (!s) return -1;
    let i = this.styles.get(s);
    if (i === undefined) {
      i = this.styles.size;
      this.styles.set(s, i);
      this.list.push(s);
    }
    return i;
  }
  el(tag: string, css: Css | null, attrs: VAttrs | 0, ...children: VNode[]): VElem {
    return [tag, css ? this.style(css) : -1, attrs, ...children];
  }
  /** Los estilos que aparecieron desde la última entrega. */
  takeStyles(): string[] {
    const f = this.list.slice(this.sent);
    this.sent = this.list.length;
    return f;
  }
  /** Los estilos que usan unas celdas o unos dibujos, por su número. */
  stylesOf(ids: Iterable<number>, nodes: VNode[] = []): StyleMap {
    const out: StyleMap = {};
    const add = (i: number) => {
      if (i >= 0) out[i] = this.list[i];
    };
    const walk = (n: VNode) => {
      if (typeof n === "string") return;
      add(n[1]);
      for (let i = 3; i < n.length; i++) walk(n[i] as VNode);
    };
    for (const i of ids) add(i);
    nodes.forEach(walk);
    return out;
  }
  id(): string {
    return `g${this.ids++}`;
  }
  note(text: string) {
    this.notes.add(text);
  }
  takeNotes(): string[] {
    const n = [...this.notes];
    this.notes.clear();
    return n;
  }

  /** La clave de una imagen del paquete, o null si no es de un tipo que el navegador dibuje. */
  image(pack: Pack, part: string): string | null {
    const key = part.toLowerCase();
    const hit = this.media.get(key);
    if (hit !== undefined) return hit;
    let out: string | null = null;
    const type = IMAGE_TYPE[key.split(".").pop() ?? ""];
    if (!type) this.note("Trae imágenes en un formato que el navegador no dibuja (EMF, WMF o TIFF): en su lugar se ve un recuadro.");
    else if (pack.has(part)) {
      if (this.mediaBytes + pack.size(part) > MAX_MEDIA) this.note("Algunas imágenes son demasiado pesadas para mostrarlas aquí.");
      else {
        const raw = pack.read(part, MAX_MEDIA);
        const bytes = raw && type === SVG ? drawing(raw) : raw;
        if (bytes?.length) out = this.give(`m${this.media.size}`, type, bytes);
      }
    }
    this.media.set(key, out);
    return out;
  }
  /** La clave de una imagen que venía escrita dentro del texto. */
  picture(type: string, bytes: Uint8Array): string | null {
    if (!bytes.length || this.mediaBytes + bytes.length > MAX_MEDIA) return null;
    const key = `m${this.media.size}`;
    this.media.set(`:${key}`, key);
    return this.give(key, type, bytes);
  }
  private give(key: string, type: string, bytes: Uint8Array): string {
    this.mediaBytes += bytes.length;
    this.onMedia({ key, type, bytes: bytes.slice() });
    return key;
  }
}

/** «https» y «mailto» se abren; cualquier otra cosa (file, javascript…) se deja sin enlace. */
export { safeLink } from "../../../shared/markup.ts";

// ---- tipografía
/** Alto de renglón sencillo de las fuentes de Office: con él, el texto ocupa lo mismo aunque la fuente no esté instalada. */
const LINE: Record<string, number> = { calibri: 1.2207, "calibri light": 1.2207, arial: 1.1499, "times new roman": 1.1499, cambria: 1.1724, aptos: 1.2256, "aptos display": 1.2256, "aptos narrow": 1.2256, georgia: 1.1362, verdana: 1.2153, tahoma: 1.2073, "segoe ui": 1.3301, "courier new": 1.1328, consolas: 1.1709, garamond: 1.1245, "century gothic": 1.2257, "trebuchet ms": 1.1611, "book antiqua": 1.2446, "arial narrow": 1.1445, candara: 1.2207, corbel: 1.2207, constantia: 1.2207, "franklin gothic book": 1.1328, "gill sans mt": 1.1621, impact: 1.2197, "comic sans ms": 1.3936 };
export const lineOf = (font: string | undefined) => LINE[(font ?? "").toLowerCase()] ?? 1.2;
const SERIF = /times|cambria|georgia|garamond|book antiqua|palatino|constantia|century(?! gothic)|serif|roman|bodoni|didot/i;
const MONO = /courier|consolas|mono|menlo|lucida console/i;
/** La fuente del archivo y, si no está en el equipo, otra de ancho parecido. */
export function fontStack(name: string | undefined): string | undefined {
  if (!name || !/^[\p{L}\p{N} ._-]{1,60}$/u.test(name)) return undefined;
  const twin = /^calibri/i.test(name) ? "Carlito, " : /^cambria/i.test(name) ? "Caladea, " : /^arial|^helvetica/i.test(name) ? "Arimo, " : /^times/i.test(name) ? "Tinos, " : "";
  const generic = MONO.test(name) ? '"Courier New", monospace' : SERIF.test(name) ? '"Times New Roman", serif' : /^calibri|^aptos|^candara|^corbel/i.test(name) ? '"Segoe UI", Arial, sans-serif' : "Arial, sans-serif";
  return `"${name}", ${twin}${generic}`;
}

/** Números de lista y de página: decimal, letras y romanos. */
export function ordinal(n: number, fmt: string): string {
  const letter = (k: number) => String.fromCharCode(65 + ((k - 1) % 26)).repeat(Math.floor((k - 1) / 26) + 1);
  const roman = (k: number) => {
    const t: Array<[number, string]> = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
    let s = "";
    for (const [v, r] of t)
      while (k >= v) {
        s += r;
        k -= v;
      }
    return s;
  };
  if (fmt === "none") return "";
  if (n < 1 || n > 100_000) return String(n);
  switch (fmt) {
    case "upperLetter":
      return letter(n);
    case "lowerLetter":
      return letter(n).toLowerCase();
    case "upperRoman":
      return roman(n);
    case "lowerRoman":
      return roman(n).toLowerCase();
    case "decimalZero":
      return n < 10 ? `0${n}` : String(n);
    case "ordinal":
      return `${n}.º`;
    default:
      return String(n);
  }
}
/** Viñetas de las fuentes de símbolos de Office (zona privada de Unicode), en caracteres que cualquier equipo tiene. */
const SYMBOL: Record<number, string> = { 0xb7: "•", 0xa7: "▪", 0xd8: "➢", 0xfc: "✓", 0x76: "❖", 0xa8: "◻", 0x6e: "■", 0x6f: "□", 0x71: "❑", 0x75: "◆", 0xe0: "→", 0xbe: "—", 0x2d: "–", 0x6c: "●", 0xfb: "✗", 0xfe: "☑", 0xa1: "○", 0xab: "★" };
export const bulletOf = (ch: string, font?: string): string => {
  const own = [...ch];
  const code = own.length === 1 ? own[0].codePointAt(0)! : 0;
  if (code >= 0xf000 && code <= 0xf0ff) return SYMBOL[code - 0xf000] ?? "•";
  if (/wingdings/i.test(font ?? "") && code && code < 256) return SYMBOL[code] ?? "•";
  if (/symbol/i.test(font ?? "") && code === 0xb7) return "•";
  return ch;
};
