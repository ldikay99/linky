/**
 * Árbol de un XML de Office para la vista fiel. Como el lector de texto (extract/xml.ts), ignora DOCTYPE y entidades definidas
 * por el archivo. Los prefijos se llevan a los de siempre (`w:`, `a:`, `p:`…) según su espacio de nombres, porque cada programa
 * pone los suyos.
 */
import { decodeEntities } from "../extract/xml.ts";
import { Rejected } from "../extract/types.ts";

export type El = { n: string; a: Record<string, string>; c: Array<El | string> };

const OOX = "http://schemas.openxmlformats.org/";
const MS = "http://schemas.microsoft.com/office/";
const PREFIX: Record<string, string> = {
  [`${OOX}wordprocessingml/2006/main`]: "w",
  [`${OOX}drawingml/2006/main`]: "a",
  [`${OOX}drawingml/2006/chart`]: "c",
  [`${OOX}drawingml/2006/picture`]: "pic",
  [`${OOX}drawingml/2006/wordprocessingDrawing`]: "wp",
  [`${OOX}drawingml/2006/spreadsheetDrawing`]: "xdr",
  [`${OOX}drawingml/2006/diagram`]: "dgm",
  [`${OOX}presentationml/2006/main`]: "p",
  [`${OOX}spreadsheetml/2006/main`]: "",
  [`${OOX}officeDocument/2006/relationships`]: "r",
  [`${OOX}officeDocument/2006/math`]: "m",
  [`${OOX}markup-compatibility/2006`]: "mc",
  [`${OOX}package/2006/relationships`]: "",
  [`${MS}word/2010/wordprocessingShape`]: "wps",
  [`${MS}word/2010/wordprocessingGroup`]: "wpg",
  [`${MS}word/2010/wordprocessingCanvas`]: "wpc",
  [`${MS}drawing/2008/diagram`]: "dsp",
  [`${MS}spreadsheetml/2009/9/main`]: "x14",
  "http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
  "http://purl.oclc.org/ooxml/drawingml/main": "a",
  "http://purl.oclc.org/ooxml/presentationml/main": "p",
  "http://purl.oclc.org/ooxml/spreadsheetml/main": "",
  "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
  "urn:schemas-microsoft-com:vml": "v",
  "urn:schemas-microsoft-com:office:office": "o",
};
/** Elementos cuyo texto cuenta aunque sea un espacio. */
const TEXTUAL = /(^|:)(t|v|f|delText|instrText|text|pt)$/;
const MAX_NODES = 4_000_000;
const MAX_DEPTH = 400;

export function parseXml(xml: string): El {
  const root: El = { n: "#", a: {}, c: [] };
  const stack: El[] = [root];
  const alias = new Map<string, string>();
  const rename = (n: string) => {
    const i = n.indexOf(":");
    const own = i < 0 ? "" : n.slice(0, i);
    const to = alias.get(own);
    if (to === undefined || to === own) return n;
    const local = i < 0 ? n : n.slice(i + 1);
    return to ? `${to}:${local}` : local;
  };
  let nodes = 0;
  let i = 0;
  const end = xml.length;
  while (i < end) {
    const lt = xml.indexOf("<", i);
    if (lt !== i) {
      const raw = xml.slice(i, lt < 0 ? end : lt);
      const top = stack[stack.length - 1];
      if (raw.trim() || TEXTUAL.test(top.n)) top.c.push(decodeEntities(raw));
      if (lt < 0) break;
    }
    const ch = xml[lt + 1];
    if (ch === "!") {
      if (xml.startsWith("<!--", lt)) i = after(xml, "-->", lt + 4);
      else if (xml.startsWith("<![CDATA[", lt)) {
        const e = xml.indexOf("]]>", lt);
        stack[stack.length - 1].c.push(xml.slice(lt + 9, e < 0 ? end : e));
        i = e < 0 ? end : e + 3;
      } else i = after(xml, ">", lt);
      continue;
    }
    if (ch === "?") {
      i = after(xml, "?>", lt);
      continue;
    }
    // El cierre de la etiqueta, sin confundirse con un «>» dentro de comillas.
    let gt = lt + 1;
    for (let q = ""; gt < end; gt++) {
      const c = xml[gt];
      if (q) {
        if (c === q) q = "";
      } else if (c === '"' || c === "'") q = c;
      else if (c === ">") break;
    }
    if (gt >= end) break;
    if (ch === "/") {
      const name = rename(xml.slice(lt + 2, gt).trim());
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].n === name) {
          stack.length = k;
          break;
        }
      }
    } else {
      const self = xml[gt - 1] === "/";
      const body = xml.slice(lt + 1, self ? gt - 1 : gt);
      const sp = body.search(/\s/);
      const a = sp < 0 ? {} : attrsOf(body.slice(sp), alias, rename);
      const el: El = { n: rename(sp < 0 ? body : body.slice(0, sp)), a, c: [] };
      if (++nodes > MAX_NODES) throw new Rejected("heavy", "demasiados elementos");
      stack[stack.length - 1].c.push(el);
      if (!self) {
        if (stack.length > MAX_DEPTH) throw new Rejected("heavy", "demasiada profundidad");
        stack.push(el);
      }
    }
    i = gt + 1;
  }
  return (root.c.find((c) => typeof c !== "string") as El | undefined) ?? root;
}

