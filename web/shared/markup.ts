/**
 * Lee el marcado que trae un archivo ajeno (HTML de un correo, SVG, HTML dentro de un Markdown) sin dárselo al navegador: de un
 * solo paso, letra por letra, y entrega etiquetas y textos. No construye nada ni decide qué se permite: eso lo hace quien lo usa,
 * que arma su resultado desde cero con lo que tiene en su lista.
 */
export type Mark = { t: "text"; text: string } | { t: "open"; name: string; attrs: Array<[string, string]>; self: boolean } | { t: "close"; name: string };

/** Lo de adentro no es marcado: va hasta su cierre. */
const RAW_HTML = new Set(["script", "style", "title", "textarea", "xmp", "iframe", "noembed", "noframes"]);
const RAW_XML = new Set(["script", "style"]);

/** Las letras de Latin-1 por su nombre (de 160 a 255) y los signos que los correos usan. */
const LATIN = "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(" ");
const NAMED = new Map<string, string>([
  ...LATIN.map((n, i): [string, string] => [n, String.fromCharCode(160 + i)]),
  ["amp", "&"], ["lt", "<"], ["gt", ">"], ["quot", '"'], ["apos", "'"], ["ndash", "–"], ["mdash", "—"], ["lsquo", "‘"], ["rsquo", "’"], ["sbquo", "‚"], ["ldquo", "“"], ["rdquo", "”"], ["bdquo", "„"], ["bull", "•"], ["hellip", "…"], ["euro", "€"], ["trade", "™"], ["lsaquo", "‹"], ["rsaquo", "›"], ["larr", "←"], ["uarr", "↑"], ["rarr", "→"], ["darr", "↓"], ["harr", "↔"], ["minus", "−"], ["ne", "≠"], ["le", "≤"], ["ge", "≥"], ["asymp", "≈"], ["infin", "∞"], ["check", "✓"], ["dagger", "†"], ["permil", "‰"], ["OElig", "Œ"], ["oelig", "œ"], ["Scaron", "Š"], ["scaron", "š"], ["ensp", "\u2002"], ["emsp", "\u2003"], ["thinsp", "\u2009"], ["zwnj", "\u200c"], ["zwj", "\u200d"], ["lrm", "\u200e"], ["rlm", "\u200f"],
]);
/** Los números 128 a 159 son de Windows en los correos viejos. */
const WINDOWS = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

export function entities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,7}));?/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return (all.endsWith(";") ? NAMED.get(name) : undefined) ?? all;
    const n = hex ? parseInt(hex, 16) : Number(dec);
    if (n >= 128 && n < 160) return WINDOWS[n - 128];
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : "";
  });
}

const NAME = /[A-Za-z][^\s/>]*/y;
const ATTR = /[\s/]*([^\s=>/"'][^\s=>/]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
const at = (re: RegExp, s: string, i: number) => {
  re.lastIndex = i;
  return re.exec(s);
};

/** `xml`: respeta las mayúsculas, «/>» cierra siempre y las secciones CDATA son texto. */
export function* marks(src: string, xml = false): Generator<Mark> {
  const raw = xml ? RAW_XML : RAW_HTML;
  // Solo las letras de la A a la Z: con otras, en minúsculas el texto puede cambiar de largo y las posiciones no coincidirían.
  const lower = src.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  let i = 0;
  let text = "";
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt !== i) {
      text += entities(src.slice(i, lt < 0 ? src.length : lt));
      if (lt < 0) break;
      i = lt;
    }
    const next = src[i + 1];
    if (next === "!" || next === "?") {
      const [open, close] = src.startsWith("<!--", i) ? [4, "-->"] : src.startsWith("<![CDATA[", i) ? [9, "]]>"] : [2, ">"];
      let end = src.indexOf(close, i + open);
      // Un DOCTYPE con definiciones adentro: ninguna se usa, se salta entero.
      const inner = xml && open === 2 && end > 0 ? src.slice(i, end).indexOf("[") : -1;
      if (inner > 0) end = src.indexOf(">", src.indexOf("]", i + inner) + 1 || src.length);
      if (open === 9 && xml) text += src.slice(i + 9, end < 0 ? src.length : end);
      if (end < 0) break;
      i = end + close.length;
      continue;
    }
    const closing = next === "/";
    const named = at(NAME, src, i + (closing ? 2 : 1));
    if (!named) {
      text += "<";
      i++;
      continue;
    }
    if (text) {
      yield { t: "text", text };
      text = "";
    }
    const name = xml ? named[0] : named[0].toLowerCase();
    i = NAME.lastIndex;
    const attrs: Array<[string, string]> = [];
    for (let a = at(ATTR, src, i); a && a[0]; a = at(ATTR, src, i)) {
      i = ATTR.lastIndex;
      if (!closing && attrs.length < 100) attrs.push([xml ? a[1] : a[1].toLowerCase(), entities(a[2] ?? a[3] ?? a[4] ?? "")]);
    }
    const end = src.indexOf(">", i);
    if (end < 0) break; // una etiqueta que no termina no es una etiqueta
    const self = src[end - 1] === "/";
    i = end + 1;
    if (closing) {
      yield { t: "close", name };
      continue;
    }
    yield { t: "open", name, attrs, self };
    if (!raw.has(name) || (xml && self)) continue;
    const stop = lower.indexOf(`</${name.toLowerCase()}`, i);
    yield { t: "text", text: src.slice(i, stop < 0 ? src.length : stop) };
    if (stop < 0) break;
    i = stop;
  }
  if (text) yield { t: "text", text };
}

/** Las únicas direcciones a las que puede llevar un enlace. */
export const safeLink = (u: string | undefined): string | undefined => {
  const v = u?.trim() ?? "";
  return /^(https?:|mailto:)/i.test(v) ? v : undefined;
};

/** Las funciones de estilo que no pueden pedir nada afuera. Cualquier otra (`url`, `image-set`, `cross-fade`, `src`…) se rechaza. */
const CALLS = new Set("rgb rgba hsl hsla calc min max clamp inset rect polygon circle ellipse linear-gradient radial-gradient repeat minmax rotate scale scalex scaley translate translatex translatey matrix skewx skewy drop-shadow blur brightness contrast grayscale opacity".split(" "));
/** Un valor de estilo sin direcciones, sin reglas nuevas y solo con funciones conocidas. `own`: deja `url(#…)`, que es del mismo dibujo. */
export function safeCss(v: string, own = false): boolean {
  if (/[{}<>\\@]|\/\*/.test(v)) return false;
  for (let i = v.indexOf("("); i >= 0; i = v.indexOf("(", i + 1)) {
    const name = /[\w-]*$/.exec(v.slice(Math.max(0, i - 40), i))![0].toLowerCase();
    if (name && !CALLS.has(name) && !(own && name === "url" && /^\(\s*["']?#[\w.:-]+["']?\s*\)/.test(v.slice(i, i + 200)))) return false;
  }
  return true;
}
