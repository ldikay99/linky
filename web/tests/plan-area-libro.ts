/**
 * Un plan de trabajo ficticio con el formato del área: fila de meses, títulos, un Hito (fondo gris) con dos Tareas vacías para llenar
 * y el avance general al final. Las columnas L a O son semanas (S3 y S4 de noviembre, S1 y S2 de diciembre).
 */
import { strToU8, zipSync } from "fflate";

export const PLAN_XID = "1PlanAreaFicticio0123456789abcd";
export const PLAN_LINK = `https://docs.google.com/spreadsheets/d/${PLAN_XID}/edit?usp=sharing&rtpof=true&sd=true`;
export const PLAN_GID = 5;

type V = string | number | { f: string; v: number } | null;
/** Las celdas de la pestaña modelo. */
export const MODEL: Record<string, V> = {
  L1: "Noviembre", N1: "Diciembre",
  A2: "Nivel", B2: "% Real", C2: "% Est", D2: "TAREA", E2: "Observación", F2: "Responsable", G2: "Tipo", H2: "Duracion (semanas)", I2: "Fecha ini", J2: "Fecha Fin", K2: "Predecesoras", L2: "S3", M2: "S4", N2: "S1", O2: "S2",
  A3: "1.1", B3: { f: "SUM(B4:B5)", v: 0 }, G3: "Hito", H3: { f: "SUM(L3:O3)", v: 0 },
  A4: "1.1.1", B4: { f: "SUM(L4:O4)", v: 0 }, G4: "Tareas",
  A5: "1.1.2", B5: { f: "SUM(L5:O5)", v: 0 }, G5: "Tareas",
  D6: "Avance general", B6: { f: "SUM(B3:B5)", v: 0 },
};
/** Las mismas celdas, como las recibe una hoja de Google. */
export const MODEL_ROWS: unknown[][] = (() => {
  const rows: unknown[][] = Array.from({ length: 6 }, () => Array.from({ length: 15 }, () => ""));
  for (const [ref, v] of Object.entries(MODEL)) {
    const c = ref.charCodeAt(0) - 64, r = Number(ref.slice(1));
    rows[r - 1][c - 1] = v && typeof v === "object" ? `=${v.f}` : v;
  }
  return rows;
})();

/** Estilos: 1 Hito (negrilla y fondo gris), 2 títulos (fondo verde). */
const STYLES = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFBFBFBF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFB6D7A8"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;

export function planBook(): Buffer {
  const strings: string[] = [];
  const sst = (s: string) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
  // Fechas con formato de fecha en I y J de cada fila de datos; Hito en gris; títulos en verde.
  const style = (ref: string) => (/^[A-O]2$/.test(ref) ? 2 : /^[A-O]3$/.test(ref) ? 1 : /^[IJ][3-5]$/.test(ref) ? 3 : 0);
  const rows = new Map<number, string[]>();
  const refs = new Set(Object.keys(MODEL));
  for (const r of [3, 4, 5]) for (const c of "ABCDEFGHIJKLMNO") refs.add(`${c}${r}`);
  for (const ref of [...refs].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)) || a.charCodeAt(0) - b.charCodeAt(0))) {
    const v = MODEL[ref] ?? null;
    const r = Number(ref.slice(1)), s = style(ref);
    const attr = `r="${ref}"${s ? ` s="${s}"` : ""}`;
    const xml = v === null ? (s ? `<c ${attr}/>` : "") : typeof v === "string" ? `<c ${attr} t="s"><v>${sst(v)}</v></c>` : typeof v === "number" ? `<c ${attr}><v>${v}</v></c>` : `<c ${attr}><f>${v.f}</f><v>${v.v}</v></c>`;
    if (xml) rows.set(r, [...(rows.get(r) ?? []), xml]);
  }
  const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const x = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const sheet = `<worksheet ${M}><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews><cols><col min="4" max="5" width="40" customWidth="1"/></cols><sheetData>${[...rows].map(([r, c]) => `<row r="${r}">${c.join("")}</row>`).join("")}</sheetData><mergeCells count="2"><mergeCell ref="L1:M1"/><mergeCell ref="N1:O1"/></mergeCells></worksheet>`;
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": x(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`),
      "_rels/.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
      "xl/workbook.xml": x(`<workbook ${M} xmlns:r="${R}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Modelo" sheetId="${PLAN_GID}" r:id="rId1"/></sheets><calcPr calcId="191029"/></workbook>`),
      "xl/_rels/workbook.xml.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId4" Type="${R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
      "xl/styles.xml": x(STYLES),
      "xl/worksheets/sheet1.xml": x(sheet),
      "xl/sharedStrings.xml": x(`<sst ${M} count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`),
    }),
  );
}
