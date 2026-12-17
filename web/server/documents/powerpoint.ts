/**
 * PowerPoint (.pptx) en 16:9. Dónde va cada cosa lo decide shared/slides.ts; aquí se escribe como objetos de PowerPoint de verdad:
 * títulos en su marcador (el esquema y los lectores de pantalla los leen), tablas, gráficas con sus datos, diagramas en formas,
 * imágenes y notas del orador. Todo se puede editar después.
 */
import { mix } from "../../shared/colors.js";
import { diagramAlt, diagramName, fitDiagram } from "../../shared/diagram/index.js";
import { DOC_TEXT, chartAlt, formatValue, parseInline, plain, type ChartIR, type DocIR, type Lang, type Run, type Theme } from "../../shared/documents.js";
import { CHART_SCALE, layoutSlide, type Box, type LaidSlide, type Para, type SlideEl } from "../../shared/slides.js";
import { chartXml } from "./chartXml.js";
import { chartWorkbook } from "./excel.js";
import { assetKey, type Assets } from "./images/index.js";
import { diagramGroup, pictureFill } from "./officeShapes.js";
import { CT, NS, REL, XML, appPropsXml, breathe, contentTypesXml, corePropsXml, embedSpec, esc, relsXml, zipAsync, type Files, type Rel } from "./ooxml.js";

const P = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const PML = "application/vnd.openxmlformats-officedocument.presentationml";
const PT = 12_700;
const e = (n: number) => Math.round(n * PT);

const solid = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const locale = (l: Lang) => (l === "es" ? "es-CO" : "en-US");
const xfrm = (b: Box, tag = "a:xfrm") => `<${tag}><a:off x="${e(b.x)}" y="${e(b.y)}"/><a:ext cx="${Math.max(1, e(b.w))}" cy="${Math.max(1, e(b.h))}"/></${tag}>`;

/** Lo que una lámina usa de fuera: sus gráficas, imágenes y enlaces, cada uno con su relación. */
type Uses = { rels: Rel[]; charts: Array<{ rid: string; chart: ChartIR }>; images: Array<{ rid: string; file: string }> };

class SlideWriter {
  private id = 1;
  readonly uses: Uses = { rels: [{ id: "rId1", type: REL.slideLayout, target: "../slideLayouts/slideLayout1.xml" }], charts: [], images: [] };
  constructor(
    private theme: Theme,
    private lang: Lang,
    private assets: Assets,
  ) {}
  next = () => ++this.id;
  private rel(type: string, target: string, external = false): string {
    const known = this.uses.rels.find((r) => r.target === target);
    if (known) return known.id;
    const id = `rId${this.uses.rels.length + 1}`;
    this.uses.rels.push({ id, type, target, ...(external ? { external } : {}) });
    return id;
  }

  private run(r: Run, p: Para): string {
    const link = r.l ? `<a:hlinkClick r:id="${this.rel(REL.hyperlink, r.l, true)}"/>` : "";
    return `<a:r><a:rPr lang="${locale(this.lang)}" sz="${Math.round(p.size * 100)}" b="${p.bold || r.b ? 1 : 0}" i="${p.italic || r.i ? 1 : 0}" dirty="0">${solid(r.l ? this.theme.accent : p.color)}<a:latin typeface="${this.theme.font}"/><a:cs typeface="${this.theme.font}"/>${link}</a:rPr><a:t>${esc(r.t)}</a:t></a:r>`;
  }

  private para(p: Para, first: boolean): string {
    const indent = e(20 * (p.size / 18));
    const algn = p.align === "right" ? "r" : p.align === "center" ? "ctr" : "l";
    const bullet = p.bullet ? `<a:buClr><a:srgbClr val="${p.bulletColor ?? p.color}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="${esc(p.bullet)}"/>` : "<a:buNone/>";
    // El interlineado es el mismo con el que se midió.
    return `<a:p><a:pPr algn="${algn}"${p.bullet ? ` marL="${indent}" indent="-${indent}"` : ' marL="0" indent="0"'}><a:lnSpc><a:spcPct val="98000"/></a:lnSpc><a:spcBef><a:spcPts val="${first ? 0 : Math.round((p.gap ?? 0) * 100)}"/></a:spcBef>${bullet}</a:pPr>${p.runs.map((r) => this.run(r, p)).join("")}</a:p>`;
  }

