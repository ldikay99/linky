/**
 * Lo común de los tres formatos de OpenDocument (texto, hoja y presentación): el paquete, los estilos sin repetir, el texto con sus
 * espacios y las figuras. Las gráficas y los diagramas van como imagen: OpenDocument los guarda como un documento dentro de otro, y
 * cada programa lo muestra distinto.
 */
import { strToU8, zipSync, type Zippable } from "fflate";
import { chartScene } from "../../../shared/chartScene.js";
import { fitDiagram, diagramAlt, diagramName, type DiagramIR } from "../../../shared/diagram/index.js";
import { diagramScene } from "../../../shared/diagram/scene.js";
import { CROPS, DOC_TEXT, chartAlt, parseInline, type ChartIR, type DocIR, type ImageIR, type Lang, type Theme } from "../../../shared/documents.js";
import { assetKey, convertImage, type Asset, type Assets } from "../images/index.js";
import { framed } from "../figures.js";
import { esc } from "../ooxml.js";
import { scenePng } from "../raster.js";

export type OdfKind = "odt" | "ods" | "odp";
export const ODF_MIME: Record<OdfKind, string> = {
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};
const O = "urn:oasis:names:tc:opendocument:xmlns:";
const NS = [
  ...["office", "style", "text", "table", "presentation"].map((n) => `xmlns:${n}="${O}${n}:1.0"`),
  `xmlns:draw="${O}drawing:1.0"`,
  `xmlns:number="${O}datastyle:1.0"`,
  `xmlns:meta="${O}meta:1.0"`,
  `xmlns:config="${O}config:1.0"`,
  `xmlns:manifest="${O}manifest:1.0"`,
  `xmlns:fo="${O}xsl-fo-compatible:1.0"`,
  `xmlns:svg="${O}svg-compatible:1.0"`,
  `xmlns:of="${O}of:1.2"`,
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
].join(" ");
const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';

export const pt = (n: number) => `${Math.round(n * 100) / 100}pt`;
export const locale = (l: Lang) => `fo:language="${l}" fo:country="${l === "es" ? "CO" : "US"}"`;

/** Un texto con lo que XML se comería: espacios seguidos, tabuladores y saltos de línea. */
export const textOf = (s: string) =>
  esc(s)
    .replace(/(^ | {2,}| $)/gm, (m) => (m.length === 1 ? '<text:s/>' : `<text:s text:c="${m.length}"/>`))
    .replace(/\t/g, "<text:tab/>")
    .replace(/\r?\n/g, "<text:line-break/>");

export type Ink = { b?: boolean; i?: boolean; color?: string; size?: number; font?: string };
export const ink = (o: Ink) =>
  `<style:text-properties${o.color ? ` fo:color="#${o.color}"` : ""}${o.size ? ` fo:font-size="${pt(o.size)}" style:font-size-asian="${pt(o.size)}" style:font-size-complex="${pt(o.size)}"` : ""}${o.font ? ` style:font-name="${esc(o.font)}" fo:font-family="${esc(o.font)}"` : ""}${o.b === undefined ? "" : ` fo:font-weight="${o.b ? "bold" : "normal"}" style:font-weight-asian="${o.b ? "bold" : "normal"}"`}${o.i ? ' fo:font-style="italic"' : ""}/>`;

/** Estilos automáticos: cada combinación se escribe una vez. Devuelve su nombre. */
export class Styles {
  private known = new Map<string, string>();
  private out: string[] = [];
  private seq = 0;
  add(family: string, props: string, o: { parent?: string; attrs?: string } = {}): string {
    const key = `${family}|${o.parent ?? ""}|${o.attrs ?? ""}|${props}`;
    let name = this.known.get(key);
    if (!name) {
      name = `A${++this.seq}`;
      this.known.set(key, name);
      this.out.push(`<style:style style:name="${name}" style:family="${family}"${o.parent ? ` style:parent-style-name="${o.parent}"` : ""}${o.attrs ? ` ${o.attrs}` : ""}>${props}</style:style>`);
    }
    return name;
  }
  /** Un estilo que no es `style:style` (números, listas): `make` recibe su nombre. */
  raw(key: string, make: (name: string) => string): string {
    let name = this.known.get(key);
    if (!name) {
      name = `A${++this.seq}`;
      this.known.set(key, name);
      // Los de números van antes que quien los usa.
      this.out.unshift(make(name));
    }
    return name;
  }
  xml = () => this.out.join("");
}

