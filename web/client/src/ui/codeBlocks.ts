/** Bloques de código del Markdown: lenguaje, barra con Copiar y alias de lenguajes (sin DOM, para poder probarlo). */

/** Nombre de lenguaje seguro (solo letras, números y + # . -): es lo único del bloque que se escribe fuera del saneado. */
const LANG_RE = /^[a-z0-9+#.-]{1,24}$/i;

/** Antes de sanear: el lenguaje del bloque pasa de la clase (que el saneado quita) a `data-lang`. */
export const keepLang = (html: string) =>
  html.replace(/<pre><code class="language-([^"]+)">/g, (_all, lang: string) => (LANG_RE.test(lang) ? `<pre data-lang="${lang.toLowerCase()}"><code>` : "<pre><code>"));

/** Después de sanear: cada bloque de código lleva su barra con el lenguaje y el botón de copiar (marcado propio, fijo). */
export const codeBars = (html: string) =>
  html
    .replace(/<pre(?: data-lang="([a-z0-9+#.-]{1,24})")?>/g, (_all, lang?: string) =>
      `<div class="code"><div class="code__bar"><span class="code__lang">${lang ?? "código"}</span><button type="button" class="code__copy" data-copy>Copiar</button></div><pre${lang ? ` data-lang="${lang}"` : ""}>`,
    )
    .replace(/<\/pre>/g, "</pre></div>");

/** Alias que el modelo suele usar y highlight.js conoce con otro nombre. */
export const LANG_ALIAS: Record<string, string> = {
  sh: "bash", shell: "bash", zsh: "bash", ps: "powershell", ps1: "powershell", yml: "yaml", js: "javascript", ts: "typescript",
  py: "python", "c#": "csharp", cs: "csharp", html: "xml", tsql: "sql", mssql: "sql", postgres: "sql", postgresql: "sql", mysql: "sql", plsql: "sql",
};
