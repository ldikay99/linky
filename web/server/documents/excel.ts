/**
 * Excel (.xlsx): hojas con encabezado fijo y filtros, formatos de número reales (no texto), fórmulas con su valor calculado
 * y gráficas nativas. Lo escribe Linky directamente (un libro es un zip de XML) para controlar cada detalle: el texto jamás
 * se escribe como fórmula, así que un valor como «=CMD(...)» queda como texto en la celda.
 */
import {
  chartAlt,
  colLetter,
  excelSerial,
  sheetLook,
  formatValue,
  imageBox,
  type CellLook,
  type ChartIR,
  type ColIR,
  type DocIR,
  type Lang,
  type Scalar,
  type SheetCellIR,
  type SheetChartIR,
  type SheetIR,
  type Theme,
} from "../../shared/documents.js";
import { diagramAlt, diagramName, fitDiagram } from "../../shared/diagram/index.js";
import { assetKey, type Assets } from "./images/index.js";
import { diagramGroup, pictureFill } from "./officeShapes.js";
import { absRange, chartData, chartXml, valueColumns, type ChartRefs } from "./chartXml.js";
import { CT, NS, REL, XML, contentTypesXml, corePropsXml, embedSpec, esc, numFmtCode, relsXml, zip, zipAsync, type Files, type Rel } from "./ooxml.js";

const FORMULA_TRIGGER = /^[=+\-@\t\r]/;
const SPREADSHEET = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS.r}"`;

/** Registro de estilos: cada combinación distinta de formato, alineación y borde se escribe una sola vez. */
class Styles {
  private numFmts = new Map<string, number>();
  private xfs: string[] = [];
  private index = new Map<string, number>();
  private fonts: Array<{ b: boolean; c: string }>;
  private fills: string[] = [];
  constructor(private theme: Theme) {
    this.fonts = [
      { b: false, c: theme.ink },
      { b: true, c: theme.ink },
      { b: true, c: theme.headInk },
    ];
    this.xf({ font: 0, fill: 0, border: 0, fmt: "General", align: "izquierda" });
  }
  private fmtId(code: string): number {
    if (code === "General") return 0;
    if (code === "0%") return 9;
    if (code === "#,##0") return 3;
    if (code === "#,##0.00") return 4;
    let id = this.numFmts.get(code);
    if (!id) {
      id = 164 + this.numFmts.size;
      this.numFmts.set(code, id);
    }
    return id;
  }
  xf(o: { font: number; fill: number; border: number; fmt: string; align: "izquierda" | "centro" | "derecha"; wrap?: boolean; quote?: boolean; valign?: "center" | "top" }): number {
    const key = `${o.font},${o.fill},${o.border},${o.fmt},${o.align},${o.wrap ? 1 : 0},${o.quote ? 1 : 0},${o.valign ?? ""}`;
    const known = this.index.get(key);
    if (known !== undefined) return known;
    const h = o.align === "derecha" ? "right" : o.align === "centro" ? "center" : "left";
    const id = this.fmtId(o.fmt);
    const xml = `<xf numFmtId="${id}" fontId="${o.font}" fillId="${o.fill}" borderId="${o.border}" xfId="0"${id ? ' applyNumberFormat="1"' : ""} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"${o.quote ? ' quotePrefix="1"' : ""}><alignment horizontal="${h}" vertical="${o.valign ?? "center"}"${o.wrap ? ' wrapText="1"' : ""}/></xf>`;
    this.xfs.push(xml);
    this.index.set(key, this.xfs.length - 1);
    return this.xfs.length - 1;
  }
  /** La letra y el fondo que se pidieron para una celda; lo que no se pidió queda como estaba. */
  look(l: CellLook | null, base: { font: number; fill: number }): { font: number; fill: number } {
    if (!l) return base;
    const was = this.fonts[base.font];
    const f = { b: l.negrita ?? was.b, c: l.color ?? was.c };
    let font = this.fonts.findIndex((x) => x.b === f.b && x.c === f.c);
    if (font < 0) font = this.fonts.push(f) - 1;
    if (!l.fondo) return { font, fill: "fondo" in l ? 0 : base.fill };
    let fill = this.fills.indexOf(l.fondo);
    if (fill < 0) fill = this.fills.push(l.fondo) - 1;
    return { font, fill: fill + 4 };
  }
  xml(): string {
    const PALETTE = this.theme;
    const FONT = this.theme.font;
    const fonts = this.fonts
      .map((f) => `<font>${f.b ? "<b/>" : ""}<sz val="11"/><color rgb="FF${f.c}"/><name val="${FONT}"/><family val="2"/></font>`)
      .join("");
    const fills = `<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF${PALETTE.head}"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF${PALETTE.zebra}"/><bgColor indexed="64"/></patternFill></fill>`;
    const side = (name: string, c?: string, style = "thin") => (c ? `<${name} style="${style}"><color rgb="FF${c}"/></${name}>` : `<${name}/>`);
    const borders = [
      `<border><left/><right/><top/><bottom/><diagonal/></border>`,
      `<border><left/><right/>${side("top")}${side("bottom", PALETTE.lineSoft)}<diagonal/></border>`,
      `<border><left/><right/>${side("top", PALETTE.ink)}${side("bottom", PALETTE.ink)}<diagonal/></border>`,
    ].join("");
    const numFmts = [...this.numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join("");
    return (
      `${XML}<styleSheet ${SPREADSHEET}>${numFmts ? `<numFmts count="${this.numFmts.size}">${numFmts}</numFmts>` : ""}` +
      `<fonts count="${this.fonts.length}">${fonts}</fonts><fills count="${4 + this.fills.length}">${fills}${this.fills.map((c) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`).join("")}</fills><borders count="3">${borders}</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
    );
  }
}