  private text(el: Extract<SlideEl, { k: "text" }>): string {
    const body = `<p:txBody><a:bodyPr vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${el.anchor ?? "t"}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${el.paras.map((p, i) => this.para(p, !i)).join("") || `<a:p><a:endParaRPr lang="${locale(this.lang)}"/></a:p>`}</p:txBody>`;
    const id = this.next();
    if (el.title) return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(el.name)}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(el)}</p:spPr>${body}</p:sp>`;
    // El número se actualiza solo si la persona mueve la lámina.
    const field = el.footer && el.name === "Número" ? body.replace(/<a:r>([\s\S]*?<\/a:rPr>)<a:t>(\d+)<\/a:t><\/a:r>/, '<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum">$1<a:t>$2</a:t></a:fld>') : body;
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${esc(el.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(el)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>${field}</p:sp>`;
  }

  private table(el: Extract<SlideEl, { k: "table" }>): string {
    const { theme } = this;
    const t = el.table;
    const widths = el.widths.map(e);
    widths[widths.length - 1] += e(el.w) - widths.reduce((a, b) => a + b, 0);
    const algn = (a: string) => (a === "derecha" ? "r" : a === "centro" ? "ctr" : "l");
    const ln = (tag: string, w: number, rgb?: string) => (rgb ? `<a:${tag} w="${w}" cap="flat" cmpd="sng" algn="ctr">${solid(rgb)}<a:prstDash val="solid"/></a:${tag}>` : `<a:${tag} w="0"><a:noFill/></a:${tag}>`);
    const cell = (text: string, j: number, o: { head?: boolean; fill?: string; bold?: boolean; top?: boolean }) => {
      const p: Para = { runs: [], size: el.size, color: o.head ? theme.headInk : theme.ink, bold: o.head || o.bold };
      return (
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${algn(t.columnas[j].alinear)}"/>${text ? parseInline(text).map((r) => this.run(r, p)).join("") : `<a:endParaRPr lang="${locale(this.lang)}" sz="${Math.round(el.size * 100)}"/>`}</a:p></a:txBody>` +
        `<a:tcPr marL="${e(7)}" marR="${e(7)}" marT="${e(3)}" marB="${e(3)}" anchor="ctr">${ln("lnL", 0)}${ln("lnR", 0)}${o.top ? ln("lnT", 12_700, theme.ink) : ln("lnT", 0)}${ln("lnB", 6_350, o.head ? undefined : theme.lineSoft)}${o.fill ? solid(o.fill) : "<a:noFill/>"}</a:tcPr></a:tc>`
      );
    };
    const row = (cells: string, i: number) => `<a:tr h="${e(el.heights[i])}">${cells}</a:tr>`;
    const head = row(t.columnas.map((c, j) => cell(c.titulo, j, { head: true, fill: theme.head })).join(""), 0);
    const body = t.filas
      .map((r, i) => {
        const total = t.totales && i === t.filas.length - 1;
        return row(t.columnas.map((c, j) => cell(formatValue(r[j] ?? null, c.formato, c.decimales, this.lang), j, { fill: total || i % 2 === 1 ? theme.zebra : undefined, bold: total, top: total })).join(""), i + 1);
      })
      .join("");
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${this.next()}" name="${DOC_TEXT[this.lang].table}" descr="${esc(t.titulo ?? "")}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(el, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${widths.map((w) => `<a:gridCol w="${w}"/>`).join("")}</a:tblGrid>${head}${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  }

  element(el: SlideEl): string {
    const { theme, lang } = this;
    switch (el.k) {
      case "text":
        return this.text(el);
      case "box":
        return `<p:sp><p:nvSpPr><p:cNvPr id="${this.next()}" name="${esc(el.name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(el)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${solid(el.fill)}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="${locale(lang)}"/></a:p></p:txBody></p:sp>`;
      case "table":
        return this.table(el);
      case "chart": {
        const rid = `rIdChart${this.uses.charts.length + 1}`;
        this.uses.charts.push({ rid, chart: el.chart });
        return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${this.next()}" name="${DOC_TEXT[lang].chart}" descr="${esc(chartAlt(el.chart, lang))}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(el, "p:xfrm")}<a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;
      }
      case "diagram": {
        const { laid } = fitDiagram(el.diagram, { w: el.w + 1, h: el.h + 1 }, { theme, lang, grow: 4 });
        return diagramGroup(laid, el, el, diagramName(el.diagram.clase, lang), diagramAlt(el.diagram, lang), { host: "p", next: this.next, theme, lang });
      }
      case "image": {
        const key = assetKey(el.image.archivo);
        const asset = this.assets.get(key);
        if (!asset) return "";
        const file = `image${[...this.assets.keys()].indexOf(key) + 1}.${asset.type}`;
        const rid = this.rel(REL.image, `../media/${file}`);
        this.uses.images.push({ rid, file });
        return `<p:pic><p:nvPicPr><p:cNvPr id="${this.next()}" name="${lang === "es" ? "Imagen" : "Picture"}" descr="${esc(el.image.alt ?? el.image.pie ?? "")}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>${pictureFill("p", rid, asset, el, el.round ?? false)}</p:pic>`;
      }
    }
  }
}

