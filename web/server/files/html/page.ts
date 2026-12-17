/**
 * Un HTML que subió la persona, preparado para verse dentro de Linky como es, sin nada que pueda ejecutar ni salir a internet. La
 * defensa de verdad es el marco y la política con que se sirve (pageRoutes.ts); aquí, además, se saca del archivo lo que podría abrir una
 * conexión aun bloqueada, y se anota qué le falta para decírselo a la persona. Corre en el hilo aislado.
 */
import { createHash } from "node:crypto";
import { serialize } from "parse5";
import type { PageInfo } from "../../../shared/fileView.ts";
import { all, attr, deckOf, first, isEl, isText, kidsOf, open, titleOf, walk, type Any, type El } from "./dom.ts";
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
  const doc = open(src);
  const missing = new Set<string>();
  const need = (u: string | undefined) => {
    if (u !== undefined && !inline(u)) missing.add(nameOf(u));
  };
  const deck = deckOf(doc);
  const info: PageInfo = { title: "", deck: deck && { kind: deck.kind, n: deck.slides.length }, scripts: 0, missing: [], missingMore: 0, links: 0, forms: 0, own: false };
  const t = first(doc, "title");
  info.title = (t ? kidsOf(t).filter(isText).map((x) => x.value).join("") : "").trim().slice(0, 200) || (deck ? titleOf(deck.slides[0]) : "");

  const css = (text: string) => {
    for (const m of text.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)|url\(\s*["']?([^"')]+)/gi)) need(m[1] ?? m[2]);
  };
  const drop: Any[] = [];
  deck?.slides.forEach((s, i) => s.attrs.push({ name: "data-linky-lamina", value: String(i) }));
  walk(doc, (n) => {
    if (!isEl(n)) return;
    const tag = n.tagName.toLowerCase();
    if (tag === "script") {
      const body = kidsOf(n).filter(isText).map((x) => x.value).join("");
      const type = attr(n, "type") ?? "";
      if (attr(n, "src") === undefined && `'sha256-${sha(body)}'` === trusted) {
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
      // Un estilo que viene dentro del archivo como data: sigue sirviendo.
      if (!(rel === "stylesheet" && /^\s*data:text\/css/i.test(attr(n, "href") ?? ""))) drop.push(n);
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
    if (tag === "style") css(kidsOf(n).filter(isText).map((x) => x.value).join(""));
    if (tag === "form") info.forms++;
    if (/^(?:input|select|textarea|button)$/.test(tag) && attr(n, "disabled") === undefined) n.attrs.push({ name: "disabled", value: "" });
    clean(n, need, css, info);
  });
  for (const n of drop) detach(n);

  const head = first(doc, "head");
  const body = first(doc, "body");
  if (head) {
    const extra = open(`<!doctype html><html><head><meta charset="utf-8">${deck && !info.own ? `<style>${PLAYER_CSS}</style>` : ""}</head>${deck && !info.own ? `<body><script>${PLAYER_JS}</script></body>` : ""}</html>`);
    for (const m of all(head, (e) => e.tagName === "meta" && attr(e, "charset") !== undefined)) detach(m);
    for (const x of kidsOf(first(extra, "head")!).slice()) adopt(x, head);
    if (deck && !info.own && body) for (const x of kidsOf(first(extra, "body")!).filter(isEl)) adopt(x, body);
    if (!all(head, (e) => e.tagName === "meta" && attr(e, "name") === "viewport").length) adopt(first(open('<meta name="viewport" content="width=device-width, initial-scale=1">'), "meta")!, head);
  }
  const list = [...missing];
  info.missing = list.slice(0, 12);
  info.missingMore = Math.max(0, list.length - 12);
  return { info, html: serialize(doc) };
}

function clean(n: El, need: (u?: string) => void, css: (t: string) => void, info: PageInfo) {
  n.attrs = n.attrs.filter((a) => {
    const name = a.name.toLowerCase();
    if (name.startsWith("on") || name === "srcdoc" || name === "nonce" || name === "target" || name === "formaction" || name === "action" || name === "autofocus" || name === "autoplay") return false;
    if (name === "style") css(a.value);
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
  if ((n.tagName === "a" || n.tagName === "area") && attr(n, "href") === undefined) n.attrs.push({ name: "data-linky-enlace", value: "" });
}

function detach(n: Any) {
  const p = "parentNode" in n ? (n.parentNode as { childNodes: Any[] } | null) : null;
  if (!p) return;
  const list = "content" in p ? (p as unknown as { content: { childNodes: Any[] } }).content.childNodes : p.childNodes;
  const i = list.indexOf(n);
  if (i >= 0) list.splice(i, 1);
}
function adopt(n: Any, to: El) {
  detach(n);
  (n as { parentNode: unknown }).parentNode = to;
  (to.childNodes as Any[]).push(n);
}