const FONT_BODY = 0;
const FONT_BOLD = 1;
const FONT_HEAD = 2;
const FILL_NONE = 0;
const FILL_HEAD = 2;
const FILL_TOTAL = 3;
const BORDER_NONE = 0;
const BORDER_ROW = 1;
const BORDER_TOTAL = 2;

const textWidth = (s: string) => [...s].reduce((n, ch) => n + (/[A-ZÁÉÍÓÚÑMW@%]/.test(ch) ? 1.25 : /[ilIjt.,:;'! ]/.test(ch) ? 0.6 : 1), 0);

function sheetXml(sheet: SheetIR, o: { styles: Styles; strings: string[]; stringIndex: Map<string, number>; lang: Lang; first: boolean; drawing: boolean }): string {
  const { styles, lang } = o;
  const cols = sheet.columnas;
  const rows = sheet.filas;
  const str = (s: string) => {
    let i = o.stringIndex.get(s);
    if (i === undefined) {
      i = o.strings.length;
      o.strings.push(s);
      o.stringIndex.set(s, i);
    }
    return i;
  };
  const widths = cols.map((c, j) => {
    let w = textWidth(c.titulo) + 3;
    // El ancho se mide con las primeras filas: en una hoja enorme basta, y no se formatea cada celda dos veces.
    for (const r of rows.slice(0, 600)) {
      const cell = r[j];
      const v = cell !== null && typeof cell === "object" ? cell.v : cell;
      w = Math.max(w, textWidth(formatValue(v as Scalar, c.formato, c.decimales, lang)) + 2);
    }
    return Math.min(60, Math.max(9, Math.ceil(w)));
  });

  const lookOf = sheetLook(sheet.estilos);
  const head = cols
    .map((c, j) => {
      const s = styles.xf({ ...styles.look(lookOf(j + 1, 1, c.titulo), { font: FONT_HEAD, fill: FILL_HEAD }), border: BORDER_NONE, fmt: "General", align: c.alinear, wrap: true });
      return `<c r="${colLetter(j + 1)}1" s="${s}" t="s"><v>${str(c.titulo)}</v></c>`;
    })
    .join("");
  let data = `<row r="1" ht="26" customHeight="1">${head}</row>`;
  rows.forEach((r, i) => {
    const total = sheet.totales && i === rows.length - 1;
    const rowNo = i + 2;
    const cells = cols
      .map((c, j) => {
        const ref = `${colLetter(j + 1)}${rowNo}`;
        const raw = r[j] ?? null;
        const formula = raw !== null && typeof raw === "object" ? raw : null;
        const v: Scalar = formula ? formula.v : (raw as Scalar);
        const numeric = c.formato !== "texto" && c.formato !== "fecha";
        const quote = typeof v === "string" && FORMULA_TRIGGER.test(v);
        const base = { ...styles.look(lookOf(j + 1, rowNo, v), { font: total ? FONT_BOLD : FONT_BODY, fill: total ? FILL_TOTAL : FILL_NONE }), border: total ? BORDER_TOTAL : BORDER_ROW, align: c.alinear };
        if (v === null || v === "") return `<c r="${ref}" s="${styles.xf({ ...base, fmt: "General" })}"/>`;
        if (typeof v === "number" && c.formato !== "texto") {
          const s = styles.xf({ ...base, fmt: numFmtCode(numeric ? c.formato : "decimal", c.decimales, lang) });
          return `<c r="${ref}" s="${s}">${formula ? `<f>${esc(formula.f)}</f>` : ""}<v>${v}</v></c>`;
        }
        if (c.formato === "fecha" && typeof v === "string" && excelSerial(v) !== null) {
          const s = styles.xf({ ...base, fmt: numFmtCode("fecha", 0, lang) });
          return `<c r="${ref}" s="${s}"><v>${excelSerial(v)}</v></c>`;
        }
        // Un texto largo se parte dentro de su celda; si no, se sale por encima de las de al lado.
        const long = typeof v === "string" && (v.includes("\n") || textWidth(v) + 2 > widths[j]);
        const s = styles.xf({ ...base, fmt: "General", quote, ...(long ? { wrap: true, valign: "top" as const } : {}) });
        if (formula) return `<c r="${ref}" s="${s}" t="str"><f>${esc(formula.f)}</f><v>${esc(String(v))}</v></c>`;
        return `<c r="${ref}" s="${s}" t="s"><v>${str(String(v))}</v></c>`;
      })
      .join("");
    data += `<row r="${rowNo}">${cells}</row>`;
  });

  // Al imprimir, una tabla corta y sus gráficas van en una sola página: una gráfica partida no se lee.
  const margins = '<pageMargins left="0.6" right="0.6" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><pageSetup paperSize="1" orientation="landscape" fitToWidth="1" fitToHeight="' + (o.drawing && rows.length <= 45 ? 1 : 0) + '"/>';
  // Una hoja solo con gráficas.
  if (!cols.length)
    return `${XML}<worksheet ${SPREADSHEET}><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1"/><sheetViews><sheetView${o.first ? ' tabSelected="1"' : ""} showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/>${margins}${o.drawing ? '<drawing r:id="rId1"/>' : ""}</worksheet>`;
  const lastCol = colLetter(cols.length);
  const lastRow = rows.length + 1;
  const filterEnd = sheet.totales && rows.length > 1 ? lastRow - 1 : lastRow;
  const filter = rows.length > 1 ? `<autoFilter ref="A1:${lastCol}${filterEnd}"/>` : "";
  return (
    `${XML}<worksheet ${SPREADSHEET}><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${lastCol}${lastRow}"/>` +
    `<sheetViews><sheetView${o.first ? ' tabSelected="1"' : ""} showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/><cols>${widths.map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${data}</sheetData>${filter}${margins}${o.drawing ? '<drawing r:id="rId1"/>' : ""}</worksheet>`
  );
}

/** Tamaño por defecto de una gráfica en una hoja (cm). */
export const SHEET_CHART = { ancho: 15.5, alto: 9.5 };

/** Las gráficas de una hoja y, después, sus imágenes y diagramas, cada cosa con su esquina en su celda. */
export function drawingXml(sheet: SheetIR, o: { lang: Lang; theme: Theme; assets: Assets; rid: (file: string) => string }): string {
  const { lang } = o;
  const charts = sheet.graficas;
  const cm = (n: number) => Math.round(n * 360_000);
  let ids = charts.length + 1;
  const pt = (n: number) => Math.round(n * 12_700);
  const own = (sheet.dibujos ?? []).map((d) => {
    const at = `<xdr:from><xdr:col>${d.ancla.col - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${d.ancla.fila - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`;
    const wrap = (w: number, h: number, inner: string) => `<xdr:oneCellAnchor>${at}<xdr:ext cx="${pt(w)}" cy="${pt(h)}"/>${inner}<xdr:clientData/></xdr:oneCellAnchor>`;
    if (d.tipo === "diagrama") {
      const { laid, w, h } = fitDiagram(d, { w: 620, h: 520 }, { theme: o.theme, lang });
      return wrap(w, h, diagramGroup(laid, { w, h }, { x: 0, y: 0 }, diagramName(d.clase, lang), diagramAlt(d, lang), { host: "xdr", next: () => ++ids, theme: o.theme, lang }));
    }
    const a = o.assets.get(assetKey(d.archivo));
    if (!a) return "";
    const box = imageBox(d, 420, 420);
    return wrap(box.w, box.h, `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${++ids}" name="${lang === "es" ? "Imagen" : "Picture"} ${ids}" descr="${esc(d.alt ?? d.pie ?? "")}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>${pictureFill("xdr", o.rid(d.archivo), a, { x: 0, y: 0, ...box }, d.recorte === "circulo")}</xdr:pic>`);
  });
  const anchors = charts
    .map(
      (c, i) =>
        `<xdr:oneCellAnchor><xdr:from><xdr:col>${c.ancla.col - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.ancla.fila - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:ext cx="${cm(c.ancho ?? SHEET_CHART.ancho)}" cy="${cm(c.alto ?? SHEET_CHART.alto)}"/>` +
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${i + 2}" name="${lang === "es" ? "Gráfica" : "Chart"} ${i + 1}" descr="${esc(chartAlt(c, lang))}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
        `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" xmlns:r="${NS.r}" r:id="rId${i + 1}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>`,
    )
    .join("");
  return `${XML}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${NS.a}">${anchors}${own.join("")}</xdr:wsDr>`;
}

/** Los datos de una gráfica como columnas de una hoja, para que sus referencias apunten a celdas de verdad. */
export function dataColumns(c: ChartIR, lang: Lang): { columnas: ColIR[]; filas: SheetCellIR[][]; refs: (sheet: string, offset: number) => ChartRefs } {
  const d = chartData(c, lang);
  const cats = d.categorias;
  const n = Math.max(cats?.length ?? 0, ...d.columnas.map((x) => x.valores.length));
  const columnas: ColIR[] = [
    ...(cats ? [{ titulo: c.ejeX ?? (lang === "es" ? "Categoría" : "Category"), formato: "texto", decimales: 0, alinear: "izquierda" } satisfies ColIR] : []),
    ...d.columnas.map((x) => ({ titulo: x.nombre, formato: x.formato, decimales: x.decimales, alinear: "derecha" as const })),
  ];
  const filas = Array.from({ length: n }, (_, i): SheetCellIR[] => [...(cats ? [cats[i] ?? null] : []), ...d.columnas.map((x) => x.valores[i] ?? null)]);
  const first = cats ? 1 : 0;
  return {
    columnas,
    filas,
    refs: (sheet, offset) => {
      const col = (i: number) => colLetter(offset + first + i + 1);
      const to = (i: number) => d.columnas[i].valores.length + 1;
      return {
        cats: cats ? absRange(sheet, colLetter(offset + 1), 2, cats.length + 1) : absRange(sheet, col(0), 2, to(0)),
        series: valueColumns(d).map((i, k) => ({ name: absRange(sheet, col(i), 1, 1), values: absRange(sheet, col(i), 2, to(i)), ...(d.x ? { x: absRange(sheet, col(d.x[k]), 2, to(d.x[k])) } : {}) })),
      };
    },
  };
}

function uniqueName(base: string, sheets: SheetIR[]): string {
  const taken = new Set(sheets.map((s) => s.nombre.toLowerCase()));
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} ${i}`;
  return name;
}

const sheetRef = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

/** Las partes del libro (sin la copia del pedido). Sirve para el .xlsx de la persona y para el libro pequeño de las gráficas de Word y PowerPoint. */
function workbookFiles(own: SheetIR[], o: { title: string; author: string; lang: Lang; created: Date; theme: Theme; assets?: Assets }): { files: Files; rels: Rel[] } {
  // Lo que una gráfica ordena o agrupa no está en la hoja tal cual: sus datos van en una hoja aparte, que se puede revisar y cambiar.
  const extra = new Map<SheetChartIR, ChartRefs>();
  const helper: SheetIR = { nombre: uniqueName(o.lang === "es" ? "Datos de gráficas" : "Chart data", own), columnas: [], filas: [], totales: false, graficas: [] };
  for (const g of own.flatMap((s) => s.graficas)) {
    if (!g.aparte) continue;
    const d = dataColumns(g, o.lang);
    const offset = helper.columnas.length;
    extra.set(g, d.refs(helper.nombre, offset));
    helper.columnas.push(...d.columnas);
    d.filas.forEach((r, i) => {
      const row = (helper.filas[i] ??= []);
      while (row.length < offset) row.push(null);
      row.push(...r);
    });
  }
  const sheets = helper.columnas.length ? [...own, helper] : own;
  const assets = o.assets ?? new Map();
  const styles = new Styles(o.theme);
  const strings: string[] = [];
  const stringIndex = new Map<string, number>();
  const files: Files = {};
  const overrides: Array<[string, string]> = [
    ["/xl/workbook.xml", CT.xlsx],
    ["/xl/styles.xml", CT.sheetStyles],
    ["/xl/sharedStrings.xml", CT.sharedStrings],
    ["/docProps/core.xml", CT.core],
      ];
  const rels: Rel[] = [];
  let chartNo = 0;
  const names: string[] = [];
  sheets.forEach((s, i) => {
    const n = i + 1;
    const hasCharts = s.graficas.length > 0 || Boolean(s.dibujos?.length);
    files[`xl/worksheets/sheet${n}.xml`] = sheetXml(s, { styles, strings, stringIndex, lang: o.lang, first: i === 0, drawing: hasCharts });
    overrides.push([`/xl/worksheets/sheet${n}.xml`, CT.worksheet]);
    rels.push({ id: `rId${n}`, type: REL.worksheet, target: `worksheets/sheet${n}.xml` });
    const last = s.filas.length + 1;
    if (s.columnas.length) names.push(
      `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(sheetRef(s.nombre))}!$A$1:$${colLetter(s.columnas.length)}$${s.totales && s.filas.length > 1 ? last - 1 : last}</definedName>`,
      `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(sheetRef(s.nombre))}!$1:$1</definedName>`,
    );
    if (hasCharts) {
      files[`xl/worksheets/_rels/sheet${n}.xml.rels`] = relsXml([{ id: "rId1", type: REL.drawing, target: `../drawings/drawing${n}.xml` }]);
      overrides.push([`/xl/drawings/drawing${n}.xml`, CT.drawing]);
      const drels: Rel[] = [];
      s.graficas.forEach((g, k) => {
        chartNo++;
        const r = g.rango;
        const from = r.hoja ?? s.nombre;
        const cats = absRange(from, r.categorias, r.desde, r.hasta);
        const refs = extra.get(g) ?? { cats, series: r.series.map((l, i) => ({ name: absRange(from, l, 1, 1), values: absRange(from, l, r.desde, r.hasta), x: r.x ? absRange(from, r.x[i], r.desde, r.hasta) : cats })) };
        files[`xl/charts/chart${chartNo}.xml`] = chartXml(g, refs, { lang: o.lang, theme: o.theme, showTitle: true });
        overrides.push([`/xl/charts/chart${chartNo}.xml`, CT.chart]);
        drels.push({ id: `rId${k + 1}`, type: REL.chart, target: `../charts/chart${chartNo}.xml` });
      });
      const rid = (file: string) => {
        const a = assets.get(assetKey(file))!;
        const target = `image${[...assets.keys()].indexOf(assetKey(file)) + 1}.${a.type}`;
        files[`xl/media/${target}`] = a.bytes;
        const known = drels.find((r) => r.target === `../media/${target}`);
        if (known) return known.id;
        drels.push({ id: `rId${drels.length + 1}`, type: REL.image, target: `../media/${target}` });
        return `rId${drels.length}`;
      };
      files[`xl/drawings/drawing${n}.xml`] = drawingXml(s, { lang: o.lang, theme: o.theme, assets, rid });
      files[`xl/drawings/_rels/drawing${n}.xml.rels`] = relsXml(drels);
    }
  });
  const count = sheets.length;
  rels.push({ id: `rId${count + 1}`, type: REL.styles, target: "styles.xml" }, { id: `rId${count + 2}`, type: REL.sharedStrings, target: "sharedStrings.xml" });
  files["xl/workbook.xml"] =
    `${XML}<workbook ${SPREADSHEET}><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews>` +
    `<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.nombre)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${names.length ? `<definedNames>${names.join("")}</definedNames>` : ""}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  files["xl/styles.xml"] = styles.xml();
  files["xl/sharedStrings.xml"] = `${XML}<sst ${SPREADSHEET} count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join("")}</sst>`;
  files["docProps/core.xml"] = corePropsXml(o.title, o.author, o.created);
  files["_rels/.rels"] = relsXml([
    { id: "rId1", type: REL.officeDocument, target: "xl/workbook.xml" },
    { id: "rId2", type: REL.coreProps, target: "docProps/core.xml" },
  ]);
  files["[Content_Types].xml"] = contentTypesXml(
    [
      ["rels", CT.rels],
      ["xml", CT.xml],
      ["png", "image/png"],
      ["jpeg", "image/jpeg"],
    ],
    overrides,
  );
  return { files, rels };
}

