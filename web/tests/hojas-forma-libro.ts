/**
 * Un cronograma ficticio con la forma de los de verdad: meses combinados, títulos (con semanas que se repiten), hitos en gris y negrita
 * que promedian sus tareas, tareas sin fondo, semanas con un código que el formato condicional colorea y una fila gris de totales.
 */
import { strToU8, zipSync } from "fflate";

export const FORMA_XID = "1CronogramaFicticio0123456789abc";
export const FORMA_LINK = `https://docs.google.com/spreadsheets/d/${FORMA_XID}/edit?rtpof=true`;
export const GRIS = "B7B7B7", VERDE = "38761D", AZUL = "1155CC", AMARILLO = "F1C232", ROJO = "CC0000";
type V = string | number | { d: string } | { f: string };
const COLS = "ABCDEFGHIJ";
const hito = (r: number, to: number, nivel: string, titulo: string, sem: Record<string, number>): Record<string, V> => ({ [`A${r}`]: nivel, [`B${r}`]: { f: `(SUM(B${r + 1}:B${to}))/COUNTA(B${r + 1}:B${to})` }, [`C${r}`]: titulo, [`D${r}`]: "HU", [`E${r}`]: "Hito", [`F${r}`]: { d: "2026-12-07" }, ...Object.fromEntries(Object.entries(sem).map(([c, v]) => [`${c}${r}`, v])) });
const tarea = (r: number, nivel: string, titulo: string, sem: Record<string, number>): Record<string, V> => ({ [`A${r}`]: nivel, [`B${r}`]: { f: `COUNTIF(G${r}:J${r},"2")/1` }, [`C${r}`]: titulo, [`D${r}`]: "Tareas: 1000", [`E${r}`]: "Tareas", [`F${r}`]: { d: "2026-12-07" }, ...Object.fromEntries(Object.entries(sem).map(([c, v]) => [`${c}${r}`, v])) });
/** El primer hito suma de más (hasta la 9): es lo que se descuadra al agregar filas. J es una semana nueva, todavía vacía. */
export const FORMA: Record<string, V> = {
  G1: "Noviembre", I1: "Diciembre",
  A2: "Nivel", B2: "% Real", C2: "Tarea", D2: "Observación", E2: "Tipo", F2: "Fecha", G2: "S3", H2: "S4", I2: "S3", J2: "S4",
  ...hito(3, 9, "1.1", "Reportes", { G: 2, H: 2 }), ...tarea(4, "1.1.1", "Tablero", { G: 2 }), ...tarea(5, "1.1.2", "Consulta", { H: 2 }),
  ...hito(6, 8, "1.2", "Migración", { H: 2, I: 3 }), ...tarea(7, "1.2.1", "Extracción", { H: 2 }), ...tarea(8, "1.2.2", "Carga", { I: 3 }),
  B9: { f: 'AVERAGEIF(E3:E8,"Hito",B3:B8)' },
};
const isHito = (r: number) => r === 3 || r === 6;
/** Cómo se ve cada celda, con los colores puestos también a mano. */
export function lookAt(ref: string): string {
  const c = ref[0], r = Number(ref.slice(1)), v = FORMA[ref];
  if (r === 9) return `${GRIS}*`;
  if (r < 3) return r === 2 ? "*" : "";
  if (c >= "G") return v === 2 ? VERDE : v === 3 ? AMARILLO : "";
  return isHito(r) ? `${GRIS}*` : "";
}
const allRefs = () => [...Array(9)].flatMap((_, i) => [...COLS].map((c) => `${c}${i + 1}`)).filter((ref) => FORMA[ref] !== undefined || lookAt(ref));
/** El mismo cronograma, como lo guarda una hoja de Google. */
export const FORMA_GOOGLE = {
  merges: ["G1:H1", "I1:J1"],
  data: Array.from({ length: 9 }, (_, i) => [...COLS].map((c) => {
    const v = FORMA[`${c}${i + 1}`];
    return v === undefined ? "" : typeof v === "object" ? ("d" in v ? { fecha: v.d } : `=${v.f.replaceAll(",", ";")}`) : v;
  })),
  looks: Object.fromEntries(allRefs().flatMap((ref) => (lookAt(ref) ? [[`${ref.slice(1)}:${ref.charCodeAt(0) - 64}`, lookAt(ref)]] : []))),
  conditional: [["1", AZUL], ["2", VERDE], ["3", AMARILLO], ["0", ROJO]].map(([valor, fondo]) => ({ valor, fondo, rango: "G3:J20" })),
};

