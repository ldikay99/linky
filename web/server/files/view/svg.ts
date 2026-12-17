/**
 * Un SVG vuelto a escribir solo con lo que dibuja: formas, textos, degradados, recortes y filtros. Sin scripts, sin manejadores
 * `on…`, sin HTML adentro, sin animaciones (pueden cambiar una dirección) y sin nada que pida otro archivo: la única dirección
 * que queda es a una pieza del mismo dibujo. El resultado es XML escrito aquí, con todo escapado.
 */
import { marks, safeCss } from "../../../shared/markup.ts";

const TAGS = new Set("svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc image linearGradient radialGradient stop pattern clipPath mask marker switch filter feBlend feColorMatrix feComponentTransfer feFuncR feFuncG feFuncB feFuncA feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence".split(" "));
const ATTRS = new Set("id class style d x y x1 y1 x2 y2 cx cy r rx ry fx fy fr dx dy width height points rotate pathLength textLength lengthAdjust viewBox preserveAspectRatio version transform opacity display visibility overflow color fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit vector-effect paint-order clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits mask-type marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod patternUnits patternContentUnits patternTransform filter filterUnits primitiveUnits flood-color flood-opacity lighting-color color-interpolation color-interpolation-filters in in2 result type values mode operator k1 k2 k3 k4 stdDeviation tableValues slope intercept amplitude exponent scale xChannelSelector yChannelSelector radius baseFrequency numOctaves seed stitchTiles surfaceScale specularConstant specularExponent diffuseConstant limitingConeAngle pointsAtX pointsAtY pointsAtZ z azimuth elevation order kernelMatrix divisor bias targetX targetY edgeMode preserveAlpha font font-family font-size font-weight font-style font-variant font-stretch letter-spacing word-spacing text-anchor text-decoration dominant-baseline alignment-baseline baseline-shift writing-mode direction unicode-bidi startOffset method spacing role aria-label aria-hidden lang xml:space mix-blend-mode isolation shape-rendering text-rendering image-rendering".split(" "));
const LINKS = new Set("use textPath linearGradient radialGradient pattern filter".split(" "));
const PICTURE = /^\s*data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_DEPTH = 500;

const esc = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const rules = (css: string) =>
  css
    .split(";")
    .filter((r) => /^\s*-?[a-z][a-z-]*\s*:/i.test(r) && !/^\s*(behavior|-moz-binding|src)\s*:/i.test(r) && safeCss(r, true))
    .join(";");

/** Una hoja de estilos: solo reglas sencillas (nada de `@import` ni fuentes de afuera). */
function sheet(css: string): string {
  let out = "";
  const bare = css
    .replace(/<!\[CDATA\[|\]\]>|<!--|-->/g, "")
    .split("/*")
    .map((p, i) => (!i ? p : p.includes("*/") ? p.slice(p.indexOf("*/") + 2) : ""))
    .join(" ");
  for (const part of bare.split("}")) {
    const i = part.indexOf("{");
    // Una orden suelta (`@import …;`) se va; la regla que le sigue se queda.
    const who = part.slice(part.lastIndexOf(";", i) + 1, i).trim();
    if (i > 0 && who.length < 2000 && /^[\w\s.,#:()>+~*[\]="'-]+$/.test(who)) out += `${who}{${rules(part.slice(i + 1))}}`;
  }
  return out;
}

/** null si no es un SVG. */
export function cleanSvg(src: string): string | null {
  let out = "";
  let skip: { name: string; depth: number } | null = null;
  let styling = false;
  /** Abiertas: si la etiqueta se escribió, hay que cerrarla. */
  const open: Array<{ name: string; wrote: boolean }> = [];
  for (const m of marks(src, true)) {
    if (m.t === "text") {
      if (styling) out += `<style>${esc(sheet(m.text))}</style>`;
      else if (!skip && open.length) out += esc(m.text);
      continue;
    }
    const name = m.name.replace(/^svg:/, "");
    if (skip) {
      if (m.t === "close" && name === skip.name && !--skip.depth) skip = null;
      else if (m.t === "open" && name === skip.name && !m.self) skip.depth++;
      continue;
    }
    if (m.t === "close") {
      styling = false;
      const i = open.findLastIndex((o) => o.name === name);
      if (i < 0) continue;
      for (let j = open.length - 1; j >= i; j--) if (open[j].wrote) out += `</${open[j].name}>`;
      open.length = i;
      if (!i) break; // lo que siga al dibujo no es del dibujo
      continue;
    }
    if (!open.length && name !== "svg") return null;
    if (name === "style") {
      styling = !m.self;
      continue;
    }
    // Un enlace se queda sin enlace, con su dibujo.
    if (name === "a") {
      if (!m.self) open.push({ name, wrote: false });
      continue;
    }
    if (!TAGS.has(name) || open.length > MAX_DEPTH) {
      if (!m.self) skip = { name, depth: 1 };
      continue;
    }
    let tag = `<${name}`;
    if (!open.length) tag += ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
    const seen = new Set<string>();
    for (const [k, v] of m.attrs) {
      if (seen.has(k)) continue;
      seen.add(k);
      if (k === "href" || k === "xlink:href") {
        if (name === "image" ? PICTURE.test(v) : LINKS.has(name) && /^\s*#[^\s]+\s*$/.test(v)) tag += ` ${k}="${esc(v.trim())}"`;
      } else if (k === "style") tag += ` style="${esc(rules(v))}"`;
      // En un atributo de texto libre (id, nombre) los paréntesis no llaman a nada.
      else if (ATTRS.has(k) && (/^(id|class|aria-label|d|points|transform|gradientTransform|patternTransform|font-family|result|in|in2|role|lang)$/.test(k) || safeCss(v, true))) tag += ` ${k}="${esc(v)}"`;
    }
    out += tag + (m.self ? "/>" : ">");
    if (m.self && !open.length) break;
    if (!m.self) open.push({ name, wrote: true });
  }
  for (const o of open.reverse()) if (o.wrote) out += `</${o.name}>`;
  return out || null;
}
