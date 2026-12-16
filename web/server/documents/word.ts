/**
 * Word (.docx): portada opcional, títulos, párrafos con negrita y cursiva, listas, tablas legibles y gráficas nativas
 * (editables con «Editar datos»). Letra Calibri, colores sobrios y los mismos de los demás formatos. Las tablas repiten su
 * encabezado en cada página, no parten una fila entre dos páginas y, si caben, se quedan juntas.
 */
import {
  DOC_TEXT,
  FONT,
  PALETTE,
  chartAlt,
  formatValue,
  parseInline,
  type BlockIR,
  type ChartIR,
  type DocIR,
  type Lang,
  type TableIR,
} from "../../shared/documents.js";
import { chartXml } from "./chartXml.js";
import { chartWorkbook } from "./excel.js";
import { columnShares } from "./layout.js";
import { CT, NS, REL, XML, contentTypesXml, corePropsXml, breathe, embedSpec, emu, esc, relsXml, zipAsync, type Files, type Rel } from "./ooxml.js";

const W = `xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="${NS.a}" xmlns:c="${NS.c}"`;
/** Ancho del texto en una página Carta con márgenes de 1 pulgada (twips). */
const TEXT_W = 9360;
const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

type RunOpts = { b?: boolean; i?: boolean; color?: string; sz?: number };

/** Las propiedades de un texto, en el orden que el esquema pide. */
const rPr = (o: RunOpts) => {
  const x = `${o.b ? "<w:b/><w:bCs/>" : ""}${o.i ? "<w:i/><w:iCs/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.sz ? `<w:sz w:val="${o.sz}"/><w:szCs w:val="${o.sz}"/>` : ""}`;
  return x ? `<w:rPr>${x}</w:rPr>` : "";
};

/** Un texto en pedazos con su formato; los saltos de línea del texto pasan a saltos de Word. */
function runs(text: string, base: RunOpts = {}): string {
  return parseInline(text)
    .map((r) => {
      const props = rPr({ ...base, b: base.b || r.b, i: base.i || r.i });
      return r.t
        .split("\n")
        .map((line, k) => `<w:r>${props}${k ? "<w:br/>" : ""}<w:t xml:space="preserve">${esc(line)}</w:t></w:r>`)
        .join("");
    })
    .join("");
}

