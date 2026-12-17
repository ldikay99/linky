/**
 * Word (.docx): portada opcional, títulos, párrafos con negrita, cursiva y enlaces, listas, tablas legibles y gráficas nativas
 * (editables con «Editar datos»). Los colores y la letra son los del documento (DocIR.tema). Las tablas repiten su encabezado
 * en cada página, no parten una fila entre dos páginas y, si caben, se quedan juntas.
 * `scale` encoge letra y espacios para que el contenido quepa en las páginas pedidas (ver pages.ts).
 */
import { diagramAlt, fitDiagram, type DiagramIR } from "../../shared/diagram/index.js";
import { DOC_TEXT, SIGN, chartAlt, formatValue, imageBox, parseInline, type BlockIR, type ChartIR, type DocIR, type ImageIR, type Lang, type SignerIR, type TableIR, type Theme } from "../../shared/documents.js";
import { chartXml } from "./chartXml.js";
import { chartWorkbook } from "./excel.js";
import { assetKey, type Assets } from "./images/index.js";
import { chartBox, columnShares, figureRoom, pageOf, signRows, tableSize } from "./layout.js";
import { diagramGroup, pictureFill } from "./officeShapes.js";
import { CT, NS, REL, XML, appPropsXml, breathe, contentTypesXml, corePropsXml, embedSpec, emu, esc, relsXml, zipAsync, type Files, type Rel } from "./ooxml.js";

const W = `xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${NS.a}" xmlns:c="${NS.c}" xmlns:pic="${NS.pic}" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`;
const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

type RunOpts = { b?: boolean; i?: boolean; color?: string; sz?: number };

/** Las propiedades de un texto, en el orden que el esquema pide. */
const rPr = (o: RunOpts & { link?: boolean }) => {
  const x = `${o.b ? "<w:b/><w:bCs/>" : ""}${o.i ? "<w:i/><w:iCs/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.sz ? `<w:sz w:val="${o.sz}"/><w:szCs w:val="${o.sz}"/>` : ""}${o.link ? '<w:u w:val="single"/>' : ""}`;
  return x ? `<w:rPr>${x}</w:rPr>` : "";
};