const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const slideXml = (shapes: string, bg: string, paper: string) =>
  `${XML}<p:sld ${P}><p:cSld>${bg === paper ? "" : `<p:bg><p:bgPr>${solid(bg)}<a:effectLst/></p:bgPr></p:bg>`}<p:spTree>${GROUP}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

const themeXml = (t: Theme) =>
  `${XML}<a:theme xmlns:a="${NS.a}" name="Documento"><a:themeElements><a:clrScheme name="Documento"><a:dk1><a:srgbClr val="${t.ink}"/></a:dk1><a:lt1><a:srgbClr val="${t.paper}"/></a:lt1><a:dk2><a:srgbClr val="${t.title}"/></a:dk2><a:lt2><a:srgbClr val="${t.zebra}"/></a:lt2>${Array.from({ length: 6 }, (_, i) => `<a:accent${i + 1}><a:srgbClr val="${t.series[i % t.series.length]}"/></a:accent${i + 1}>`).join("")}<a:hlink><a:srgbClr val="${t.accent}"/></a:hlink><a:folHlink><a:srgbClr val="${mix(t.accent, t.ink, 0.4)}"/></a:folHlink></a:clrScheme><a:fontScheme name="Documento"><a:majorFont><a:latin typeface="${t.font}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${t.font}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Documento"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

function masterXml(t: Theme): string {
  const es = locale("es");
  const lvl = (n: number, sz: number) => `<a:lvl${n}pPr marL="${n * 285_750}" indent="-285750" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="${sz}" kern="1200">${solid(t.ink)}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;
  const sp = (id: number, name: string, ph: string, box: Box, anchor: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr vert="horz" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="${es}"/><a:t>${name}</a:t></a:r></a:p></p:txBody></p:sp>`;
  return (
    `${XML}<p:sldMaster ${P}><p:cSld><p:bg><p:bgPr>${solid(t.paper)}<a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}` +
    sp(2, "Título", 'type="title"', { x: 48, y: 32, w: 864, h: 60 }, "t") +
    sp(3, "Texto", 'type="body" idx="1"', { x: 48, y: 116, w: 864, h: 380 }, "t") +
    `</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
    `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="98000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="3000" b="1" kern="1200">${solid(t.title)}<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle>` +
    `<p:bodyStyle>${[1, 2, 3, 4, 5].map((n) => lvl(n, 2200 - n * 200)).join("")}</p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang="${es}"/></a:defPPr></p:otherStyle></p:txStyles></p:sldMaster>`
  );
}

