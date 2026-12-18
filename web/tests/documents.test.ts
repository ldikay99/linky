/**
 * Documentos de ofimática: cada formato se arma y se vuelve a ABRIR con un lector independiente (Mammoth para Word,
 * read-excel-file para Excel, pdf.js para PDF, un analizador de XML para PowerPoint y para el paquete de cada archivo), y se
 * comprueba el contenido, las tablas y las gráficas. También: validación de lo que manda el asistente, fórmulas seguras,
 * inyección de fórmulas, escape de XML, límites y que el esquema que lee el modelo no se desfase de la validación.
 */
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { chartScene, sceneToSvg } from "../shared/chartScene.js";
import { DOC_LIMITS, formatValue, parseInline } from "../shared/documents.js";
import { buildDocument, DOCUMENT_TOOLS, MODEL_KEYS, SPEC_KEYS, documentPreview } from "../server/documents/index.js";
import { FormulaError, evaluate, parseFormula, type Grid } from "../server/documents/formula.js";
import { readEmbedded } from "../server/documents/ooxml.js";
import { sniff } from "../server/files/sniff.js";
import { parseDelimited } from "../server/files/files.js";
import { isExpected } from "../server/errors.js";
import { AUTHOR, EXPECTED, TODAY, sample } from "./documents-sample.js";

const who = { author: AUTHOR, today: TODAY };
const build = (formato: Parameters<typeof sample>[0], extra: Record<string, unknown> = {}) => buildDocument(sample(formato, extra), who);

/**
 * XML bien formado, con más rigor que el analizador (que perdona un «&» suelto): etiquetas balanceadas, atributos entre
 * comillas, entidades válidas y sin caracteres de control. Es lo que Office exige para no pedir «reparar».
 */
function strictProblem(xml: string): string | null {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(xml)) return "carácter de control";
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(xml)) return "«&» sin escapar";
  const tag = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<(\/?)([^\s>/!?]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g;
  const stack: string[] = [];
  let at = 0;
  for (const m of xml.matchAll(tag)) {
    if (xml.slice(at, m.index).includes("<")) return `«<» suelto cerca de ${m.index}`;
    at = m.index + m[0].length;
    if (m[2] === undefined) continue;
    if (m[1]) {
      if (stack.pop() !== m[2]) return `etiqueta </${m[2]}> sin su apertura`;
    } else if (!m[4]) stack.push(m[2]);
  }
  if (xml.slice(at).includes("<")) return "«<» suelto al final";
  return stack.length ? `etiqueta <${stack.at(-1)}> sin cerrar` : null;
}

