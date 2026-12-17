/**
 * Todo lo que otra persona puede llegar a leer de una escritura, para revisarlo antes de que salga: el texto y también lo que va en
 * atributos, comentarios, enlaces, notas, textos alternativos y nombres de archivos, columnas y hojas. Cada cosa en claro: sin
 * entidades, sin letras partidas por etiquetas y sin caracteres invisibles. Lo técnico (ids, huellas, rutas, estilos) queda por fuera por su
 * forma, nunca por el nombre del campo: un campo llamado «id» también puede llevar una frase.
 */
import { parseFragment, type DefaultTreeAdapterTypes as T } from "parse5";

/** Una etiqueta de formato bien escrita. Lo demás entre «<» y «>» puede ser texto que alguien escribió a mano. */
const FORMATO = /<!--[\s\S]*?-->|<\/?(?:p|div|br|span|ul|ol|li|b|strong|i|em|u|s|a|h[1-6]|table|thead|tbody|tr|td|th|img|code|pre|blockquote|hr|figure|figcaption|section|article|sub|sup|small|mark|input|meta)(?:\s+[\w:-]+(?:=(?:"[^"]*"|'[^']*'|[^\s>"']+))?)*\s*\/?>/gi;
/** Dentro de una frase: no separan palabras. */
const SEGUIDAS = new Set(["span", "b", "strong", "i", "em", "u", "s", "a", "code", "sub", "sup", "small", "mark", "font", "label", "abbr", "wbr", "ins", "del", "q", "kbd"]);
const SIN_LECTURA = new Set(["class", "id", "style", "width", "height", "colspan", "rowspan", "target", "rel", "type", "for"]);
const CONOCIDAS = new Set([...SEGUIDAS, "p", "div", "br", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "td", "th", "img", "pre", "blockquote", "hr", "figure", "figcaption", "section", "article", "input", "meta"]);

const claro = (s: string) => s.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();

/** Un nombre de archivo o una dirección que dice una frase: «te-espero-afuera.png» → «te espero afuera». Vacío si no la dice. */
function frasesDe(s: string): string[] {
  if (/^data:/i.test(s)) return [];
  return s
    .replace(/^[a-z][a-z0-9+.-]*:(?:\/\/[^/?#]*)?/i, "")
    .split(/[/\\?&=#;]+/)
    .flatMap((parte) => {
      let t = parte;
      try {
        t = decodeURIComponent(parte);
      } catch {
        /* un «%» suelto: se queda como está */
      }
      const palabras = t
        .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
        .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
        .split(/[-_.+,~\s]+/)
        .filter((w) => /^\p{L}+$/u.test(w));
      return palabras.length >= 3 ? [palabras.join(" ")] : [];
    });
}

/** Una sola pieza sin espacios que no es una palabra: dirección, correo, huella, fecha, campo o nombre de archivo. */
const PIEZA = /^(?:[a-z][a-z0-9+.-]*:\S+|\S+@\S+\.\S+|[0-9a-f-]{16,}|\d{4}-\d{2}-\d{2}\S*|\S*[_./\\]\S*|\S*\d\S*)$/i;
const RUTA = /^(?:[a-z]:[\\/]|\/(?:data|home|tmp|var|usr)\/)/i;
const CAMPO = /^(?:System|Microsoft|Custom)\.[\w.]+$/;

export function textoDe(...valores: unknown[]): string {
  const out = new Set<string>();
  const anotar = (crudo: string) => {
    const t = claro(crudo);
    if (t.length < 3 || RUTA.test(t) || CAMPO.test(t)) return;
    if (/\s/.test(t) || !PIEZA.test(t)) {
      if (/\p{L}{2}/u.test(t)) out.add(t);
    }
    if (!/\s/.test(t)) for (const f of frasesDe(t)) out.add(f);
  };

  /** Lo que muestra un HTML y lo que guarda sin mostrarlo a primera vista. */
  function html(s: string): void {
    let corrido = "";
    const aparte: string[] = [];
    const pila: Array<T.ChildNode | string> = [...parseFragment(s).childNodes].reverse();
    while (pila.length) {
      const n = pila.pop()!;
      if (typeof n === "string") corrido += n;
      else if (n.nodeName === "#text") corrido += (n as T.TextNode).value;
      else if (n.nodeName === "#comment") aparte.push((n as T.CommentNode).data);
      else if ("tagName" in n) {
        const sep = SEGUIDAS.has(n.tagName) ? "" : " ";
        corrido += sep;
        for (const a of n.attrs) if (!SIN_LECTURA.has(a.name)) aparte.push(a.value || (CONOCIDAS.has(n.tagName) ? "" : a.name));
        const hijos = n.nodeName === "template" ? (n as T.Template).content.childNodes : n.childNodes;
        pila.push(sep, ...[...hijos].reverse());
      }
    }
    anotar(corrido);
    aparte.forEach(anotar);
  }

  const add = (v: unknown): void => {
    if (typeof v === "string") {
      if (!/[<&]/.test(v)) return anotar(v);
      html(v);
      // «<algo así>» escrito a mano: en Ripor, el chat o un documento se lee tal cual.
      const resto = v.replace(FORMATO, " ");
      if (resto.includes("<")) anotar(resto);
    } else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        // El nombre de una columna también se lee; el de un campo técnico no tiene espacios.
        if (/\s/.test(k.trim())) anotar(k);
        add(x);
      }
    }
  };
  valores.forEach(add);
  return [...out].join("\n");
}
