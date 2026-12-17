/** Un libro de Excel mínimo para las pruebas, con fechas, porcentajes y celdas combinadas. Datos ficticios. */
import { strToU8, zipSync } from "fflate";

/** Un libro con varias hojas; `d`: fecha (número de serie), `p`: porcentaje, `m`: rangos combinados. */
export type Cell = string | number | { d: number } | { p: number } | null;
export const serial = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000 + 25_569;
const col = (i: number): string => (i < 26 ? "" : col(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
export function workbook(sheets: Array<{ name: string; rows: Cell[][]; merges?: string[]; /** Ancho de cada columna, en caracteres. */ widths?: number[] }>) {
  const x = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const body = (s: (typeof sheets)[number]) =>
    s.rows
      .map((r, i) => `<row r="${i + 1}">${r.map((v, j) => (v === null ? "" : typeof v === "string" ? `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>` : typeof v === "number" ? `<c r="${col(j)}${i + 1}"><v>${v}</v></c>` : "d" in v ? `<c r="${col(j)}${i + 1}" s="1"><v>${v.d}</v></c>` : `<c r="${col(j)}${i + 1}" s="2"><v>${v.p}</v></c>`)).join("")}</row>`)
      .join("");
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": x(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`),
      "_rels/.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
      "xl/workbook.xml": x(`<workbook ${M} xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join("")}</sheets></workbook>`),
      "xl/_rels/workbook.xml.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="r${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="s" Type="${R}/styles" Target="styles.xml"/></Relationships>`),
      "xl/styles.xml": x(`<styleSheet ${M}><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="10" applyNumberFormat="1"/></cellXfs></styleSheet>`),
      ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, x(`<worksheet ${M}>${s.widths ? `<cols>${s.widths.map((w, k) => `<col min="${k + 1}" max="${k + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` : ""}<sheetData>${body(s)}</sheetData>${s.merges?.length ? `<mergeCells>${s.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}</worksheet>`)])),
    }),
  );
}