/** XML bien formado o falla diciendo qué está mal. */
function parseXml(text: string, name: string) {
  const errors: string[] = [];
  const doc = new DOMParser({ errorHandler: { warning: (m: string) => errors.push(m), error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(text, "text/xml");
  const strict = strictProblem(text);
  if (strict) errors.push(strict);
  if (errors.length) throw new Error(`${name} no es XML válido: ${errors[0]}`);
  return doc;
}

/** El paquete de Office por dentro: todo XML bien formado, cada parte con su tipo, y cada relación apunta a algo que existe. */
function checkPackage(bytes: Uint8Array) {
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  const ct = parseXml(strFromU8(files["[Content_Types].xml"]), "[Content_Types].xml");
  const defaults = new Map([...Array.from(ct.getElementsByTagName("Default"))].map((e) => [e.getAttribute("Extension")!.toLowerCase(), e.getAttribute("ContentType")!]));
  const overrides = new Map([...Array.from(ct.getElementsByTagName("Override"))].map((e) => [e.getAttribute("PartName")!, e.getAttribute("ContentType")!]));
  for (const n of names) {
    if (n === "[Content_Types].xml") continue;
    expect(defaults.has(n.split(".").pop()!.toLowerCase()) || overrides.has(`/${n}`), `${n} sin tipo de contenido`).toBe(true);
    if (/\.(xml|rels)$/.test(n)) parseXml(strFromU8(files[n]), n);
  }
  for (const part of overrides.keys()) expect(names, `el tipo de ${part} apunta a una parte que no existe`).toContain(part.slice(1));
  for (const n of names.filter((x) => x.endsWith(".rels"))) {
    const dir = n.replace(/_rels\/[^/]*$/, "");
    for (const r of Array.from(parseXml(strFromU8(files[n]), n).getElementsByTagName("Relationship"))) {
      if (r.getAttribute("TargetMode") === "External") continue;
      const target = r.getAttribute("Target")!;
      const resolved = target.startsWith("/") ? target.slice(1) : new URL(target, `http://x/${dir}`).pathname.slice(1);
      expect(names, `${n}: ${target} no existe`).toContain(resolved);
    }
  }
  return files;
}

const text = (files: Record<string, Uint8Array>, name: string) => strFromU8(files[name]);
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

async function sheetsOf(bytes: Uint8Array) {
  const { default: read } = await import("read-excel-file/node");
  return (await read(Buffer.from(bytes))) as Array<{ sheet: string; data: unknown[][] }>;
}

describe("el verificador de XML de estas pruebas", () => {
  it("rechaza lo que Office rechazaría: un & sin escapar, una etiqueta sin cerrar y un carácter de control", () => {
    expect(() => parseXml("<a>x & y</a>", "t")).toThrow(/no es XML válido/);
    expect(() => parseXml("<a><b></a>", "t")).toThrow(/no es XML válido/);
    expect(() => parseXml("<a x='1'>ok &amp; &#233; <b/></a>", "t")).not.toThrow();
    expect(() => parseXml("<a>\u0007</a>", "t")).toThrow(/no es XML válido/);
  });
});

describe("Word (.docx)", () => {
  it("se vuelve a abrir con Mammoth: título, párrafos con formato, listas y tabla con sus valores", async () => {
    const b = await build("docx");
    const mammoth = await import("mammoth");
    const { value: html } = await mammoth.convertToHtml({ buffer: b.bytes });
    const { value: raw } = await mammoth.extractRawText({ buffer: b.bytes });
    expect(raw).toContain("Informe de ventas del primer trimestre");
    expect(raw).toContain("Dirección comercial");
    expect(html).toContain("<strong>12,4 %</strong>");
    expect(html).toContain("<em>Norte</em>");
    expect(html).toContain("Norte lidera con 38 %");
    expect(html).toMatch(/<ol>[\s\S]*Primero[\s\S]*Segundo/);
    expect(html).toContain("<table>");
    for (const v of ["$12.500.000", "$14.800.000", "18,4%", "-9,2%", "23,5%"]) expect(raw).toContain(v);
    expect(raw).toContain("Fuente: Datos de ejemplo");
  });

  it("el paquete es válido; las tablas repiten el encabezado y no parten filas; hay una gráfica nativa por cada una", async () => {
    const b = await build("docx");
    const files = checkPackage(b.bytes);
    const doc = text(files, "word/document.xml");
    expect(count(doc, /<w:tbl>/g)).toBe(1);
    expect(count(doc, /<w:tblHeader\/>/g)).toBe(1);
    expect(count(doc, /<w:tr>/g)).toBe(count(doc, /<w:cantSplit\/>/g));
    expect(count(doc, /<c:chart /g)).toBe(5);
    expect(count(doc, /descr="Gráfica/g)).toBe(5);
    expect(text(files, "word/footer1.xml")).toContain("PAGE");
    // Tipos de gráfica nativos, con los valores como datos (no como imagen).
    const kinds = [1, 2, 3, 4, 5].map((n) => {
      const x = text(files, `word/charts/chart${n}.xml`);
      return ["barChart", "lineChart", "pieChart", "areaChart"].filter((k) => x.includes(`<c:${k}>`)).concat(x.includes('<c:barDir val="bar"/>') ? ["horizontal"] : []);
    });
    expect(kinds).toEqual([["barChart"], ["lineChart"], ["pieChart"], ["barChart", "horizontal"], ["areaChart"]]);
    expect(text(files, "word/charts/chart1.xml")).toContain("<c:v>14.8</c:v>");
    expect(Object.keys(files).some((n) => /\.(png|jpe?g|emf)$/.test(n))).toBe(false);
  });

  it("las barras y las áreas parten de cero: recortar el eje exagera las diferencias; una línea sí puede acercarse", async () => {
    const axis = async (tipo: string, valores: number[]) => {
      const b = await buildDocument({ formato: "docx", titulo: "Horas", secciones: [{ titulo: "Semanas", bloques: [{ tipo: "grafica", grafica: tipo, categorias: ["Semana 1", "Semana 2"], series: [{ nombre: "Horas", valores }] }] }] }, who);
      const files = unzipSync(b.bytes);
      return /<c:valAx>.*?<c:scaling>(.*?)<\/c:scaling>/.exec(strFromU8(files[Object.keys(files).find((n) => /charts\/chart\d+\.xml$/.test(n))!]))![1];
    };
    for (const t of ["columnas", "barras", "areas"]) expect(await axis(t, [48, 52]), t).toContain('<c:min val="0"/>');
    expect(await axis("columnas", [-3, -1])).toContain('<c:max val="0"/>');
    expect(await axis("columnas", [-3, 4])).not.toMatch(/c:(min|max) /);
    expect(await axis("lineas", [48, 52])).not.toMatch(/c:(min|max) /);
  });

  it("«Editar datos»: cada gráfica lleva su libro incrustado, que Excel (y read-excel-file) abren con los mismos datos", async () => {
    const b = await build("docx");
    const files = unzipSync(b.bytes);
    const book = await sheetsOf(files["word/embeddings/Microsoft_Excel_Sheet1.xlsx"]);
    expect(book[0].data[0].slice(1)).toEqual(["Enero", "Febrero", "Marzo"]);
    expect(book[0].data[1]).toEqual(["Norte", 12.5, 13.2, 14.8]);
    expect(book[0].data).toHaveLength(5);
    expect(text(files, "word/charts/_rels/chart1.xml.rels")).toContain("../embeddings/Microsoft_Excel_Sheet1.xlsx");
  });

  it("el autor es la persona y nada del archivo nombra a una IA", async () => {
    const b = await build("docx");
    const files = checkPackage(b.bytes);
    const core = text(files, "docProps/core.xml");
    expect(core).toContain(`<dc:creator>${AUTHOR}</dc:creator>`);
    expect(core).toContain(`<cp:lastModifiedBy>${AUTHOR}</cp:lastModifiedBy>`);
    for (const [n, v] of Object.entries(files)) if (/\.(xml|rels)$/.test(n)) expect(strFromU8(v), n).not.toMatch(/claude|anthropic|openai|gemini|deepseek|\bIA\b/i);
  });

  it("sin portada el título abre la primera página; con portada, la primera página no lleva pie", async () => {
    const plain = unzipSync((await buildDocument({ ...sample("docx"), portada: undefined }, who)).bytes);
    expect(text(plain, "word/document.xml")).not.toContain("<w:titlePg/>");
    const cover = unzipSync((await build("docx")).bytes);
    expect(text(cover, "word/document.xml")).toContain("<w:titlePg/>");
  });
});

describe("Excel (.xlsx)", () => {
  it("se vuelve a abrir con read-excel-file: números como números, fechas, fórmulas con su valor y el texto de inyección como texto", async () => {
    const b = await build("xlsx");
    const [s] = await sheetsOf(b.bytes);
    expect(s.sheet).toBe("Ventas");
    expect(s.data[0]).toEqual(["Región", "Enero", "Febrero", "Total", "Cierre"]);
    expect(s.data[1].slice(0, 4)).toEqual(["Norte", 12500000, 13200000, 25700000]);
    expect(s.data[1][4]).toBeInstanceOf(Date);
    expect((s.data[1][4] as Date).toISOString().slice(0, 10)).toBe("2026-01-31");
    expect(s.data[3][0]).toBe("=cmd|' /C calc'!A0");
    expect(s.data[4].slice(0, 4)).toEqual(["Total", 29900000, 30700000, 60600000]);
  });

  it("el texto nunca se escribe como fórmula: solo las fórmulas pedidas, ya revisadas, llevan <f>; el texto sospechoso queda con comilla de texto", async () => {
    const b = await build("xlsx");
    const files = checkPackage(b.bytes);
    const sheet = text(files, "xl/worksheets/sheet1.xml");
    const formulas = Array.from(sheet.matchAll(/<f>([^<]*)<\/f>/g)).map((m) => m[1]);
    expect(formulas).toHaveLength(6);
    expect(formulas.join(" ")).not.toMatch(/cmd|calc/);
    expect(formulas).toContain("(B2+C2)");
    expect(formulas).toContain("SUM(B2:B4)");
    expect(text(files, "xl/sharedStrings.xml")).toContain("=cmd|' /C calc'!A0");
    expect(text(files, "xl/styles.xml")).toContain('quotePrefix="1"');
    expect(sheet).toContain('<pane ySplit="1"'); // encabezado fijo
    expect(sheet).toContain("<autoFilter ");
    expect(text(files, "xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
  });

  it("formatos de número reales (moneda, fecha), no texto; y una gráfica nativa que apunta a las celdas de la hoja", async () => {
    const files = checkPackage((await build("xlsx")).bytes);
    const styles = text(files, "xl/styles.xml");
    expect(styles).toContain('formatCode="&quot;$&quot;#,##0"');
    expect(styles).toContain('formatCode="dd/mm/yyyy"');
    const chart = text(files, "xl/charts/chart1.xml");
    expect(chart).toContain("<c:barChart>");
    expect(chart).toContain("<c:f>Ventas!$A$2:$A$4</c:f>");
    expect(chart).toContain("<c:f>Ventas!$B$2:$B$4</c:f>");
    expect(chart).toContain("<c:f>Ventas!$B$1</c:f>");
    expect(text(files, "xl/drawings/drawing1.xml")).toContain("Enero y febrero por región");
  });

  it("varias hojas: una fórmula puede sumar otra hoja; un ciclo o un error se rechaza con la celda", async () => {
    const book = {
      formato: "xlsx",
      titulo: "Libro",
      hojas: [
        { nombre: "Datos", columnas: [{ titulo: "Mes" }, { titulo: "Valor", formato: "entero" }], filas: [["Ene", 10], ["Feb", 20]] },
        { nombre: "Resumen mes", columnas: [{ titulo: "Concepto" }, { titulo: "Valor", formato: "entero" }], filas: [["Total", 0]], formulas: [{ celda: "B2", formula: "SUM(Datos!B2:B3)*2" }] },
      ],
    };
    const [, s2] = await sheetsOf((await buildDocument(book, who)).bytes);
    expect(s2.data[1]).toEqual(["Total", 60]);
    const cycle = { ...book, hojas: [{ ...book.hojas[0], formulas: [{ celda: "B2", formula: "B3" }, { celda: "B3", formula: "B2" }] }] };
    await expect(buildDocument(cycle, who)).rejects.toThrow(/ciclo/);
    const div = { ...book, hojas: [{ ...book.hojas[0], formulas: [{ celda: "B2", formula: "B3/0" }] }] };
    await expect(buildDocument(div, who)).rejects.toThrow(/B2.*divide entre cero/);
  });
});

describe("libros y documentos grandes", () => {
  it("un libro grande se comprime fuera del hilo principal y abre igual; el servidor sigue respondiendo mientras se arma", async () => {
    const filas = Array.from({ length: 3000 }, (_, i) => Array.from({ length: 20 }, (_, j) => (j % 2 ? i * j + 0.5 : `Texto ${i}-${j}`)));
    const spec = { formato: "xlsx", titulo: "Grande", hojas: [{ nombre: "Datos", columnas: Array.from({ length: 20 }, (_, j) => ({ titulo: `C${j + 1}` })), filas }] };
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    const b = await buildDocument(spec, who);
    clearInterval(timer);
    expect(b.bytes.length).toBeGreaterThan(100_000);
    expect(ticks).toBeGreaterThan(3); // el reloj del servidor corrió durante el armado
    checkPackage(b.bytes);
    const [s] = await sheetsOf(b.bytes);
    expect(s.data).toHaveLength(3001);
    expect(s.data[3000].slice(0, 3)).toEqual(["Texto 2999-0", 2999 + 0.5, "Texto 2999-2"]);
  }, 60_000);
});

describe("PowerPoint (.pptx)", () => {
  it("el paquete es válido y se lee: portada con el título, cada diapositiva con su contenido, tabla y gráfica nativa", async () => {
    const b = await build("pptx");
    const files = checkPackage(b.bytes);
    const slides = Object.keys(files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort();
    expect(slides).toHaveLength(4); // portada automática + 3
    const texts = slides.map((n) => Array.from(parseXml(text(files, n), n).getElementsByTagName("a:t")).map((t) => t.textContent));
    expect(texts[0]).toEqual(expect.arrayContaining(["Informe de ventas del primer trimestre", "Resultados por región y producto"]));
    expect(texts[1]).toEqual(expect.arrayContaining(["Resultados del trimestre", "Ventas ", "+12,4 %", "Norte lidera"]));
    expect(texts[2]).toEqual(expect.arrayContaining(["Detalle", "Por región"]));
    expect(texts[3]).toEqual(expect.arrayContaining(["Tabla de ventas", "Región", "Marzo", "Norte", "14,80", "Fuente: Ejemplo"]));
    expect(text(files, slides[1])).toContain('<p:ph type="title"/>');
    expect(text(files, slides[3])).toContain("<a:tbl>");
    expect(text(files, "ppt/charts/chart1.xml")).toContain("<c:v>14.8</c:v>");
    const [book] = await sheetsOf(files["ppt/embeddings/Microsoft_Excel_Sheet1.xlsx"]);
    expect(book.data[1]).toEqual(["Norte", 14.8]);
    expect(text(files, "docProps/core.xml")).toContain(`<dc:creator>${AUTHOR}</dc:creator>`);
  });

  it("una diapositiva no mezcla tabla y gráfica ni lleva tablas que no caben", async () => {
    const both = { formato: "pptx", titulo: "X", diapositivas: [{ titulo: "A", tabla: EXPECTED.slides[2].tabla, grafica: EXPECTED.slides[0].grafica }] };
    await expect(buildDocument(both, who)).rejects.toThrow(/una tabla, una gráfica, un diagrama o una imagen/);
    const wide = { formato: "pptx", titulo: "X", diapositivas: [{ titulo: "A", tabla: { columnas: Array.from({ length: 9 }, (_, i) => ({ titulo: `C${i}` })), filas: [] } }] };
    await expect(buildDocument(wide, who)).rejects.toThrow(/caben 8 columnas/);
  });
});

describe("PDF", () => {
  it("se vuelve a abrir con pdf.js: texto seleccionable de la tabla y de la gráfica (vectorial), autor y páginas", async () => {
    const b = await build("pdf");
    expect(b.bytes.subarray(0, 5).toString()).toBe("%PDF-");
    // Vectorial: ninguna imagen incrustada.
    expect(b.bytes.toString("latin1")).not.toContain("/Subtype /Image");
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(b.bytes), verbosity: 0, useSystemFonts: false });
    const doc = await task.promise;
    expect(doc.numPages).toBeGreaterThanOrEqual(4);
    const meta = (await doc.getMetadata()).info as { Author?: string; Title?: string };
    expect(meta.Author).toBe(AUTHOR);
    expect(meta.Title).toBe("Informe de ventas del primer trimestre");
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) pages.push((await (await doc.getPage(i)).getTextContent()).items.map((t) => ("str" in t ? t.str : "")).join(" "));
    const all = pages.join("\n");
    expect(pages[0]).toContain("Informe de ventas del primer trimestre");
    expect(pages[0]).not.toContain("Página"); // la portada no lleva pie
    for (const v of ["Resumen", "Norte lidera con 38 %", "$12.500.000", "-9,2%", "Región", "Variación", "Millones de pesos", "Norte", "Occidente", "Enero", "47,1", "Participación"]) expect(all, v).toContain(v);
    expect(pages[1]).toMatch(/Página 1 de \d/);
    await task.destroy();
  });

  it("las tablas largas pasan a otra página con su encabezado y sin partir una fila", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`Elemento ${i + 1}`, i * 10, i % 3 ? "Normal" : "Con una descripción larga que ocupa más de una línea dentro de la celda para probar la altura de la fila"]);
    const b = await buildDocument({ formato: "pdf", titulo: "Larga", secciones: [{ titulo: "Datos", bloques: [{ tipo: "tabla", titulo: "Elementos", columnas: [{ titulo: "Nombre" }, { titulo: "Valor" }, { titulo: "Nota" }], filas: rows }] }] }, who);
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(b.bytes), verbosity: 0 });
    const doc = await task.promise;
    expect(doc.numPages).toBeGreaterThan(2);
    for (let i = 1; i <= doc.numPages; i++) {
      const t = (await (await doc.getPage(i)).getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" ");
      expect(t, `página ${i}`).toContain("Nombre"); // encabezado repetido
    }
    await task.destroy();
  });

  it("texto que Helvetica no escribe (emojis, flechas) se reemplaza y no rompe el archivo", async () => {
    const b = await buildDocument({ formato: "pdf", titulo: "Símbolos → ≥ ✓ 😀", secciones: [{ titulo: "Ñandú", bloques: [{ tipo: "parrafo", texto: "ok ✓ a→b 😀 ñ á é €" }] }] }, who);
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: new Uint8Array(b.bytes), verbosity: 0 });
    const doc = await task.promise;
    const t = (await (await doc.getPage(1)).getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" ");
    expect(t).toContain("Ñandú");
    expect(t).toContain("ñ á é €");
    expect(t).toContain("a->b");
    await task.destroy();
  });
});

