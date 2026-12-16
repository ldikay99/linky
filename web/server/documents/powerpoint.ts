/**
 * PowerPoint (.pptx) en 16:9: portada, secciones y diapositivas con puntos, una tabla o una gráfica nativa (editable).
 * Los títulos son marcadores de título de verdad (el esquema y los lectores de pantalla los leen) y todo usa los mismos
 * colores y la misma letra que los demás formatos.
 */
import { diagramAlt, diagramName, fitDiagram } from "../../shared/diagram/index.js";
import { DOC_TEXT, chartAlt, formatValue, imageBox, parseInline, type ChartIR, type DocIR, type Lang, type SlideIR, type TableIR, type Theme } from "../../shared/documents.js";
import { mix } from "../../shared/colors.js";
import { assetKey, type Assets } from "./images/index.js";
import { diagramGroup, pictureFill } from "./officeShapes.js";
import { chartXml } from "./chartXml.js";
import { chartWorkbook } from "./excel.js";
import { CT, NS, REL, XML, contentTypesXml, corePropsXml, breathe, embedSpec, emu, esc, relsXml, zipAsync, type Files, type Rel } from "./ooxml.js";

const P = `xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const SLIDE_W = 12_192_000;
const SLIDE_H = 6_858_000;

const solid = (rgb: string) => `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>`;
const lang = (l: Lang) => (l === "es" ? "es-CO" : "en-US");

type Box = { x: number; y: number; w: number; h: number };
const xfrm = (b: Box, tag = "a:xfrm") => `<${tag}><a:off x="${emu(b.x)}" y="${emu(b.y)}"/><a:ext cx="${emu(b.w)}" cy="${emu(b.h)}"/></${tag}>`;

type RunStyle = { sz: number; color: string; b?: boolean; i?: boolean };

class Ids {
  n = 1;
  next = () => ++this.n;
}

type Built = { xml: string; chart?: { n: number; chart: ChartIR }; image?: string };

/** Las piezas de una presentación con los colores y la letra del documento. */
function kit(PALETTE: Theme, assets: Assets) {
  const FONT = PALETTE.font;
  /** Texto secundario sobre el fondo de una portada. */
  const SOFT = mix(PALETTE.headInk, PALETTE.head, 0.2);

  /** Texto con **negrita** y *cursiva* en pedazos de PowerPoint. */
  function runs(text: string, st: RunStyle, l: Lang): string {
    return parseInline(text)
      .map((r) => `<a:r><a:rPr lang="${lang(l)}" sz="${st.sz}" b="${st.b || r.b ? 1 : 0}" i="${st.i || r.i ? 1 : 0}" dirty="0">${solid(st.color)}<a:latin typeface="${FONT}"/><a:cs typeface="${FONT}"/></a:rPr><a:t>${esc(r.t)}</a:t></a:r>`)
      .join("");
  }

  function titleSp(ids: Ids, text: string, l: Lang, o: { type?: "title" | "ctrTitle"; box?: Box; sz?: number; color?: string; anchor?: string } = {}): string {
    const type = o.type ?? "title";
    const st = { sz: o.sz ?? 2800, color: o.color ?? PALETTE.head, b: true };
    return `<p:sp><p:nvSpPr><p:cNvPr id="${ids.next()}" name="Título"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:spPr>${o.box ? xfrm(o.box) : ""}</p:spPr><p:txBody><a:bodyPr${o.anchor ? ` anchor="${o.anchor}"` : ""}><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="l"/>${runs(text, st, l)}</a:p></p:txBody></p:sp>`;
  }

  function textSp(ids: Ids, name: string, box: Box, paras: string, o: { anchor?: string } = {}): string {
    return `<p:sp><p:nvSpPr><p:cNvPr id="${ids.next()}" name="${esc(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${o.anchor ?? "t"}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
  }

  function rect(ids: Ids, name: string, box: Box, rgb: string): string {
    return `<p:sp><p:nvSpPr><p:cNvPr id="${ids.next()}" name="${esc(name)}" descr=""/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${solid(rgb)}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="${lang("es")}"/></a:p></p:txBody></p:sp>`;
  }

  function bullets(ids: Ids, items: string[], box: Box, l: Lang): string {
    const chars = items.reduce((n, s) => n + s.length, 0);
    const sz = box.w < 6 ? (chars > 420 ? 1500 : chars > 280 ? 1700 : 1900) : chars > 560 ? 1700 : chars > 380 ? 1900 : 2200;
    const paras = items
      .map((t) => `<a:p><a:pPr marL="285750" indent="-285750"><a:lnSpc><a:spcPct val="105000"/></a:lnSpc><a:spcBef><a:spcPts val="${items.length > 6 ? 700 : 1100}"/></a:spcBef><a:buClr><a:srgbClr val="${PALETTE.accent}"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>${runs(t, { sz, color: PALETTE.ink }, l)}</a:p>`)
      .join("");
    return textSp(ids, "Puntos", box, paras);
  }

  function tableFrame(ids: Ids, t: TableIR, area: Box, l: Lang): { xml: string; h: number } {
    const rows = t.filas.length + 1;
    const sz = rows > 15 ? 1000 : rows > 10 ? 1200 : 1400;
    const rowH = Math.min(0.46, area.h / rows);
    // Pocas columnas no se estiran por todo el ancho: la tabla toma lo que necesita, hasta el ancho disponible.
    const box: Box = { ...area, w: Math.min(area.w, Math.max(5.2, t.columnas.length * 2.6)) };
    const weights = t.columnas.map((c, j) => Math.min(30, Math.max(5, c.titulo.length, ...t.filas.map((r) => formatValue(r[j] ?? null, c.formato, c.decimales, l).length))));
    const sum = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => Math.round(emu(box.w) * (w / sum)));
    widths[widths.length - 1] += emu(box.w) - widths.reduce((a, b) => a + b, 0);
    const algn = (a: string) => (a === "derecha" ? "r" : a === "centro" ? "ctr" : "l");
    const cell = (text: string, j: number, o: { head?: boolean; fill?: string; bold?: boolean; top?: boolean }) => {
      const col = t.columnas[j];
      const ln = (tag: string, w: number, rgb?: string) => (rgb ? `<a:${tag} w="${w}" cap="flat" cmpd="sng" algn="ctr">${solid(rgb)}<a:prstDash val="solid"/></a:${tag}>` : `<a:${tag} w="0"><a:noFill/></a:${tag}>`);
      return (
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${algn(col.alinear)}"/>${text ? runs(text, { sz, color: o.head ? PALETTE.headInk : PALETTE.ink, b: o.head || o.bold }, l) : `<a:endParaRPr lang="${lang(l)}" sz="${sz}"/>`}</a:p></a:txBody>` +
        `<a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr">${ln("lnL", 0)}${ln("lnR", 0)}${o.top ? ln("lnT", 12700, PALETTE.ink) : ln("lnT", 0)}${ln("lnB", 6350, o.head ? undefined : PALETTE.lineSoft)}${o.fill ? solid(o.fill) : "<a:noFill/>"}</a:tcPr></a:tc>`
      );
    };
    const h = Math.round(emu(rowH));
    const head = `<a:tr h="${h}">${t.columnas.map((c, j) => cell(c.titulo, j, { head: true, fill: PALETTE.head })).join("")}</a:tr>`;
    const body = t.filas
      .map((r, i) => {
        const total = t.totales && i === t.filas.length - 1;
        return `<a:tr h="${h}">${t.columnas.map((c, j) => cell(formatValue(r[j] ?? null, c.formato, c.decimales, l), j, { fill: total || i % 2 === 1 ? PALETTE.zebra : undefined, bold: total, top: total })).join("")}</a:tr>`;
      })
      .join("");
    const xml = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${ids.next()}" name="${DOC_TEXT[l].table}" descr="${esc(t.titulo ?? "")}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm({ ...box, h: rowH * rows }, "p:xfrm")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${widths.map((w) => `<a:gridCol w="${w}"/>`).join("")}</a:tblGrid>${head}${body}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    return { xml, h: rowH * rows };
  }

  function chartFrame(ids: Ids, c: ChartIR, rid: string, box: Box, l: Lang): string {
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${ids.next()}" name="${DOC_TEXT[l].chart}" descr="${esc(chartAlt(c, l))}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(box, "p:xfrm")}<a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`;
  }

  const slideBody = (shapes: string, bg?: string) =>
    `${XML}<p:sld ${P}><p:cSld>${bg ? `<p:bg><p:bgPr>${solid(bg)}<a:effectLst/></p:bgPr></p:bg>` : ""}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

  function footer(ids: Ids, doc: DocIR, n: number): string {
    const l = doc.idioma;
    const left = textSp(ids, "Pie", { x: 0.6, y: 6.98, w: 9, h: 0.3 }, `<a:p>${runs(doc.titulo.length > 90 ? `${doc.titulo.slice(0, 89)}…` : doc.titulo, { sz: 1000, color: PALETTE.muted }, l)}</a:p>`, { anchor: "ctr" });
    const num = textSp(ids, "Número", { x: 11.73, y: 6.98, w: 1.0, h: 0.3 }, `<a:p><a:pPr algn="r"/><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="${lang(l)}" sz="1000" dirty="0">${solid(PALETTE.muted)}<a:latin typeface="${FONT}"/></a:rPr><a:t>${n}</a:t></a:fld></a:p>`, { anchor: "ctr" });
    return left + num;
  }

  function slideXml(doc: DocIR, s: SlideIR, index: number, chartNo: number): Built {
    const l = doc.idioma;
    const ids = new Ids();
    if (s.diseno === "portada") {
      // Alto del título según sus líneas (unos 36 caracteres por línea a 44 pt), y el subtítulo justo debajo.
      const lines = Math.min(3, Math.ceil(s.titulo.length / 36));
      const th = lines * 0.78 + 0.1;
      const shapes =
        rect(ids, "Acento", { x: 0.9, y: 2.15, w: 1.1, h: 0.07 }, PALETTE.accent) +
        titleSp(ids, s.titulo, l, { type: "ctrTitle", box: { x: 0.9, y: 2.4, w: 11.2, h: th }, sz: 4400, color: PALETTE.headInk, anchor: "t" }) +
        (s.subtitulo ? textSp(ids, "Subtítulo", { x: 0.9, y: 2.4 + th + 0.2, w: 11.2, h: 0.9 }, `<a:p>${runs(s.subtitulo, { sz: 2200, color: SOFT }, l)}</a:p>`) : "") +
        textSp(ids, "Autor", { x: 0.9, y: 6.2, w: 11.2, h: 0.6 }, `<a:p>${runs(`${DOC_TEXT[l].by} ${doc.autor}`, { sz: 1600, color: PALETTE.headInk }, l)}</a:p><a:p>${runs(formatValue(doc.fecha, "fecha", 0, l), { sz: 1400, color: SOFT }, l)}</a:p>`);
      return { xml: slideBody(shapes, PALETTE.head) };
    }
    if (s.diseno === "seccion") {
      const shapes =
        rect(ids, "Acento", { x: 0.9, y: 2.75, w: 1.1, h: 0.07 }, PALETTE.accent) +
        titleSp(ids, s.titulo, l, { box: { x: 0.9, y: 3.0, w: 11.2, h: 1.3 }, sz: 3600, color: PALETTE.headInk, anchor: "t" }) +
        (s.subtitulo ? textSp(ids, "Subtítulo", { x: 0.9, y: 4.4, w: 11.2, h: 0.9 }, `<a:p>${runs(s.subtitulo, { sz: 2000, color: SOFT }, l)}</a:p>`) : "");
      return { xml: slideBody(shapes, PALETTE.head) };
    }

    const visual = s.tabla ?? s.grafica ?? s.diagrama ?? s.imagen;
    const area: Box = { x: 0.6, y: 1.75, w: 12.13, h: 4.95 };
    let shapes = titleSp(ids, s.titulo, l, { box: { x: 0.6, y: 0.4, w: 12.13, h: 0.95 }, anchor: "b" });
    shapes += rect(ids, "Acento", { x: 0.6, y: 1.42, w: 0.9, h: 0.045 }, PALETTE.accent);
    if (s.subtitulo) shapes += textSp(ids, "Subtítulo", { x: 0.6, y: 1.5, w: 12.13, h: 0.3 }, `<a:p>${runs(s.subtitulo, { sz: 1400, color: PALETTE.muted }, l)}</a:p>`);
    const top = s.subtitulo ? 2.0 : area.y;
    const box: Box = { ...area, y: top, h: area.h - (top - area.y) };
    const withText = s.puntos.length > 0;
    let chart: Built["chart"];
    if (withText) shapes += bullets(ids, s.puntos, visual ? { ...box, w: 4.6 } : box, l);
    const vbox: Box = withText ? { x: 5.5, y: box.y, w: 7.23, h: box.h } : box;
    const note = s.tabla?.fuente ?? s.grafica?.fuente ?? s.diagrama?.fuente;
    let image: string | undefined;
    const vh = note ? vbox.h - 0.35 : vbox.h;
    let noteY = vbox.y + vh + 0.1;
    if (s.tabla) {
      const tf = tableFrame(ids, s.tabla, { ...vbox, h: vh }, l);
      shapes += tf.xml;
      noteY = vbox.y + tf.h + 0.12;
    }
    if (s.grafica) {
      chart = { n: chartNo, chart: s.grafica };
      shapes += chartFrame(ids, s.grafica, "rId2", { ...vbox, h: vh }, l);
    }
    if (s.diagrama) {
      const { laid, w, h } = fitDiagram(s.diagrama, { w: vbox.w * 72, h: vh * 72 }, { theme: PALETTE, lang: l, grow: 1.9 });
      const at = { x: vbox.x * 72 + (vbox.w * 72 - w) / 2, y: vbox.y * 72 + (vh * 72 - h) / 2 };
      shapes += diagramGroup(laid, { w, h }, at, diagramName(s.diagrama.clase, l), diagramAlt(s.diagrama, l), { host: "p", next: ids.next, theme: PALETTE, lang: l });
    }
    const asset = s.imagen && assets.get(assetKey(s.imagen.archivo));
    if (s.imagen && asset) {
      const cap = s.imagen.pie ? 0.4 : 0;
      const b = imageBox({ ...s.imagen, px: { w: asset.width * 4, h: asset.height * 4 } }, vbox.w * 72, (vh - cap) * 72);
      // Sin tamaño pedido, llena el espacio que tiene.
      const at = { x: vbox.x * 72 + (vbox.w * 72 - b.w) / 2, y: vbox.y * 72 + ((vh - cap) * 72 - b.h) / 2 };
      image = s.imagen.archivo;
      shapes += `<p:pic><p:nvPicPr><p:cNvPr id="${ids.next()}" name="Imagen" descr="${esc(s.imagen.alt ?? s.imagen.pie ?? "")}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>${pictureFill("p", "rId2", asset, { ...at, w: b.w, h: b.h }, s.imagen.recorte === "circulo")}</p:pic>`;
      if (s.imagen.pie) shapes += textSp(ids, "Pie de imagen", { x: vbox.x, y: (at.y + b.h) / 72 + 0.08, w: vbox.w, h: 0.3 }, `<a:p><a:pPr algn="ctr"/>${runs(s.imagen.pie, { sz: 1200, color: PALETTE.muted, i: true }, l)}</a:p>`);
    }
    if (note) shapes += textSp(ids, "Fuente", { x: vbox.x, y: noteY, w: vbox.w, h: 0.25 }, `<a:p>${runs(`${DOC_TEXT[l].source}: ${note}`, { sz: 1000, color: PALETTE.muted, i: true }, l)}</a:p>`);
    shapes += footer(ids, doc, index + 1);
    return { xml: slideBody(shapes), chart, image };
  }

  const THEME = `${XML}<a:theme xmlns:a="${NS.a}" name="Documento"><a:themeElements><a:clrScheme name="Documento"><a:dk1><a:srgbClr val="${PALETTE.ink}"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="${PALETTE.head}"/></a:dk2><a:lt2><a:srgbClr val="${PALETTE.zebra}"/></a:lt2>${PALETTE.series.slice(0, 6).map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join("")}<a:hlink><a:srgbClr val="${PALETTE.accent}"/></a:hlink><a:folHlink><a:srgbClr val="${PALETTE.series[3]}"/></a:folHlink></a:clrScheme><a:fontScheme name="Documento"><a:majorFont><a:latin typeface="${FONT}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${FONT}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Documento"><a:fillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${'<a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>'.repeat(3)}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${'<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

  const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

  function masterXml(): string {
    const lvl = (n: number, sz: number) => `<a:lvl${n}pPr marL="${(n - 1) * 342900}" indent="-285750" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:spcBef><a:spcPts val="600"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="${sz}" kern="1200">${solid(PALETTE.ink)}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${n}pPr>`;
    return (
      `${XML}<p:sldMaster ${P}><p:cSld><p:bg><p:bgPr>${solid("FFFFFF")}<a:effectLst/></p:bgPr></p:bg><p:spTree>${GROUP}` +
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Título"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm({ x: 0.6, y: 0.4, w: 12.13, h: 0.95 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr vert="horz" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="b"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="${lang("es")}"/><a:t>Título</a:t></a:r></a:p></p:txBody></p:sp>` +
      `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Texto"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm({ x: 0.6, y: 1.75, w: 12.13, h: 4.95 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr vert="horz" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr lvl="0"/><a:r><a:rPr lang="${lang("es")}"/><a:t>Texto</a:t></a:r></a:p></p:txBody></p:sp>` +
      `</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
      `<p:txStyles><p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="2800" b="1" kern="1200">${solid(PALETTE.head)}<a:latin typeface="+mj-lt"/><a:ea typeface="+mj-ea"/><a:cs typeface="+mj-cs"/></a:defRPr></a:lvl1pPr></p:titleStyle>` +
      `<p:bodyStyle>${[1, 2, 3, 4, 5].map((n) => lvl(n, 2200 - n * 200)).join("")}</p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang="${lang("es")}"/></a:defPPr></p:otherStyle></p:txStyles></p:sldMaster>`
    );
  }

  const LAYOUT = `${XML}<p:sldLayout ${P} type="titleOnly" preserve="1"><p:cSld name="Solo título"><p:spTree>${GROUP}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Título"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="${lang("es")}"/><a:t>Título</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  return { slideXml, masterXml, THEME, LAYOUT };
}

