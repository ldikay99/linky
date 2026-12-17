/**
 * Crea en pantalla los nodos de una vista fiel (shared/fileView.ts). Nada se interpreta como HTML: cada etiqueta y cada atributo
 * tiene que estar en estas listas, los estilos entran por la API de estilos (la política de la página prohíbe los estilos en
 * línea) y ninguno puede pedir una dirección. Todo queda en una raíz aparte (shadow DOM) que no comparte estilos con la app.
 */
import { chartAlt, type ChartIR } from "../../../../shared/documents";
import { chartScene } from "../../../../shared/chartScene";
import type { StyleMap, VNode } from "../../../../shared/fileView";
import { safeCss, safeLink } from "../../../../shared/markup";

const SVG = "http://www.w3.org/2000/svg";
const MATH = "http://www.w3.org/1998/Math/MathML";
const HTML_TAGS = new Set("div span p h1 h2 h3 h4 h5 h6 a br hr img sup sub table colgroup col thead tbody tfoot tr td th caption ul ol li dl dt dd blockquote pre code b strong i em u s small".split(" "));
const SVG_TAGS = new Set("svg g path rect image defs pattern linearGradient radialGradient stop marker".split(" "));
const MATH_TAGS = new Set("math mrow mi mn mo mfrac msup msub msubsup msqrt mroot munder mover munderover mtable mtr mtd".split(" "));
const PLAIN = new Set(["colspan", "rowspan", "role", "aria-hidden", "display"]);
/** Texto para quien no ve la pantalla: se pone tal cual. */
const SAID = new Set(["alt", "aria-label"]);
const DRAWN = new Set("id d x y x1 y1 x2 y2 cx cy r width height viewBox fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-linecap stroke-linejoin marker-start marker-end offset stop-color stop-opacity patternUnits refX refY markerWidth markerHeight orient preserveAspectRatio aria-hidden".split(" "));
/** Señas para el reparto en páginas: quedan como `data-*`. */
const MARKS = new Set("keep lines brk sb tabs tab hd whole f fn at to pg col ax ay rx ry aw ah".split(" "));

/** Un valor de estilo o de trazo: sin direcciones (salvo a un degradado del mismo dibujo), sin reglas nuevas. */
const unsafe = (v: string) => !safeCss(v, true);

export class Painter {
  readonly sheet = new CSSStyleSheet();
  private count = 0;
  private readonly known = new Set<number>();
  private readonly media: (key: string) => Promise<string>;
  constructor(media: (key: string) => Promise<string>) {
    this.media = media;
  }
  /** Estilos nuevos de una entrega en orden. */
  addStyles(list: string[]) {
    for (const s of list) this.rule(this.count++, s);
  }
  /** Estilos sueltos por su número (las hojas se piden en cualquier orden). */
  putStyles(map: StyleMap | undefined) {
    for (const k in map) if (!this.known.has(Number(k))) this.rule(Number(k), map[Number(k)]);
  }
  private rule(i: number, css: string) {
    this.known.add(i);
    if (unsafe(css)) return;
    try {
      this.sheet.insertRule(`.s${i}{${css}}`, this.sheet.cssRules.length);
    } catch {
      /* un valor que el navegador no entiende: la regla se deja */
    }
  }

  build(node: VNode, parent: Node): Node {
    if (typeof node === "string") return parent.appendChild(document.createTextNode(node));
    const [tag, style, attrs] = node;
    if (tag === "chart") return parent.appendChild(chartSvg((attrs as { chart: ChartIR }).chart, (attrs as { w: number }).w, (attrs as { h: number }).h, (attrs as { font: number }).font));
    const drawn = SVG_TAGS.has(tag);
    if (!drawn && !HTML_TAGS.has(tag) && !MATH_TAGS.has(tag)) {
      for (let i = 3; i < node.length; i++) this.build(node[i] as VNode, parent);
      return parent;
    }
    const el = (drawn ? document.createElementNS(SVG, tag) : MATH_TAGS.has(tag) ? document.createElementNS(MATH, tag) : document.createElement(tag)) as HTMLElement | SVGElement;
    if (style >= 0) el.setAttribute("class", `s${style}`);
    for (const [k, raw] of Object.entries(attrs || {})) {
      const v = String(raw);
      if (k === "m") this.picture(el, v);
      else if (k === "href") {
        const to = safeLink(v);
        if (to && tag === "a") {
          el.setAttribute("href", to);
          el.setAttribute("target", "_blank");
          el.setAttribute("rel", "noopener noreferrer nofollow");
        }
      } else if (MARKS.has(k) && !drawn) el.dataset[k] = v;
      else if (SAID.has(k)) el.setAttribute(k, v);
      else if ((drawn ? DRAWN : PLAIN).has(k) && !unsafe(v)) el.setAttribute(k, v);
    }
    for (let i = 3; i < node.length; i++) this.build(node[i] as VNode, el);
    return parent.appendChild(el);
  }