describe("CSV y Markdown", () => {
  it("CSV: UTF-8 con BOM, comillas, números crudos y fórmulas con su valor", async () => {
    const b = await build("csv");
    const raw = b.bytes.toString("utf8");
    expect(raw.charCodeAt(0)).toBe(0xfeff);
    expect(raw).toContain("\r\n");
    const rows = parseDelimited(raw.slice(1), ",", "x").rows;
    expect(rows[0]).toEqual(["Región", "Enero", "Febrero", "Total", "Cierre"]);
    expect(rows[1]).toEqual(["Norte", "12500000", "13200000", "25700000", "2026-01-31"]);
    expect(rows[4]).toEqual(["Total", "29900000", "30700000", "60600000", ""]);
  });

  it("CSV: un texto que empieza con = + - @ o tabulación sale con apóstrofo, así ninguna hoja de cálculo lo ejecuta", async () => {
    const evil = ["=HYPERLINK(\"http://x\",\"a\")", "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)", "\tcmd", "normal; con ,coma", 'dice "hola"'];
    const b = await buildDocument({ formato: "csv", titulo: "t", hojas: [{ nombre: "H", columnas: [{ titulo: "=SUM(1+1)" }, { titulo: "x" }], filas: evil.map((e) => [e, 5]) }] }, who);
    const raw = b.bytes.toString("utf8").slice(1);
    const rows = parseDelimited(raw, ",", "x").rows;
    expect(rows[0][0]).toBe("'=SUM(1+1)");
    expect(rows.slice(1).map((r) => r[0])).toEqual(["'=HYPERLINK(\"http://x\",\"a\")", "'+cmd|' /C calc'!A0", "'-2+3", "'@SUM(A1)", "'\tcmd", "normal; con ,coma", 'dice "hola"']);
    // Ninguna celda del archivo empieza con un disparador sin el apóstrofo.
    for (const r of rows) for (const c of r) expect(c).not.toMatch(/^[=+\-@\t]/);
    // Un número negativo sigue siendo número.
    const n = await buildDocument({ formato: "csv", titulo: "t", hojas: [{ nombre: "H", columnas: [{ titulo: "v" }], filas: [[-5], [3.25]] }] }, who);
    expect(parseDelimited(n.bytes.toString("utf8").slice(1), ",", "x").rows.slice(1)).toEqual([["-5"], ["3.25"]]);
  });

  it("CSV: el separador se puede elegir; un libro de varias hojas sale en un archivo por hoja, sin perder ninguna", async () => {
    const b = await build("csv", { separador: ";" });
    expect(b.bytes.toString("utf8").split("\r\n")[0]).toBe("\ufeffRegión;Enero;Febrero;Total;Cierre");
    const two = await buildDocument({ formato: "csv", titulo: "x", hojas: [EXPECTED.sheet, { ...EXPECTED.sheet, nombre: "Otra" }] }, who);
    expect(two.files.map((f) => f.part)).toEqual(["Ventas", "Otra"]);
  });

  it("Markdown: títulos, formato en línea, listas, tablas con alineación y gráficas como su tabla de datos; el HTML se escapa", async () => {
    const b = await buildDocument(sample("md", { titulo: "Informe <script>alert(1)</script>" }), who);
    const md = b.bytes.toString("utf8");
    expect(md).toContain("# Informe &lt;script>alert(1)&lt;/script>");
    expect(md).toContain("## Resumen");
    expect(md).toContain("### Evolución mensual");
    expect(md).toContain("**12,4 %**");
    expect(md).toContain("1. Primero");
    expect(md).toContain("| Región | Enero | Febrero | Marzo | Variación |");
    expect(md).toContain("| --- | ---: | ---: | ---: | ---: |");
    expect(md).toContain("| Norte | $12.500.000 |");
    expect(md).toContain("**Gráfica de columnas: Ventas por región y mes**");
    expect(md).toContain("| Norte | 12,5 | 13,2 | 14,8 |");
    expect(md).not.toContain("<script>");
  });
});