const para = (style: string | null, inner: string, ppr = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${ppr}</w:pPr>${inner}</w:p>`;
const JC = { izquierda: "left", centro: "center", derecha: "right", justificado: "both" } as const;

/** Un salto de página va en el párrafo que sigue: un párrafo solo con el salto dejaría un renglón vacío arriba de la página. */
function joinBreaks(body: string[]): string {
  let out = "";
  let pending = false;
  for (const x of body) {
    if (x === BREAK) {
      if (pending) out += BREAK;
      pending = true;
      continue;
    }
    if (!x) continue;
    const at = pending ? /^<w:p><w:pPr>(?:<w:pStyle [^>]*\/>)?(?:<w:keepNext\/>)?(?:<w:keepLines\/>)?/.exec(x)?.[0] : "";
    out += !pending ? x : at ? `${at}<w:pageBreakBefore/>${x.slice(at.length)}` : BREAK + x;
    pending = false;
  }
  return pending ? out + BREAK : out;
}

/** El armado de un documento: sus colores, su escala y las partes que va sumando (relaciones, gráficas, listas numeradas). */
class Writer {
  readonly lang: Lang;
  readonly theme: Theme;
  readonly page: ReturnType<typeof pageOf>;
  readonly rels: Rel[] = [
    { id: "rIdStyles", type: REL.styles, target: "styles.xml" },
    { id: "rIdNumbering", type: REL.numbering, target: "numbering.xml" },
    { id: "rIdSettings", type: REL.settings, target: "settings.xml" },
    { id: "rIdFooter", type: REL.footer, target: "footer1.xml" },
  ];
  readonly charts: ChartIR[] = [];
  /** Imágenes usadas: cada una se guarda una vez aunque aparezca en varios lugares. */
  readonly media = new Map<string, { rid: string; file: string; bytes: Buffer }>();
  private links = new Map<string, string>();
  private ids = 0;
  ordered = 0;

  constructor(
    readonly doc: DocIR,
    readonly scale: number,
    readonly assets: Assets,
  ) {
    this.lang = doc.idioma;
    this.theme = doc.tema;
    this.page = pageOf(doc);
  }

  /** Medias unidades de punto a la escala del documento. */
  sz = (n: number) => Math.round(n * this.scale);
  /** Espacios (veintavos de punto): se encogen un poco más que la letra. */
  sp = (n: number) => Math.round(n * this.scale ** 1.6);

  private link(url: string): string {
    let id = this.links.get(url);
    if (!id) {
      id = `rIdLink${this.links.size + 1}`;
      this.links.set(url, id);
      this.rels.push({ id, type: REL.hyperlink, target: url, external: true });
    }
    return id;
  }

  /** Un texto en pedazos con su formato; los saltos de línea del texto pasan a saltos de Word. */
  runs(text: string, base: RunOpts = {}): string {
    return parseInline(text)
      .map((r) => {
        const props = rPr({ ...base, b: base.b || r.b, i: base.i || r.i, ...(r.l ? { color: this.theme.accent, link: true } : {}) });
        const body = r.t
          .split("\n")
          .map((line, k) => `<w:r>${props}${k ? "<w:br/>" : ""}<w:t xml:space="preserve">${esc(line)}</w:t></w:r>`)
          .join("");
        return r.l ? `<w:hyperlink r:id="${this.link(r.l)}">${body}</w:hyperlink>` : body;
      })
      .join("");
  }

  table(t: TableIR): string {
    const { theme, lang } = this;
    const total = this.page.textTwips;
    const widths = columnShares(t, lang, this.page.textW).map((x) => Math.round(total * x));
    widths[widths.length - 1] += total - widths.reduce((a, b) => a + b, 0);
    const size = tableSize(t);
    const sz = size === 10 ? undefined : this.sz(size * 2);
    const compact = t.filas.length <= 14;
    const jc = (a: string) => (a === "derecha" ? "right" : a === "centro" ? "center" : "left");
    const cell = (text: string, j: number, o: { head?: boolean; fill?: string; bold?: boolean; top?: boolean; keep: boolean }) => {
      const shade = o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : "";
      const borders = o.top ? `<w:tcBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="${theme.ink}"/></w:tcBorders>` : "";
      return (
        `<w:tc><w:tcPr><w:tcW w:w="${widths[j]}" w:type="dxa"/>${borders}${shade}<w:vAlign w:val="center"/></w:tcPr>` +
        para("TableText", this.runs(text, { b: o.head || o.bold, color: o.head ? theme.headInk : undefined, sz }), `${o.keep ? "<w:keepNext/>" : ""}<w:jc w:val="${jc(t.columnas[j].alinear)}"/>`) +
        "</w:tc>"
      );
    };
    const head = `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${t.columnas.map((c, j) => cell(c.titulo, j, { head: true, fill: theme.head, keep: true })).join("")}</w:tr>`;
    const body = t.filas
      .map((r, i) => {
        const sum = t.totales && i === t.filas.length - 1;
        const keep = compact ? i < t.filas.length - 1 : i < 1;
        const fill = sum || i % 2 === 1 ? theme.zebra : undefined;
        return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${t.columnas.map((c, j) => cell(formatValue(r[j] ?? null, c.formato, c.decimales, lang), j, { fill, bold: sum, top: sum, keep })).join("")}</w:tr>`;
      })
      .join("");
    const line = (name: string, color: string, w: number) => `<w:${name} w:val="single" w:sz="${w}" w:space="0" w:color="${color}"/>`;
    const [v, h] = [this.sp(55), size < 9 ? 60 : 100];
    return (
      `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:tblBorders>${line("top", theme.head, 8)}${line("bottom", theme.head, 8)}${line("insideH", theme.lineSoft, 4)}</w:tblBorders>` +
      `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="${v}" w:type="dxa"/><w:left w:w="${h}" w:type="dxa"/><w:bottom w:w="${v}" w:type="dxa"/><w:right w:w="${h}" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
      `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${head}${body}</w:tbl>`
    );
  }

  chart(c: ChartIR): string {
    this.charts.push(c);
    const id = ++this.ids;
    const box = chartBox(c, this.page, this.scale);
    const name = `${DOC_TEXT[this.lang].chart} ${id}`;
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${emu(box.w / 72)}" cy="${emu(box.h / 72)}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="${esc(name)}" descr="${esc(chartAlt(c, this.lang))}"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${NS.c}"><c:chart r:id="rIdChart${this.charts.length}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  /** Un dibujo en su renglón, o a un lado con el texto corriendo junto a él. */
  private drawing(box: { w: number; h: number }, name: string, alt: string, graphic: (id: number) => string, side?: "izquierda" | "derecha"): string {
    const id = ++this.ids;
    const [cx, cy] = [emu(box.w / 72), emu(box.h / 72)];
    const inner = `<wp:docPr id="${id}" name="${esc(name)} ${id}" descr="${esc(alt)}"/><wp:cNvGraphicFramePr/><a:graphic>${graphic(id)}</a:graphic>`;
    if (!side) return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>${inner}</wp:inline></w:drawing></w:r>`;
    const gap = 137_160;
    return `<w:r><w:drawing><wp:anchor distT="45720" distB="91440" distL="${side === "derecha" ? gap : 0}" distR="${side === "derecha" ? 0 : gap}" simplePos="0" relativeHeight="${id + 10}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>${side === "derecha" ? "right" : "left"}</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/>${inner}</wp:anchor></w:drawing></w:r>`;
  }

  private picture(key: string, box: { w: number; h: number }, o: { alt: string; round?: boolean; side?: "izquierda" | "derecha" }): string {
    const asset = this.assets.get(key);
    if (!asset) return "";
    let m = this.media.get(key);
    if (!m) {
      const n = this.media.size + 1;
      m = { rid: `rIdImg${n}`, file: `media/image${n}.${asset.type}`, bytes: asset.bytes };
      this.media.set(key, m);
      this.rels.push({ id: m.rid, type: REL.image, target: m.file });
    }
    const { rid } = m;
    return this.drawing(box, this.lang === "es" ? "Imagen" : "Picture", o.alt, (id) => `<a:graphicData uri="${NS.pic}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${rid}"/><pic:cNvPicPr/></pic:nvPicPr>${pictureFill("pic", rid, asset, { x: 0, y: 0, ...box }, o.round ?? false)}</pic:pic></a:graphicData>`, o.side);
  }

  image(i: ImageIR): string {
    const room = figureRoom(this.page);
    const box = imageBox(i, room.w, room.h);
    const side = i.alrededor ? (i.alinear === "izquierda" ? "izquierda" : "derecha") : undefined;
    const pic = this.picture(assetKey(i.archivo), box, { alt: i.alt ?? i.pie ?? "", round: i.recorte === "circulo", side });
    // Con el texto al lado, el dibujo cuelga de un párrafo sin alto y lo que sigue empieza a su altura.
    if (side) return para(null, pic, '<w:keepNext/><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>');
    const jc = JC[i.alinear ?? "centro"];
    return para(null, pic, `${i.pie ? "<w:keepNext/>" : ""}<w:spacing w:before="${this.sp(120)}" w:after="${this.sp(i.pie ? 40 : 160)}" w:line="240" w:lineRule="auto"/><w:jc w:val="${jc}"/>`) + (i.pie ? para("Source", this.runs(i.pie), `<w:jc w:val="${jc}"/>`) : "");
  }

  /** El diagrama como un grupo de formas de Word: cada nodo se puede mover, escribir y colorear. */
  diagram(d: DiagramIR): string {
    const { laid, w, h } = fitDiagram(d, figureRoom(this.page), { theme: this.theme, lang: this.lang });
    let n = 1000 * (this.ids + 1);
    const group = () => `<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup">${diagramGroup(laid, { w, h }, { x: 0, y: 0 }, "", "", { host: "wps", next: () => ++n, theme: this.theme, lang: this.lang })}</a:graphicData>`;
    return this.drawing({ w, h }, this.lang === "es" ? "Diagrama" : "Diagram", diagramAlt(d, this.lang), group);
  }

  /** Un espacio por firmante: su firma (si la entregó) sobre la línea y, debajo, nombre, cargo y fecha. */
  signatures(list: SignerIR[]): string {
    const total = this.page.textTwips;
    const none = ["top", "left", "bottom", "right", "insideH", "insideV"].map((b) => `<w:${b} w:val="nil"/>`).join("");
    const rows = signRows(list, this.page);
    const per = rows[0].length;
    const [gap, width] = [360, Math.min(4300, Math.floor(total / per))];
    const tight = '<w:keepNext/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>';
    // Una fila para la firma y otra para los datos: las líneas quedan a la misma altura aunque falte alguna firma.
    const cell = (inner: string, line: boolean) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:vAlign w:val="${line ? "bottom" : "top"}"/></w:tcPr>${inner}</w:tc>`;
    const sign = (s?: SignerIR) => {
      if (!s) return cell(para(null, "", tight), true);
      const size = s.px ?? { w: 3, h: 1 };
      const k = Math.min(SIGN.space / size.h, (width / 20 - 30) / size.w);
      const pic = s.firma ? this.picture(assetKey(s.firma, true), { w: size.w * k, h: size.h * k }, { alt: s.nombre ? `Firma de ${s.nombre}` : "Firma" }) : "";
      return cell(para(null, pic, `<w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="${this.theme.ink}"/></w:pBdr><w:spacing w:before="0" w:after="20" w:line="240" w:lineRule="auto"/>`), true);
    };
    const data = (s?: SignerIR) => {
      const text = s ? [s.nombre && this.runs(s.nombre, { b: true, sz: 21 }), s.cargo && this.runs(s.cargo, { color: this.theme.muted, sz: 19 }), s.fecha && this.runs(s.fecha, { color: this.theme.muted, sz: 19 })].filter((x): x is string => !!x) : [];
      return cell((text.length ? text : [""]).map((t) => para(null, t, tight)).join(""), false);
    };
    return rows
      .map((r) => {
        const cells = Array.from({ length: per }, (_, i) => r[i] as SignerIR | undefined);
        return (
          para(null, "", tight) +
          `<w:tbl><w:tblPr><w:tblW w:w="${width * per}" w:type="dxa"/><w:tblBorders>${none}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="${gap}" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(per)}</w:tblGrid>` +
          `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="${SIGN.space * 20 + 120}" w:hRule="atLeast"/></w:trPr>${cells.map(sign).join("")}</w:tr><w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.map(data).join("")}</w:tr></w:tbl>`
        );
      })
      .join("") + para(null, "", `<w:spacing w:before="0" w:after="${this.sp(120)}" w:line="120" w:lineRule="exact"/>`);
  }

  styles(): string {
    const { theme, sz: scaled, sp } = this;
    const locale = this.lang === "es" ? "es-CO" : "en-US";
    const font = `<w:rFonts w:ascii="${theme.font}" w:hAnsi="${theme.font}" w:eastAsia="${theme.font}" w:cs="${theme.font}"/>`;
    const style = (id: string, name: string, o: { based?: string; next?: string; ppr?: string; rpr?: string; q?: boolean }) =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${o.based ? `<w:basedOn w:val="${o.based}"/>` : ""}${o.next ? `<w:next w:val="${o.next}"/>` : ""}${o.q ? "<w:qFormat/>" : ""}${o.ppr ? `<w:pPr>${o.ppr}</w:pPr>` : ""}${o.rpr ? `<w:rPr>${o.rpr}</w:rPr>` : ""}</w:style>`;
    const sz = (n: number) => `<w:sz w:val="${scaled(n)}"/><w:szCs w:val="${scaled(n)}"/>`;
    const color = (c: string) => `<w:color w:val="${c}"/>`;
    const space = (before: number, after: number, one = true) => `<w:spacing w:before="${sp(before)}" w:after="${sp(after)}"${one ? ' w:line="240" w:lineRule="auto"' : ""}/>`;
    const box = (bar: string, fill: string) => `<w:keepLines/><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${bar}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>${space(160, 160, false)}<w:ind w:left="200" w:right="100"/>`;
    return (
      `${XML}<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr>${font}${sz(22)}<w:lang w:val="${locale}" w:eastAsia="${locale}" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="${sp(120)}" w:line="${this.scale < 0.95 ? 259 : 288}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
      `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr>${color(theme.ink)}</w:rPr></w:style>` +
      style("Title", "Title", { based: "Normal", next: "Normal", q: true, ppr: `<w:keepNext/>${space(0, 120)}`, rpr: `<w:b/><w:bCs/>${color(theme.title)}${sz(60)}` }) +
      style("Subtitle", "Subtitle", { based: "Normal", next: "Normal", q: true, ppr: space(0, 200, false), rpr: `${color(theme.muted)}${sz(30)}` }) +
      style("Heading1", "heading 1", { based: "Normal", next: "Normal", q: true, ppr: `<w:keepNext/><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="3" w:color="${theme.line}"/></w:pBdr>${space(400, 160)}<w:outlineLvl w:val="0"/>`, rpr: `<w:b/><w:bCs/>${color(theme.title)}${sz(34)}` }) +
      style("Heading2", "heading 2", { based: "Normal", next: "Normal", q: true, ppr: `<w:keepNext/><w:keepLines/>${space(280, 100)}<w:outlineLvl w:val="1"/>`, rpr: `<w:b/><w:bCs/>${color(theme.ink)}${sz(26)}` }) +
      style("Caption", "caption", { based: "Normal", next: "Normal", q: true, ppr: `<w:keepNext/><w:keepLines/>${space(240, 100)}`, rpr: `<w:b/><w:bCs/>${color(theme.ink)}${sz(21)}` }) +
      style("Source", "Source", { based: "Normal", next: "Normal", ppr: space(80, 240), rpr: `<w:i/><w:iCs/>${color(theme.muted)}${sz(18)}` }) +
      style("ListParagraph", "List Paragraph", { based: "Normal", q: true, ppr: `<w:spacing w:after="${sp(60)}"/><w:ind w:left="720"/><w:contextualSpacing/>` }) +
      style("Callout", "Callout", { based: "Normal", ppr: box(theme.accent, theme.callout) }) +
      style("Note", "Note", { based: "Normal", ppr: box("B8A21E", theme.note), rpr: color(theme.muted) }) +
      style("TableText", "Table Text", { based: "Normal", ppr: '<w:spacing w:before="0" w:after="0" w:line="252" w:lineRule="auto"/>', rpr: sz(20) }) +
      style("Footer", "footer", { based: "Normal", ppr: `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="${theme.line}"/></w:pBdr><w:tabs><w:tab w:val="right" w:pos="${this.page.textTwips}"/></w:tabs><w:spacing w:before="0" w:after="0"/>`, rpr: `${color(theme.muted)}<w:sz w:val="18"/><w:szCs w:val="18"/>` }) +
      `</w:styles>`
    );
  }

  numbering(): string {
    const { theme } = this;
    const lvl = (n: number, fmt: string, text: string, rpr: string) =>
      `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 + n * 400}" w:hanging="360"/></w:pPr>${rpr}</w:lvl>`;
    const face = `<w:rFonts w:ascii="${theme.font}" w:hAnsi="${theme.font}" w:hint="default"/>`;
    const nums = ['<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'];
    for (let n = 0; n < this.ordered; n++) nums.push(`<w:num w:numId="${n + 2}"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`);
    return (
      `${XML}<w:numbering xmlns:w="${NS.w}">` +
      `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${["•", "–", "·"].map((m, n) => lvl(n, "bullet", m, `<w:rPr>${face}<w:color w:val="${theme.accent}"/></w:rPr>`)).join("")}</w:abstractNum>` +
      `<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/>${["decimal", "lowerLetter", "lowerRoman"].map((f, n) => lvl(n, f, `%${n + 1}.`, `<w:rPr><w:b/><w:color w:val="${theme.title}"/></w:rPr>`)).join("")}</w:abstractNum>` +
      `${nums.join("")}</w:numbering>`
    );
  }

  footer(): string {
    const t = DOC_TEXT[this.lang];
    const field = (code: string) => `<w:fldSimple w:instr=" ${code} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
    const { titulo } = this.doc;
    const short = titulo.length > 70 ? `${titulo.slice(0, 69)}…` : titulo;
    return `${XML}<w:ftr xmlns:w="${NS.w}" xmlns:r="${NS.r}">${para("Footer", `<w:r><w:t xml:space="preserve">${esc(short)}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">${t.page} </w:t></w:r>${field("PAGE")}<w:r><w:t xml:space="preserve"> ${t.of} </w:t></w:r>${field("NUMPAGES")}`)}</w:ftr>`;
  }

  cover(): string {
    const { doc, theme } = this;
    const t = DOC_TEXT[this.lang];
    const gap = this.page.landscape ? 1200 : 2600;
    const out = [
      para("Normal", "", `<w:spacing w:before="${gap}" w:after="0"/>`),
      para("Normal", "", `<w:pBdr><w:top w:val="single" w:sz="36" w:space="1" w:color="${theme.accent}"/></w:pBdr><w:spacing w:before="0" w:after="240"/>`),
      para("Title", this.runs(doc.titulo, { sz: 72 })),
    ];
    if (doc.subtitulo) out.push(para("Subtitle", this.runs(doc.subtitulo)));
    for (const d of doc.portada?.detalle ?? []) out.push(para("Normal", this.runs(d, { color: theme.muted, sz: 24 }), '<w:spacing w:before="0" w:after="60"/>'));
    if (doc.autoria) out.push(para("Normal", `${this.runs(`${t.by} ${doc.autor}`, { color: theme.ink, sz: 24 })}<w:r><w:br/></w:r>${this.runs(formatValue(doc.fecha, "fecha", 0, this.lang), { color: theme.muted, sz: 22 })}`, `<w:spacing w:before="${gap + 1000}" w:after="0"/>`));
    return out.join("");
  }

  head(): string {
    const { doc, theme } = this;
    const t = DOC_TEXT[this.lang];
    const out = [para("Title", this.runs(doc.titulo))];
    if (doc.subtitulo) out.push(para("Subtitle", this.runs(doc.subtitulo)));
    if (doc.autoria)
      out.push(para("Normal", this.runs(`${t.by} ${doc.autor} · ${formatValue(doc.fecha, "fecha", 0, this.lang)}`, { color: theme.muted, sz: this.sz(20) }), `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="${theme.line}"/></w:pBdr><w:spacing w:before="0" w:after="${this.sp(200)}"/>`));
    return out.join("");
  }

  block(b: BlockIR): string {
    const caption = (text?: string) => (text ? para("Caption", this.runs(text)) : "");
    const end = (fuente?: string) => (fuente ? para("Source", this.runs(`${DOC_TEXT[this.lang].source}: ${fuente}`)) : para("Normal", "", `<w:spacing w:before="0" w:after="${this.sp(120)}" w:line="120" w:lineRule="exact"/>`));
    switch (b.tipo) {
      case "parrafo":
        return para(b.estilo === "destacado" ? "Callout" : b.estilo === "nota" ? "Note" : null, this.runs(b.texto), b.alinear ? `<w:jc w:val="${JC[b.alinear]}"/>` : "");
      case "subtitulo":
        return para("Heading2", this.runs(b.texto));
      case "lista": {
        const numId = b.ordenada ? ++this.ordered + 1 : 1;
        return b.items.map((it) => para("ListParagraph", this.runs(it), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>`)).join("");
      }
      case "tabla":
        return caption(b.titulo) + this.table(b) + end(b.fuente);
      case "grafica":
        return caption(b.titulo) + para("Normal", this.chart(b), `<w:keepLines/><w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/><w:jc w:val="${JC[b.alinear ?? "centro"]}"/>`) + end(b.fuente);
      case "diagrama":
        return caption(b.titulo) + para("Normal", this.diagram(b), `<w:keepLines/><w:spacing w:before="0" w:after="60" w:line="240" w:lineRule="auto"/><w:jc w:val="${JC[b.alinear ?? "centro"]}"/>`) + end(b.fuente);
      case "imagen":
        return this.image(b);
      case "firmas":
        return this.signatures(b.firmantes);
      case "salto":
        return BREAK;
    }
  }
}

