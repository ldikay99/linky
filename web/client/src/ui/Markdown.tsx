/** Markdown del asistente: marked + DOMPurify (nada de HTML sin sanear llega al DOM). */
import DOMPurify from "dompurify";
import { Marked } from "marked";
import { memo, useEffect, useMemo, useRef } from "react";
import { LANG_ALIAS, codeBars, keepLang, tableToTsv } from "./codeBlocks";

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
    const label = pre.parentElement?.querySelector<HTMLElement>(".blk__lang");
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
  const html = useMemo(() => codeBars(sanitize(keepLang(md.parse(text, { async: false }) as string))), [text]);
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
        const box = btn?.closest(".blk");
        if (!btn || !box) return;
        let text = "";
        if (btn.dataset.copy === "table") {
          const rows = [...box.querySelectorAll("tr")].map((tr) => [...tr.querySelectorAll("th,td")].map((c) => c.textContent ?? ""));
          text = tableToTsv(rows);
        } else text = box.querySelector("pre code")?.textContent ?? "";
        const ok = await copyText(text);
        const label = btn.dataset.label ?? btn.getAttribute("aria-label") ?? "";
        btn.dataset.label = label;
        btn.classList.toggle("is-done", ok);
        btn.setAttribute("aria-label", ok ? "Copiado" : "No se pudo copiar");
        btn.title = ok ? "Copiado" : "No se pudo copiar";
        window.setTimeout(() => {
          btn.classList.remove("is-done");
          btn.setAttribute("aria-label", label);
          btn.title = label;
        }, 1600);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