export function formaBook(): Buffer {
  const looks = ["", "*", `${GRIS}*`, VERDE, AMARILLO];
  const fills = [GRIS, VERDE, AMARILLO];
  // Cada aspecto, sin formato de número, con fecha y con porcentaje.
  const xf = looks.flatMap((l) => [0, 14, 9].map((n) => `<xf numFmtId="${n}" fontId="${l.includes("*") ? 1 : 0}" fillId="${l.replace("*", "") ? fills.indexOf(l.replace("*", "")) + 2 : 0}" borderId="0" xfId="0"/>`));
  const style = (ref: string) => looks.indexOf(lookAt(ref)) * 3 + (/^F[3-8]$/.test(ref) ? 1 : /^[AB][3-9]$/.test(ref) ? 2 : 0);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const rows = new Map<number, string>();
  for (const ref of [...Array(9)].flatMap((_, i) => [...COLS].map((c) => `${c}${i + 1}`))) {
    const v = FORMA[ref], s = style(ref), r = Number(ref.slice(1));
    const at = `r="${ref}"${s ? ` s="${s}"` : ""}`;
    const xml = v === undefined ? (s ? `<c ${at}/>` : "") : typeof v === "string" ? `<c ${at} t="inlineStr"><is><t>${esc(v)}</t></is></c>` : typeof v === "number" ? `<c ${at}><v>${v}</v></c>` : "d" in v ? `<c ${at}><v>${Date.parse(`${v.d}T00:00:00Z`) / 86_400_000 + 25_569}</v></c>` : `<c ${at}><f>${esc(v.f)}</f><v>1</v></c>`;
    rows.set(r, (rows.get(r) ?? "") + xml);
  }
  const M = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", CT = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const x = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${s}`);
  const solid = (c: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor rgb="FF${c}"/></patternFill></fill>`;
  const rules = [["1", 0], ["2", 1], ["3", 2], ["0", 3]].map(([v, d], i) => `<conditionalFormatting sqref="G3:J20"><cfRule type="cellIs" dxfId="${d}" priority="${i + 1}" operator="equal"><formula>${v}</formula></cfRule></conditionalFormatting>`).join("");
  return Buffer.from(zipSync({
    "[Content_Types].xml": x(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/></Types>`),
    "_rels/.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    "xl/workbook.xml": x(`<workbook ${M} xmlns:r="${R}"><sheets><sheet name="Ana" sheetId="7" r:id="rId1"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`),
    "xl/styles.xml": x(`<styleSheet ${M}><fonts count="2"><font><sz val="10"/></font><font><b/><sz val="10"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.map(solid).join("")}</fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xf.length}">${xf.join("")}</cellXfs><dxfs count="4">${[AZUL, VERDE, AMARILLO, ROJO].map((c) => `<dxf>${solid(c)}</dxf>`).join("")}</dxfs></styleSheet>`),
    "xl/worksheets/sheet1.xml": x(`<worksheet ${M}><sheetData>${[...rows].map(([r, c]) => `<row r="${r}">${c}</row>`).join("")}</sheetData><mergeCells count="2"><mergeCell ref="G1:H1"/><mergeCell ref="I1:J1"/></mergeCells>${rules}</worksheet>`),
  }));
}
