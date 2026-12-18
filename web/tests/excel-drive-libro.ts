/** El plan de trabajo ficticio de un área, como Excel guardado en Drive: colores, combinadas, formato condicional, validación y fórmulas. */
import { strToU8, zipSync } from "fflate";

/** Los archivos de Excel en Drive tienen ids más cortos que las hojas de Google. */
export const XID = "1PlanDeTrabajoDelArea0123456789ab";
export const LINK = `https://docs.google.com/spreadsheets/d/${XID}/edit?usp=sharing&ouid=1&rtpof=true&sd=true`;

type V = string | number | { d: number } | { f: string; v: number } | null;
export const serial = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000 + 25_569;
const PLAN: Record<string, V> = {
  A1: "Plan de trabajo del área",
  A2: "Tarea", B2: "Responsable", C2: "Lunes", D2: "Martes", E2: "Total", F2: "Entrega",
  A3: "Task 598070 Tablero", B3: "Ana Pérez", C3: 1, D3: 0, E3: { f: "SUM(C3:D3)", v: 1 }, F3: { d: serial("2026-12-18") },
  C4: 2, E4: { f: "SUM(C4:D4)", v: 2 },
  A5: "Task 598071 Reporte", B5: "Luis Gómez", C5: 3, D5: 1, E5: { f: "SUM(C5:D5)", v: 4 },
  A6: "Task 598072 Modelo", B6: "Ana Pérez", C6: 0, D6: "0,5 h", E6: { f: "SUM(C6:D6)", v: 0 },
};
/** Estilos: 1 título (negrilla y fondo), 2 celda con fondo rojo claro, 3 fecha. */
const STYLES = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1F4E78"/><name val="Calibri"/></font></fonts><fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF9BC2E6"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF4CCCC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><dxfs count="1"><dxf><fill><patternFill><bgColor rgb="FFB6D7A8"/></patternFill></fill></dxf></dxfs></styleSheet>`;
const EXTRA = `<mergeCells count="3"><mergeCell ref="A1:F1"/><mergeCell ref="A3:A4"/><mergeCell ref="B3:B4"/></mergeCells><conditionalFormatting sqref="C3:D99"><cfRule type="cellIs" dxfId="0" priority="1" operator="equal"><formula>3</formula></cfRule></conditionalFormatting><dataValidations count="1"><dataValidation type="list" allowBlank="1" sqref="C3:D99"><formula1>"0,1,2,3"</formula1></dataValidation></dataValidations>`;

/** El plan con algunas celdas distintas (otra persona lo guardó, o Drive guardó otra cosa). */
export function plan(changes: Record<string, V> = {}): Buffer {
  const cells = { ...PLAN, ...changes };
  const strings: string[] = [];
  const sst = (s: string) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
  const style = (ref: string, v: V) => (ref === "A1" ? 1 : ref === "C3" ? 2 : v && typeof v === "object" && "d" in v ? 3 : 0);
  const rows = new Map<number, string[]>();
  for (const [ref, v] of Object.entries(cells).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)) || a.localeCompare(b))) {
    if (v === null) continue;
    const r = Number(ref.slice(1)), s = style(ref, v);
    const attr = `r="${ref}"${s ? ` s="${s}"` : ""}`;
    const xml = typeof v === "string" ? `<c ${attr} t="s"><v>${sst(v)}</v></c>` : typeof v === "number" ? `<c ${attr}><v>${v}</v></c>` : "d" in v ? `<c ${attr}><v>${v.d}</v></c>` : `<c ${attr}><f>${v.f}</f><v>${v.v}</v></c>`;
    rows.set(r, [...(rows.get(r) ?? []), xml]);
  }
  const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const x = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const sheet1 = `<worksheet ${M}><cols><col min="1" max="1" width="28" customWidth="1"/></cols><sheetData>${[...rows].map(([r, c]) => `<row r="${r}">${c.join("")}</row>`).join("")}</sheetData>${EXTRA}</worksheet>`;
  const sheet2 = `<worksheet ${M}><sheetData><row r="1"><c r="A1" t="s"><v>${sst("Total del plan")}</v></c><c r="B1"><f>SUM(Plan!E3:E6)</f><v>7</v></c></row></sheetData></worksheet>`;
  return Buffer.from(
    zipSync({
      "[Content_Types].xml": x(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`),
      "_rels/.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
      "xl/workbook.xml": x(`<workbook ${M} xmlns:r="${R}"><sheets><sheet name="Plan" sheetId="3" r:id="rId1"/><sheet name="Resumen" sheetId="1" r:id="rId2"/></sheets><calcPr calcId="191029"/></workbook>`),
      "xl/_rels/workbook.xml.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId4" Type="${R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`),
      "xl/styles.xml": x(STYLES),
      "xl/worksheets/sheet1.xml": x(sheet1),
      "xl/worksheets/sheet2.xml": x(sheet2),
      "xl/sharedStrings.xml": x(`<sst ${M} count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join("")}</sst>`),
    }),
  );
}
export const b64 = (b: Buffer) => b.toString("base64");
