/**
 * Un HTML ajeno abierto como árbol, con la posición de cada cosa en el texto original. Lo lee el analizador del estándar (parse5), el
 * mismo criterio de un navegador: lo que aquí se ve como texto, un navegador también lo ve como texto. Corre en el hilo aislado.
 */
import { parse, type DefaultTreeAdapterTypes as T, type Token } from "parse5";

export type El = T.Element;
export type Any = T.Node;
export type TextNode = T.TextNode;
export type Doc = T.Document;
export type Location = Token.ElementLocation;

export class BadHtml extends Error {}
const MAX_DEPTH = 600;

export function open(src: string): Doc {
  return parse(src, { sourceCodeLocationInfo: true, scriptingEnabled: false });
}
export const isEl = (n: Any): n is El => "tagName" in n;
export const isText = (n: Any): n is TextNode => n.nodeName === "#text";
export const kidsOf = (n: Any): Any[] => (n.nodeName === "template" && "content" in n ? (n as T.Template).content.childNodes : "childNodes" in n ? n.childNodes : []);
export const attr = (e: El, name: string): string | undefined => e.attrs.find((a) => a.name === name)?.value;
export const classes = (e: El): string[] => (attr(e, "class") ?? "").split(/\s+/).filter(Boolean);
export const at = (n: Any): Location | null => ("sourceCodeLocation" in n ? ((n.sourceCodeLocation as Location | null | undefined) ?? null) : null);

/** Recorre el árbol en orden. `false`: no entra en ese elemento. */
export function walk(root: Any, visit: (n: Any) => boolean | void, depth = 0): void {
  if (depth > MAX_DEPTH) throw new BadHtml("demasiados niveles");
  for (const k of kidsOf(root)) if (visit(k) !== false) walk(k, visit, depth + 1);
}
export function all(root: Any, ok: (e: El) => boolean): El[] {
  const out: El[] = [];
  walk(root, (n) => {
    if (isEl(n) && ok(n)) out.push(n);
  });
  return out;
}
export const first = (root: Any, tag: string): El | undefined => all(root, (e) => e.tagName === tag)[0];
export const under = (n: Any, top: Any): boolean => {
  for (let p: Any | null = n; p; p = "parentNode" in p ? (p.parentNode as Any | null) : null) if (p === top) return true;
  return false;
};

/** Lo que no es contenido para quien lee. */
export const SILENT = new Set(["script", "style", "template", "noscript", "head", "title", "link", "meta", "base", "iframe", "object", "embed", "textarea", "select", "datalist"]);
const BLOCK = new Set(["address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul", "button", "summary", "details", "caption", "svg", "foreignobject"]);
export const isBlock = (e: El) => BLOCK.has(e.tagName.toLowerCase());

/** Algo que el archivo esconde a la persona: no se lee como si estuviera a la vista. */
export function concealed(e: El): boolean {
  if (attr(e, "hidden") !== undefined || attr(e, "aria-hidden") === "true") return true;
  const s = (attr(e, "style") ?? "").toLowerCase().replace(/\s+/g, "");
  return /display:none|visibility:hidden|opacity:0(?:\.0+)?(?:;|$|!)|font-size:0(?:px|em|rem|pt|%)?(?:;|$|!)/.test(s);
}

/** El texto de un elemento como lo lee una persona. Los bloques van en renglones aparte. */
export function textOf(root: Any, o: { skip?: (e: El) => boolean } = {}): string {
  let out = "";
  walk(root, (n) => {
    if (isText(n)) out += n.value.replace(/\s+/g, " ");
    if (!isEl(n)) return;
    if (SILENT.has(n.tagName) || o.skip?.(n)) return false;
    if (isBlock(n)) {
      out += "\n" + textOf(n, o) + "\n";
      return false;
    }
  });
  return out.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{2,}/g, "\n").replace(/ {2,}/g, " ").trim();
}

// ---- láminas
export type Deck = { kind: string; slides: El[] };
const direct = (e: El, ok: (x: El) => boolean) => kidsOf(e).filter((k): k is El => isEl(k) && ok(k));
const has = (c: string) => (e: El) => classes(e).includes(c);

/**
 * Las láminas de una presentación hecha en HTML, si se reconocen: las de Linky, reveal.js, impress.js, Shower, Marp, WebSlides y, en
 * general, una serie de bloques hermanos que se llaman lámina o slide. null: es una página corrida.
 */
export function deckOf(doc: Doc): Deck | null {
  const body = first(doc, "body");
  if (!body) return null;
  const linky = all(body, (e) => e.tagName === "section" && classes(e).includes("lamina"));
  if (linky.length && first(doc, "meta") && all(doc, (e) => e.tagName === "meta" && attr(e, "name") === "linky-laminas").length) return { kind: "Linky", slides: linky };
  const reveal = all(body, has("slides")).find((e) => direct(e, (x) => x.tagName === "section").length);
  if (reveal) {
    // Las pilas verticales de reveal son láminas una detrás de otra.
    const flat = (e: El): El[] => {
      const inner = direct(e, (x) => x.tagName === "section");
      return inner.length ? inner.flatMap(flat) : [e];
    };
    return { kind: "reveal.js", slides: direct(reveal, (x) => x.tagName === "section").flatMap(flat) };
  }
  const impress = all(body, (e) => attr(e, "id") === "impress")[0];
  if (impress) {
    const steps = all(impress, (e) => classes(e).includes("step"));
    if (steps.length) return { kind: "impress.js", slides: steps };
  }
  const marp = all(body, (e) => e.tagName === "section" && e.attrs.some((a) => /^data-(marpit|marp)/.test(a.name)));
  if (marp.length) return { kind: "Marp", slides: marp };
  const webslides = all(body, (e) => attr(e, "id") === "webslides")[0];
  if (webslides) {
    const s = direct(webslides, (x) => x.tagName === "section");
    if (s.length) return { kind: "WebSlides", slides: s };
  }
  if (classes(body).includes("shower") || all(body, has("shower")).length) {
    const s = all(body, has("slide"));
    if (s.length) return { kind: "Shower", slides: s };
  }
  // Otras: el grupo más grande de hermanos con una clase que dice que son láminas.
  const groups = new Map<Any, Map<string, El[]>>();
  walk(body, (n) => {
    if (!isEl(n) || !n.parentNode) return;
    for (const c of classes(n)) {
      if (!/^(?:slide|lamina|lámina|diapositiva|swiper-slide|carousel-item|step|page)$|(?:^|[-_])slide$/i.test(c)) continue;
      const g = groups.get(n.parentNode) ?? new Map<string, El[]>();
      g.set(c, [...(g.get(c) ?? []), n]);
      groups.set(n.parentNode, g);
    }
  });
  const best = [...groups.values()].flatMap((g) => [...g.values()]).sort((a, b) => b.length - a.length)[0];
  return best && best.length > 1 ? { kind: "diapositivas", slides: best } : null;
}

const HEAD = /^h[1-6]$/;
export const isNote = (e: El) => (e.tagName === "aside" && classes(e).includes("notes")) || classes(e).some((c) => /^(?:orador|notes?|speaker-notes?|notas)$/i.test(c));
export function titleOf(slide: El): string {
  const h = all(slide, (e) => HEAD.test(e.tagName) && !under(e, all(slide, isNote)[0] ?? ({} as Any)))[0];
  return h ? textOf(h).replace(/\n/g, " ") : "";
}
export function notesOf(slide: El): string {
  const own = all(slide, isNote).map((e) => textOf(e, {})).filter(Boolean);
  const data = attr(slide, "data-notes");
  return [...own, ...(data ? [data] : [])].join("\n");
}