  private picture(el: Element, key: string) {
    if (!/^m\d+$/.test(key)) return;
    void this.media(key).then(
      (url) => el.setAttribute(el.tagName === "image" ? "href" : "src", url),
      () => el.setAttribute("data-lost", "1"),
    );
  }
}

/** Una gráfica del archivo, con el mismo pintor que las que arma Linky. `font`: cuánto se agranda su letra. */
export function chartSvg(c: ChartIR, w: number, h: number, font: number): SVGElement {
  const k = Math.max(0.3, font || 1);
  const scene = chartScene(c, w / k, h / k, "es");
  const svg = document.createElementNS(SVG, "svg");
  const set = (e: Element, a: Record<string, string | number | undefined>) => {
    for (const [n, v] of Object.entries(a)) if (v !== undefined) e.setAttribute(n, String(v));
    return e;
  };
  set(svg, { viewBox: `0 0 ${scene.width} ${scene.height}`, width: w, height: h, role: "img", "aria-label": chartAlt(c, "es") });
  for (const p of scene.items) {
    const e = document.createElementNS(SVG, p.k);
    if (p.k === "rect") set(e, { x: p.x, y: p.y, width: Math.max(0, p.w), height: Math.max(0, p.h), fill: p.fill, "fill-opacity": p.opacity });
    else if (p.k === "line") set(e, { x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2, stroke: p.stroke, "stroke-width": p.w });
    else if (p.k === "circle") set(e, { cx: p.cx, cy: p.cy, r: p.r, fill: p.fill, stroke: p.stroke, "stroke-width": p.w });
    else if (p.k === "path") set(e, { d: p.d, fill: p.fill ?? "none", "fill-opacity": p.opacity, stroke: p.stroke, "stroke-width": p.w, "stroke-linejoin": "round" });
    else {
      set(e, { x: p.x, y: p.y, "font-size": p.size, "text-anchor": p.anchor, fill: p.fill, "font-weight": p.bold ? 700 : undefined });
      e.textContent = p.text;
    }
    svg.append(e);
  }
  return svg;
}

/** Reglas comunes del papel, dentro de la raíz aparte. */
export const PAPER = `
:host{all:initial;display:block;visibility:inherit}
*{box-sizing:border-box}
h1,h2,h3,h4,h5,h6{font-weight:400}
p,h1,h2,h3,h4,h5,h6{margin:0;overflow-wrap:break-word;white-space:pre-wrap;tab-size:4}
a{color:#0563C1}
a:focus-visible{outline:2px solid #1f5fa8;outline-offset:2px}
img{display:block}
span>img{display:block}
table{border-spacing:0}
.frame{position:relative;margin:0 auto;width:calc(var(--w)*var(--k)*1px);height:calc(var(--h)*var(--k)*1px)}
.frame.done{content-visibility:auto;contain-intrinsic-size:calc(var(--w)*var(--k)*1px) calc(var(--h)*var(--k)*1px)}
.frame+.frame,.frame+.more{margin-top:16px}
.sheet{position:absolute;left:0;top:0;width:calc(var(--w)*1px);height:calc(var(--h)*1px);transform:scale(var(--k));transform-origin:0 0;background:#fff;color:#000;box-shadow:0 1px 3px rgba(0,0,0,.4),0 10px 30px -10px rgba(0,0,0,.6);isolation:isolate;font:14.67px/1.2 Calibri,Carlito,"Segoe UI",Arial,sans-serif}
.slide{overflow:hidden}
.box{position:absolute}
.edge{display:flow-root}
.flow+.flow{margin-top:0}
.notes{position:absolute;left:0;right:0;bottom:0}
.notes:not(:empty)::before{content:"";display:block;width:33%;border-top:1px solid #000;margin:6px 0 4px}
[data-tab]{display:inline-block;height:1em;vertical-align:baseline;min-width:1px}
[data-tab].dot{height:auto;overflow:hidden;white-space:nowrap;vertical-align:bottom;direction:rtl}
[data-tab].dot::before{content:"${".".repeat(500)}"}
[data-tab].line{border-bottom:1px solid currentColor}
[data-tab].dash{border-bottom:1px dashed currentColor}
[data-col]{display:block;break-after:column}
[data-to]{cursor:pointer;color:inherit;text-decoration:none}
img[data-lost]{background:#eef0f3;outline:1px dashed #9aa3af}
::highlight(linky-find){background-color:#ffe08a;color:#1b2430}
::highlight(linky-find-on){background-color:#ff9f1c;color:#1b2430}
@media print{.frame{break-after:page}}
`;

/** Una raíz aparte para el contenido del archivo. */
export function paperRoot(host: HTMLElement, painter: Painter, extra = ""): HTMLElement {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  root.replaceChildren();
  const base = new CSSStyleSheet();
  base.replaceSync(PAPER + extra);
  root.adoptedStyleSheets = [base, painter.sheet];
  const body = document.createElement("div");
  body.className = "body";
  root.append(body);
  return body;
}
