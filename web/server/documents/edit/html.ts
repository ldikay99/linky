/**
 * Cambios en un HTML que subió la persona: textos, imágenes, colores y láminas. Cada cambio se cose en el texto original justo donde va y
 * lo demás queda igual, carácter por carácter: sus estilos, sus guiones y su forma de escribir. Corre en el hilo aislado (ver worker.ts).
 */
import { all, at, attr, classes, concealed, deckOf, first, isBlock, isEl, isNote, isText, kidsOf, notesOf, open, SILENT, textOf, titleOf, walk, type Any, type Deck, type Doc, type El, type TextNode } from "../../files/html/dom.ts";
import { rowsOf } from "../../files/html/read.ts";
import { short, type Change, type Fragment } from "./common.ts";
import type { Content } from "./content.ts";
import { EditError } from "./package.ts";

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-z_-])/gi;
const RGB = /rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)/gi;

/** Un color escrito como sea, en RRGGBB. */
function rgbOf(raw: string): string | null {
  const h = /^#([0-9a-f]+)$/i.exec(raw)?.[1];
  if (h) return (h.length < 6 ? [...h.slice(0, 3)].map((c) => c + c).join("") : h.slice(0, 6)).toUpperCase();
  RGB.lastIndex = 0;
  const m = RGB.exec(raw);
  return m ? [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("").toUpperCase() : null;
}

type Piece = { ref: string; node: El; slide: number };
type Map_ = { texts: Piece[]; images: Piece[]; deck: Deck | null };

/** Un bloque que dice algo por sí mismo: tiene texto propio y no contiene otros bloques con texto. */
const leaf = (e: El): boolean => Boolean(textOf(e)) && !all(e, (x) => isBlock(x) && x.tagName !== "br" && Boolean(textOf(x))).length;

export class HtmlEditor {
  src: string;
  doc: Doc;
  private edits: Array<{ from: number; to: number; text: string; n: number }> = [];
  constructor(src: string) {
    this.src = src;
    this.doc = open(src);
  }
  cut(from: number, to: number, text: string) {
    this.edits.push({ from, to, text, n: this.edits.length });
  }
  /** Cose lo pendiente y vuelve a abrir el resultado. */
  commit() {
    if (!this.edits.length) return;
    const out: string[] = [];
    let pos = 0;
    for (const e of this.edits.sort((a, b) => a.from - b.from || a.to - a.from - (b.to - b.from) || a.n - b.n)) {
      if (e.from < pos) continue;
      out.push(this.src.slice(pos, e.from), e.text);
      pos = e.to;
    }
    out.push(this.src.slice(pos));
    this.src = out.join("");
    this.edits = [];
    this.doc = open(this.src);
  }
  span(n: Any): [number, number] {
    const l = at(n);
    if (!l) throw new EditError("esa pieza la completa el navegador y no está escrita en el archivo");
    return [l.startOffset, l.endOffset];
  }
  inner(e: El): [number, number] {
    const l = at(e);
    if (!l?.startTag) throw new EditError("esa pieza la completa el navegador y no está escrita en el archivo");
    return [l.startTag.endOffset, l.endTag?.startOffset ?? l.endOffset];
  }
  outer = (n: Any) => this.src.slice(...this.span(n));
  /** Cambia o agrega atributos en la etiqueta de apertura. */
  setAttrs(e: El, values: Record<string, string | null>) {
    const tag = at(e)?.startTag ?? at(e);
    if (!tag) throw new EditError("esa pieza no está escrita en el archivo");
    const own = at(e)?.attrs ?? {};
    const add: string[] = [];
    for (const [k, v] of Object.entries(values)) {
      const spot = own[k];
      if (spot) this.cut(spot.startOffset, spot.endOffset, v === null ? "" : `${k}="${escAttr(v)}"`);
      else if (v !== null) add.push(` ${k}="${escAttr(v)}"`);
    }
    if (add.length) {
      const end = tag.startOffset + 1 + e.tagName.length;
      this.cut(end, end, add.join(""));
    }
  }
}

function pieces(doc: Doc): Map_ {
  const body = first(doc, "body") ?? (doc as unknown as El);
  const deck = deckOf(doc);
  const texts: Piece[] = [];
  const images: Piece[] = [];
  const scan = (root: El, slide: number) => {
    const p = deck ? `d${slide}.` : "";
    let [t, i] = [0, 0];
    const visit = (n: Any): boolean | void => {
      if (!isEl(n)) return;
      if (n.tagName === "img") {
        images.push({ ref: `${p}i${++i}`, node: n, slide });
        return false;
      }
      if (SILENT.has(n.tagName) || n.tagName === "svg" || isNote(n) || concealed(n)) return false;
      if (isBlock(n) && leaf(n) && n.tagName !== "tr" && n.tagName !== "br") {
        texts.push({ ref: `${p}t${++t}`, node: n, slide });
        // Una foto dentro de un bloque con texto también se puede cambiar.
        for (const x of all(n, (e) => e.tagName === "img")) images.push({ ref: `${p}i${++i}`, node: x, slide });
        return false;
      }
    };
    // La propia lámina puede ser el bloque con el texto.
    if (visit(root) !== false) walk(root, visit);
  };
  if (deck) deck.slides.forEach((s, k) => scan(s, k + 1));
  else scan(body, 0);
  return { texts, images, deck };
}

/** Los colores que usa, del más usado al menos. */
function colorsOf(e: HtmlEditor): Map<string, number> {
  const out = new Map<string, number>();
  for (const [a, b] of styled(e))
    for (const m of e.src.slice(a, b).matchAll(new RegExp(`${HEX.source}|${RGB.source}`, "gi"))) {
      const c = rgbOf(m[0]);
      if (c) out.set(c, (out.get(c) ?? 0) + 1);
    }
  return new Map([...out].sort((x, y) => y[1] - x[1]));
}
/** Los tramos del archivo donde se escriben colores: hojas de estilo, atributos de estilo y los del dibujo. Nunca el texto. */
function styled(e: HtmlEditor): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  walk(e.doc, (n) => {
    if (!isEl(n)) return;
    if (n.tagName === "style") out.push(...kidsOf(n).flatMap((k) => (at(k) ? [e.span(k)] : [])));
    const own = at(n)?.attrs;
    for (const k of ["style", "fill", "stroke", "color", "bgcolor", "stop-color", "content", "data-background-color", "data-background"]) {
      if (k === "content" && attr(n, "name") !== "theme-color") continue;
      const a = own?.[k];
      if (a) out.push([a.startOffset, a.endOffset]);
    }
  });
  return out;
}

