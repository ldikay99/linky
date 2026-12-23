/**
 * Editar lo que sube la persona sin dañarlo. Los archivos de fixtures/ajenos los hicieron otros programas, con datos ficticios. La regla
 * que se prueba una y otra vez: cambia solo lo pedido y las demás partes quedan con los mismos bytes. Ninguna prueba llama a un modelo.
 */
import { readFileSync } from "node:fs";
import { PDFDocument } from "@cantoo/pdf-lib";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { changePdf, changeUploaded, contentUploaded, fromTemplate, outlineUploaded, type Uploaded } from "../server/documents/edit/index.js";
import type { Change } from "../server/documents/edit/common.js";
import { copyFormula, renameSheet, shiftFormula } from "../server/documents/edit/refs.js";
import { XmlEditor } from "../server/documents/edit/xmlEdit.js";
import { buildDocument } from "../server/documents/index.js";
import { encodePng } from "../server/files/extract/images.js";
import { createFiles } from "../server/files/files.js";
import { createMemory } from "../server/memory/memory.js";
import { AUTHOR, TODAY } from "./documents-sample.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(() => closeTestStores());
afterAll(() => dropTestSchemas());

const load = (name: string): Uploaded => ({ id: "x", name, mediaType: "application/octet-stream", bytes: readFileSync(new URL(`./fixtures/ajenos/${name}`, import.meta.url)) });
const text = (name: string, body: string | Buffer): Uploaded => ({ id: "x", name, mediaType: "text/plain", bytes: Buffer.from(body as string) });
const png = (w: number, h: number, ink = false) => {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let i = 0; i < w * h; i++) if (!ink || Math.abs((i % w) / w - Math.floor(i / w) / h) < 0.06) data.set([30, 40, 120, 255], i * 4);
  return Buffer.from(encodePng({ width: w, height: h, data }));
};
const images: Record<string, Buffer> = { foto: png(60, 40), firma: png(200, 80, true) };
const who = { author: AUTHOR, today: TODAY, image: async (id: string) => (images[id] ? { name: `${id}.png`, mediaType: "image/png", bytes: images[id] } : null) };
const parts = (b: Uint8Array) => unzipSync(b);
const xml = (b: Uint8Array, p: string) => strFromU8(parts(b)[p]);

/** Qué partes cambiaron: lo que no está en la lista quedó igual, byte por byte. */
function touched(before: Uint8Array, after: Uint8Array): string[] {
  const [a, b] = [parts(before), parts(after)];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => !a[n] || !b[n] || Buffer.compare(a[n], b[n]) !== 0).sort();
}
/** Cada relación apunta a algo que existe, cada parte tiene su tipo y todo XML está bien formado. */
function sound(b: Uint8Array) {
  const p = parts(b);
  const types = strFromU8(p["[Content_Types].xml"]);
  for (const n of Object.keys(p)) {
    if (/\.(xml|rels|vml)$/.test(n)) expect(() => new XmlEditor(strFromU8(p[n])), n).not.toThrow();
    if (n !== "[Content_Types].xml") expect(types.includes(`PartName="/${n}"`) || types.toLowerCase().includes(`extension="${n.split(".").pop()!.toLowerCase()}"`), `${n} sin tipo`).toBe(true);
    const own = /^(.*?)_rels\/(.+)\.rels$/.exec(n);
    if (!own) continue;
    const ids = new Set<string>();
    for (const m of strFromU8(p[n]).matchAll(/<Relationship ([^>]*)\/?>/g)) {
      const at = (k: string) => new RegExp(`${k}="([^"]*)"`).exec(m[1])?.[1] ?? "";
      expect(ids.has(at("Id")), `${n} repite ${at("Id")}`).toBe(false);
      ids.add(at("Id"));
      if (at("TargetMode") !== "External") expect(Object.keys(p), `${n} → ${at("Target")}`).toContain(decodeURI(new URL(at("Target"), `http://x/${own[1]}`).pathname).slice(1));
    }
  }
  for (const n of types.matchAll(/PartName="\/([^"]+)"/g)) expect(Object.keys(p)).toContain(n[1]);
}
const edit = async (f: Uploaded, changes: Change[]) => {
  const r = await changeUploaded(f, changes, who);
  const bytes = r.files[0].bytes;
  if (/\.(docx|xlsx|pptx)$/.test(f.name)) sound(bytes);
  return { ...r, bytes, next: { ...f, bytes } as Uploaded };
};

