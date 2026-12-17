/**
 * El HTML de un correo convertido a nodos (shared/fileView.ts). Nunca llega al navegador como HTML: aquí se lee y se arma de
 * nuevo solo con las etiquetas, los estilos y los enlaces de estas listas. Lo demás —manejadores `on…`, scripts, marcos,
 * formularios, imágenes de internet— no tiene cómo salir.
 */
import type { VAttrs, VElem, VNode } from "../../../shared/fileView.ts";
import { marks, safeLink } from "../../../shared/markup.ts";
import type { Css, Out } from "./out.ts";

/** Etiqueta del correo → la que se dibuja. Las que no están dejan su contenido y se van. */
const KEEP: Record<string, string> = {
  ...Object.fromEntries("div p span h1 h2 h3 h4 h5 h6 a br hr img sup sub table colgroup col thead tbody tfoot tr td th caption ul ol li dl dt dd blockquote pre code b strong i em u s small".split(" ").map((t) => [t, t])),
  ...Object.fromEntries("section article header footer main nav aside address center figure figcaption fieldset form legend details summary".split(" ").map((t) => [t, "div"])),
  font: "span", big: "span", mark: "span", strike: "s", del: "s", ins: "u", cite: "i", tt: "code", kbd: "code", samp: "code",
};
const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
/** Se van con todo lo que traen adentro. */
const DROP = new Set("script style title textarea xmp iframe noembed noframes object applet template svg math canvas audio video select datalist frameset".split(" "));
const BLOCK = new Set("div p h1 h2 h3 h4 h5 h6 table ul ol dl blockquote pre hr".split(" "));
/** Al abrir una de estas se cierran las suyas que quedaron abiertas, hasta el borde. */
const ENDS: Record<string, [close: string[], edge: string[]]> = {
  li: [["li"], ["ul", "ol", "table"]],
  dt: [["dt", "dd"], ["dl", "table"]],
  dd: [["dt", "dd"], ["dl", "table"]],
  td: [["td", "th"], ["tr", "table"]],
  th: [["td", "th"], ["tr", "table"]],
  tr: [["tr"], ["table"]],
  tbody: [["tbody", "thead", "tfoot", "colgroup"], ["table"]],
  thead: [["tbody", "thead", "tfoot", "colgroup"], ["table"]],
  tfoot: [["tbody", "thead", "tfoot", "colgroup"], ["table"]],
};
/** Estilos que un correo puede usar: los de la letra, los espacios, los bordes y los tamaños. */
const STYLE = /^(color|background(-color)?|font(-(family|size|weight|style))?|text-(align|decoration|indent|transform)|line-height|letter-spacing|vertical-align|white-space|word-break|direction|(margin|padding)(-(top|right|bottom|left))?|border(-(top|right|bottom|left|collapse|spacing|color|style|width|radius))*|(max-|min-)?(width|height)|display|list-style(-type)?)$/;
const PICTURE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i;
const MAX_NODES = 150_000;
const MAX_DEPTH = 120;