const kindName = (e: El) => (/^h[1-6]$/.test(e.tagName) ? `título ${e.tagName[1]}` : e.tagName === "li" ? "punto" : /^t[dh]$/.test(e.tagName) ? "celda" : "texto");

export function outlineHtml(src: string, o: { full?: boolean; only?: string } = {}): string[] {
  const e = new HtmlEditor(src);
  const m = pieces(e.doc);
  const t = first(e.doc, "title");
  const colors = [...colorsOf(e)].slice(0, 12).map(([c, n]) => `#${c} (${n})`);
  const out = [`${m.deck ? `presentación en HTML (${m.deck.kind}), ${m.deck.slides.length} láminas` : "página web"}${t ? `, título «${short(textIn(t), 80)}»` : ""}`, ...(colors.length ? [`colores: ${colors.join(", ")}`] : [])];
  const limit = o.full ? 4_000 : 160;
  let n = 0;
  const line = (p: Piece, kind: "t" | "i") => {
    if (n++ > limit) return;
    const s = textOf(p.node).replace(/\n/g, " ");
    out.push(kind === "t" ? `${p.ref} ${kindName(p.node)}: ${o.full ? s : short(s, 80)}` : `${p.ref} imagen${attr(p.node, "alt") ? ` «${short(attr(p.node, "alt")!, 50)}»` : ""}`);
  };
  if (m.deck)
    m.deck.slides.forEach((s, i) => {
      const ref = `d${i + 1}`;
      if (o.only && o.only !== ref) return;
      out.push(`${ref} lámina${titleOf(s) ? ` «${short(titleOf(s), 80)}»` : ""}${notesOf(s) ? ", con notas" : ""}`);
      for (const p of m.texts.filter((x) => x.slide === i + 1)) line(p, "t");
      for (const p of m.images.filter((x) => x.slide === i + 1)) line(p, "i");
      if (o.full && notesOf(s)) out.push(`  notas: ${notesOf(s).replace(/\n/g, " / ")}`);
    });
  else {
    for (const p of m.texts) line(p, "t");
    for (const p of m.images) line(p, "i");
  }
  if (n > limit) out.push(`… y ${n - limit} más`);
  return out;
}
const textIn = (e: El) => kidsOf(e).filter(isText).map((x) => x.value).join("").trim();

