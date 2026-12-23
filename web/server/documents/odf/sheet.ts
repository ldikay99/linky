/**
 * Hoja de OpenDocument (.ods): valores con su tipo (número, porcentaje, fecha), fórmulas que se recalculan, encabezado fijo y filtros.
 * Un texto que parece fórmula es texto: aquí una fórmula solo va en su propio atributo.
 */
import { colLetter, formatValue, imageBox, parseIsoDate, sheetLook, type CellLook, type ColIR, type DocIR, type ImageIR, type Lang, type Scalar, type SheetIR } from "../../../shared/documents.js";
import { SHEET_CHART } from "../excel.js";
import type { Assets } from "../images/index.js";
import { esc } from "../ooxml.js";
import { toOdf } from "./formulas.js";
import { Pictures, Styles, ink, locale, packOdf, pageLayout, pt, textOf, withCrops } from "./base.js";

const CM = 72 / 2.54;
const ROW = 16;
const HEAD = 26;

/** El formato de número de una columna. */
function dataStyle(c: Pick<ColIR, "formato" | "decimales">, lang: Lang, auto: Styles): string | null {
  const local = `number:language="${lang}" number:country="${lang === "es" ? "CO" : "US"}"`;
  const n = `<number:number number:decimal-places="${c.decimales}" number:min-decimal-places="${c.decimales}" number:min-integer-digits="1"`;
  switch (c.formato) {
    case "entero":
    case "decimal":
      return auto.raw(`n${c.decimales}`, (name) => `<number:number-style style:name="${name}" ${local}>${n} number:grouping="true"/></number:number-style>`);
    case "moneda":
      return auto.raw(`m${c.decimales}`, (name) => `<number:number-style style:name="${name}" ${local}><number:text>$</number:text>${n} number:grouping="true"/></number:number-style>`);
    case "porcentaje":
      return auto.raw(`p${c.decimales}`, (name) => `<number:percentage-style style:name="${name}" ${local}>${n}/><number:text>%</number:text></number:percentage-style>`);
    case "fecha": {
      const [day, month] = ['<number:day number:style="long"/>', '<number:month number:style="long"/>'];
      return auto.raw("f", (name) => `<number:date-style style:name="${name}" ${local}>${lang === "es" ? `${day}<number:text>/</number:text>${month}` : `${month}<number:text>/</number:text>${day}`}<number:text>/</number:text><number:year number:style="long"/></number:date-style>`);
    }
    default:
      return null;
  }
}