const size = (v: string | undefined) => (/^\d{1,4}(\.\d+)?%$/.test(v ?? "") ? v : /^\d{1,5}(px)?$/.test(v ?? "") ? `${parseInt(v!)}px` : undefined);
const color = (v: string | undefined) => (/^#?[0-9a-f]{6}$|^#[0-9a-f]{3}$/i.test(v ?? "") ? `#${v!.replace("#", "")}` : /^[a-z]{3,20}$/i.test(v ?? "") ? v : undefined);
const FONT = ["", "10px", "13px", "16px", "18px", "24px", "32px", "48px"];

/** Los atributos de antes de los estilos (bgcolor, align, width…), que los correos siguen usando. */
function oldStyle(tag: string, a: Map<string, string>, pad: string | undefined): Css {
  const align = /^(left|right|center|justify)$/i.exec(a.get("align") ?? "")?.[1].toLowerCase();
  const css: Css = { "background-color": color(a.get("bgcolor")), width: size(a.get("width")), height: size(a.get("height")) };
  if (tag === "table") {
    if (align === "center") Object.assign(css, { "margin-left": "auto", "margin-right": "auto" });
    css["border-spacing"] = size(a.get("cellspacing"));
    if (Number(a.get("border")) > 0) css.border = "1px solid #9aa3af";
  } else if (align) css["text-align"] = align;
  if (tag === "center") css["text-align"] = "center";
  if (tag === "td" || tag === "th") {
    css.padding = pad;
    css["vertical-align"] = /^(top|middle|bottom|baseline)$/i.exec(a.get("valign") ?? "")?.[1].toLowerCase();
  }
  if (tag === "font") {
    css.color = color(a.get("color"));
    css["font-family"] = a.get("face");
    css["font-size"] = FONT[Number(a.get("size"))];
  }
  if (tag === "big") css["font-size"] = "larger";
  if (tag === "mark") css["background-color"] = "#fff3a3";
  if (/^(rtl|ltr)$/i.test(a.get("dir") ?? "")) css.direction = a.get("dir")!.toLowerCase();
  return css;
}

/** `blocked`: cuántas imágenes de internet traía (avisan a quien lo mandó que se abrió). `cut`: era tan largo que no salió completo. */
export function htmlNodes(html: string, out: Out): { body: VNode[]; blocked: number; cut: boolean } {
  const root: VElem = ["div", -1, 0];
  const stack: Array<{ name: string; el: VElem; pad?: string }> = [{ name: "", el: root }];
  let skip: { name: string; depth: number } | null = null;
  let blocked = 0;
  let nodes = 0;
  const top = () => stack[stack.length - 1];
  /** Cierra hasta la última de esas que esté abierta, sin pasar del borde. */
  const close = (names: string[], edge: string[]) => {
    for (let i = stack.length - 1; i > 0 && !edge.includes(stack[i].name); i--)
      if (names.includes(stack[i].name)) {
        stack.length = i;
        return;
      }
  };
  for (const m of marks(html)) {
    if (nodes > MAX_NODES) return { body: root.slice(3) as VNode[], blocked, cut: true };
    if (skip) {
      if (m.t === "open" && m.name === skip.name && !m.self) skip.depth++;
      else if (m.t === "close" && m.name === skip.name && !--skip.depth) skip = null;
      continue;
    }
    if (m.t === "text") {
      nodes++;
      top().el.push(m.text);
      continue;
    }
    const name = m.name;
    if (m.t === "close") {
      // El cierre de algo de adentro no puede cerrar la tabla que lo contiene.
      if (KEEP[name] && !VOID.has(name)) close([name], /^(table|thead|tbody|tfoot|tr|td|th|caption)$/.test(name) ? (name === "table" ? [] : ["table"]) : ["td", "th", "table"]);
      continue;
    }
    if (DROP.has(name)) {
      if (!(m.self && (name === "svg" || name === "math"))) skip = { name, depth: 1 };
      continue;
    }
    const tag = KEEP[name];
    if (!tag) continue;
    if (ENDS[name]) close(...ENDS[name]);
    else if (BLOCK.has(tag)) close(["p"], ["td", "th", "table", "li", "blockquote", "div"]);
    const a = new Map(m.attrs.reverse()); // si se repite, vale el primero
    const css = oldStyle(name, a, stack.findLast((s) => s.name === "table")?.pad);
    for (const rule of (a.get("style") ?? "").slice(0, 4000).split(";")) {
      const i = rule.indexOf(":");
      const prop = rule.slice(0, i).trim().toLowerCase();
      if (i > 0 && STYLE.test(prop)) {
        delete css[prop]; // el orden cuenta: lo escrito de último manda
        css[prop] = rule.slice(i + 1).replace(/!\s*important/i, "").trim();
      }
    }
    const attrs: VAttrs = {};
    for (const k of ["colspan", "rowspan"]) if (/^\d{1,3}$/.test(a.get(k) ?? "")) attrs[k] = a.get(k)!;
    if (tag === "a") {
      const to = safeLink(a.get("href"));
      if (to) attrs.href = to;
    }
    if (tag === "img") {
      const src = a.get("src") ?? "";
      const own = PICTURE.exec(src);
      const key = own && out.picture(own[1].toLowerCase(), Buffer.from(own[2], "base64"));
      if (!key) {
        if (/^\s*(https?:)?\/\//i.test(src)) blocked++;
        continue;
      }
      attrs.m = key;
      attrs.alt = a.get("alt") ?? "";
    }
    const el: VElem = [tag, out.style(css), Object.keys(attrs).length ? attrs : 0];
    nodes++;
    top().el.push(el);
    if (VOID.has(tag) || stack.length > MAX_DEPTH) continue;
    stack.push({ name, el, ...(tag === "table" ? { pad: size(a.get("cellpadding")) } : {}) });
  }
  return { body: root.slice(3) as VNode[], blocked, cut: false };
}
