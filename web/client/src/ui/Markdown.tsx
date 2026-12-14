/** Markdown del asistente: marked + DOMPurify (nada de HTML sin sanear llega al DOM). */
import DOMPurify from "dompurify";
import { Marked } from "marked";
import { memo, useEffect, useMemo, useRef } from "react";
import { LANG_ALIAS, codeBars, keepLang } from "./codeBlocks";

const md = new Marked({ gfm: true, breaks: true });

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer nofollow");
  }
});

export function sanitize(html: string, extra?: { allowImages?: boolean }) {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed", ...(extra?.allowImages ? [] : ["img"])],
    FORBID_ATTR: ["style", "class", "id"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i,
  });
}

/** Cada tabla va en una caja que se desplaza a lo ancho; la tabla llena la caja y solo se desplaza si no cabe. */
const boxTables = (html: string) => html.replace(/<table>/g, "<figure><table>").replace(/<\/table>/g, "</table></figure>");

/** Colores de código: highlight.js se carga solo la primera vez que un mensaje trae código. */
let hljsLoad: Promise<typeof import("highlight.js/lib/common").default> | null = null;
const loadHljs = () => (hljsLoad ??= import("highlight.js/lib/common").then((m) => m.default));

async function highlightIn(root: HTMLElement) {
  const blocks = [...root.querySelectorAll<HTMLElement>("pre > code:not([data-hl])")];
  if (!blocks.length) return;
  const hljs = await loadHljs();
  for (const code of blocks) {
    if (!code.isConnected || code.dataset.hl) continue;
    const pre = code.parentElement as HTMLElement;
    const asked = pre.dataset.lang ? (LANG_ALIAS[pre.dataset.lang] ?? pre.dataset.lang) : "";
    const text = code.textContent ?? "";
    const res = asked && hljs.getLanguage(asked) ? hljs.highlight(text, { language: asked, ignoreIllegals: true }) : hljs.highlightAuto(text);
    // La salida de highlight.js ya viene escapada; igual se sanea dejando solo <span class>.
    code.innerHTML = DOMPurify.sanitize(res.value, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"] });
    code.classList.add("hljs");
    code.dataset.hl = "1";
    const label = pre.parentElement?.querySelector<HTMLElement>(".code__lang");
    if (label && !pre.dataset.lang && res.language && (res.relevance ?? 0) >= 5) label.textContent = res.language;
  }
}

/** Copia con el portapapeles del navegador; sin contexto seguro (http en una VM), con el método antiguo. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* sigue con el método antiguo */
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const html = useMemo(() => codeBars(sanitize(keepLang(boxTables(md.parse(text, { async: false }) as string)))), [text]);
  const ref = useRef<HTMLDivElement>(null);
  // Se colorea al terminar de llegar la respuesta (mientras llega, el bloque cambia con cada trozo).
  useEffect(() => {
    if (!streaming && ref.current) void highlightIn(ref.current).catch(() => undefined);
  }, [html, streaming]);
  return (
    <div
      ref={ref}
      className={`md ${streaming ? "is-streaming" : ""}`}
      onClick={async (e) => {
        const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-copy]");
        const code = btn?.closest(".code")?.querySelector("pre code");
        if (!btn || !code) return;
        const ok = await copyText(code.textContent ?? "");
        btn.textContent = ok ? "Copiado" : "No se pudo copiar";
        btn.classList.toggle("is-done", ok);
        window.setTimeout(() => {
          btn.textContent = "Copiar";
          btn.classList.remove("is-done");
        }, 1600);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