/** Unas piezas sueltas (tabla, gráfica, diagrama, imagen, firmas) para coserlas en un Word ajeno: su XML, sus partes y los estilos que usan. */
export async function wordPiece(doc: DocIR, width: number, assets: Assets): Promise<{ body: string; rels: Rel[]; files: Files; styles: Record<string, string> }> {
  const w = new Writer(doc, 1, assets);
  const base = w.rels.length;
  Object.assign(w.page, { textW: width, textTwips: Math.round(width * 20) });
  let body = doc.secciones.flatMap((s) => s.bloques.map((b) => w.block(b))).join("");
  const files: Files = {};
  for (const m of w.media.values()) files[`word/${m.file}`] = m.bytes;
  for (const [i, chart] of w.charts.entries()) {
    await breathe();
    Object.assign(files, chartFiles(chart, i + 1, doc, new Date()));
    w.rels.push({ id: `rIdChart${i + 1}`, type: REL.chart, target: `charts/chart${i + 1}.xml` });
  }
  // Con nombre propio para no chocar con un estilo de la persona que se llame igual y se vea distinto.
  const styles: Record<string, string> = {};
  for (const m of w.styles().matchAll(/<w:style w:type="paragraph" w:styleId="(Caption|Source|TableText)">[\s\S]*?<\/w:style>/g)) {
    const id = `Datos${m[1]}`;
    styles[id] = m[0].replace(`w:styleId="${m[1]}"`, `w:styleId="${id}"`).replace(/<w:name w:val="[^"]*"\/>/, `<w:name w:val="Datos ${m[1] === "Caption" ? "título" : m[1] === "Source" ? "fuente" : "tabla"}"/>`);
    body = body.replaceAll(`<w:pStyle w:val="${m[1]}"/>`, `<w:pStyle w:val="${id}"/>`);
  }
  return { body: body.replaceAll('<w:pStyle w:val="Normal"/>', ""), rels: w.rels.slice(base), files, styles };
}