/** Texto con **negrita**, *cursiva* y enlaces. `base`: cómo va el resto. */
export function runs(text: string, styles: Styles, theme: Theme, base: Ink = {}): string {
  return parseInline(text)
    .map((r) => {
      const o: Ink = { ...base, ...(r.b ? { b: true } : {}), ...(r.i ? { i: true } : {}), ...(r.l ? { color: theme.accent } : {}) };
      const body = Object.keys(o).length ? `<text:span text:style-name="${styles.add("text", ink(o))}">${textOf(r.t)}</text:span>` : textOf(r.t);
      return r.l ? `<text:a xlink:type="simple" xlink:href="${esc(r.l)}">${body}</text:a>` : body;
    })
    .join("");
}

/** Las imágenes del archivo, cada una guardada una vez. */
export class Pictures {
  readonly files = new Map<string, Uint8Array>();
  private known = new Map<string, string>();
  private ids = 0;
  add(key: string, bytes: Uint8Array, type: "png" | "jpeg"): string {
    let name = this.known.get(key);
    if (!name) {
      name = `Pictures/imagen${this.known.size + 1}.${type === "jpeg" ? "jpg" : "png"}`;
      this.known.set(key, name);
      this.files.set(name, bytes);
    }
    return name;
  }
  /** Un marco con su imagen. `attrs`: dónde va y de qué tamaño. */
  frame(href: string, attrs: string, name: string, alt: string): string {
    return `<draw:frame draw:name="${esc(name)} ${++this.ids}" ${attrs}><draw:image xlink:href="${href}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${alt ? `<svg:desc>${esc(alt)}</svg:desc>` : ""}</draw:frame>`;
  }
  /** `title`: con su título adentro, para donde no hay otro lugar que lo diga. */
  chart(c: ChartIR, w: number, h: number, lang: Lang, o: { scale?: number; title?: Theme } = {}): { href: string; name: string; alt: string } {
    const scale = o.scale ?? 1;
    // La última etiqueta de un eje acostado se sale un poco de su área.
    const air = c.grafica === "barras" && !o.title ? 16 : 0;
    const scene = o.title ? framed(chartScene(c, w - 32, h - (c.titulo ? 57 : 32), lang), o.title, lang, c.titulo) : { ...chartScene(c, w / scale - air, h / scale, lang), width: w / scale };
    const png = scenePng(scene, 2.5 * scale);
    return { href: this.add(`g${this.known.size}`, png.bytes, "png"), name: DOC_TEXT[lang].chart, alt: chartAlt(c, lang) };
  }
  diagram(d: DiagramIR, room: { w: number; h: number }, theme: Theme, lang: Lang, grow = 1): { href: string; name: string; alt: string; w: number; h: number } {
    const { laid, w, h } = fitDiagram(d, room, { theme, lang, grow });
    const png = scenePng(diagramScene(laid));
    return { href: this.add(`d${this.known.size}`, png.bytes, "png"), name: diagramName(d.clase, lang), alt: diagramAlt(d, lang), w, h };
  }
  image(i: ImageIR, assets: Assets, lang: Lang, cut?: string): { href: string; name: string; alt: string } | null {
    const key = cutKey(i, cut);
    const a = assets.get(key) ?? assets.get(assetKey(i.archivo));
    return a ? { href: this.add(key, a.bytes, a.type), name: lang === "es" ? "Imagen" : "Picture", alt: i.alt ?? i.pie ?? "" } : null;
  }
}