describe("el tipo del archivo se reconoce por su contenido (como en cada carga)", () => {
  it.each([
    ["docx", "word"],
    ["xlsx", "sheet"],
    ["pptx", "slides"],
    ["pdf", "pdf"],
    ["csv", "text"],
    ["md", "text"],
  ] as const)("%s", async (format, kind) => {
    const b = await build(format);
    const s = sniff(b.bytes, `Informe.${format}`);
    expect(s?.kind).toBe(kind);
    expect(s?.ext).toBe(format);
  });
});

describe("la copia del pedido dentro del archivo", () => {
  it("la vista previa sale de ella; si el archivo se edita y se guarda, deja de valer", async () => {
    const b = await build("docx");
    const mt = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const view = documentPreview(b.bytes, mt);
    expect(view?.titulo).toBe("Informe de ventas del primer trimestre");
    expect(view?.autor).toBe(AUTHOR);
    expect(view?.secciones).toHaveLength(2);
    // «Editado»: otra versión del contenido principal.
    const files = unzipSync(b.bytes);
    files["word/document.xml"] = new TextEncoder().encode(strFromU8(files["word/document.xml"]).replace("Resumen", "Resumen editado"));
    const { zipSync } = await import("fflate");
    const edited = zipSync(files);
    expect(readEmbedded(edited, "docx")).toBeNull();
    expect(documentPreview(edited, mt)).toBeNull();
    // Una parte de la copia que declara un tamaño enorme no se descomprime: se descarta sin leerla.
    const big = unzipSync(b.bytes);
    big["customXml/contenido.xml"] = new TextEncoder().encode("x".repeat(5 * 1024 * 1024));
    expect(readEmbedded(zipSync(big), "docx")).toBeNull();
    // Un archivo de otra herramienta (sin la copia) tampoco.
    expect(documentPreview(Buffer.from("no es un zip"), mt)).toBeNull();
  });

  it("para Excel y PowerPoint también, con las fórmulas ya calculadas", async () => {
    const x = documentPreview((await build("xlsx")).bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(x?.hojas[0].filas[3][3]).toEqual({ f: "SUM(D2:D4)", v: 60600000 });
    const p = documentPreview((await build("pptx")).bytes, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
    expect(p?.diapositivas.map((s) => s.titulo)).toEqual(["Informe de ventas del primer trimestre", "Resultados del trimestre", "Detalle", "Tabla de ventas"]);
  });
});

describe("casos límite", () => {
  const edgeCharts = [
    { grafica: "columnas", categorias: ["única"], series: [{ nombre: "s", valores: [7] }] },
    { grafica: "lineas", categorias: ["a", "b", "c", "d"], series: [{ nombre: "huecos", valores: [1, null, 3, null] }, { nombre: "vacía", valores: [null, null, null, null] }], etiquetas: true },
    { grafica: "columnas", categorias: ["a", "b", "c"], series: [{ nombre: "x", valores: [5, -4, 3] }, { nombre: "y", valores: [-2, 6, -1] }], apilada: true, etiquetas: true },
    { grafica: "barras", categorias: ["grande", "enorme"], series: [{ nombre: "n", valores: [1.5e12, 987654321012] }] },
    { grafica: "areas", categorias: ["1", "2"], series: [{ nombre: "solo dos", valores: [0, 0] }] },
    { grafica: "torta", categorias: ["a", "b", "c"], series: [{ nombre: "p", valores: [1, 0, 3] }], etiquetas: true },
    { grafica: "torta", categorias: ["todo"], series: [{ nombre: "p", valores: [4] }] },
    { grafica: "lineas", categorias: Array.from({ length: 120 }, (_, i) => `c${i}`), series: [{ nombre: "ciento veinte", valores: Array.from({ length: 120 }, (_, i) => Math.sin(i / 7) * 50) }] },
  ];
  const specs = {
    docx: { formato: "docx", titulo: "Límites", secciones: [{ titulo: "Vacía", bloques: [] }, { titulo: "Tabla sin filas", bloques: [{ tipo: "tabla", columnas: [{ titulo: "a" }, { titulo: "b" }], filas: [] }, { tipo: "lista", items: ["uno"] }, { tipo: "salto" }, ...edgeCharts.map((c) => ({ tipo: "grafica", ...c }))] }] },
    pdf: { formato: "pdf", titulo: "Límites", secciones: [{ titulo: "Vacía", bloques: [] }, { titulo: "Tabla sin filas", bloques: [{ tipo: "tabla", columnas: [{ titulo: "a" }, { titulo: "b" }], filas: [] }, { tipo: "lista", items: ["uno"] }, { tipo: "salto" }, ...edgeCharts.map((c) => ({ tipo: "grafica", ...c }))] }] },
    xlsx: { formato: "xlsx", titulo: "Límites", hojas: [{ nombre: "Sin filas", columnas: [{ titulo: "a" }], filas: [] }, { nombre: "O'Brien & Cía", columnas: [{ titulo: "k" }, { titulo: "v", formato: "decimal" }, { titulo: "w", formato: "decimal" }], filas: [["x", 1.5e12, null], ["y", -3.25, 2]], formulas: [{ celda: "C2", formula: "B2/1000" }], graficas: [{ grafica: "columnas", categorias: "A", series: ["B", "C"], etiquetas: true }] }] },
    pptx: { formato: "pptx", titulo: "Límites", diapositivas: edgeCharts.map((c, i) => ({ titulo: `Gráfica ${i + 1}`, puntos: i % 2 ? ["uno"] : undefined, grafica: c })).concat([{ titulo: "Tabla vacía", puntos: undefined, grafica: undefined, tabla: { columnas: [{ titulo: "a" }], filas: [] } } as never]) },
  } as const;

  it.each(Object.keys(specs) as Array<keyof typeof specs>)("%s: tablas y hojas vacías, una sola categoría, huecos, apiladas con negativos, números enormes y 120 puntos", async (formato) => {
    const b = await buildDocument(JSON.parse(JSON.stringify(specs[formato])), who);
    // Con LINKY_DOCS_OUT=<carpeta> se guardan para abrirlos a mano (por ejemplo en Word, Excel y PowerPoint).
    if (process.env.LINKY_DOCS_OUT) {
      const { mkdirSync, writeFileSync } = await import("node:fs");
      mkdirSync(process.env.LINKY_DOCS_OUT, { recursive: true });
      writeFileSync(`${process.env.LINKY_DOCS_OUT}/limites.${formato}`, b.bytes);
    }
    if (formato === "pdf") {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = pdfjs.getDocument({ data: new Uint8Array(b.bytes), verbosity: 0 });
      const doc = await task.promise;
      expect(doc.numPages).toBeGreaterThan(1);
      await task.destroy();
      return;
    }
    const files = checkPackage(b.bytes);
    expect(Object.keys(files).length).toBeGreaterThan(8);
    if (formato === "xlsx") {
      const sheets = await sheetsOf(b.bytes);
      expect(sheets.map((s) => s.sheet)).toEqual(["Sin filas", "O'Brien & Cía"]);
      expect(sheets[1].data[1]).toEqual(["x", 1.5e12, 1.5e9]);
      expect(text(files, "xl/charts/chart1.xml")).toContain("'O''Brien &amp; Cía'!$A$2:$A$3");
    }
  });
});

describe("validación de lo que manda el asistente", () => {
  const bad = (input: unknown, re: RegExp) => expect(buildDocument(input, who)).rejects.toThrow(re);
  const base = { formato: "docx", titulo: "T", secciones: [{ titulo: "S", bloques: [] }] };

  it("el error dice dónde está y es un error esperado (llega al asistente, no a la persona como fallo)", async () => {
    const e = await buildDocument({ ...base, formato: "exe" }, who).catch((x) => x);
    expect(isExpected(e)).toBe(true);
    expect(e.message).toMatch(/formato/);
    const f = await buildDocument({ ...base, secciones: [{ titulo: "S", bloques: [{ tipo: "tabla", columnas: [{ titulo: "a" }], filas: [["x", "y"]] }] }] }, who).catch((x) => x);
    expect(f.message).toMatch(/Sección 1 «S», bloque 1, fila 1: tiene 2 celdas y hay 1 columnas/);
  });

  it("formato y contenido que no van juntos", async () => {
    await bad({ ...base, hojas: [EXPECTED.sheet] }, /de una sola forma: «secciones» o «hojas»/);
    await bad({ formato: "xlsx", titulo: "T" }, /hojas: falta el contenido/);
    await bad({ formato: "pptx", titulo: "T" }, /diapositivas: falta el contenido/);
    await bad({ ...base, separador: ";" }, /separador es solo para CSV/);
    await bad({ ...base, campoInventado: [1] }, /no lleva «(campoInventado|items)»/);
    await bad({ formato: "docx" }, /titulo/);
    await bad("texto", /./);
    await bad(null, /./);
  });

  it("bloques: tipo desconocido, campos de otro tipo, textos vacíos o enormes", async () => {
    const blocks = (b: unknown[]) => ({ ...base, secciones: [{ titulo: "S", bloques: b }] });
    await bad(blocks([{ tipo: "html", texto: "<b>x</b>" }]), /tipo del bloque/);
    await bad(blocks([{ tipo: "parrafo", texto: "x", items: ["a"] }]), /no lleva «(campoInventado|items)»/);
    await bad(blocks([{ tipo: "parrafo", texto: "" }]), /texto: no puede estar vacío/);
    await bad(blocks([{ tipo: "parrafo", texto: "x".repeat(DOC_LIMITS.textChars + 1) }]), /máximo 8000/);
    await bad(blocks([{ tipo: "lista", items: [] }]), /./);
  });

  it("tablas: filas más largas que las columnas, un texto en una columna numérica, una fecha que no existe", async () => {
    const tbl = (columnas: unknown[], filas: unknown[][]) => ({ ...base, secciones: [{ titulo: "S", bloques: [{ tipo: "tabla", columnas, filas }] }] });
    await bad(tbl([{ titulo: "Monto", formato: "entero" }], [[1], ["muchos"]]), /fila 2, columna «Monto»: se esperaba un número y llegó «muchos»/);
    await bad(tbl([{ titulo: "Día", formato: "fecha" }], [["2026-02-31"]]), /la fecha debe ser AAAA-MM-DD/);
    await bad(tbl([{ titulo: "Día", formato: "fecha" }], [["31/01/2026"]]), /la fecha debe ser AAAA-MM-DD/);
    await bad(tbl([{ titulo: "a" }], Array.from({ length: DOC_LIMITS.tableRows + 1 }, () => ["x"])), /máximo 1000 filas/);
    await bad(tbl(Array.from({ length: DOC_LIMITS.tableCols + 1 }, (_, i) => ({ titulo: `c${i}` })), []), /máximo 20 columnas/);
  });

  it("gráficas: valores que no coinciden con las categorías, torta con varias series o con negativos, demasiados puntos", async () => {
    const chart = (c: Record<string, unknown>) => ({ ...base, secciones: [{ titulo: "S", bloques: [{ tipo: "grafica", ...c }] }] });
    const ok = { grafica: "columnas", categorias: ["a", "b"], series: [{ nombre: "s", valores: [1, 2] }] };
    await bad(chart({ ...ok, series: [{ nombre: "s", valores: [1] }] }), /tiene 1 valores y hay 2 categorías/);
    await bad(chart({ ...ok, grafica: "torta", series: [{ nombre: "a", valores: [1, 2] }, { nombre: "b", valores: [1, 2] }] }), /una sola serie/);
    await bad(chart({ ...ok, grafica: "torta", series: [{ nombre: "a", valores: [1, -2] }] }), /negativos/);
    await bad(chart({ ...ok, grafica: "torta", series: [{ nombre: "a", valores: [0, 0] }] }), /mayores que cero/);
    await bad(chart({ ...ok, grafica: "espiral" }), /columnas, barras, lineas, areas, torta, dona/);
    await bad(chart({ ...ok, categorias: Array.from({ length: 121 }, (_, i) => String(i)), series: [{ nombre: "s", valores: Array(121).fill(1) }] }), /máximo 120 categorías/);
    await bad(chart({ ...ok, series: Array.from({ length: 11 }, (_, i) => ({ nombre: `s${i}`, valores: [1, 2] })) }), /máximo 10 series/);
    await bad(chart({ ...ok, series: [{ nombre: "s", valores: ["1", "2"] }] }), /números/);
    await bad({ ...base, secciones: [{ titulo: "S", bloques: Array.from({ length: 41 }, () => ({ tipo: "grafica", ...ok })) }] }, /máximo 100 bloques|máximo 40 gráficas/);
  });

  it("hojas: nombre inválido o repetido, columnas fuera de rango en la gráfica, fórmula en el encabezado o más allá de las filas", async () => {
    const book = (s: Record<string, unknown>) => ({ formato: "xlsx", titulo: "T", hojas: [{ ...EXPECTED.sheet, ...s }] });
    await bad(book({ nombre: "Ventas/2026" }), /nombre de la hoja no admite/);
    await bad({ formato: "xlsx", titulo: "T", hojas: [EXPECTED.sheet, EXPECTED.sheet] }, /nombre «Ventas» está repetido/);
    await bad(book({ graficas: [{ grafica: "columnas", categorias: "A", series: ["Z"] }] }), /la columna Z no existe/);
    await bad(book({ graficas: [{ grafica: "columnas", categorias: "A", series: ["B"], desde: 4, hasta: 3 }] }), /no hay filas de datos/);
    await bad(book({ graficas: [{ grafica: "columnas", categorias: "A", series: ["A"] }] }), /tiene texto en la fila 2/);
    await bad(book({ formulas: [{ celda: "A1", formula: "1+1" }] }), /fila 1 es el encabezado/);
    await bad(book({ formulas: [{ celda: "H2", formula: "1+1" }] }), /fuera de las 5 columnas/);
    await bad(book({ formulas: [{ celda: "B2", formula: "B2" }, { celda: "B2", formula: "1" }] }), /tiene dos fórmulas/);
    await bad(book({ formulas: [{ celda: "B2", formula: "Otra!A1" }] }), /la hoja «Otra» no existe/);
  });

  it("límites de tamaño del libro y del documento", async () => {
    const wide = { nombre: "Ancha", columnas: Array.from({ length: 50 }, (_, i) => ({ titulo: `c${i}` })), filas: Array.from({ length: 2500 }, () => Array(50).fill(1)) };
    await bad({ formato: "xlsx", titulo: "T", hojas: [wide] }, /celdas \(máximo 120000\)/);
    await bad({ formato: "xlsx", titulo: "T", hojas: [{ ...wide, filas: Array.from({ length: DOC_LIMITS.sheetRows + 1 }, () => [1]) , columnas: [{ titulo: "a" }] }] }, /máximo 5000 filas/);
    const big = "palabra ".repeat(900);
    const secciones = Array.from({ length: 50 }, (_, i) => ({ titulo: `S${i}`, bloques: Array.from({ length: 12 }, () => ({ tipo: "parrafo", texto: big })) }));
    await bad({ formato: "docx", titulo: "T", secciones }, /pasa de 600.000 caracteres|máximo 300 bloques/);
    await bad({ formato: "pptx", titulo: "T", diapositivas: Array.from({ length: 61 }, (_, i) => ({ titulo: `D${i}` })) }, /máximo 60 diapositivas/);
  });

  it("el esquema que lee el modelo describe exactamente los campos que la validación acepta", () => {
    const model = MODEL_KEYS;
    const same = (a: string[], b: string[]) => expect([...a].sort()).toEqual([...b].sort());
    same(model.doc, SPEC_KEYS.doc);
    same(model.column, SPEC_KEYS.column);
    same(model.table, SPEC_KEYS.table);
    same(model.chart, SPEC_KEYS.chart);
    same(model.sheet, SPEC_KEYS.sheet);
    same(model.sheetChart, SPEC_KEYS.sheetChart);
    same(model.slide, SPEC_KEYS.slide);
    same(model.series, SPEC_KEYS.series);
    same(model.section, SPEC_KEYS.section);
    // El bloque del modelo junta los campos de todos los tipos de bloque.
    same(model.diagram, SPEC_KEYS.diagram);
    same(model.node, SPEC_KEYS.node);
    same(model.link, SPEC_KEYS.link);
    same(model.image, SPEC_KEYS.image);
    same(model.block.filter((k) => k !== "de"), ["tipo", "texto", "estilo", "items", "ordenada", "firmantes", ...SPEC_KEYS.table, ...SPEC_KEYS.chart, ...SPEC_KEYS.diagram, ...SPEC_KEYS.image].filter((k, i, a) => a.indexOf(k) === i));
  });

  it("la herramienta le dice al asistente que no invente cifras y que cite la fuente", () => {
    const d = DOCUMENT_TOOLS.find((t) => t.name === "documento_crear")!.description;
    expect(d).toMatch(/no inventes cifras/i);
    expect(d).toMatch(/fuente/i);
    expect(d).toMatch(/usa documento_cambiar/);
    expect(DOCUMENT_TOOLS.find((t) => t.name === "documento_cambiar")!.description).toMatch(/versión nueva y conserva la anterior/i);
  });
});

describe("escape de XML y caracteres de control", () => {
  it("texto con <, &, comillas, caracteres de control y sustitutos sueltos no rompe ningún formato OOXML", async () => {
    const nasty = 'a<b>&"\'c\u0000d\u0007e\ud800f]]> <!-- x --> <?php ?>';
    for (const formato of ["docx", "xlsx", "pptx"] as const) {
      const spec =
        formato === "docx"
          ? { formato, titulo: nasty, secciones: [{ titulo: nasty, bloques: [{ tipo: "parrafo", texto: nasty }, { tipo: "tabla", columnas: [{ titulo: nasty }], filas: [[nasty]] }, { tipo: "grafica", grafica: "columnas", titulo: nasty, categorias: [nasty], series: [{ nombre: nasty, valores: [1] }] }] }] }
          : formato === "xlsx"
            ? { formato, titulo: nasty, hojas: [{ nombre: "Hoja", columnas: [{ titulo: nasty }, { titulo: "n", formato: "entero" }], filas: [[nasty, 1]], graficas: [{ grafica: "columnas", categorias: "A", series: ["B"], titulo: nasty }] }] }
            : { formato, titulo: nasty, diapositivas: [{ titulo: nasty, puntos: [nasty], grafica: { grafica: "columnas", titulo: nasty, categorias: [nasty], series: [{ nombre: nasty, valores: [1] }] } }] };
      const b = await buildDocument(spec, who);
      const files = checkPackage(b.bytes);
      const all = Object.entries(files).filter(([n]) => /\.xml$/.test(n) && !n.startsWith("customXml")).map(([, v]) => strFromU8(v)).join("");
      expect(all).not.toMatch(/[\u0000\u0007]/);
      expect(all).not.toContain("<?php");
      expect(all).not.toContain("<!-- x -->");
      expect(all).toContain("a&lt;b&gt;&amp;&quot;");
    }
  });

  it("una fórmula con funciones, símbolos o llamadas que no están permitidas se rechaza", () => {
    for (const f of ["HYPERLINK(\"http://x\",\"a\")", "INDIRECT(\"A1\")", "WEBSERVICE(\"x\")", "CMD|'/c calc'!A0", "'[1]Hoja'!A1", "A1;B1", "SUM(A1:A3", "1+", "SUM(\"a\"&B1)", "{1,2}", "A1:B2", "[Libro.xlsx]Hoja!A1", "EXEC(1)", "1/0 ", "A1!B1"]) {
      let failed = false;
      try {
        const p = parseFormula(f);
        evaluate(p, grid({ A1: 1, A2: 2, A3: 3, B1: 1 }), { sheet: "H", col: 1, row: 9 });
      } catch (e) {
        failed = e instanceof FormulaError;
      }
      expect(failed, f).toBe(true);
    }
  });
});

function grid(cells: Record<string, number | string | null>): Grid {
  return {
    value: (_s, col, row) => cells[`${String.fromCharCode(64 + col)}${row}`] ?? null,
    formula: () => null,
    sheetExists: (n) => n === "H",
  };
}

describe("fórmulas", () => {
  const run = (f: string, cells: Record<string, number | string | null> = { A1: 10, A2: 20, A3: 30, B1: 4, C1: "texto" }) => evaluate(parseFormula(f), grid(cells), { sheet: "H", col: 5, row: 9 });
  it("operadores, funciones permitidas y su resultado", () => {
    expect(run("1+2*3")).toBe(7);
    expect(run("(1+2)*3")).toBe(9);
    expect(run("2^3^2")).toBe(512);
    expect(run("-A1+5")).toBe(-5);
    expect(run("=SUM(A1:A3)")).toBe(60);
    expect(run("average(A1:A3)")).toBe(20);
    expect(run("MIN(A1:A3,5)")).toBe(5);
    expect(run("MAX(A1:A3)")).toBe(30);
    expect(run("COUNT(A1:A3,C1)")).toBe(3);
    expect(run("ROUND(A1/3,2)")).toBe(3.33);
    expect(run("ROUND(-2.5)")).toBe(-3);
    expect(run("ABS(-7.5)")).toBe(7.5);
    expect(run('IF(A1>5,"alto","bajo")')).toBe("alto");
    expect(run("IF(A1<5,1,2)")).toBe(2);
    expect(run("50%+A1/100")).toBe(0.6);
    expect(run("$A$1+B1")).toBe(14);
    expect(run("SUM(A1:A3)/COUNT(A1:A3)")).toBe(20);
  });
  it("lo que se escribe en el archivo sale del árbol, no del texto original", () => {
    expect(parseFormula(" = sum( a1 : a3 ) + 1 ").text).toBe("(SUM(A1:A3)+1)");
    expect(parseFormula("'Mi hoja'!B2*2").text).toBe("('Mi hoja'!B2*2)");
  });
  it("errores claros: división entre cero, texto en una cuenta, referencia a sí misma, rangos enormes", () => {
    expect(() => run("1/0")).toThrow(/divide entre cero/);
    expect(() => run("C1+1")).toThrow(/texto donde se esperaba un número/);
    expect(() => run("SUM(A1:XFD1048576)")).toThrow(/demasiado grande/);
    expect(() => parseFormula("x".repeat(400))).toThrow(/pasa de 300/);
    expect(() => parseFormula("")).toThrow(/vacía/);
  });
});

describe("formato de números y fechas", () => {
  it("separadores del idioma, moneda, porcentaje y fecha", () => {
    expect(formatValue(1234567.891, "decimal", 2, "es")).toBe("1.234.567,89");
    expect(formatValue(1234567.891, "decimal", 2, "en")).toBe("1,234,567.89");
    expect(formatValue(12500000, "moneda", 0, "es")).toBe("$12.500.000");
    expect(formatValue(0.153, "porcentaje", 1, "es")).toBe("15,3%");
    expect(formatValue("2026-01-31", "fecha", 0, "es")).toBe("31/01/2026");
    expect(formatValue("2026-01-31", "fecha", 0, "en")).toBe("01/31/2026");
    expect(formatValue(null, "entero", 0, "es")).toBe("");
  });
  it("**negrita** y *cursiva* en línea; los asteriscos sueltos son texto", () => {
    expect(parseInline("a **b** *c* d")).toEqual([{ t: "a " }, { t: "b", b: true }, { t: " " }, { t: "c", i: true }, { t: " d" }]);
    expect(parseInline("5 * 3 * 2")).toEqual([{ t: "5 * 3 * 2" }]);
    expect(parseInline("sin marcas")).toEqual([{ t: "sin marcas" }]);
  });
});

describe("geometría de las gráficas (la misma en el PDF y en la vista previa)", () => {
  const charts = [EXPECTED.columns, EXPECTED.line, EXPECTED.pie, EXPECTED.bars, EXPECTED.areas];
  it.each(charts.map((c, i) => [c.grafica, i] as const))("%s: todo dentro del lienzo, sin NaN, con texto escapado", async (_kind, i) => {
    const doc = await buildDocument({ formato: "docx", titulo: "T", secciones: [{ titulo: "S", bloques: [charts[i]] }] }, who);
    const c = doc.ir.secciones[0].bloques[0];
    if (c.tipo !== "grafica") throw new Error("falta la gráfica");
    const scene = chartScene(c, 720, 360, "es");
    expect(scene.items.length).toBeGreaterThan(5);
    const json = JSON.stringify(scene);
    expect(json).not.toMatch(/NaN|Infinity|undefined/);
    for (const p of scene.items) {
      if (p.k === "rect") {
        expect(p.x).toBeGreaterThanOrEqual(-0.01);
        expect(p.x + p.w).toBeLessThanOrEqual(720.01);
        expect(p.y + p.h).toBeLessThanOrEqual(360.01);
      }
      if (p.k === "text") {
        expect(p.x).toBeGreaterThanOrEqual(-1);
        expect(p.x).toBeLessThanOrEqual(721);
      }
    }
    const svg = sceneToSvg(chartScene({ ...c, categorias: c.categorias.map(() => "<x>&") }, 720, 360, "es"), '"títu<lo>"');
    expect(svg).not.toContain("<x>");
    expect(svg).toContain("&lt;x&gt;&amp;");
    expect(svg).not.toMatch(/<script|onload|javascript:/i);
  });
});