export async function buildOds(doc: DocIR, created: Date, raw: Assets): Promise<Buffer> {
  const assets = await withCrops(raw, doc.hojas.flatMap((h) => (h.dibujos ?? []).flatMap((d) => (d.tipo === "imagen" && d.recorte ? [{ image: d as ImageIR }] : []))));
  const { tema: theme, idioma: lang } = doc;
  const auto = new Styles();
  const media = new Pictures();
  const filters: string[] = [];
  const own = auto.add("table", '<style:table-properties table:display="true"/>', { attrs: 'style:master-page-name="Hoja"' });
  const tall = (h: number, auto_ = false) => auto.add("table-row", `<style:table-row-properties style:row-height="${pt(h)}" style:use-optimal-row-height="${auto_}"/>`);

  const table = (s: SheetIR, n: number): string => {
    const cols = s.columnas;
    const widths = cols.map((c, j) => Math.min(330, Math.max(54, ...[c.titulo, ...s.filas.slice(0, 600).map((r) => {
      const v = r[j] ?? null;
      return formatValue((v !== null && typeof v === "object" ? v.v : v) as Scalar, c.formato, c.decimales, lang);
    })].map((x) => Math.max(...x.split("\n").map((l) => l.length)) * 5.7 + 14))));
    const lookOf = sheetLook(s.estilos);
    const cellStyle = (c: ColIR, o: { head?: boolean; total?: boolean; wrap?: boolean; plain?: boolean; look?: CellLook | null }) => {
      const data = o.head || o.plain ? null : dataStyle(c, lang, auto);
      const align = { izquierda: "start", centro: "center", derecha: "end" }[c.alinear];
      const border = o.head ? "" : o.total ? ` fo:border-top="0.75pt solid #${theme.ink}" fo:border-bottom="0.75pt solid #${theme.ink}"` : ` fo:border-bottom="0.5pt solid #${theme.lineSoft}"`;
      const fill = o.look && "fondo" in o.look ? o.look.fondo : o.head ? theme.head : o.total ? theme.zebra : null;
      const letter = { b: o.look?.negrita ?? Boolean(o.head || o.total), color: o.look?.color ?? (o.head ? theme.headInk : undefined) };
      return auto.add("table-cell", `<style:table-cell-properties style:vertical-align="${o.wrap && !o.head ? "top" : "middle"}" style:text-align-source="fix"${o.head || o.wrap ? ' fo:wrap-option="wrap"' : ""}${fill ? ` fo:background-color="#${fill}"` : ""}${border}/><style:paragraph-properties fo:text-align="${align}"/>${letter.b || letter.color ? ink({ b: letter.b, ...(letter.color ? { color: letter.color } : {}) }) : ""}`, { parent: "Default", ...(data ? { attrs: `style:data-style-name="${data}"` } : {}) });
    };
    const lines = (text: string) => text.split("\n").map((l) => `<text:p>${textOf(l)}</text:p>`).join("");
    const rows = s.filas.map((r, i) => {
      const total = s.totales && i === s.filas.length - 1;
      let wrapped = false;
      const cells = cols.map((c, j) => {
        const cell = r[j] ?? null;
        const f = cell !== null && typeof cell === "object" ? cell : null;
        const v = (f ? f.v : cell) as Scalar;
        const look = lookOf(j + 1, i + 2, v);
        const formula = f ? ` table:formula="${esc(toOdf(f.f))}"` : "";
        if ((v === null || v === "") && !f) return `<table:table-cell table:style-name="${cellStyle(c, { look, total })}"/>`;
        if (typeof v === "number" && c.formato !== "texto" && c.formato !== "fecha") return `<table:table-cell table:style-name="${cellStyle(c, { look, total })}"${formula} office:value-type="${c.formato === "porcentaje" ? "percentage" : "float"}" office:value="${v}">${lines(formatValue(v, c.formato, c.decimales, lang))}</table:table-cell>`;
        if (typeof v === "number") return `<table:table-cell table:style-name="${cellStyle(c, { look, total, plain: true })}"${formula} office:value-type="float" office:value="${v}">${lines(String(v))}</table:table-cell>`;
        if (c.formato === "fecha" && typeof v === "string" && parseIsoDate(v)) return `<table:table-cell table:style-name="${cellStyle(c, { look, total })}"${formula} office:value-type="date" office:date-value="${v}">${lines(formatValue(v, "fecha", 0, lang))}</table:table-cell>`;
        const text = String(v ?? "");
        const wrap = text.includes("\n") || text.length * 5.7 + 14 > widths[j];
        wrapped ||= wrap;
        return `<table:table-cell table:style-name="${cellStyle(c, { look, total, wrap, plain: true })}"${formula} office:value-type="string">${lines(text)}</table:table-cell>`;
      });
      return `<table:table-row table:style-name="${tall(ROW, wrapped)}">${cells.join("")}</table:table-row>`;
    });
    // Dónde empieza cada columna y fila, para poner los dibujos donde van.
    const left = (col: number) => Array.from({ length: col - 1 }, (_, j) => widths[j] ?? 64).reduce((a, b) => a + b, 0);
    const top = (row: number) => (row <= 1 ? 0 : HEAD + (row - 2) * ROW);
    const at = (a: { col: number; fila: number }, w: number, h: number) => `draw:style-name="${auto.add("graphic", '<style:graphic-properties draw:stroke="none" draw:fill="none" fo:border="none"/>')}" svg:x="${pt(left(a.col))}" svg:y="${pt(top(a.fila))}" svg:width="${pt(w)}" svg:height="${pt(h)}"`;
    const shapes = [
      ...s.graficas.map((g) => {
        const [w, h] = [(g.ancho ?? SHEET_CHART.ancho) * CM, (g.alto ?? SHEET_CHART.alto) * CM];
        const p = media.chart(g, w, h, lang, { title: theme });
        return media.frame(p.href, at(g.ancla, w, h), g.titulo ?? p.name, p.alt);
      }),
      ...(s.dibujos ?? []).map((d) => {
        if (d.tipo === "diagrama") {
          const p = media.diagram(d, { w: 620, h: 520 }, theme, lang);
          return media.frame(p.href, at(d.ancla, p.w, p.h), p.name, p.alt);
        }
        const p = media.image(d, assets, lang);
        const box = imageBox(d, 420, 420);
        return p ? media.frame(p.href, at(d.ancla, box.w, box.h), p.name, p.alt) : "";
      }),
    ].join("");
    if (cols.length && s.filas.length > 1) filters.push(`<table:database-range table:name="Datos${n + 1}" table:target-range-address="${esc(quoted(s.nombre))}.A1:${esc(quoted(s.nombre))}.${colLetter(cols.length)}${s.filas.length + (s.totales ? 0 : 1)}" table:display-filter-buttons="true"/>`);
    const column = (w: number) => `<table:table-column table:style-name="${auto.add("table-column", `<style:table-column-properties style:column-width="${pt(w)}"/>`)}" table:default-cell-style-name="Default"/>`;
    const head = cols.length ? `<table:table-header-rows><table:table-row table:style-name="${tall(HEAD)}">${cols.map((c, j) => `<table:table-cell table:style-name="${cellStyle(c, { head: true, look: lookOf(j + 1, 1, c.titulo) })}" office:value-type="string">${lines(c.titulo)}</table:table-cell>`).join("")}</table:table-row></table:table-header-rows>` : "<table:table-row><table:table-cell/></table:table-row>";
    return `<table:table table:name="${esc(s.nombre)}" table:style-name="${own}">${shapes ? `<table:shapes>${shapes}</table:shapes>` : ""}${cols.length ? widths.map(column).join("") : column(64)}${head}${rows.join("")}</table:table>`;
  };

  const body = doc.hojas.map(table).join("") + (filters.length ? `<table:database-ranges>${filters.join("")}</table:database-ranges>` : "");
  const item = (name: string, type: string, v: string | number) => `<config:config-item config:name="${name}" config:type="${type}">${v}</config:config-item>`;
  const views = doc.hojas
    .filter((h) => h.columnas.length)
    .map((h) => `<config:config-item-map-entry config:name="${esc(h.nombre)}">${item("VerticalSplitMode", "short", 2)}${item("VerticalSplitPosition", "int", 1)}${item("ActiveSplitRange", "short", 2)}${item("PositionTop", "int", 0)}${item("PositionBottom", "int", 1)}${item("ShowGrid", "boolean", "false")}</config:config-item-map-entry>`)
    .join("");
  return packOdf("ods", doc, {
    styles:
      `<style:default-style style:family="table-cell"><style:paragraph-properties style:tab-stop-distance="36pt"/><style:text-properties style:font-name="${esc(theme.font)}" fo:font-family="${esc(theme.font)}" fo:font-size="11pt" fo:color="#${theme.ink}" ${locale(lang)}/></style:default-style>` +
      '<style:style style:name="Default" style:family="table-cell"/>',
    auto,
    body,
    media,
    pageLayout: pageLayout("Hoja", 792, 612, { top: 54, side: 43, bottom: 54 }).replace("<style:page-layout-properties", '<style:page-layout-properties style:scale-to-X="1"'),
    master: '<style:master-page style:name="Hoja" style:page-layout-name="Hoja"/>',
    settings: `<config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views"><config:config-item-map-entry>${item("ViewId", "string", "view1")}<config:config-item-map-named config:name="Tables">${views}</config:config-item-map-named>${item("ActiveTable", "string", esc(doc.hojas[0].nombre))}</config:config-item-map-entry></config:config-item-map-indexed></config:config-item-set>`,
  }, created);
}

/** El nombre de una hoja en una dirección de OpenDocument. */
const quoted = (name: string) => (/^[A-Za-z_][\w]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);