/** Una imagen recortada se guarda ya recortada: el recorte de OpenDocument depende de la densidad de la imagen y cambia según el programa. */
const cutKey = (i: ImageIR, cut?: string) => (cut || i.recorte ? `${assetKey(i.archivo)}|${cut ?? i.recorte}` : assetKey(i.archivo));
export async function withCrops(assets: Assets, list: Array<{ image: ImageIR; ratio?: number }>): Promise<Assets> {
  const out: Assets = new Map<string, Asset>(assets);
  for (const { image: i, ratio } of list) {
    const key = cutKey(i, ratio ? ratio.toFixed(3) : undefined);
    const a = assets.get(assetKey(i.archivo));
    if (!a || out.has(key)) continue;
    const round = i.recorte === "circulo";
    const type = a.type === "jpeg" && !round ? "jpeg" : "png";
    out.set(key, { ...(await convertImage(a.bytes, "imagen", { to: type, ratio: ratio ?? CROPS[i.recorte!], round })), type });
  }
  return out;
}

const pageStyle = "style:page-layout";
export type Parts = { styles: string; auto: Styles; body: string; /** Estilos de la página y su diseño. */ master: string; pageLayout: string; settings?: string; media: Pictures };

export function packOdf(kind: OdfKind, doc: DocIR, p: Parts, created: Date): Buffer {
  const font = doc.tema.font;
  const faces = `<office:font-face-decls><style:font-face style:name="${esc(font)}" svg:font-family="'${esc(font)}'"/></office:font-face-decls>`;
  const when = created.toISOString().slice(0, 19);
  const body = { odt: "text", ods: "spreadsheet", odp: "presentation" }[kind];
  const files: Array<[string, string | Uint8Array, string]> = [
    ["content.xml", `${XML}<office:document-content ${NS} office:version="1.3">${faces}<office:automatic-styles>${p.auto.xml()}</office:automatic-styles><office:body><office:${body}>${p.body}</office:${body}></office:body></office:document-content>`, "text/xml"],
    ["styles.xml", `${XML}<office:document-styles ${NS} office:version="1.3">${faces}<office:styles>${p.styles}</office:styles><office:automatic-styles>${p.pageLayout}</office:automatic-styles><office:master-styles>${p.master}</office:master-styles></office:document-styles>`, "text/xml"],
    ["meta.xml", `${XML}<office:document-meta ${NS} office:version="1.3"><office:meta><dc:title>${esc(doc.titulo)}</dc:title><meta:initial-creator>${esc(doc.autor)}</meta:initial-creator><dc:creator>${esc(doc.autor)}</dc:creator><meta:creation-date>${when}</meta:creation-date><dc:date>${when}</dc:date><dc:language>${doc.idioma === "es" ? "es-CO" : "en-US"}</dc:language></office:meta></office:document-meta>`, "text/xml"],
    ...(p.settings ? [["settings.xml", `${XML}<office:document-settings ${NS} office:version="1.3"><office:settings>${p.settings}</office:settings></office:document-settings>`, "text/xml"] as [string, string, string]] : []),
    ...[...p.media.files].map(([n, b]): [string, Uint8Array, string] => [n, b, n.endsWith(".png") ? "image/png" : "image/jpeg"]),
  ];
  const manifest = `${XML}<manifest:manifest xmlns:manifest="${O}manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${ODF_MIME[kind]}"/>${files.map(([n, , t]) => `<manifest:file-entry manifest:full-path="${n}" manifest:media-type="${t}"/>`).join("")}</manifest:manifest>`;
  // «mimetype» va primero y sin comprimir: así lo reconocen los programas sin abrirlo.
  const entries: Zippable = { mimetype: [strToU8(ODF_MIME[kind]), { level: 0, mtime: created }] };
  for (const [n, b] of [...files, ["META-INF/manifest.xml", manifest, ""] as [string, string, string]]) entries[n] = [typeof b === "string" ? strToU8(b) : b, { level: /^Pictures/.test(n) ? 0 : 6, mtime: created }];
  return Buffer.from(zipSync(entries));
}

export const pageLayout = (name: string, w: number, h: number, m: { top: number; side: number; bottom: number }, more = "") =>
  `<${pageStyle} style:name="${name}"><style:page-layout-properties fo:page-width="${pt(w)}" fo:page-height="${pt(h)}" style:print-orientation="${w > h ? "landscape" : "portrait"}" fo:margin-top="${pt(m.top)}" fo:margin-bottom="${pt(m.bottom)}" fo:margin-left="${pt(m.side)}" fo:margin-right="${pt(m.side)}"/>${more}</${pageStyle}>`;