/** Los dos diseños que la persona tiene a mano al agregar una lámina: solo título, y título con texto. */
const layoutXml = (body: boolean) => {
  const ph = (id: number, name: string, type: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${type}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="es-CO"/><a:t>${name}</a:t></a:r></a:p></p:txBody></p:sp>`;
  return `${XML}<p:sldLayout ${P} type="${body ? "obj" : "titleOnly"}" preserve="1"><p:cSld name="${body ? "Título y texto" : "Solo título"}"><p:spTree>${GROUP}${ph(2, "Título", 'type="title"')}${body ? ph(3, "Texto", 'idx="1"') : ""}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
};

// ---- notas del orador
const NOTES_MASTER = `${XML}<p:notesMaster ${P}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Lámina"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="1143000"/><a:ext cx="5486400" cy="3086100"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notas"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="es-CO"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:notesStyle><a:lvl1pPr><a:defRPr sz="1200"/></a:lvl1pPr></p:notesStyle></p:notesMaster>`;
const notesXml = (text: string, l: Lang) =>
  `${XML}<p:notes ${P}><p:cSld><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Lámina"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notas"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${text
    .split("\n")
    .map((t) => `<a:p>${t.trim() ? `<a:r><a:rPr lang="${locale(l)}"/><a:t>${esc(plain(t))}</a:t></a:r>` : `<a:endParaRPr lang="${locale(l)}"/>`}</a:p>`)
    .join("")}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;

/** Piezas de una lámina para pegarlas en una presentación ajena. */
export async function slidePiece(els: SlideEl[], doc: DocIR, assets: Assets): Promise<{ body: string; rels: Rel[]; files: Files }> {
  const w = new SlideWriter(doc.tema, doc.idioma, assets);
  const body = els.map((x) => w.element(x)).join("");
  const files: Files = {};
  const rels = w.uses.rels.slice(1);
  for (const [i, { rid, chart }] of w.uses.charts.entries()) {
    await breathe();
    Object.assign(files, chartFiles(chart, i + 1, doc, new Date(), Boolean(chart.titulo)));
    rels.push({ id: rid, type: REL.chart, target: `../charts/chart${i + 1}.xml` });
  }
  for (const { file } of w.uses.images) files[`ppt/media/${file}`] = [...assets.values()][Number(/\d+/.exec(file)![0]) - 1].bytes;
  return { body, rels, files };
}

function chartFiles(chart: ChartIR, n: number, doc: DocIR, created: Date, showTitle: boolean): Files {
  const wb = chartWorkbook(chart, { lang: doc.idioma, author: doc.autor, created, theme: doc.tema });
  return {
    [`ppt/embeddings/Microsoft_Excel_Sheet${n}.xlsx`]: wb.bytes,
    [`ppt/charts/chart${n}.xml`]: chartXml(chart, wb.refs, { lang: doc.idioma, theme: doc.tema, showTitle, external: "rId1", scale: CHART_SCALE }),
    [`ppt/charts/_rels/chart${n}.xml.rels`]: relsXml([{ id: "rId1", type: REL.package, target: `../embeddings/Microsoft_Excel_Sheet${n}.xlsx` }]),
  };
}

export async function buildPptx(doc: DocIR, payload: unknown, created: Date, assets: Assets = new Map()): Promise<Buffer> {
  const files: Files = {};
  const lang = doc.idioma;
  const theme = doc.tema;
  const overrides: Array<[string, string]> = [
    ["/ppt/presentation.xml", CT.pptx],
    ["/ppt/slideMasters/slideMaster1.xml", `${PML}.slideMaster+xml`],
    ["/ppt/slideLayouts/slideLayout1.xml", `${PML}.slideLayout+xml`],
    ["/ppt/slideLayouts/slideLayout2.xml", `${PML}.slideLayout+xml`],
    ["/ppt/theme/theme1.xml", CT.theme],
    ["/ppt/presProps.xml", `${PML}.presProps+xml`],
    ["/ppt/viewProps.xml", `${PML}.viewProps+xml`],
    ["/ppt/tableStyles.xml", `${PML}.tableStyles+xml`],
    ["/docProps/core.xml", CT.core],
    ["/docProps/app.xml", CT.app],
    ["/customXml/itemProps1.xml", CT.customXmlProps],
  ];
  const rels: Rel[] = [{ id: "rId1", type: REL.slideMaster, target: "slideMasters/slideMaster1.xml" }];
  const ids: string[] = [];
  let chartNo = 0;
  let notes = false;
  for (const [i, s] of doc.diapositivas.entries()) {
    await breathe();
    const n = i + 1;
    const laid: LaidSlide = layoutSlide(s, doc, i);
    const w = new SlideWriter(theme, lang, assets);
    files[`ppt/slides/slide${n}.xml`] = slideXml(laid.els.map((x) => w.element(x)).join(""), laid.bg, theme.paper);
    const srels = w.uses.rels;
    for (const { rid, chart } of w.uses.charts) {
      chartNo++;
      const showTitle = Boolean(chart.titulo) && plain(chart.titulo!) !== plain(s.titulo);
      Object.assign(files, chartFiles(chart, chartNo, doc, created, showTitle));
      overrides.push([`/ppt/charts/chart${chartNo}.xml`, CT.chart]);
      srels.push({ id: rid, type: REL.chart, target: `../charts/chart${chartNo}.xml` });
    }
    for (const { file } of w.uses.images) files[`ppt/media/${file}`] = [...assets.values()][Number(/\d+/.exec(file)![0]) - 1].bytes;
    if (laid.notes) {
      notes = true;
      files[`ppt/notesSlides/notesSlide${n}.xml`] = notesXml(laid.notes, lang);
      files[`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`] = relsXml([
        { id: "rId1", type: `${NS.r}/notesMaster`, target: "../notesMasters/notesMaster1.xml" },
        { id: "rId2", type: REL.slide, target: `../slides/slide${n}.xml` },
      ]);
      overrides.push([`/ppt/notesSlides/notesSlide${n}.xml`, `${PML}.notesSlide+xml`]);
      srels.push({ id: "rIdNotes", type: `${NS.r}/notesSlide`, target: `../notesSlides/notesSlide${n}.xml` });
    }
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = relsXml(srels);
    overrides.push([`/ppt/slides/slide${n}.xml`, `${PML}.slide+xml`]);
    rels.push({ id: `rId${n + 1}`, type: REL.slide, target: `slides/slide${n}.xml` });
    ids.push(`<p:sldId id="${255 + n}" r:id="rId${n + 1}"/>`);
  }
  const count = doc.diapositivas.length;
  rels.push({ id: `rId${count + 2}`, type: REL.presProps, target: "presProps.xml" }, { id: `rId${count + 3}`, type: REL.viewProps, target: "viewProps.xml" }, { id: `rId${count + 4}`, type: REL.theme, target: "theme/theme1.xml" }, { id: `rId${count + 5}`, type: REL.tableStyles, target: "tableStyles.xml" });
  if (notes) {
    files["ppt/notesMasters/notesMaster1.xml"] = NOTES_MASTER;
    files["ppt/notesMasters/_rels/notesMaster1.xml.rels"] = relsXml([{ id: "rId1", type: REL.theme, target: "../theme/theme2.xml" }]);
    files["ppt/theme/theme2.xml"] = themeXml(theme);
    overrides.push(["/ppt/notesMasters/notesMaster1.xml", `${PML}.notesMaster+xml`], ["/ppt/theme/theme2.xml", CT.theme]);
    rels.push({ id: "rIdNotes", type: `${NS.r}/notesMaster`, target: "notesMasters/notesMaster1.xml" });
  }
  files["ppt/presentation.xml"] = `${XML}<p:presentation ${P} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${notes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotes"/></p:notesMasterIdLst>' : ""}<p:sldIdLst>${ids.join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="${locale(lang)}"/></a:defPPr></p:defaultTextStyle></p:presentation>`;
  files["ppt/slideMasters/slideMaster1.xml"] = masterXml(theme);
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = relsXml([
    { id: "rId1", type: REL.slideLayout, target: "../slideLayouts/slideLayout1.xml" },
    { id: "rId2", type: REL.slideLayout, target: "../slideLayouts/slideLayout2.xml" },
    { id: "rId3", type: REL.theme, target: "../theme/theme1.xml" },
  ]);
  for (const k of [1, 2]) {
    files[`ppt/slideLayouts/slideLayout${k}.xml`] = layoutXml(k === 2);
    files[`ppt/slideLayouts/_rels/slideLayout${k}.xml.rels`] = relsXml([{ id: "rId1", type: REL.slideMaster, target: "../slideMasters/slideMaster1.xml" }]);
  }
  files["ppt/theme/theme1.xml"] = themeXml(theme);
  files["ppt/presProps.xml"] = `${XML}<p:presentationPr ${P}/>`;
  files["ppt/viewProps.xml"] = `${XML}<p:viewPr ${P}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="72008" cy="72008"/></p:viewPr>`;
  files["ppt/tableStyles.xml"] = `${XML}<a:tblStyleLst xmlns:a="${NS.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`;
  files["docProps/core.xml"] = corePropsXml(doc.titulo, doc.autor, created);
  files["docProps/app.xml"] = appPropsXml({ Slides: count });
  files["_rels/.rels"] = relsXml([
    { id: "rId1", type: REL.officeDocument, target: "ppt/presentation.xml" },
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
  return zipAsync(embedSpec("pptx", files, payload, { relsPath: "ppt/_rels/presentation.xml.rels", rels }));
}