const para = (style: string | null, inner: string, ppr = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${ppr}</w:pPr>${inner}</w:p>`;

function colWidths(t: TableIR, lang: Lang): number[] {
  const w = columnShares(t, lang).map((x) => Math.round(TEXT_W * x));
  w[w.length - 1] += TEXT_W - w.reduce((a, b) => a + b, 0);
  return w;
}

function tableXml(t: TableIR, lang: Lang): string {
  const widths = colWidths(t, lang);
  const compact = t.filas.length <= 14;
  const jc = (a: string) => (a === "derecha" ? "right" : a === "centro" ? "center" : "left");
  const cell = (text: string, j: number, o: { head?: boolean; fill?: string; bold?: boolean; top?: boolean; keep: boolean }) => {
    const col = t.columnas[j];
    const shade = o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.fill}"/>` : "";
    const borders = o.top ? `<w:tcBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="${PALETTE.ink}"/></w:tcBorders>` : "";
    return (
      `<w:tc><w:tcPr><w:tcW w:w="${widths[j]}" w:type="dxa"/>${borders}${shade}<w:vAlign w:val="center"/></w:tcPr>` +
      para("TableText", runs(text, { b: o.head || o.bold, color: o.head ? PALETTE.headInk : undefined }), `${o.keep ? "<w:keepNext/>" : ""}<w:jc w:val="${jc(col.alinear)}"/>`) +
      "</w:tc>"
    );
  };
  const head = `<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${t.columnas.map((c, j) => cell(c.titulo, j, { head: true, fill: PALETTE.head, keep: true })).join("")}</w:tr>`;
  const body = t.filas
    .map((r, i) => {
      const total = t.totales && i === t.filas.length - 1;
      const keep = compact ? i < t.filas.length - 1 : i < 1;
      const fill = total ? PALETTE.zebra : i % 2 === 1 ? PALETTE.zebra : undefined;
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${t.columnas.map((c, j) => cell(formatValue(r[j] ?? null, c.formato, c.decimales, lang), j, { fill, bold: total, top: total, keep })).join("")}</w:tr>`;
    })
    .join("");
  const line = (name: string, color: string, sz: number) => `<w:${name} w:val="single" w:sz="${sz}" w:space="0" w:color="${color}"/>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${TEXT_W}" w:type="dxa"/><w:tblBorders>${line("top", PALETTE.head, 8)}${line("bottom", PALETTE.head, 8)}${line("insideH", PALETTE.lineSoft, 4)}</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="55" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="55" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0420" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${head}${body}</w:tbl>`
  );
}

type Chart = { n: number; chart: ChartIR };

function drawingXml(chart: ChartIR, id: number, rid: string, lang: Lang): string {
  const w = emu(6.5);
  const h = emu(chart.grafica === "torta" ? 3.7 : 3.5);
  const name = `${DOC_TEXT[lang].chart} ${id}`;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="${esc(name)}" descr="${esc(chartAlt(chart, lang))}"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="${NS.c}"><c:chart r:id="${rid}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

function stylesXml(lang: Lang): string {
  const locale = lang === "es" ? "es-CO" : "en-US";
  const font = `<w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/>`;
  const style = (id: string, name: string, o: { based?: string; next?: string; ppr?: string; rpr?: string; q?: boolean }) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${o.based ? `<w:basedOn w:val="${o.based}"/>` : ""}${o.next ? `<w:next w:val="${o.next}"/>` : ""}${o.q ? "<w:qFormat/>" : ""}${o.ppr ? `<w:pPr>${o.ppr}</w:pPr>` : ""}${o.rpr ? `<w:rPr>${o.rpr}</w:rPr>` : ""}</w:style>`;
  const sz = (n: number) => `<w:sz w:val="${n}"/><w:szCs w:val="${n}"/>`;
  const color = (c: string) => `<w:color w:val="${c}"/>`;
  return (
    `${XML}<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr>${font}${sz(22)}<w:lang w:val="${locale}" w:eastAsia="${locale}" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr>${color(PALETTE.ink)}</w:rPr></w:style>` +
    style("Title", "Title", { based: "Normal", next: "Normal", q: true, ppr: '<w:keepNext/><w:spacing w:before="0" w:after="120" w:line="240" w:lineRule="auto"/>', rpr: `<w:b/><w:bCs/>${color(PALETTE.head)}${sz(60)}` }) +
    style("Subtitle", "Subtitle", { based: "Normal", next: "Normal", q: true, ppr: '<w:spacing w:before="0" w:after="200"/>', rpr: `${color(PALETTE.muted)}${sz(30)}` }) +
    style("Heading1", "heading 1", { based: "Normal", next: "Normal", q: true, ppr: `<w:keepNext/><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="3" w:color="${PALETTE.line}"/></w:pBdr><w:spacing w:before="400" w:after="160" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="0"/>`, rpr: `<w:b/><w:bCs/>${color(PALETTE.head)}${sz(34)}` }) +
    style("Heading2", "heading 2", { based: "Normal", next: "Normal", q: true, ppr: '<w:keepNext/><w:keepLines/><w:spacing w:before="280" w:after="100" w:line="240" w:lineRule="auto"/><w:outlineLvl w:val="1"/>', rpr: `<w:b/><w:bCs/>${color(PALETTE.ink)}${sz(26)}` }) +
    style("Caption", "caption", { based: "Normal", next: "Normal", q: true, ppr: '<w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="100" w:line="240" w:lineRule="auto"/>', rpr: `<w:b/><w:bCs/>${color(PALETTE.ink)}${sz(21)}` }) +
    style("Source", "Source", { based: "Normal", next: "Normal", ppr: '<w:spacing w:before="80" w:after="240" w:line="240" w:lineRule="auto"/>', rpr: `<w:i/><w:iCs/>${color(PALETTE.muted)}${sz(18)}` }) +
    style("ListParagraph", "List Paragraph", { based: "Normal", q: true, ppr: '<w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/>' }) +
    style("Callout", "Callout", { based: "Normal", ppr: `<w:keepLines/><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${PALETTE.series[0]}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${PALETTE.callout}"/><w:spacing w:before="160" w:after="160"/><w:ind w:left="200" w:right="100"/>` }) +
    style("Note", "Note", { based: "Normal", ppr: `<w:keepLines/><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${PALETTE.series[6]}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${PALETTE.note}"/><w:spacing w:before="160" w:after="160"/><w:ind w:left="200" w:right="100"/>`, rpr: color(PALETTE.muted) }) +
    style("TableText", "Table Text", { based: "Normal", ppr: '<w:spacing w:before="0" w:after="0" w:line="252" w:lineRule="auto"/>', rpr: sz(20) }) +
    style("Footer", "footer", { based: "Normal", ppr: `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="${PALETTE.line}"/></w:pBdr><w:tabs><w:tab w:val="right" w:pos="${TEXT_W}"/></w:tabs><w:spacing w:before="0" w:after="0"/>`, rpr: `${color(PALETTE.muted)}${sz(18)}` }) +
    `</w:styles>`
  );
}

function numberingXml(ordered: number): string {
  const lvl = (fmt: string, text: string, rpr: string) =>
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>${rpr}</w:lvl>`;
  const nums = ['<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'];
  for (let n = 0; n < ordered; n++) nums.push(`<w:num w:numId="${n + 2}"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`);
  return (
    `${XML}<w:numbering xmlns:w="${NS.w}">` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="singleLevel"/>${lvl("bullet", "•", `<w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:hint="default"/>${`<w:color w:val="${PALETTE.series[0]}"/>`}</w:rPr>`)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="singleLevel"/>${lvl("decimal", "%1.", `<w:rPr><w:b/><w:color w:val="${PALETTE.head}"/></w:rPr>`)}</w:abstractNum>` +
    `${nums.join("")}</w:numbering>`
  );
}