/** Los textos de adentro de un bloque, en orden, sin los de guiones ni estilos. */
function runsOf(root: Any): TextNode[] {
  const out: TextNode[] = [];
  walk(root, (n) => {
    if (isEl(n) && (n.tagName === "script" || n.tagName === "style")) return false;
    if (isText(n) && at(n)) out.push(n);
  });
  return out;
}

export function editHtml(src: string, changes: Change[], fragments: Array<Fragment | null>): { src: string; done: string[]; slides: number } {
  const e = new HtmlEditor(src);
  const done: string[] = [];
  changes.forEach((c, k) => {
    e.commit();
    const bad = (why: string): never => {
      throw new EditError(`cambio ${k + 1} (${c.accion}): ${why}`);
    };
    const v = c.valores ?? {};
    const m = pieces(e.doc);
    const find = (raw?: string): { slide?: El; n?: number; text?: El; image?: El } => {
      const ref = (raw ?? "").trim().toLowerCase();
      if (!ref || ref === "doc") return {};
      const d = /^d(\d+)$/.exec(ref);
      if (d && m.deck) return m.deck.slides[Number(d[1]) - 1] ? { slide: m.deck.slides[Number(d[1]) - 1], n: Number(d[1]) } : bad(`no existe ${raw}: hay ${m.deck.slides.length} láminas`);
      const t = m.texts.find((x) => x.ref === ref) ?? m.images.find((x) => x.ref === ref);
      if (t) return t.node.tagName === "img" ? { image: t.node } : { text: t.node };
      const named = m.texts.filter((x) => textOf(x.node).replace(/\s+/g, " ").toLowerCase() === ref);
      if (named.length === 1) return { text: named[0].node };
      const slide = m.deck?.slides.findIndex((s) => titleOf(s).toLowerCase() === ref) ?? -1;
      if (slide >= 0) return { slide: m.deck!.slides[slide], n: slide + 1 };
      return bad(`no existe «${raw}». documento_leer da las referencias (${m.deck ? "d2 las láminas, d2.t1 sus textos, d2.i1 sus imágenes" : "t1 los textos, i1 las imágenes"})`);
    };
    const t = find(c.accion === "agregar" && !c.en ? c.a : c.en);

    if (c.accion === "reemplazar") {
      if (!c.buscar) bad("falta «buscar»");
      const root: Any = t.slide ?? t.text ?? e.doc;
      let n = 0;
      for (const flags of ["g", "gi"]) {
        if (n) break;
        n = replaceText(e, root, new RegExp(c.buscar!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), flags), c.reemplazo ?? "");
      }
      if (!n) bad(`no aparece «${short(c.buscar!, 60)}» en el texto de la página`);
      done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${n} ${n === 1 ? "vez" : "veces"})`);
    } else if (c.accion === "poner") {
      if (t.image) done.push(...setImage(e, t.image, v, fragments[k], c.en!, bad));
      else if (t.text) done.push(...setText(e, t.text, v, c.en!, bad));
      else if (t.slide) {
        const said: string[] = [];
        if (typeof v.titulo === "string") {
          const h = all(t.slide, (x) => /^h[1-6]$/.test(x.tagName))[0] ?? bad("esa lámina no tiene título: cambia su texto (d2.t1)");
          setText(e, h, { texto: v.titulo }, c.en!, bad);
          said.push(`título «${short(v.titulo, 40)}»`);
        }
        if (typeof v.notas === "string") {
          const own = all(t.slide, isNote)[0];
          const own2 = classes(t.slide).includes("lamina");
          if (own) e.cut(...e.inner(own), v.notas.split("\n").map(escText).join("<br>"));
          else e.cut(e.inner(t.slide)[1], e.inner(t.slide)[1], own2 ? `<div class="orador" hidden>${escText(v.notas)}</div>` : `<aside class="notes">${escText(v.notas)}</aside>`);
          said.push("notas del orador");
        }
        done.push(said.length ? `Lámina ${t.n}: ${said.join(", ")}` : bad("en una lámina se cambia titulo y notas; para lo demás usa sus textos (d2.t1) e imágenes (d2.i1)"));
      } else done.push(...setPage(e, v, bad));
    } else if (c.accion === "quitar") {
      const n = t.slide ?? t.text ?? t.image ?? bad("di qué se quita: una lámina (d3), un texto (t4) o una imagen (i1)");
      if (t.slide && m.deck!.slides.length < 2) bad("es la única lámina");
      done.push(t.slide ? `Lámina ${t.n}${titleOf(t.slide) ? ` «${short(titleOf(t.slide), 36)}»` : ""}: se quitó` : t.image ? "Imagen: se quitó" : `«${short(textOf(n), 40)}»: se quitó`);
      e.cut(...e.span(n), "");
    } else if (c.accion === "mover") {
      const to = find(c.a);
      const [a, b] = [t.slide ?? t.text ?? t.image, to.slide ?? to.text ?? to.image];
      if (!a || !b) return bad("di qué se mueve y junto a qué: {\"en\": \"d4\", \"a\": \"d2\", \"antes\": true}");
      if (a === b) bad("ya está ahí");
      const xml = e.outer(a);
      const spot = c.antes ? e.span(b)[0] : e.span(b)[1];
      e.cut(...e.span(a), "");
      e.cut(spot, spot, xml);
      done.push(t.slide ? `Lámina ${t.n}: se movió ${c.antes ? "antes" : "después"} de la ${to.n}` : "Pieza: se movió");
    } else if (c.accion === "agregar") {
      const near = t.slide ?? t.text ?? t.image;
      const put = (html: string, by: El) => {
        const p = c.antes ? e.span(by)[0] : e.span(by)[1];
        e.cut(p, p, html);
      };
      if (typeof v.copiar === "string") {
        const from = find(v.copiar).slide ?? bad("«copiar» es una lámina, por ejemplo d3");
        put(unique(e.outer(from)), t.slide ?? from);
        done.push(`Copia de la lámina «${short(titleOf(from), 36)}»: se agregó`);
      } else if (m.deck && typeof v.titulo === "string" && !v.tipo) {
        // La nueva copia la etiqueta de una de contenido: así toma los estilos de la presentación.
        const model = m.deck.slides.slice(1).find((s) => all(s, (x) => x.tagName === "li").length) ?? m.deck.slides[1] ?? m.deck.slides[0];
        const tag = at(model)!.startTag!;
        const openTag = unique(e.src.slice(tag.startOffset, tag.endOffset)).replace(/\sdata-titulo="[^"]*"/, ` data-titulo="${escAttr(v.titulo)}"`);
        const h = all(model, (x) => /^h[1-6]$/.test(x.tagName))[0]?.tagName ?? "h2";
        const points = Array.isArray(v.puntos) ? `<ul>${v.puntos.map((x) => `<li>${escText(String(x))}</li>`).join("")}</ul>` : "";
        const text = typeof v.texto === "string" ? `<p>${escText(v.texto)}</p>` : "";
        const mine = classes(model).includes("lamina");
        const notes = typeof v.notas === "string" ? (mine ? `<div class="orador" hidden>${escText(v.notas)}</div>` : `<aside class="notes">${escText(v.notas)}</aside>`) : "";
        put(`\n${openTag}${mine ? `<header><${h}>${escText(v.titulo)}</${h}></header><div class="cuerpo">${text}${points}</div>` : `<${h}>${escText(v.titulo)}</${h}>${text}${points}`}${notes}</${model.tagName}>\n`, t.slide ?? m.deck.slides.at(-1)!);
        done.push(`Lámina «${short(v.titulo, 40)}»: se agregó`);
      } else if (fragments[k]?.image) {
        const i = fragments[k]!.image!;
        const alt = typeof v.alt === "string" ? v.alt : typeof v.pie === "string" ? v.pie : "";
        const width = typeof v.ancho === "number" ? `width:${v.ancho}cm;` : "";
        const img = `<img src="${dataUri(i)}" alt="${escAttr(alt)}" style="${width}max-width:100%;height:auto">`;
        if (t.slide) e.cut(e.inner(t.slide)[1], e.inner(t.slide)[1], img);
        else put(`<p>${img}</p>`, near ?? m.texts.at(-1)?.node ?? bad("di junto a qué va"));
        done.push(`Imagen «${i.name}»: se agregó`);
      } else if (typeof v.texto === "string" || Array.isArray(v.items)) {
        const by = near ?? m.texts.at(-1)?.node ?? bad("di junto a qué va");
        const tag = v.tipo === "subtitulo" ? "h2" : t.text && /^(?:p|li|h[1-6])$/.test(t.text.tagName) ? t.text.tagName : "p";
        const html = Array.isArray(v.items) ? (tag === "li" ? v.items.map((x) => `<li>${escText(String(x))}</li>`).join("") : `<ul>${v.items.map((x) => `<li>${escText(String(x))}</li>`).join("")}</ul>`) : `<${tag}>${escText(String(v.texto))}</${tag}>`;
        if (t.slide) e.cut(e.inner(t.slide)[1], e.inner(t.slide)[1], html);
        else put(html, by);
        done.push(`«${short(String(v.texto ?? (v.items as unknown[]).join(", ")), 40)}»: se agregó`);
      } else bad('di qué se agrega: una lámina {"titulo", "puntos"}, {"copiar": "d3"}, {"texto"}, {"items"} o {"tipo": "imagen", "archivo"}');
    } else bad("en una página sirven reemplazar, poner, agregar, quitar y mover");
  });
  e.commit();
  return { src: e.src, done, slides: deckOf(e.doc)?.slides.length ?? 0 };
}

/** Una copia no repite los identificadores del original. */
const unique = (html: string) => html.replace(/\s(?:id|aria-labelledby)="[^"]*"/gi, "").replace(/\s(?:id|aria-labelledby)='[^']*'/gi, "");
const dataUri = (i: NonNullable<Fragment["image"]>) => `data:image/${i.type};base64,${Buffer.from(i.bytes).toString("base64")}`;

/** Reemplaza aunque el texto esté partido en varias etiquetas (una palabra en negrita en medio). */
function replaceText(e: HtmlEditor, root: Any, re: RegExp, to: string): number {
  // Se busca bloque por bloque: una frase no empieza en un párrafo y termina en otro.
  const groups: TextNode[][] = [];
  let last: Any | null = null;
  for (const t of runsOf(root)) {
    let p: Any | null = t.parentNode as Any;
    while (p && !(isEl(p) && isBlock(p)) && "parentNode" in p && p.parentNode) p = p.parentNode as Any;
    if (p !== last) groups.push([]);
    groups[groups.length - 1].push(t);
    last = p;
  }
  let n = 0;
  for (const g of groups) {
    const full = g.map((t) => t.value).join("");
    const hits = [...full.matchAll(re)].filter((m) => m[0]);
    if (!hits.length) continue;
    n += hits.length;
    let pos = 0;
    for (const t of g) {
      const [lo, hi] = [pos, pos + t.value.length];
      pos = hi;
      let out = "";
      let from = lo;
      let touched = false;
      for (const h of hits) {
        const [a, b] = [h.index, h.index + h[0].length];
        if (b <= lo || a >= hi) continue;
        touched = true;
        if (a >= lo) out += full.slice(from, a) + to;
        from = Math.min(hi, b);
      }
      if (touched) e.cut(...e.span(t), escText(out + full.slice(from, hi)));
    }
  }
  return n;
}

function setText(e: HtmlEditor, n: El, v: Record<string, unknown>, ref: string, bad: (w: string) => never): string[] {
  const out: string[] = [];
  if (typeof v.texto === "string") {
    const runs = runsOf(n).filter((t) => t.value.trim());
    const old = textOf(n).replace(/\n/g, " ");
    const lines = v.texto.split("\n").map(escText).join("<br>");
    // El texto nuevo va donde empezaba el anterior y conserva su formato; los demás tramos se vacían.
    if (runs.length) runs.forEach((t, i) => e.cut(...e.span(t), i ? "" : lines));
    else e.cut(...e.inner(n), lines);
    out.push(`${ref}: de «${short(old, 40)}» a «${short(v.texto, 40)}»`);
  }
  const css: string[] = [];
  if (v.color) css.push(`color:#${v.color}`);
  if (v.fondo) css.push(`background-color:#${v.fondo}`);
  if ("negrita" in v) css.push(`font-weight:${v.negrita ? 700 : 400}`);
  if ("cursiva" in v) css.push(`font-style:${v.cursiva ? "italic" : "normal"}`);
  if ("subrayado" in v) css.push(`text-decoration:${v.subrayado ? "underline" : "none"}`);
  if (typeof v.tamano === "number") css.push(`font-size:${v.tamano}pt`);
  if (v.letra) css.push(`font-family:'${String(v.letra).replace(/['";{}\\<>]/g, "")}'`);
  if (v.alinear) css.push(`text-align:${({ izquierda: "left", centro: "center", derecha: "right", justificado: "justify" } as Record<string, string>)[String(v.alinear)] ?? bad("alinear es izquierda, centro, derecha o justificado")}`);
  if (css.length) {
    const names = css.map((x) => x.split(":")[0]);
    const old = (attr(n, "style") ?? "").split(";").map((x) => x.trim()).filter((x) => x && !names.includes(x.split(":")[0].trim().toLowerCase()));
    e.setAttrs(n, { style: [...old, ...css.map((x) => `${x}!important`)].join(";") });
    out.push(`${ref}: ${["negrita", "cursiva", "subrayado", "color", "fondo", "tamano", "letra", "alinear"].filter((k) => k in v).map((k) => (v[k] === true ? k : v[k] === false ? `sin ${k}` : `${k === "tamano" ? "tamaño" : k} ${v[`${k}Dicho`] ?? v[k]}`)).join(", ")}`);
  }
  return out.length ? out : bad("en un texto se cambia texto, negrita, cursiva, subrayado, color, fondo, tamano, letra o alinear");
}

function setImage(e: HtmlEditor, n: El, v: Record<string, unknown>, f: Fragment | null, ref: string, bad: (w: string) => never): string[] {
  const out: string[] = [];
  const set: Record<string, string | null> = {};
  if (f?.image) {
    Object.assign(set, { src: dataUri(f.image), srcset: null, "data-src": null, sizes: null });
    out.push(`${ref}: se cambió por «${f.image.name}»`);
  }
  if (typeof v.alt === "string") {
    set.alt = v.alt;
    out.push(`${ref}: descripción «${short(v.alt, 40)}»`);
  }
  if (typeof v.ancho === "number") {
    const old = (attr(n, "style") ?? "").split(";").map((x) => x.trim()).filter((x) => x && !/^(?:width|height)\s*:/i.test(x));
    Object.assign(set, { style: [...old, `width:${v.ancho}cm!important`, "height:auto!important"].join(";") });
    out.push(`${ref}: ancho ${v.ancho} cm`);
  }
  if (!out.length) return bad("en una imagen se cambia archivo, alt o ancho");
  e.setAttrs(n, set);
  return out;
}

/** Lo de toda la página: su título y sus colores. */
function setPage(e: HtmlEditor, v: Record<string, unknown>, bad: (w: string) => never): string[] {
  const out: string[] = [];
  if (typeof v.titulo === "string") {
    const t = first(e.doc, "title");
    const head = first(e.doc, "head");
    if (t && at(t)) e.cut(...e.inner(t), escText(v.titulo));
    else if (head && at(head)?.startTag) e.cut(e.inner(head)[0], e.inner(head)[0], `<title>${escText(v.titulo)}</title>`);
    else bad("la página no tiene dónde escribir su título");
    out.push(`Título de la página: «${short(v.titulo, 60)}»`);
  }
  const colors = v.colores as Record<string, string> | undefined;
  if (colors && typeof colors === "object" && !Array.isArray(colors)) {
    const used = colorsOf(e);
    const want = new Map(Object.entries(colors).map(([a, b]) => [(rgbOf(a.startsWith("#") ? a : `#${a}`) ?? a).toUpperCase(), b.toUpperCase()]));
    const count = new Map<string, number>();
    for (const [a, b] of styled(e)) {
      const s = e.src.slice(a, b);
      const next = s.replace(new RegExp(`${HEX.source}|${RGB.source}`, "gi"), (m) => {
        const c = rgbOf(m);
        const to = c && want.get(c);
        if (!to) return m;
        count.set(c, (count.get(c) ?? 0) + 1);
        // La transparencia que tuviera se conserva.
        const alpha = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/i.exec(m);
        if (m.startsWith("#")) return `#${to}${alpha ? (alpha[2] ?? alpha[1] + alpha[1]) : ""}`;
        const o = /[,/]\s*([\d.]+%?)\s*\)$/.exec(m)?.[1];
        const [r, g, bl] = [0, 2, 4].map((i) => Number.parseInt(to.slice(i, i + 2), 16));
        return /^rgba/i.test(m) && o ? `rgba(${r},${g},${bl},${o})` : `rgb(${r},${g},${bl})`;
      });
      if (next !== s) e.cut(a, b, next);
    }
    for (const [from, to] of want) out.push(count.get(from) ? `Color #${from} → #${to} (${count.get(from)} ${count.get(from) === 1 ? "lugar" : "lugares"})` : bad(`la página no usa el color #${from}: usa ${[...used.keys()].slice(0, 10).map((x) => `#${x}`).join(", ") || "los del navegador"}`));
  }
  return out.length ? out : bad('de la página se cambia titulo y colores: {"colores": {"#1F5FA8": "verde"}}, con los colores que da documento_leer');
}

// ---- el contenido, para rehacerlo en otro formato
export function htmlContent(src: string): Content {
  const doc = open(src);
  const deck = deckOf(doc);
  const images: NonNullable<Content["images"]> = [];
  const lost = { images: 0, scripts: 0, media: 0, drawings: 0 };
  walk(doc, (n) => {
    if (!isEl(n)) return;
    if (n.tagName === "script" && !/json/i.test(attr(n, "type") ?? "")) lost.scripts++;
    if (/^(?:video|audio|iframe|canvas|object|embed)$/.test(n.tagName)) lost.media++;
    if (n.tagName === "svg") {
      lost.drawings++;
      return false;
    }
  });
  const picture = (n: El): string | null => {
    const m = /^\s*data:image\/(png|jpe?g|gif|webp);base64,([\s\S]+)$/i.exec(attr(n, "src") ?? "");
    const bytes = m && Buffer.from(m[2], "base64");
    if (!m || !bytes?.length || bytes.length > 12 * 1024 * 1024 || images.length >= 30) {
      lost.images++;
      return null;
    }
    return `@${images.push({ name: `imagen-${images.length + 1}.${m[1].toLowerCase().replace("jpeg", "jpg")}`, bytes })}`;
  };
  const table = (n: El) => {
    const rows = rowsOf(n);
    const wide = Math.max(0, ...rows.map((r) => r.length));
    if (!wide) return null;
    const value = (s?: string) => (!s ? null : /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/.test(s) ? Number(s) : s);
    return { columnas: Array.from({ length: wide }, (_, j) => ({ titulo: (rows[0][j] || `Columna ${j + 1}`).slice(0, 80) })), filas: rows.slice(1).map((r) => Array.from({ length: wide }, (_, j) => value(r[j]))) };
  };
  /** Los bloques de un trozo de página, en orden. */
  const blocks = (root: El): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = [];
    const visit = (n: Any): boolean | void => {
      if (!isEl(n)) return;
      if (SILENT.has(n.tagName) || n.tagName === "svg" || isNote(n) || concealed(n)) return false;
      if (n.tagName === "table") {
        const t = table(n);
        if (t) out.push({ tipo: "tabla", ...t });
        return false;
      }
      if (n.tagName === "img") {
        const id = picture(n);
        if (id) out.push({ tipo: "imagen", archivo: id, ...(attr(n, "alt") ? { alt: attr(n, "alt")!.slice(0, 200) } : {}) });
        return false;
      }
      if (n.tagName === "ul" || n.tagName === "ol") {
        const items = all(n, (x) => x.tagName === "li").map((x) => kidsOf(x).filter((y) => !(isEl(y) && /^(?:ul|ol)$/.test(y.tagName))).map((y) => (isText(y) ? y.value : isEl(y) ? textOf(y) : "")).join(" ").replace(/\s+/g, " ").trim()).filter(Boolean);
        if (items.length) out.push({ tipo: "lista", items, ordenada: n.tagName === "ol" });
        for (const i of all(n, (x) => x.tagName === "img")) visit(i);
        return false;
      }
      if (isBlock(n) && leaf(n)) {
        const text = textOf(n).trim();
        const h = /^h([1-6])$/.exec(n.tagName);
        out.push(h ? { tipo: "titulo", nivel: Number(h[1]), texto: text.replace(/\n/g, " ") } : { tipo: "parrafo", texto: text });
        for (const i of all(n, (x) => x.tagName === "img")) visit(i);
        return false;
      }
    };
    if (visit(root) !== false) walk(root, visit);
    return out;
  };
  const title = first(doc, "title");
  const titulo = title ? textIn(title).slice(0, 160) : undefined;
  const said = () => [
    ...(lost.images ? [`${lost.images} ${lost.images === 1 ? "imagen que no viene" : "imágenes que no vienen"} en el archivo`] : []),
    ...(lost.drawings ? [`${lost.drawings} ${lost.drawings === 1 ? "dibujo o gráfica" : "dibujos o gráficas"}`] : []),
    ...(lost.media ? ["videos, audios o marcos"] : []),
    ...(lost.scripts ? ["sus animaciones y funciones"] : []),
    "sus estilos",
  ];
  if (deck) {
    const diapositivas = deck.slides.map((s, i): Record<string, unknown> => {
      const b = blocks(s);
      const heads = b.filter((x) => x.tipo === "titulo");
      const rest = b.filter((x) => x !== heads[0]);
      const puntos = rest.flatMap((x) => (x.tipo === "lista" ? (x.items as string[]) : x.tipo === "parrafo" || x.tipo === "titulo" ? String(x.texto).split("\n") : [])).filter(Boolean);
      const t = rest.find((x) => x.tipo === "tabla");
      const img = rest.find((x) => x.tipo === "imagen");
      const strip = ({ tipo: _t, ...x }: Record<string, unknown>) => x;
      const out = { titulo: String(heads[0]?.texto ?? puntos[0] ?? `Lámina ${i + 1}`).slice(0, 120) };
      const points = heads[0] ? puntos : puntos.slice(1);
      const notas = notesOf(s).slice(0, 4_000);
      if (!i && !t && points.length <= 3) return { diseno: "portada", ...out, ...(points.length ? { subtitulo: points.join(" · ").slice(0, 200) } : {}), ...(img ? { imagen: strip(img) } : {}), ...(notas ? { notas } : {}) };
      return { ...out, ...(points.length ? { puntos: points.slice(0, 12).map((x) => x.slice(0, 300)) } : {}), ...(t ? { tabla: strip(t) } : img ? { imagen: strip(img) } : {}), ...(notas ? { notas } : {}) };
    });
    return { ...(titulo ? { titulo } : {}), diapositivas, images, lost: said() };
  }
  const secciones: Array<{ titulo: string; bloques: unknown[] }> = [{ titulo: "", bloques: [] }];
  let name = titulo;
  for (const b of blocks(first(doc, "body") ?? (doc as unknown as El))) {
    if (b.tipo !== "titulo") secciones.at(-1)!.bloques.push(b);
    else if (b.nivel === 1 && secciones.length === 1 && !secciones[0].bloques.length) name = String(b.texto).slice(0, 160);
    else if (Number(b.nivel) <= 2) secciones.push({ titulo: String(b.texto).slice(0, 160), bloques: [] });
    else secciones.at(-1)!.bloques.push({ tipo: "subtitulo", texto: String(b.texto).slice(0, 160) });
  }
  return { ...(name ? { titulo: name } : {}), secciones: secciones.filter((s) => s.titulo || s.bloques.length), images, lost: said() };
}
