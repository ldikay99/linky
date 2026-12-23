/**
 * Cambiar un XML ajeno tocando solo el tramo que cambia: se lee como árbol con la posición de cada etiqueta en el texto original, se
 * anotan los reemplazos y al final se cosen. Todo lo que no se tocó queda igual, carácter por carácter, aunque use extensiones que
 * Linky no conoce. No expande entidades definidas por el archivo ni sigue nada externo.
 */
import { decodeEntities } from "../../files/extract/xml.ts";

/** Las búsquedas de atributos ya armadas: un libro grande pregunta por los mismos cientos de miles de veces. */
const ATTRS = new Map<string, RegExp>();

export class Node {
  children: Node[] = [];
  parent: Node | null = null;
  /** Nombre con su prefijo. */
  readonly name: string;
  readonly attrs: string;
  readonly start: number;
  /** Donde termina la etiqueta de apertura. */
  inner: number;
  /** Donde empieza la de cierre (-1: no tiene). */
  close: number;
  end: number;
  constructor(name: string, attrs: string, start: number, inner: number, close = -1, end = -1) {
    this.name = name;
    this.attrs = attrs;
    this.start = start;
    this.inner = inner;
    this.close = close;
    this.end = end;
  }
  get selfClosed() {
    return this.close < 0;
  }
  attr(name: string): string | undefined {
    if (!this.attrs) return undefined;
    let re = ATTRS.get(name);
    if (!re) ATTRS.set(name, (re = new RegExp(`(?:^|\\s)${name.replace(/[.:]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
    const m = re.exec(this.attrs);
    return m ? decodeEntities(m[1] ?? m[2] ?? "") : undefined;
  }
  child(name: string): Node | undefined {
    return this.children.find((c) => c.name === name);
  }
  kids(name: string): Node[] {
    return this.children.filter((c) => c.name === name);
  }
  /** Todos los descendientes con ese nombre, en orden. `stop`: no entra en esas etiquetas. */
  all(name: string, stop?: string): Node[] {
    const out: Node[] = [];
    const walk = (n: Node) => {
      for (const c of n.children) {
        if (c.name === name) out.push(c);
        if (c.name !== stop) walk(c);
      }
    };
    walk(this);
    return out;
  }
  up(name: string): Node | null {
    for (let p = this.parent; p; p = p.parent) if (p.name === name) return p;
    return null;
  }
}

const TAG = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
/** Un documento de oficina no anida tanto: más que esto es un archivo hecho para tumbar al lector. */
const MAX_DEPTH = 400;

export class BadXml extends Error {}

export function parseXml(src: string): Node {
  const root = new Node("", "", 0, 0, src.length, src.length);
  let at: Node = root;
  let depth = 0;
  for (const m of src.matchAll(TAG)) {
    const name = m[2];
    if (!name) continue;
    if (m[1]) {
      if (at.name !== name) throw new BadXml("etiquetas cruzadas");
      at.close = m.index;
      at.end = m.index + m[0].length;
      at = at.parent!;
      depth--;
      continue;
    }
    const n = new Node(name, m[3], m.index, m.index + m[0].length);
    n.parent = at;
    at.children.push(n);
    if (m[4]) n.end = n.inner;
    else {
      n.close = 0;
      at = n;
      if (++depth > MAX_DEPTH) throw new BadXml("demasiados niveles");
    }
  }
  if (at !== root) throw new BadXml("etiqueta sin cerrar");
  return root;
}

/** Un XML abierto para cambiarlo. `save` devuelve el texto con los cambios cosidos en su lugar. */
export class XmlEditor {
  private edits: Array<{ from: number; to: number; text: string; order: number }> = [];
  readonly root: Node;
  readonly src: string;
  constructor(src: string) {
    this.src = src;
    this.root = parseXml(src);
  }
  /** Primer elemento con ese nombre. */
  find(name: string): Node | undefined {
    return this.root.all(name)[0];
  }
  outer = (n: Node) => this.src.slice(n.start, n.end);
  inner = (n: Node) => (n.selfClosed ? "" : this.src.slice(n.inner, n.close));
  text = (n: Node) => decodeEntities(this.inner(n));
  get dirty() {
    return this.edits.length > 0;
  }
  private cut(from: number, to: number, text: string) {
    this.edits.push({ from, to, text, order: this.edits.length });
  }
  /** Cambia un tramo de texto por su posición. */
  splice = (from: number, to: number, xml: string) => this.cut(from, to, xml);
  replace = (n: Node, xml: string) => this.cut(n.start, n.end, xml);
  remove = (n: Node) => this.cut(n.start, n.end, "");
  before = (n: Node, xml: string) => this.cut(n.start, n.start, xml);
  after = (n: Node, xml: string) => this.cut(n.end, n.end, xml);
  setInner(n: Node, xml: string) {
    if (n.selfClosed) this.cut(n.start, n.end, `<${n.name}${n.attrs}>${xml}</${n.name}>`);
    else this.cut(n.inner, n.close, xml);
  }
  append(n: Node, xml: string) {
    if (n.selfClosed) this.cut(n.start, n.end, `<${n.name}${n.attrs}>${xml}</${n.name}>`);
    else this.cut(n.close, n.close, xml);
  }
  prepend(n: Node, xml: string) {
    if (n.selfClosed) this.append(n, xml);
    else this.cut(n.inner, n.inner, xml);
  }
  /** Cambia los atributos de una etiqueta (null quita uno). */
  setAttrs(n: Node, values: Record<string, string | null>) {
    let attrs = n.attrs;
    for (const [k, v] of Object.entries(values)) {
      const re = new RegExp(`(^|\\s)${k.replace(/[.:]/g, "\\$&")}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
      const put = v === null ? "" : `${k}="${v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")}"`;
      attrs = re.test(attrs) ? attrs.replace(re, (_, s: string) => (put ? `${s}${put}` : "")) : put ? `${attrs.trimEnd()} ${put}` : attrs;
    }
    this.cut(n.start, n.inner, `<${n.name}${attrs}${n.selfClosed ? "/>" : ">"}`);
  }
  save(): string {
    if (!this.edits.length) return this.src;
    // Un cambio dentro de algo que se quitó o se reemplazó entero ya no cuenta.
    const out: string[] = [];
    let at = 0;
    for (const e of [...this.edits].sort((a, b) => a.from - b.from || (a.to === a.from ? 0 : 1) - (b.to === b.from ? 0 : 1) || a.order - b.order)) {
      if (e.from < at) continue;
      out.push(this.src.slice(at, e.from), e.text);
      at = e.to;
    }
    out.push(this.src.slice(at));
    return out.join("");
  }
}
