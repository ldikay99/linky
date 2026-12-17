/**
 * La hoja de estilos de una página ajena, sin nada que pida algo de fuera. Se lee por piezas, como un navegador (comentarios, textos,
 * escapes), y solo quedan las funciones conocidas: una que no esté en la lista pierde su nombre y el navegador descarta esa regla.
 */
const FUNCTIONS = new Set(
  (
    "rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark linear-gradient radial-gradient conic-gradient repeating-linear-gradient repeating-radial-gradient repeating-conic-gradient -webkit-linear-gradient -webkit-radial-gradient -webkit-gradient -moz-linear-gradient -moz-radial-gradient from to color-stop " +
    "calc min max clamp round mod rem abs sign sin cos tan pow sqrt var env counter counters symbols " +
    "translate translatex translatey translatez translate3d scale scalex scaley scalez scale3d rotate rotatex rotatey rotatez rotate3d skew skewx skewy matrix matrix3d perspective " +
    "cubic-bezier steps linear blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia circle ellipse inset polygon path rect xywh repeat minmax fit-content format local tech anchor anchor-size view scroll " +
    "not is where has matches any nth-child nth-last-child nth-of-type nth-last-of-type lang dir host host-context slotted part cue highlight state supports selector layer and or only media style -webkit-any -moz-any stylistic styleset character-variant swash ornaments annotation"
  ).split(" "),
);
const NAME = /[-\w\u0080-￿\\]/;

/** Un nombre con sus escapes resueltos: «u\72 l» es «url». */
const plain = (s: string) => s.replace(/\\(?:([0-9a-f]{1,6})\s?|([\s\S]))/gi, (_, h: string | undefined, c: string | undefined) => (h ? String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(h, 16)) || 0xfffd) : (c ?? ""))).toLowerCase();
/** Una dirección que no sale del archivo. */
const own = (u: string) => /^\s*(?:#|data:(?:image|font|application\/(?:x-)?font|application\/vnd\.ms-fontobject|application\/octet-stream)[\w.+/-]*[;,])/i.test(u);

export function cleanCss(raw: string, need: (url: string) => void = () => undefined): string {
  const src = raw.replace(/<!--|-->/g, " ");
  const out: string[] = [];
  const n = src.length;
  let i = 0;
  /** Cuántos paréntesis faltan para salir de una función que recibe direcciones escritas como texto. */
  const inside: boolean[] = [];
  /** Cuánto ocupa lo que sigue. Un escape en hexadecimal se lleva también el espacio que lo cierra: «\\75 rl» es «url». */
  const step = (): number => {
    if (src[i] !== "\\") return 1;
    const hex = /^[0-9a-f]{1,6}(?:\r\n|\s)?/i.exec(src.slice(i + 1, i + 9));
    return hex ? 1 + hex[0].length : 2;
  };
  const string = (): string => {
    const q = src[i];
    const from = i++;
    while (i < n && src[i] !== q && src[i] !== "\n") i += step();
    if (src[i] === q) i++;
    return src.slice(from, Math.min(i, n));
  };
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      out.push(" ");
    } else if (c === '"' || c === "'") {
      const s = string();
      const body = plain(s.slice(1, -1));
      if (inside.includes(true) && !own(body)) {
        need(s.slice(1, -1));
        out.push('"data:,"');
        // Un «<» escrito así dice lo mismo y no puede cerrar la etiqueta de estilo.
      } else out.push(s.replace(/</g, "\\3c "));
    } else if (c === "@") {
      const from = i++;
      while (i < n && NAME.test(src[i])) i += step();
      const name = plain(src.slice(from + 1, i));
      if (name !== "import" && name !== "charset" && name !== "namespace") {
        out.push(src.slice(from, i));
        continue;
      }
      // Otra hoja de estilos: se quita la orden entera.
      const start = i;
      while (i < n && src[i] !== ";" && src[i] !== "{" && src[i] !== "}") {
        if (src[i] === '"' || src[i] === "'") string();
        else if (src[i] === "(") {
          const end = src.indexOf(")", i);
          i = end < 0 ? n : end + 1;
        } else i++;
      }
      const url = /(?:url\(\s*)?["']?([^"')\s;]+)/i.exec(src.slice(start, i).trim())?.[1];
      if (name === "import" && url) need(url);
      if (src[i] === ";") i++;
    } else if (NAME.test(c)) {
      const from = i;
      while (i < n && NAME.test(src[i])) i += step();
      i = Math.min(i, n);
      const raw = src.slice(from, i);
      if (src[i] !== "(") {
        out.push(raw);
        continue;
      }
      const name = plain(raw);
      i++;
      if (name === "url" || name === "url-prefix" || name === "domain") {
        while (i < n && /\s/.test(src[i])) i++;
        let url: string;
        if (src[i] === '"' || src[i] === "'") {
          url = string().slice(1, -1);
          const end = src.indexOf(")", i);
          i = end < 0 ? n : end + 1;
        } else {
          const start = i;
          while (i < n && src[i] !== ")") i += step();
          url = src.slice(start, i).trim();
          i++;
        }
        if (own(plain(url)) && !/["'()\\<]/.test(url)) out.push(`url("${url}")`);
        else {
          need(url);
          out.push('url("data:,")');
        }
      } else {
        const known = FUNCTIONS.has(name);
        // image-set("…"), image("…") y src("…") reciben la dirección como texto.
        const asks = /^(?:-webkit-|-moz-)?(?:image-set|image|cross-fade|src|element|paint)$/.test(name);
        out.push(known ? `${raw}(` : asks && /image-set|cross-fade/.test(name) ? `${raw}(` : "x-no(");
        inside.push(asks);
      }
    } else {
      if (c === "(") inside.push(false);
      if (c === ")") inside.pop();
      // Dentro de una etiqueta de estilo, «<» solo puede servir para cerrarla antes de tiempo.
      if (c !== "<") out.push(c);
      i++;
    }
  }
  return out.join("");
}