function footerXml(doc: DocIR): string {
  const t = DOC_TEXT[doc.idioma];
  const field = (code: string) => `<w:fldSimple w:instr=" ${code} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
  const short = doc.titulo.length > 70 ? `${doc.titulo.slice(0, 69)}…` : doc.titulo;
  return `${XML}<w:ftr xmlns:w="${NS.w}" xmlns:r="${NS.r}">${para("Footer", `<w:r><w:t xml:space="preserve">${esc(short)}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t xml:space="preserve">${t.page} </w:t></w:r>${field("PAGE")}<w:r><w:t xml:space="preserve"> ${t.of} </w:t></w:r>${field("NUMPAGES")}`)}</w:ftr>`;
}

function dateText(iso: string, lang: Lang): string {
  return formatValue(iso, "fecha", 0, lang);
}

function coverXml(doc: DocIR): string {
  const t = DOC_TEXT[doc.idioma];
  const out: string[] = [];
  out.push(para("Normal", "", '<w:spacing w:before="2600" w:after="0"/>'));
  out.push(para("Normal", "", `<w:pBdr><w:top w:val="single" w:sz="36" w:space="1" w:color="${PALETTE.series[0]}"/></w:pBdr><w:spacing w:before="0" w:after="240"/>`));
  out.push(para("Title", runs(doc.titulo, { sz: 72 })));
  if (doc.subtitulo) out.push(para("Subtitle", runs(doc.subtitulo)));
  for (const d of doc.portada?.detalle ?? []) out.push(para("Normal", runs(d, { color: PALETTE.muted, sz: 24 }), '<w:spacing w:before="0" w:after="60"/>'));
  out.push(para("Normal", runs(`${t.by} ${doc.autor}`, { color: PALETTE.ink, sz: 24 }) + `<w:r><w:br/></w:r>` + runs(dateText(doc.fecha, doc.idioma), { color: PALETTE.muted, sz: 22 }), '<w:spacing w:before="3600" w:after="0"/>'));
  out.push(BREAK);
  return out.join("");
}

function headXml(doc: DocIR): string {
  const t = DOC_TEXT[doc.idioma];
  const out = [para("Title", runs(doc.titulo))];
  if (doc.subtitulo) out.push(para("Subtitle", runs(doc.subtitulo)));
  out.push(para("Normal", runs(`${t.by} ${doc.autor} · ${dateText(doc.fecha, doc.idioma)}`, { color: PALETTE.muted, sz: 20 }), `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="${PALETTE.line}"/></w:pBdr><w:spacing w:before="0" w:after="200"/>`));
  return out.join("");
}

export async function buildDocx(doc: DocIR, payload: unknown, created: Date): Promise<Buffer> {
  const lang = doc.idioma;
  const files: Files = {};
  const rels: Rel[] = [
    { id: "rIdStyles", type: REL.styles, target: "styles.xml" },
    { id: "rIdNumbering", type: REL.numbering, target: "numbering.xml" },
    { id: "rIdSettings", type: REL.settings, target: "settings.xml" },
    { id: "rIdFooter", type: REL.footer, target: "footer1.xml" },
  ];
  const overrides: Array<[string, string]> = [
    ["/word/document.xml", CT.docx],
    ["/word/styles.xml", CT.styles],
    ["/word/numbering.xml", CT.numbering],
    ["/word/settings.xml", CT.settings],
    ["/word/footer1.xml", CT.footer],
    ["/docProps/core.xml", CT.core],
    ["/customXml/itemProps1.xml", CT.customXmlProps],
  ];
  const charts: Chart[] = [];
  let ordered = 0;
  let docPrId = 0;

  const body: string[] = [];
  body.push(doc.portada ? coverXml(doc) : headXml(doc));

  const caption = (text?: string) => (text ? para("Caption", runs(text)) : "");
  const source = (text?: string) => (text ? para("Source", runs(`${DOC_TEXT[lang].source}: ${text}`)) : "");

  const block = (b: BlockIR) => {
    switch (b.tipo) {
      case "parrafo":
        body.push(para(b.estilo === "destacado" ? "Callout" : b.estilo === "nota" ? "Note" : null, runs(b.texto)));
        break;
      case "subtitulo":
        body.push(para("Heading2", runs(b.texto)));
        break;
      case "lista": {
        const numId = b.ordenada ? ++ordered + 1 : 1;
        for (const it of b.items) body.push(para("ListParagraph", runs(it), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>`));
        break;
      }
      case "tabla":
        body.push(caption(b.titulo), tableXml(b, lang), source(b.fuente) || para("Normal", "", '<w:spacing w:before="0" w:after="120"/>'));
        break;
      case "grafica": {
        const n = charts.length + 1;
        charts.push({ n, chart: b });
        body.push(caption(b.titulo), para("Normal", drawingXml(b, ++docPrId, `rIdChart${n}`, lang), '<w:keepNext/><w:keepLines/><w:spacing w:before="0" w:after="60"/><w:jc w:val="center"/>'), source(b.fuente) || para("Normal", "", '<w:spacing w:before="0" w:after="120"/>'));
        break;
      }
      case "salto":
        body.push(BREAK);
        break;
    }
  };
  for (const s of doc.secciones) {
    body.push(para("Heading1", runs(s.titulo)));
    s.bloques.forEach(block);
  }

  for (const { n, chart } of charts) {
    await breathe();
    const wb = chartWorkbook(chart, { lang, author: doc.autor, created });
    files[`word/embeddings/Microsoft_Excel_Sheet${n}.xlsx`] = wb.bytes;
    files[`word/charts/chart${n}.xml`] = chartXml(chart, wb.refs, { lang, showTitle: false, external: "rId1" });
    files[`word/charts/_rels/chart${n}.xml.rels`] = relsXml([{ id: "rId1", type: REL.package, target: `../embeddings/Microsoft_Excel_Sheet${n}.xlsx` }]);
    overrides.push([`/word/charts/chart${n}.xml`, CT.chart]);
    rels.push({ id: `rIdChart${n}`, type: REL.chart, target: `charts/chart${n}.xml` });
  }

  const sect = `<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1300" w:left="1440" w:header="708" w:footer="600" w:gutter="0"/>${doc.portada ? "<w:titlePg/>" : ""}</w:sectPr>`;
  files["word/document.xml"] = `${XML}<w:document ${W}><w:body>${body.join("")}${sect}</w:body></w:document>`;
  files["word/styles.xml"] = stylesXml(lang);
  files["word/numbering.xml"] = numberingXml(ordered);
  files["word/settings.xml"] = `${XML}<w:settings xmlns:w="${NS.w}"><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="${lang === "es" ? "es-CO" : "en-US"}"/></w:settings>`;
  files["word/footer1.xml"] = footerXml(doc);
  files["docProps/core.xml"] = corePropsXml(doc.titulo, doc.autor, created);
  files["_rels/.rels"] = relsXml([
    { id: "rId1", type: REL.officeDocument, target: "word/document.xml" },
    { id: "rId2", type: REL.coreProps, target: "docProps/core.xml" },
  ]);
  files["[Content_Types].xml"] = contentTypesXml(
    [
      ["rels", CT.rels],
      ["xml", CT.xml],
      ["xlsx", CT.embeddedXlsx],
    ],
    overrides,
  );
  return zipAsync(embedSpec("docx", files, payload, { relsPath: "word/_rels/document.xml.rels", rels }));
}