describe("Word", () => {
  it("el esquema nombra cada pieza", async () => {
    const o = await outlineUploaded(load("contrato.docx"));
    expect(o).toEqual(expect.arrayContaining(["p1 título: Contrato de servicios", "p3 título 1: Objeto", "t1 tabla, 3 filas (A Concepto, B Cantidad, C Valor)", expect.stringMatching(/^i1 imagen/)]));
    expect(await outlineUploaded(load("contrato.docx"), ["t1"])).toEqual(expect.arrayContaining(["  2: Análisis | 2 | 1500"]));
  });

  it("cambiar una celda toca solo esa celda: el resto del documento es idéntico", async () => {
    const f = load("contrato.docx");
    const r = await edit(f, [{ accion: "celdas", en: "t1", valores: { C2: "1600" } }]);
    expect(touched(f.bytes, r.bytes)).toEqual(["word/document.xml"]);
    const clean = (s: string) => s.replace(/<w:t[^>]*>1[56]00<\/w:t>/, "");
    expect(xml(r.bytes, "word/document.xml")).toContain("1600");
    expect(clean(xml(r.bytes, "word/document.xml"))).toBe(clean(xml(f.bytes, "word/document.xml")));
    expect(r.done).toEqual(["Tabla 1, C2: de 1500 a 1600"]);
  });

  it("reemplaza un nombre partido en dos tramos de formato, también en el encabezado, y conserva el formato", async () => {
    const r = await edit(load("contrato.docx"), [
      { accion: "reemplazar", buscar: "Ana Prueba", reemplazo: "Carla Ejemplo" },
      { accion: "reemplazar", buscar: "Empresa de Ejemplo", reemplazo: "Comercial Andina" },
    ]);
    expect(r.done).toEqual(["«Ana Prueba» → «Carla Ejemplo» (2 veces)", "«Empresa de Ejemplo» → «Comercial Andina» (2 veces)"]);
    const d = xml(r.bytes, "word/document.xml");
    expect(d).toMatch(/<w:b\/>\s*<\/w:rPr>\s*<w:t[^>]*>Comercial Andina</);
    expect(d).toMatch(/<w:i\/>[\s\S]{0,60}Carla Ejemplo/);
    expect(Object.entries(parts(r.bytes)).some(([n, x]) => /header/.test(n) && strFromU8(x).includes("Comercial Andina"))).toBe(true);
  });

  it("lo que se agrega toma el estilo de alrededor; agrega y quita filas, columnas, títulos, listas y párrafos", async () => {
    const r = await edit(load("contrato.docx"), [
      { accion: "agregar", en: "Valor", antes: true, valores: { tipo: "subtitulo", texto: "Duración" } },
      { accion: "agregar", en: "p7", valores: { items: ["Guardar reserva"] } },
      { accion: "agregar", en: "t1", valores: { filas: [["Soporte", 3, 450]] } },
      { accion: "quitar", en: "p4" },
      { accion: "quitar", en: "t1", valores: { columnas: ["Cantidad"] } },
      { accion: "poner", en: "p2", valores: { alinear: "justificado", tamano: 12, color: "azul" } },
    ]);
    const full = await outlineUploaded(r.next, ["doc"]);
    expect(full).toEqual(expect.arrayContaining([expect.stringMatching(/título 1: Duración/), expect.stringMatching(/punto: Guardar reserva/), "  4: Soporte | 450", "  1: Concepto | Valor"]));
    expect(full.join("\n")).not.toContain("prestará servicios");
    expect(xml(r.bytes, "word/document.xml")).toMatch(/<w:jc w:val="both"\/>/);
    expect(r.done.at(-1)).toContain("color azul");
  });

  it("agrega gráfica editable, diagrama, tabla y la firma de la persona dentro del documento", async () => {
    const f = load("contrato.docx");
    const r = await edit(f, [
      { accion: "agregar", en: "t1", valores: { tipo: "grafica", grafica: "dona", categorias: ["A", "B"], series: [{ nombre: "V", valores: [1, 2] }] } },
      { accion: "agregar", en: "t1", valores: { tipo: "tabla", titulo: "Pagos", columnas: [{ titulo: "Mes" }], filas: [["Enero"]] } },
      { accion: "agregar", en: "Objeto", valores: { tipo: "diagrama", clase: "flujo", nodos: [{ id: "a", texto: "Uno" }, { id: "b", texto: "Dos" }], enlaces: [{ de: "a", a: "b" }] } },
      { accion: "agregar", en: "______________________", antes: true, valores: { tipo: "firma", firma: "firma" } },
      { accion: "poner", en: "i1", valores: { ancho: 3 } },
    ]);
    const names = Object.keys(parts(r.bytes));
    expect(names.filter((n) => /^word\/charts\/chart\d+\.xml$/.test(n))).toHaveLength(1);
    expect(names.some((n) => /embeddings\/.*\.xlsx$/.test(n))).toBe(true);
    const ids = [...xml(r.bytes, "word/document.xml").matchAll(/<(?:wp:docPr|wps:cNvPr) id="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.outline.join("\n")).toMatch(/gráfica dona[\s\S]*imagen «Firma»/);
    // Encabezado, pie, tema y ajustes no se tocan; los estilos solo ganan los propios de la tabla nueva.
    expect(touched(f.bytes, r.bytes).filter((n) => /header|footer|theme|settings|fontTable|numbering/.test(n))).toEqual([]);
    const [was, now] = [xml(f.bytes, "word/styles.xml"), xml(r.bytes, "word/styles.xml")];
    expect(now.startsWith(was.slice(0, was.lastIndexOf("</w:styles>")))).toBe(true);
  });

  it("una gráfica del archivo cambia de tipo con los mismos datos y las mismas referencias", async () => {
    const a = await edit(load("contrato.docx"), [{ accion: "agregar", en: "t1", valores: { tipo: "grafica", grafica: "columnas", titulo: "Horas", categorias: ["A", "B"], series: [{ nombre: "V", valores: [3, 5] }] } }]);
    const b = await edit(a.next, [{ accion: "poner", en: "g1", valores: { grafica: "barras", colores: ["verde"], etiquetas: "valor" } }]);
    expect(touched(a.bytes, b.bytes)).toEqual(["word/charts/chart1.xml"]);
    const [was, now] = [xml(a.bytes, "word/charts/chart1.xml"), xml(b.bytes, "word/charts/chart1.xml")];
    expect(now).toContain('<c:barDir val="bar"/>');
    expect([...now.matchAll(/<c:v>([35])<\/c:v>/g)].map((m) => m[1])).toEqual(["3", "5"]);
    const refs = (s: string) => [...s.matchAll(/<c:f>([^<]+)<\/c:f>/g)].map((m) => m[1]);
    expect(refs(now)).toEqual(refs(was));
  });

  it("dice qué falta en vez de adivinar", async () => {
    await expect(edit(load("contrato.docx"), [{ accion: "quitar", en: "p99" }])).rejects.toThrow(/no existe «p99»/);
    await expect(edit(load("contrato.docx"), [{ accion: "reemplazar", buscar: "no está", reemplazo: "x" }])).rejects.toThrow(/no aparece/);
    await expect(edit(load("contrato.docx"), [{ accion: "agregar", en: "p2", valores: { tipo: "firma", firma: "otra" } }])).rejects.toThrow(/No está el adjunto/);
    await expect(edit({ ...load("contrato.docx"), bytes: Buffer.from("PK roto") }, [{ accion: "quitar", en: "p1" }])).rejects.toThrow(/dañado/);
  });
});

describe("Excel", () => {
  it("corre referencias: fijas, rangos, otras hojas, textos y nombres que parecen celdas", () => {
    const s = { sheet: "Ventas 2026", axis: "row" as const, at: 5, n: 2 };
    expect(shiftFormula("SUM('Ventas 2026'!$B$4:B7)&\"B7\"+LOG10(A9)+Tabla[Q1]", "Resumen", s)).toBe("SUM('Ventas 2026'!$B$4:B9)&\"B7\"+LOG10(A9)+Tabla[Q1]");
    expect(shiftFormula("SUM(B2:B4)+B5+$5:$5", "Ventas 2026", s)).toBe("SUM(B2:B6)+B7+$7:$7");
    expect(shiftFormula("B5+SUM(A4:A6)", "Ventas 2026", { ...s, n: -1 })).toBe("#REF!+SUM(A4:A5)");
    expect(shiftFormula("SUM(C:C)+D2", "x", { sheet: "x", axis: "col", at: 3, n: 1 })).toBe("SUM(D:D)+E2");
    expect(copyFormula("A1*$B$1+C$2", 2, 1)).toBe("B3*$B$1+D$2");
    expect(renameSheet("'Ventas 2026'!A1&\"'Ventas 2026'!\"", "Ventas 2026", "V")).toBe("V!A1&\"'Ventas 2026'!\"");
  });

  it("cambiar un número recalcula lo que depende y pone al día la gráfica, sin tocar estilos, comentarios ni tablas", async () => {
    const f = load("ventas.xlsx");
    const r = await edit(f, [{ accion: "celdas", en: "h1", valores: { B4: 200 } }]);
    expect(r.done).toEqual(["Ventas 2026, B4: de 120 a 200"]);
    const o = (await outlineUploaded(r.next, ["doc"])).join("\n");
    expect(o).toContain("A4=Norte | B4=200 | C4=130 | D4=(=B4+C4) 330");
    expect(o).toContain("B2=(='Ventas 2026'!D8) 1048");
    expect(xml(r.bytes, "xl/charts/chart1.xml")).toContain("<c:v>200</c:v>");
    expect(touched(f.bytes, r.bytes).filter((n) => /comments|styles|theme|drawing|table|vml/i.test(n))).toEqual([]);
    // Las que usan INDEX e IFERROR las calcula Excel al abrir, y se dice: no queda un valor viejo.
    expect(r.notes).toEqual([expect.stringMatching(/^2 fórmulas usan funciones que calcula Excel/)]);
    expect(o).toContain("B5=(=IFERROR('Ventas 2026'!$B$4*1.1,0)) nada");
  });

  it("una fila nueva entra antes del total, copia fórmulas y formato, y el libro entero la incluye", async () => {
    const r = await edit(load("ventas.xlsx"), [{ accion: "agregar", en: "Ventas 2026", valores: { filas: [["Centro", 60, 70, null, "2026-03-09"]] } }]);
    const o = (await outlineUploaded(r.next, ["doc"])).join("\n");
    expect(o).toContain("A8=Centro | B8=60 | C8=70 | D8=(=B8+C8) 130 | E8=46090");
    expect(o).toContain("B9=(=SUM(B4:B8)) 542");
    expect(o).toContain("B3=(=AVERAGE('Ventas 2026'!B4:B8)) 108.4");
    const s = xml(r.bytes, "xl/worksheets/sheet1.xml");
    expect(s).toMatch(/<dataValidation [^>]*sqref="A4:A8"/);
    expect(s).toMatch(/<conditionalFormatting sqref="B4:C8"/);
    expect(xml(r.bytes, "xl/workbook.xml")).toContain("$A$4:$A$8");
    expect(xml(r.bytes, "xl/charts/chart1.xml")).toContain("$B$4:$B$8");
    const style = (ref: string) => new RegExp(`<c r="${ref}"[^>]* s="(\\d+)"`).exec(s)?.[1];
    expect([style("B8"), style("E8")]).toEqual([style("B7"), style("E7")]);
  });

  it("una columna en medio, una hoja, formato en un rango, orden y una gráfica con lo que acaba de cambiar", async () => {
    const r = await edit(load("ventas.xlsx"), [
      { accion: "agregar", en: "h1", valores: { columna: { titulo: "Marzo" }, datos: [1, 2, 3, 4], lugar: "Total" } },
      { accion: "agregar", en: "h1", valores: { tipo: "grafica", grafica: "barras", titulo: "Total", categorias: "Región", series: ["Total"] } },
      { accion: "poner", en: "h1!A4:A7", valores: { negrita: true, fondo: "amarillo" } },
      { accion: "ordenar", en: "h1", valores: { columna: "Enero", orden: "mayor" } },
      { accion: "agregar", valores: { nombre: "Notas", columnas: ["Tema"], filas: [["Uno"]] } },
      { accion: "agregar", en: "h3", valores: { columna: { titulo: "Valor" }, formula: "=B2*C2" } },
    ]);
    const o = r.outline.join("\n");
    expect(o).toContain("A Región, B Enero, C Febrero, D Marzo, E Total, F Fecha");
    expect(o).toContain("A4=Oriente | B4=176 | C4=160 | D4=3 | E4=(=B4+C4) 336");
    expect(o).toMatch(/h1\.g2 gráfica barras «Total»: Total; 4 categorías/);
    expect(o).toContain("h4 hoja «Notas»");
    expect(o).toMatch(/A2=Ana \| B2=8 \| C2=10 \| D2=\(=\(?B2\*C2\)?\) 80/);
    // La tabla de Excel creció con su columna y su nombre coincide con el encabezado.
    expect(xml(r.bytes, "xl/tables/table1.xml")).toMatch(/ref="A1:D4"[\s\S]*name="Valor"/);
  });

  it("renombrar una hoja la cambia en todas las fórmulas y gráficas; moverla no desordena nada", async () => {
    const r = await edit(load("ventas.xlsx"), [
      { accion: "poner", en: "h1", valores: { nombre: "Ventas" } },
      { accion: "mover", en: "Resumen", a: "h1", antes: true },
      { accion: "poner", en: "h1.g1", valores: { grafica: "dona", etiquetas: "porcentaje" } },
    ]);
    expect(r.outline[0]).toMatch(/^h1 hoja «Resumen»/);
    expect(r.outline.join("\n")).toContain("(=Ventas!D8) 968");
    expect(xml(r.bytes, "xl/charts/chart1.xml")).toMatch(/doughnutChart[\s\S]*Ventas!\$B\$4:\$B\$7/);
    for (const [n, x] of Object.entries(parts(r.bytes))) if (/(sheet|chart)\d+\.xml$|workbook\.xml$/.test(n)) expect(strFromU8(x), n).not.toContain("'Ventas 2026'!");
  });

  it("una gráfica que ya está puede mostrar otras columnas, sin cambiar de lugar", async () => {
    const f = load("ventas.xlsx");
    const r = await edit(f, [{ accion: "agregar", en: "h1", valores: { filas: [["Centro", 60, 70]] } }, { accion: "poner", en: "h1.g1", valores: { grafica: "barras", series: ["Total"], titulo: "Total por región" } }]);
    const c = xml(r.bytes, "xl/charts/chart1.xml");
    expect(c).toContain("'Ventas 2026'!$D$4:$D$8");
    expect(c).toContain("'Ventas 2026'!$A$4:$A$8");
    expect(c).toContain('<c:barDir val="bar"/>');
    expect(r.outline).toEqual(expect.arrayContaining([expect.stringMatching(/^h1\.g1 gráfica barras «Total por región»: Total; 5 categorías en G3$/)]));
  });

  it("no deja fórmulas rotas ni escribe fórmulas peligrosas", async () => {
    const f = load("ventas.xlsx");
    await expect(edit(f, [{ accion: "quitar", en: "h1", valores: { columnas: ["Febrero"] } }])).rejects.toThrow(/fórmulas usan justo eso/);
    await expect(edit(f, [{ accion: "quitar", en: "h1" }])).rejects.toThrow(/usan la hoja/);
    for (const bad of ['=WEBSERVICE("http://x")', "=cmd|' /C calc'!A0", '=HYPERLINK("http://x","a")']) await expect(edit(f, [{ accion: "celdas", en: "h1", valores: { B4: bad } }])).rejects.toThrow(/la fórmula/);
    // Quitar una fila que sí se puede: las sumas se encogen y cuadran.
    const r = await edit(f, [{ accion: "quitar", en: "h1", valores: { filas: [5] } }]);
    expect((await outlineUploaded(r.next, ["h1"])).join("\n")).toContain("B7=(=SUM(B4:B6)) 384");
  });
});

it("lo que solo arma Linky no se acepta escrito desde fuera: ni una fórmula sin revisar ni el formato exacto", async () => {
  const go = (...changes: Change[]) => changeUploaded(load("ventas.xlsx"), changes, who);
  await expect(go({ accion: "celdas", en: "h1", valores: { B4: { copiada: '=WEBSERVICE("https://x.co")' } } } as unknown as Change)).rejects.toThrow(/número, un texto, una fecha o una fórmula/);
  await expect(go({ accion: "vestir", en: "h1", valores: { celdas: { B4: { letra: "0000" } } } } as unknown as Change)).rejects.toThrow(/no sirve en un Excel/);
});

it("las macros y las partes que Linky no conoce vuelven con los mismos bytes, y el archivo conserva su extensión", async () => {
  const p = parts(load("ventas.xlsx").bytes);
  const own = { "xl/vbaProject.bin": Buffer.from([1, 2, 3, 250]), "customXml/raro.bin": Buffer.from([9, 9]) };
  const bytes = Buffer.from(zipSync({ ...p, ...own }));
  const r = await changeUploaded({ ...load("ventas.xlsx"), name: "ventas.xlsm", bytes }, [{ accion: "celdas", en: "h1", valores: { B4: 1 } }], who);
  expect(r.ext).toBe("xlsm");
  for (const [n, b] of Object.entries(own)) expect(Buffer.compare(parts(r.files[0].bytes)[n], b), n).toBe(0);
});

describe("PowerPoint", () => {
  it("cambia título, texto, tabla, gráfica y notas en su sitio", async () => {
    const f = load("balance.pptx");
    const r = await edit(f, [{ accion: "poner", en: "d2", valores: { titulo: "Lo que logramos" } }]);
    expect(touched(f.bytes, r.bytes)).toEqual(["ppt/slides/slide2.xml"]);
    const s = await edit(f, [
      { accion: "poner", en: "d2.c1", valores: { texto: "Cerramos 14 proyectos\nEntraron dos clientes" } },
      { accion: "poner", en: "d2", valores: { notas: "Otra nota" } },
      { accion: "celdas", en: "d3.t1", valores: { B2: 13 } },
      { accion: "agregar", en: "d3.t1", valores: { filas: [["Marzo", 21]] } },
      { accion: "poner", en: "d3.g1", valores: { grafica: "lineas" } },
    ]);
    const o = (await outlineUploaded(s.next, ["doc"])).join("\n");
    for (const x of ["Cerramos 14 proyectos / Entraron dos clientes", "notas: Otra nota", "2: Enero | 13", "4: Marzo | 21", "gráfica lineas"]) expect(o).toContain(x);
    // El segundo renglón conserva su nivel.
    expect(xml(s.bytes, "ppt/slides/slide2.xml")).toMatch(/lvl="1"[\s\S]*Entraron dos clientes/);
  });

  it("agrega, copia y quita láminas; las nuevas usan los marcadores de la plantilla, sin colores ni letra propios", async () => {
    const r = await edit(load("balance.pptx"), [
      { accion: "agregar", en: "d2", valores: { titulo: "Pasos", puntos: ["Contratar", "Documentar"], notas: "Decirlo" } },
      { accion: "agregar", en: "d3", valores: { copiar: "d3" } },
      { accion: "quitar", en: "d1" },
    ]);
    expect(r.size).toEqual({ unidad: "diapositiva", n: 4 });
    expect(r.outline.filter((l) => / lámina/.test(l)).map((l) => /«(.*)»/.exec(l)![1])).toEqual(["Lo que hicimos", "Pasos", "Cifras", "Cifras"]);
    const p = parts(r.bytes);
    const added = strFromU8(p[Object.keys(p).find((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n) && strFromU8(p[n]).includes("Contratar"))!]);
    expect(added).toMatch(/<p:ph type="title"[^>]*\/>[\s\S]*<p:ph idx="1"[^>]*\/>/);
    expect(added).not.toMatch(/srgbClr|typeface/);
  });

  it("una presentación nueva con la plantilla de la persona: sus diseños, sin sus láminas de ejemplo", async () => {
    const f = load("balance.pptx");
    const slides = [
      { diseno: "portada", titulo: "Plan", subtitulo: "Abril" },
      { titulo: "Crece", grafica: { grafica: "columnas", categorias: ["A", "B"], series: [{ nombre: "V", valores: [1, 2] }] }, conclusion: "Va bien" },
      { titulo: "Puntos", puntos: ["Uno"] },
    ];
    const r = await fromTemplate(f, slides, who);
    const b = r.files[0].bytes;
    sound(b);
    expect(r.size).toEqual({ unidad: "diapositiva", n: 3 });
    expect(r.outline.join("\n")).not.toContain("Balance");
    const [a, c] = [parts(f.bytes), parts(b)];
    for (const n of Object.keys(a).filter((x) => /slideMasters\/|slideLayouts\/|theme1/.test(x))) expect(Buffer.compare(a[n], c[n]), n).toBe(0);
    await expect(fromTemplate(load("contrato.docx"), [{ titulo: "x" }], who)).rejects.toThrow(/no es una plantilla de PowerPoint/);
  });

  it("pone la firma donde se le dice", async () => {
    const r = await edit(load("balance.pptx"), [{ accion: "agregar", en: "d3", valores: { tipo: "firma", firma: "firma", x: 20, y: 17, ancho: 4, alto: 1.5 } }]);
    expect(r.done[0]).toMatch(/Lámina 3 «Cifras»: .*firma/);
    expect(xml(r.bytes, "ppt/slides/slide3.xml")).toContain("<p:pic>");
  });
});

describe("texto y datos", () => {
  const CSV = Buffer.from('Nombre;Ciudad;Horas\r\n"Pérez; Ana";Bogotá;8\r\nLuis;Cali;6,5\r\n', "latin1");
  it("un CSV conserva separador, comillas, codificación y fines de línea; cambia solo la celda", async () => {
    const r = await edit(text("equipo.csv", CSV), [{ accion: "celdas", valores: { C3: "7,5" } }]);
    expect(r.bytes.toString("latin1")).toBe('Nombre;Ciudad;Horas\r\n"Pérez; Ana";Bogotá;8\r\nLuis;Cali;7,5\r\n');
    const s = await edit(text("equipo.csv", CSV), [
      { accion: "agregar", valores: { filas: [["Marta", "Pasto", -3]] } },
      { accion: "ordenar", valores: { columna: "Horas", orden: "mayor" } },
      { accion: "quitar", valores: { columnas: ["Ciudad"] } },
    ]);
    expect(s.bytes.toString("latin1")).toBe('Nombre;Horas\r\n"Pérez; Ana";8\r\nLuis;6,5\r\nMarta;-3\r\n');
  });

  it("un texto que parece fórmula no se ejecuta al abrir el CSV", async () => {
    const t = await edit(text("equipo.csv", CSV), [{ accion: "agregar", valores: { filas: [["Marta", "=1+1", 3]] } }]);
    expect(t.bytes.toString("latin1")).toContain("Marta;'=1+1;3\r\n");
  });

  it("Markdown y texto: por renglón o por sección, sin tocar lo demás", async () => {
    const src = "# Plan\n\n## Uno\nalgo\n\n## Dos\notro\n";
    expect((await edit(text("a.md", src), [{ accion: "quitar", en: "Uno" }])).bytes.toString()).toBe("# Plan\n\n## Dos\notro\n");
    expect((await edit(text("a.md", src), [{ accion: "poner", en: "l4", valores: { texto: "algo más" } }, { accion: "agregar", valores: { texto: "fin" } }])).bytes.toString()).toBe("# Plan\n\n## Uno\nalgo más\n\n## Dos\notro\nfin\n");
    expect((await edit(text("a.txt", "a\r\nb\r\n"), [{ accion: "reemplazar", buscar: "b", reemplazo: "c" }])).bytes.toString()).toBe("a\r\nc\r\n");
    expect((await edit(text("a.json", '{"a": 1}'), [{ accion: "reemplazar", buscar: "1}", reemplazo: "1" }])).notes).toEqual([expect.stringContaining("JSON")]);
  });
});

describe("PDF", () => {
  const doc = async (pages: number, label: string): Promise<Uploaded> => {
    const last = [{ tipo: "parrafo", texto: "____________________" }, { tipo: "parrafo", texto: "Ana Prueba" }];
    const secciones = Array.from({ length: pages }, (_, i) => ({ titulo: `${label} ${i + 1}`, bloques: [{ tipo: "parrafo", texto: `Contenido ${label}${i + 1}` }, ...(i < pages - 1 ? [{ tipo: "salto" }] : last)] }));
    const b = await buildDocument({ formato: "pdf", titulo: label, autoria: false, secciones }, who);
    return { id: "x", name: `${label}.pdf`, mediaType: "application/pdf", bytes: b.bytes };
  };
  const words = async (b: Buffer) => {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const d = await getDocument({ data: new Uint8Array(b), verbosity: 0 }).promise;
    const out: string[] = [];
    for (let i = 1; i <= d.numPages; i++) out.push((await (await d.getPage(i)).getTextContent()).items.map((t) => ("str" in t ? t.str : "")).join(" "));
    await d.loadingTask.destroy();
    return out;
  };

  /** La línea de firma y la imagen que quedó dibujada en una página, en puntos desde abajo. */
  const drawn = async (b: Buffer, n: number) => {
    const { OPS, Util, getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const d = await getDocument({ data: new Uint8Array(b), verbosity: 0 }).promise;
    const page = await d.getPage(n);
    const rule = (await page.getTextContent()).items.flatMap((t) => ("str" in t && /_{4,}/.test(t.str) ? [{ x: t.transform[4], y: t.transform[5], w: t.width }] : []))[0];
    const ops = await page.getOperatorList();
    const stack: number[][] = [];
    let m = [1, 0, 0, 1, 0, 0];
    const images: Array<{ x: number; y: number; w: number }> = [];
    ops.fnArray.forEach((f, i) => {
      if (f === OPS.save) stack.push(m);
      else if (f === OPS.restore) m = stack.pop()!;
      else if (f === OPS.transform) m = Util.transform(m, ops.argsArray[i]);
      else if (f === OPS.paintImageXObject) images.push({ x: m[4], y: m[5], w: m[0] });
    });
    await d.loadingTask.destroy();
    return [rule, images[0]];
  };

  it("une PDF y fotos, quita, ordena, gira y divide", async () => {
    const [a, b] = [await doc(3, "A"), await doc(2, "B")];
    const read = async (id: string) => (id === "b" ? { name: b.name, mediaType: b.mediaType, bytes: b.bytes } : who.image(id));
    const r = await changePdf(a, [{ accion: "unir", archivos: ["b", "foto"] }, { accion: "quitar", paginas: [2] }, { accion: "ordenar", paginas: [2, 1, 3, 4, 5] }, { accion: "girar", paginas: [5] }], read);
    expect(r.size).toEqual({ unidad: "página", n: 5 });
    const w = await words(r.files[0].bytes);
    expect(w.slice(0, 4).map((x) => /Contenido (\w\d)/.exec(x)![1])).toEqual(["A3", "A1", "B1", "B2"]);
    expect((await PDFDocument.load(r.files[0].bytes)).getPage(4).getRotation().angle).toBe(90);
    const s = await changePdf(a, [{ accion: "dividir" }], read);
    expect(s.files.map((x) => x.part)).toEqual(["página 1", "página 2", "página 3"]);
    expect((await words(s.files[1].bytes))[0]).toContain("Contenido A2");
  });

  it("pone sello, marca de agua, números y la firma sobre su línea", async () => {
    const steps = [{ accion: "poner", tipo: "sello", texto: "APROBADO" }, { accion: "poner", tipo: "marca_de_agua", texto: "BORRADOR" }, { accion: "poner", tipo: "numeros" }, { accion: "poner", tipo: "firma", firma: "firma", sobre: "Ana Prueba" }];
    const r = await changePdf(await doc(2, "C"), steps, who.image);
    const w = await words(r.files[0].bytes);
    for (const p of w) for (const x of ["APROBADO", "BORRADOR"]) expect(p).toContain(x);
    expect(w[1]).toContain("2 de 2");
    expect(r.done.at(-1)).toBe("Se puso «firma.png» en la página 2");
    // La firma está dibujada en la página, justo encima de su línea, y lo puesto antes sigue ahí.
    const [line, sign] = await drawn(r.files[0].bytes, 2);
    expect(sign).toBeTruthy();
    expect(sign.y - line.y).toBeGreaterThanOrEqual(0);
    expect(sign.y - line.y).toBeLessThan(6);
    expect(sign.x).toBeGreaterThanOrEqual(line.x);
    expect(sign.x + sign.w).toBeLessThanOrEqual(line.x + line.w + 1);
    await expect(changePdf(await doc(1, "D"), [{ accion: "poner", tipo: "firma", firma: "firma", sobre: "Nadie" }], who.image)).rejects.toThrow(/no se encontró el texto «Nadie»/);
    await expect(changePdf(await doc(1, "D"), [{ accion: "quitar", paginas: [1] }], who.image)).rejects.toThrow(/sin páginas/);
  });

  it("no promete editar el texto de un PDF: dice qué sí se puede", async () => {
    await expect(changeUploaded(await doc(1, "E"), [{ accion: "reemplazar", buscar: "a", reemplazo: "b" }], who)).rejects.toThrow(/su texto no se edita en el sitio.*pdf_cambiar/);
    await expect(changeUploaded(text("viejo.doc", "x"), [], who)).rejects.toThrow(/rehaciéndolo con su contenido en docx/);
  });
});

it("rehacer en otro formato lleva el contenido y dice qué no pasó", async () => {
  const w = await contentUploaded(load("contrato.docx"), "pdf");
  expect(w.spec).toMatchObject({ titulo: "Contrato de servicios", secciones: [{ titulo: "" }, { titulo: "Objeto" }, { titulo: "Valor", bloques: expect.arrayContaining([expect.objectContaining({ tipo: "tabla" }), { tipo: "lista", items: ["Entregar el informe", "Asistir a las reuniones"], ordenada: false }]) }] });
  expect(JSON.stringify(w.spec)).toContain("**Empresa de Ejemplo**");
  // Una lámina con tabla y gráfica se reparte en dos.
  expect((await contentUploaded(load("balance.pptx"), "docx")).spec).toMatchObject({ diapositivas: [{ diseno: "portada" }, { notas: "Contar el caso del cliente nuevo." }, { titulo: "Cifras", grafica: {} }, { titulo: "Cifras", tabla: {} }] });
  expect(w.lost).toEqual(expect.arrayContaining(["encabezados y pies de página"]));
  expect(w.images).toHaveLength(1);
  expect(JSON.stringify(w.spec)).toMatch(/"tipo":"imagen","archivo":"@1","alinear":"izquierda","ancho":6/);
  const x = await contentUploaded(load("ventas.xlsx"), "csv");
  expect(x.spec).toMatchObject({ hojas: [{ nombre: "Ventas 2026", totales: true, columnas: [{ titulo: "Región" }, { titulo: "Enero", formato: "moneda" }, {}, {}, { titulo: "Fecha", formato: "fecha" }] }, {}, {}] });
  const c = await contentUploaded(text("a.csv", "Código;Valor\n007;3\n012;4.5\n"), "xlsx");
  expect(c.spec).toMatchObject({ hojas: [{ filas: [["007", 3], ["012", 4.5]] }] });
  for (const [f, formato] of [["contrato.docx", "pdf"], ["ventas.xlsx", "csv"], ["balance.pptx", "docx"]] as const) {
    const c = await contentUploaded(load(f), formato);
    const image = async (id: string) => ({ name: "x", mediaType: "image/jpeg", bytes: Buffer.from(c.images[Number(id.slice(1)) - 1].bytes) });
    expect((await buildDocument(JSON.parse(JSON.stringify(c.spec).replace(/"@1"/g, '"00000000-0000-4000-8000-000000000001"')), { ...who, image: () => image("@1") })).bytes.length).toBeGreaterThan(50);
  }
});

describe.each(BACKENDS)("en la conversación, en %s", (backend) => {
  it("cada cambio es una versión del archivo de la persona; se puede volver al original y nadie más lo toca", async () => {
    const t = await openTestStore(backend);
    const files = createFiles(t.dir, t.keys, t.store);
    const [user, other] = [await t.store.createUser(AUTHOR, null, "usuario"), await t.store.createUser("Otra Persona", null, "usuario")];
    const [conv, conv2] = [await t.store.createConversation(user.id, "Chat"), await t.store.createConversation(other.id, "Chat")];
    const ctx = (u = user, c = conv): ToolContext => ({ user: u, conversationId: c, ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never, deliver: () => undefined });
    const run = async (name: string, input: Record<string, unknown>, c = ctx()) => {
      const r = await runTool(name, input, c);
      return { ...r, json: r.ok ? (JSON.parse(r.text) as Record<string, unknown>) : {} };
    };
    const original = load("contrato.docx").bytes;
    const { row: up } = { row: await files.save(user.id, "contrato.docx", original) };
    await t.store.linkFiles(user.id, conv, [up.id]);
    expect((await run("documento_leer", { id: up.id })).text).toContain("p3 título 1: Objeto");
    const a = await run("documento_cambiar", { id: up.id, cambios: [{ accion: "reemplazar", buscar: "Ana Prueba", reemplazo: "Carla Ejemplo" }] });
    expect(a.json).toMatchObject({ nombre: "contrato v2.docx", version: 2, cambios: ["«Ana Prueba» → «Carla Ejemplo» (2 veces)"] });
    // Con el id del original, el cambio sigue sobre la última versión.
    const b = await run("documento_cambiar", { id: up.id, cambios: [{ accion: "celdas", en: "t1", valores: { C2: "1" } }] });
    expect(b.json).toMatchObject({ version: 3, base: expect.stringContaining("última versión (2)") });
    expect(xml((await files.read(user.id, String(b.json.id)))!.bytes, "word/document.xml")).toContain("Carla Ejemplo");
    const back = await run("documento_cambiar", { volver: 2 });
    expect(back.json).toMatchObject({ version: 4, cambios: ["Se volvió a la versión 1"] });
    expect(touched(original, (await files.read(user.id, String(back.json.id)))!.bytes)).toEqual([]);
    const named = await run("documento_cambiar", { id: up.id, nombre: "acuerdo", cambios: [{ accion: "quitar", en: "p4" }] });
    expect(named.json).toMatchObject({ nombre: "acuerdo.docx" });
    const pdf = await run("documento_cambiar", { id: up.id, formato: "pdf" });
    expect(pdf.json.nombre).toBe("acuerdo.pdf");
    // La imagen del Word viaja al PDF, y el PDF se sigue cambiando con ella.
    expect((await t.store.fileDoc(user.id, String(pdf.json.id)))!.body.spec).toMatchObject({ secciones: expect.arrayContaining([expect.objectContaining({ bloques: expect.arrayContaining([expect.objectContaining({ tipo: "imagen", archivo: expect.stringMatching(/^[0-9a-f-]{36}$/) })]) })]) });
    expect(pdf.json).toMatchObject({ formato: "pdf", avisos: expect.arrayContaining([expect.stringMatching(/el diseño original .* no se conserva/)]) });
    expect((await files.versions(user.id, up.id)).map((v) => v.name)).toEqual(expect.arrayContaining(["contrato.docx", "contrato v2.docx", "contrato v3.docx", "contrato v4.docx", "acuerdo.docx"]));
    for (const name of ["documento_cambiar", "documento_leer"]) expect(await run(name, { id: up.id, volver: 1 }, ctx(other, conv2))).toMatchObject({ ok: false, text: expect.stringMatching(/no encontrado/i) });
  });
});