/** El libro de la persona: una hoja por tabla, con la copia del pedido para la vista previa. */
export async function buildXlsx(doc: DocIR, payload: unknown, created: Date, assets?: Assets): Promise<Buffer> {
  const { files, rels } = workbookFiles(doc.hojas, { title: doc.titulo, author: doc.autor, lang: doc.idioma, created, theme: doc.tema, assets });
  return zipAsync(embedSpec("xlsx", files, payload, { relsPath: "xl/_rels/workbook.xml.rels", rels }));
}

/** El libro mínimo con los datos de una gráfica: va incrustado en Word y PowerPoint para que «Editar datos» funcione. */
export function chartWorkbook(c: ChartIR, o: { lang: Lang; author: string; created: Date; theme: Theme }): { bytes: Buffer; refs: ChartRefs } {
  const name = o.lang === "es" ? "Datos" : "Data";
  const d = dataColumns(c, o.lang);
  const sheet: SheetIR = { nombre: name, columnas: d.columnas, filas: d.filas, totales: false, graficas: [] };
  const { files, rels } = workbookFiles([sheet], { title: c.titulo ?? name, author: o.author, lang: o.lang, created: o.created, theme: o.theme });
  // Sin copia del pedido: no es un documento aparte. Las relaciones del libro se escriben aquí.
  files["xl/_rels/workbook.xml.rels"] = relsXml(rels);
  files["[Content_Types].xml"] = contentTypesXml(
    [
      ["rels", CT.rels],
      ["xml", CT.xml],
    ],
    [
      ["/xl/workbook.xml", CT.xlsx],
      ["/xl/worksheets/sheet1.xml", CT.worksheet],
      ["/xl/styles.xml", CT.sheetStyles],
      ["/xl/sharedStrings.xml", CT.sharedStrings],
      ["/docProps/core.xml", CT.core],
    ],
  );
  return { bytes: zip(files), refs: d.refs(name, 0) };
}
