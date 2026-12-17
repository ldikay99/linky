/** Bloques del Markdown (código y tablas): lenguaje, barra con Copiar y alias de lenguajes (sin DOM, para poder probarlo). */
import { Marked } from "marked";
import { marks, safeLink } from "../../../shared/markup";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** El HTML que un Markdown puede traer: formato y tablas, sin atributos (solo el destino de un enlace y las celdas unidas). */
const INSIDE = new Set("a b strong i em u s del ins sub sup small mark kbd code samp br hr p div span blockquote pre ul ol li dl dt dd h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr td th caption details summary".split(" "));
const GONE = /^(script|style|title|textarea|xmp|iframe|noembed|noframes)$/;

/** Un trozo de HTML escrito dentro del Markdown, vuelto a escribir solo con lo permitido: nada más llega al navegador. */
export function safeHtml(raw: string): string {
  let out = "";
  let hide = false;
  for (const m of marks(raw)) {
    if (m.t === "text") {
      if (!hide) out += escape(m.text);
    } else if (m.t === "close") {
      hide = false;
      if (INSIDE.has(m.name)) out += `</${m.name}>`;
    } else if (GONE.test(m.name)) hide = true;
    else if (INSIDE.has(m.name)) {
      let tag = `<${m.name}`;
      for (const [k, v] of m.attrs) {
        if (k === "href" && m.name === "a" && safeLink(v)) tag += ` href="${escape(safeLink(v)!)}"`;
        else if (/^(col|row)span$/.test(k) && /^\d{1,3}$/.test(v)) tag += ` ${k}="${v}"`;
        else if (k === "open" && m.name === "details") tag += " open";
      }
      out += `${tag}>`;
    }
  }
  return out;
}

const md = new Marked({ gfm: true, breaks: true });
md.use({
  renderer: {
    html: ({ text }) => safeHtml(text),
    // Una imagen de internet avisa a quien la puso que alguien la miró.
    image: () => "",
    link({ href, tokens }) {
      const to = safeLink(href);
      const text = this.parser.parseInline(tokens);
      return to ? `<a href="${escape(to)}">${text}</a>` : text;
    },
  },
});
/** Markdown a HTML, sin nada que no esté en la lista. */
export const toHtml = (text: string) => md.parse(text, { async: false }) as string;

/** Nombre de lenguaje seguro (solo letras, números y + # . -): es lo único del bloque que se escribe fuera del saneado. */
const LANG_RE = /^[a-z0-9+#.-]{1,24}$/i;

/** Íconos de copiar y de copiado (los mismos trazos de `icons.tsx`). */
const svg = (body: string, cls: string) =>
  `<svg class="${cls}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
const ICON_COPY = svg('<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 5.5v-.2a1.8 1.8 0 0 0-1.8-1.8H6.3a1.8 1.8 0 0 0-1.8 1.8v7.4a1.8 1.8 0 0 0 1.8 1.8h.2"/>', "blk__ico blk__ico--copy");
const ICON_DONE = svg('<path d="m5 12.5 4.2 4.2L19 7"/>', "blk__ico blk__ico--done");

const bar = (label: string, what: "code" | "table") =>
  `<div class="blk__bar"><span class="blk__lang">${label}</span><button type="button" class="blk__copy" data-copy="${what}" aria-label="Copiar ${what === "code" ? "el código" : "la tabla"}" title="Copiar ${what === "code" ? "el código" : "la tabla"}">${ICON_COPY}${ICON_DONE}</button></div>`;

/** Antes de sanear: el lenguaje del bloque pasa de la clase (que el saneado quita) a `data-lang`. */
export const keepLang = (html: string) =>
  html.replace(/<pre><code class="language-([^"]+)">/g, (_all, lang: string) => (LANG_RE.test(lang) ? `<pre data-lang="${lang.toLowerCase()}"><code>` : "<pre><code>"));

/**
 * Después de sanear: cada bloque de código y cada tabla llevan su barra con el botón de copiar (marcado propio, fijo).
 * La tabla va en una caja que se desplaza a lo ancho; la tabla llena la caja y solo se desplaza si no cabe.
 */
export const codeBars = (html: string) =>
  html
    .replace(/<pre(?: data-lang="([a-z0-9+#.-]{1,24})")?>/g, (_all, lang?: string) => `<div class="blk blk--code">${bar(lang ?? "código", "code")}<pre${lang ? ` data-lang="${lang}"` : ""}>`)
    .replace(/<\/pre>/g, "</pre></div>")
    .replace(/<table>/g, `<div class="blk blk--table">${bar("tabla", "table")}<figure><table>`)
    .replace(/<\/table>/g, "</table></figure></div>");

/** Alias que el modelo suele usar y highlight.js conoce con otro nombre. */
export const LANG_ALIAS: Record<string, string> = {
  sh: "bash", shell: "bash", zsh: "bash", ps: "powershell", ps1: "powershell", yml: "yaml", js: "javascript", ts: "typescript",
  py: "python", "c#": "csharp", cs: "csharp", html: "xml", tsql: "sql", mssql: "sql", postgres: "sql", postgresql: "sql", mysql: "sql", plsql: "sql",
};

/** Una tabla como texto separado por tabulaciones: se pega en Excel o Sheets con sus columnas. */
export const tableToTsv = (rows: string[][]) => rows.map((r) => r.map((c) => c.replace(/\s+/g, " ").trim()).join("\t")).join("\n");