export async function buildPptx(doc: DocIR, payload: unknown, created: Date, assets: Assets = new Map()): Promise<Buffer> {
  const files: Files = {};
  const { slideXml, masterXml, THEME, LAYOUT } = kit(doc.tema, assets);
  const overrides: Array<[string, string]> = [
    ["/ppt/presentation.xml", CT.pptx],
    ["/ppt/slideMasters/slideMaster1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"],
    ["/ppt/slideLayouts/slideLayout1.xml", "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"],
    ["/ppt/theme/theme1.xml", CT.theme],
    ["/ppt/presProps.xml", "application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"],
    ["/ppt/viewProps.xml", "application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"],
    ["/ppt/tableStyles.xml", "application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"],
    ["/docProps/core.xml", CT.core],
    ["/customXml/itemProps1.xml", CT.customXmlProps],
  ];
  const rels: Rel[] = [{ id: "rId1", type: REL.slideMaster, target: "slideMasters/slideMaster1.xml" }];
  const ids: string[] = [];
  let chartNo = 0;
  for (const [i, s] of doc.diapositivas.entries()) {
    await breathe();
    const n = i + 1;
    const built = slideXml(doc, s, i, chartNo + 1);
    files[`ppt/slides/slide${n}.xml`] = built.xml;
    const srels: Rel[] = [{ id: "rId1", type: REL.slideLayout, target: "../slideLayouts/slideLayout1.xml" }];
    if (built.chart) {
      chartNo++;
      const c = built.chart.chart;
      const wb = chartWorkbook(c, { lang: doc.idioma, author: doc.autor, created, theme: doc.tema });
      files[`ppt/embeddings/Microsoft_Excel_Sheet${chartNo}.xlsx`] = wb.bytes;
      const showTitle = Boolean(c.titulo) && c.titulo !== s.titulo;
      files[`ppt/charts/chart${chartNo}.xml`] = chartXml(c, wb.refs, { lang: doc.idioma, theme: doc.tema, showTitle, external: "rId1", scale: 1.2 });
      files[`ppt/charts/_rels/chart${chartNo}.xml.rels`] = relsXml([{ id: "rId1", type: REL.package, target: `../embeddings/Microsoft_Excel_Sheet${chartNo}.xlsx` }]);
      overrides.push([`/ppt/charts/chart${chartNo}.xml`, CT.chart]);
      srels.push({ id: "rId2", type: REL.chart, target: `../charts/chart${chartNo}.xml` });
    }
    if (built.image) {
      const a = assets.get(assetKey(built.image))!;
      const file = `image${[...assets.keys()].indexOf(assetKey(built.image)) + 1}.${a.type}`;
      files[`ppt/media/${file}`] = a.bytes;
      srels.push({ id: "rId2", type: REL.image, target: `../media/${file}` });
    }
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = relsXml(srels);
    overrides.push([`/ppt/slides/slide${n}.xml`, "application/vnd.openxmlformats-officedocument.presentationml.slide+xml"]);
    rels.push({ id: `rId${n + 1}`, type: REL.slide, target: `slides/slide${n}.xml` });
    ids.push(`<p:sldId id="${255 + n}" r:id="rId${n + 1}"/>`);
  }
  const count = doc.diapositivas.length;
  rels.push({ id: `rId${count + 2}`, type: REL.presProps, target: "presProps.xml" }, { id: `rId${count + 3}`, type: REL.viewProps, target: "viewProps.xml" }, { id: `rId${count + 4}`, type: REL.theme, target: "theme/theme1.xml" }, { id: `rId${count + 5}`, type: REL.tableStyles, target: "tableStyles.xml" });
  files["ppt/presentation.xml"] = `${XML}<p:presentation ${P} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${ids.join("")}</p:sldIdLst><p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr><a:defRPr lang="${lang(doc.idioma)}"/></a:defPPr></p:defaultTextStyle></p:presentation>`;
  files["ppt/slideMasters/slideMaster1.xml"] = masterXml();
  files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = relsXml([
    { id: "rId1", type: REL.slideLayout, target: "../slideLayouts/slideLayout1.xml" },
    { id: "rId2", type: REL.theme, target: "../theme/theme1.xml" },
  ]);
  files["ppt/slideLayouts/slideLayout1.xml"] = LAYOUT;
  files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = relsXml([{ id: "rId1", type: REL.slideMaster, target: "../slideMasters/slideMaster1.xml" }]);
  files["ppt/theme/theme1.xml"] = THEME;
  files["ppt/presProps.xml"] = `${XML}<p:presentationPr ${P}/>`;
  files["ppt/viewProps.xml"] = `${XML}<p:viewPr ${P}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="72008" cy="72008"/></p:viewPr>`;
  files["ppt/tableStyles.xml"] = `${XML}<a:tblStyleLst xmlns:a="${NS.a}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`;
  files["docProps/core.xml"] = corePropsXml(doc.titulo, doc.autor, created);
  files["_rels/.rels"] = relsXml([
    { id: "rId1", type: REL.officeDocument, target: "ppt/presentation.xml" },
    { id: "rId2", type: REL.coreProps, target: "docProps/core.xml" },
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