const after = (s: string, mark: string, from: number) => {
  const e = s.indexOf(mark, from);
  return e < 0 ? s.length : e + mark.length;
};

const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function attrsOf(s: string, alias: Map<string, string>, rename: (n: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  const names: Array<[string, string]> = [];
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(s); m; m = ATTR.exec(s)) {
    const v = decodeEntities(m[2] ?? m[3] ?? "");
    if (m[1] === "xmlns" || m[1].startsWith("xmlns:")) {
      const p = m[1].slice(6);
      const known = PREFIX[v];
      if (known !== undefined) alias.set(p, known);
      else alias.delete(p);
    } else names.push([m[1], v]);
  }
  for (const [k, v] of names) out[k.includes(":") ? rename(k) : k] = v;
  return out;
}

/** Lo que da `f` para cada uno, sin los vacíos. (Un nodo de la vista es una lista: `flatMap` lo desarmaría.) */
export function each<T, R>(xs: T[], f: (x: T) => R | null | undefined | ""): R[] {
  const out: R[] = [];
  for (const x of xs) {
    const r = f(x);
    if (r !== null && r !== undefined && r !== "") out.push(r as R);
  }
  return out;
}

// ---- consultas cortas
export const kids = (e: El | null | undefined): El[] => (e ? (e.c.filter((c) => typeof c !== "string") as El[]) : []);
export const kid = (e: El | null | undefined, ...names: string[]): El | null => {
  let at: El | null = e ?? null;
  for (const n of names) {
    at = (at?.c.find((c) => typeof c !== "string" && c.n === n) as El | undefined) ?? null;
    if (!at) return null;
  }
  return at;
};
export const all = (e: El | null | undefined, name: string): El[] => kids(e).filter((c) => c.n === name);
/** El primer descendiente con ese nombre. */
export function find(e: El | null | undefined, name: string): El | null {
  for (const c of kids(e)) {
    if (c.n === name) return c;
    const d = find(c, name);
    if (d) return d;
  }
  return null;
}
export function findAll(e: El | null | undefined, name: string, out: El[] = []): El[] {
  for (const c of kids(e)) {
    if (c.n === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}
export const textOf = (e: El | null | undefined): string => (e ? e.c.map((c) => (typeof c === "string" ? c : textOf(c))).join("") : "");
export const numOf = (v: string | undefined | null): number | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
/** Un interruptor de Office: presente y sin «0», «false» u «off» está encendido. undefined: no lo dice. */
export const flag = (v: string | undefined, present = true): boolean | undefined => (present ? !(v === "0" || v === "false" || v === "off" || v === "none") : undefined);