/** Una gráfica nativa con su libro de datos adentro. */
function chartFiles(chart: ChartIR, n: number, doc: DocIR, created: Date): Files {
  const wb = chartWorkbook(chart, { lang: doc.idioma, author: doc.autor, created, theme: doc.tema });
  return {
    [`word/embeddings/Microsoft_Excel_Sheet${n}.xlsx`]: wb.bytes,
    [`word/charts/chart${n}.xml`]: chartXml(chart, wb.refs, { lang: doc.idioma, theme: doc.tema, showTitle: false, external: "rId1" }),
    [`word/charts/_rels/chart${n}.xml.rels`]: relsXml([{ id: "rId1", type: REL.package, target: `../embeddings/Microsoft_Excel_Sheet${n}.xlsx` }]),
  };
}

export async function buildDocx(doc: DocIR, payload: unknown, created: Date, o: { scale?: number; pages?: number; assets?: Assets } = {}): Promise<Buffer> {
  const lang = doc.idioma;
  const files: Files = {};
  const w = new Writer(doc, o.scale ?? 1, o.assets ?? new Map());
  const body = [...(doc.portada ? [w.cover(), BREAK] : [w.head()]), ...doc.secciones.flatMap((s) => [...(s.titulo ? [para("Heading1", w.runs(s.titulo))] : []), ...s.bloques.map((b) => w.block(b))])];

  const overrides: Array<[string, string]> = [
    ["/word/document.xml", CT.docx],
    ["/word/styles.xml", CT.styles],
    ["/word/numbering.xml", CT.numbering],
    ["/word/settings.xml", CT.settings],
    ["/word/footer1.xml", CT.footer],
    ["/docProps/core.xml", CT.core],
    ["/docProps/app.xml", CT.app],
    ["/customXml/itemProps1.xml", CT.customXmlProps],
  ];
  for (const [i, chart] of w.charts.entries()) {
    const n = i + 1;
    await breathe();
    Object.assign(files, chartFiles(chart, n, doc, created));
    overrides.push([`/word/charts/chart${n}.xml`, CT.chart]);
    w.rels.push({ id: `rIdChart${n}`, type: REL.chart, target: `charts/chart${n}.xml` });
  }

  for (const m of w.media.values()) files[`word/${m.file}`] = m.bytes;

  const p = w.page;
  const tw = (pt: number) => Math.round(pt * 20);
  const sect = `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="${tw(p.w)}" w:h="${tw(p.h)}"${p.landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${tw(p.top)}" w:right="${tw(p.side)}" w:bottom="${tw(p.bottom)}" w:left="${tw(p.side)}" w:header="708" w:footer="600" w:gutter="0"/>${doc.portada ? "<w:titlePg/>" : ""}</w:sectPr>`;
  files["word/document.xml"] = `${XML}<w:document ${W}><w:body>${joinBreaks(body)}${sect}</w:body></w:document>`;
  files["word/styles.xml"] = w.styles();
  files["word/numbering.xml"] = w.numbering();
  files["word/settings.xml"] = `${XML}<w:settings xmlns:w="${NS.w}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="${lang === "es" ? "es-CO" : "en-US"}"/></w:settings>`;
  files["word/footer1.xml"] = w.footer();
  files["docProps/core.xml"] = corePropsXml(doc.titulo, doc.autor, created);
  files["docProps/app.xml"] = appPropsXml({ ...(o.pages ? { Pages: o.pages } : {}) });
  files["_rels/.rels"] = relsXml([
    { id: "rId1", type: REL.officeDocument, target: "word/document.xml" },
    { id: "rId2", type: REL.coreProps, target: "docProps/core.xml" },
    { id: "rId3", type: REL.appProps, target: "docProps/app.xml" },
  ]);
  files["[Content_Types].xml"] = contentTypesXml(
    [
      ["rels", CT.rels],
      ["xml", CT.xml],
      ["xlsx", CT.embeddedXlsx],
      ["png", "image/png"],
      ["jpeg", "image/jpeg"],
    ],
    overrides,
  );
  return zipAsync(embedSpec("docx", files, payload, { relsPath: "word/_rels/document.xml.rels", rels: w.rels }));
}
