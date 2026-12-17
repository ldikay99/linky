/**
 * Un HTML que subió la persona, preparado para verse dentro de Linky como es, sin nada que pueda ejecutar ni salir a internet. La
 * defensa de verdad es el marco y la política con que se sirve (pageRoutes.ts); aquí, además, se saca del archivo lo que podría abrir una
 * conexión aun bloqueada, y se anota qué le falta para decírselo a la persona. Corre en el hilo aislado.
 */
import { createHash } from "node:crypto";
import { serialize } from "parse5";
import type { PageInfo } from "../../../shared/fileView.ts";
import { cleanCss } from "./css.ts";
import { BadHtml, all, attr, deckOf, first as find, isEl, isText, kidsOf, open, titleOf, walk, type Any, type El } from "./dom.ts";
import { PLAYER_CSS, PLAYER_JS } from "./player.ts";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("base64");
export const PLAYER_HASH = `'sha256-${sha(PLAYER_JS)}'`;
/** Etiquetas que cargan otra página, un programa o algo de fuera. */
const GONE = new Set(["iframe", "frame", "frameset", "object", "embed", "applet", "portal", "fencedframe", "base", "noscript"]);
const URLS = ["src", "srcset", "poster", "data", "background", "ping", "longdesc", "cite", "manifest", "imagesrcset", "lowsrc", "dynsrc"];
const inline = (u: string) => /^\s*(?:data:|#|about:blank)/i.test(u) || !u.trim();
const nameOf = (u: string) => {
  const clean = u.trim().split(/[?#]/)[0];
  return /^(?:https?:)?\/\//i.test(clean) ? clean.replace(/^(?:https?:)?\/\//i, "").slice(0, 80) : (clean.split(/[\\/]/).pop() ?? clean).slice(0, 80);
};

/** `trusted`: la huella del guion de las presentaciones de Linky, el único que se deja en su sitio. */
export function makePage(src: string, trusted: string): { info: PageInfo; html: string } {
  const first = strip(src, trusted, true);
  let html = first.html;
  // Hay HTML escrito para cambiar de forma al volver a leerse y destapar algo. Se repasa hasta que leerlo otra vez dé lo mismo.
  for (let i = 0; i < 6; i++) {
    const again = strip(html, trusted, false).html;
    if (again === html) return { info: first.info, html };
    html = again;
  }
  throw new BadHtml("cambia cada vez que se lee");
}

function strip(src: string, trusted: string, build: boolean): { info: PageInfo; html: string } {
  const doc = open(src);
  const missing = new Set<string>();
  const need = (u: string | undefined) => {
    if (u !== undefined && !inline(u)) missing.add(nameOf(u));
  };
  // Las marcas de Linky las pone Linky: las que traiga el archivo se quitan antes, para que no finja láminas ni que está lista.
  if (build) walk(doc, (n) => void (isEl(n) && (n.attrs = n.attrs.filter((a) => !a.name.toLowerCase().startsWith("data-linky-")))));
  const deck = build ? deckOf(doc) : null;
  const info: PageInfo = { title: "", deck: deck && { kind: deck.kind, n: deck.slides.length }, scripts: 0, missing: [], missingMore: 0, links: 0, forms: 0, own: false };
  const t = find(doc, "title");
  info.title = (t ? kidsOf(t).filter(isText).map((x) => x.value).join("") : "").trim().slice(0, 200) || (deck ? titleOf(deck.slides[0]) : "");

  const css = (text: string) => cleanCss(text, (u) => need(u));
  const drop: Any[] = [];
  deck?.slides.forEach((s, i) => {
    // Marp dibuja cada lámina dentro de un SVG que le da la escala: la lámina es el dibujo entero.
    let shown: El = s;
    for (let p = s.parentNode; p && isEl(p); p = p.parentNode) if (p.tagName === "svg") shown = p;
    shown.attrs.push({ name: "data-linky-lamina", value: String(i) });
  });
  walk(doc, (n) => {
    if (!isEl(n)) return;
    const tag = n.tagName.toLowerCase();
    if (tag === "script") {
      const body = kidsOf(n).filter(isText).map((x) => x.value).join("");
      const type = attr(n, "type") ?? "";
      const hash = `'sha256-${sha(body)}'`;
      if (attr(n, "src") === undefined && (hash === trusted || (!build && hash === PLAYER_HASH))) {
        n.attrs = [];
        info.own = true;
        return false;
      }
      if (!/json|text\/(?:template|markdown|html)/i.test(type)) {
        info.scripts++;
        need(attr(n, "src"));
      }
      drop.push(n);
      return false;
    }
    if (tag === "link") {
      const rel = (attr(n, "rel") ?? "").toLowerCase();
      if (/stylesheet|icon|preload/.test(rel) && !/icon/.test(rel)) need(attr(n, "href"));
      // Un estilo que viene dentro del archivo como data: sigue sirviendo, escrito como los demás.
      const inner = rel === "stylesheet" ? dataCss(attr(n, "href") ?? "") : null;
      if (inner === null) drop.push(n);
      else {
        Object.assign(n, { tagName: "style", nodeName: "style", attrs: [] });
        n.childNodes = [{ nodeName: "#text", value: css(inner), parentNode: n }];
      }
      return false;
    }
    if (tag === "meta" && attr(n, "http-equiv") !== undefined) {
      drop.push(n);
      return false;
    }
    if (GONE.has(tag)) {
      if (tag !== "base" && tag !== "noscript") need(attr(n, "src") ?? attr(n, "data"));
      drop.push(n);
      return false;
    }
    if (tag === "style") {
      for (const x of kidsOf(n)) if (isText(x)) x.value = css(x.value);
      return false;
    }
    // Una animación que cambia a dónde lleva algo, o un manejador.
    if (/^(?:animate|set|animatetransform|animatemotion|animatecolor)$/.test(tag) && /href|src|^on/i.test(attr(n, "attributeName") ?? attr(n, "attributename") ?? "")) {
      drop.push(n);
      return false;
    }
    if (tag === "form") info.forms++;
    if (/^(?:input|select|textarea|button)$/.test(tag) && attr(n, "disabled") === undefined) n.attrs.push({ name: "disabled", value: "" });
    clean(n, need, css, info);
  });
  for (const n of drop) detach(n);

  const head = find(doc, "head");
  if (head && build) {
    // Al comienzo, antes de cualquier cosa del archivo: nada que venga después puede dejarlo por fuera.
    const own = deck && !info.own ? `<style>${PLAYER_CSS}</style><script>${PLAYER_JS}</script>` : "";
    const extra = find(open(`<!doctype html><html><head><meta charset="utf-8">${own}</head></html>`), "head")!;
    for (const m of all(head, (e) => e.tagName === "meta" && attr(e, "charset") !== undefined)) detach(m);
    for (const x of kidsOf(extra).slice().reverse()) adopt(x, head, true);
    if (!all(head, (e) => e.tagName === "meta" && attr(e, "name") === "viewport").length) adopt(find(open('<meta name="viewport" content="width=device-width, initial-scale=1">'), "meta")!, head);
  }
  const list = [...missing];
  info.missing = list.slice(0, 12);
  info.missingMore = Math.max(0, list.length - 12);
  return { info, html: serialize(doc) };
}

/** El CSS de una dirección `data:text/css`. null: no es eso. */
function dataCss(url: string): string | null {
  const m = /^\s*data:text\/css[^,]*?(;base64)?,([\s\S]*)$/i.exec(url);
  if (!m) return null;
  try {
    return m[1] ? Buffer.from(m[2], "base64").toString("utf8") : decodeURIComponent(m[2]);
  } catch {
    return null;
  }
}
/** Atributos que son texto para la persona: lo que digan no se interpreta. */
const WORDS = /^(?:alt|title|placeholder|value|content|label|summary|abbr|name|id|class|aria-.*|data-.*)$/;

function clean(n: El, need: (u?: string) => void, css: (t: string) => string, info: PageInfo) {
  n.attrs = n.attrs.filter((a) => {
    const name = a.name.toLowerCase();
    if (name.startsWith("on") || name === "srcdoc" || name === "nonce" || name === "target" || name === "formaction" || name === "action" || name === "autofocus" || name === "autoplay") return false;
    // El estilo propio y los atributos de dibujo (fill, filter, mask…) también pueden nombrar algo de fuera.
    if (name === "style" || (a.value.includes("(") && !WORDS.test(name) && !URLS.includes(name) && name !== "href")) a.value = css(a.value);
    if (name === "href" && !a.value.trim().startsWith("#")) {
      // Un enlace no lleva a ninguna parte desde aquí: queda escrito a dónde iba.
      const tag = n.tagName.toLowerCase();
      if (tag === "a" || tag === "area") {
        info.links++;
        return false;
      }
      // Dentro de un dibujo, solo lo que viene en el archivo.
      if (!inline(a.value)) need(a.value);
      return /^\s*data:image\//i.test(a.value);
    }
    if (URLS.includes(name)) {
      const parts = name.includes("srcset") ? a.value.split(/,\s+/).map((x) => x.trim().split(/\s+/)[0]) : [a.value];
      if (name !== "ping" && name !== "cite" && name !== "longdesc") for (const p of parts) need(p);
      return parts.every((p) => /^\s*data:/i.test(p));
    }
    return true;
  });
  if ((n.tagName === "a" || n.tagName === "area") && attr(n, "href") === undefined && attr(n, "data-linky-enlace") === undefined) n.attrs.push({ name: "data-linky-enlace", value: "" });
}

function detach(n: Any) {
  const p = "parentNode" in n ? (n.parentNode as { childNodes: Any[] } | null) : null;
  if (!p) return;
  const list = "content" in p ? (p as unknown as { content: { childNodes: Any[] } }).content.childNodes : p.childNodes;
  const i = list.indexOf(n);
  if (i >= 0) list.splice(i, 1);
}
function adopt(n: Any, to: El, start = false) {
  detach(n);
  (n as { parentNode: unknown }).parentNode = to;
  if (start) (to.childNodes as Any[]).unshift(n);
  else (to.childNodes as Any[]).push(n);
}
