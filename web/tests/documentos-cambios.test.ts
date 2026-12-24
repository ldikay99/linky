/**
 * Documentos conversados: cambiar una sola cosa sin tocar lo demás, pasar de un formato a otro sin perder contenido y volver a una
 * versión anterior. Cada archivo se abre con un lector distinto del que lo escribió (Mammoth, read-excel-file, pdf.js, un
 * analizador de XML). Corre en SQLite siempre y en PostgreSQL real con `npm run web:test:pg`. Ninguna prueba llama a un modelo.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { chartScene } from "../shared/chartScene.js";
import { contrast, inkOn, parseColor, readable } from "../shared/colors.js";
import { CHART_KINDS, DOC_FORMATS, makeTheme, type ChartIR } from "../shared/documents.js";
import { applyChanges, type Change } from "../server/documents/change.js";
import { shiftFormula } from "../server/documents/formula.js";
import { buildDocument, type Delivered } from "../server/documents/index.js";
import { outline } from "../server/documents/pieces.js";
import { docSpec, type DocSpec } from "../server/documents/spec.js";
import { ensureAllTotals } from "../server/documents/totals.js";
import { createFiles } from "../server/files/files.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, rawPool, type Backend, type TestStore } from "./stores.js";
import { AUTHOR, EXPECTED, TODAY, sample } from "./documents-sample.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const who = { author: AUTHOR, today: TODAY };
const regions = ["Norte", "Sur", "Oriente", "Occidente"];
const book = (): DocSpec =>
  docSpec.parse({
    formato: "xlsx",
    titulo: "Ventas",
    hojas: [
      {
        nombre: "Datos",
        columnas: [{ titulo: "Región" }, { titulo: "Enero", formato: "entero" }, { titulo: "Febrero", formato: "entero" }, { titulo: "Suma", formato: "entero" }],
        filas: [["Norte", 12, 13, null], ["Sur", 9, 10, null], ["Oriente", 17, 7, null], ["Total", null, null, null]],
        formulas: [{ celda: "D2", formula: "B2+C2" }, { celda: "D3", formula: "B3+C3" }, { celda: "D4", formula: "B4+C4" }, { celda: "B5", formula: "SUM(B2:B4)" }, { celda: "C5", formula: "SUM(C2:C4)" }, { celda: "D5", formula: "SUM(D2:D4)" }],
        totales: true,
        graficas: [{ grafica: "columnas", titulo: "Enero por región", categorias: "A", series: ["B"], etiquetas: "valor" }],
      },
      { nombre: "Notas", columnas: [{ titulo: "Nota" }], filas: [["Revisar Oriente"]] },
    ],
  });
const change = (spec: DocSpec, ...changes: Change[]) => applyChanges(spec, changes);
const chartFiles = (bytes: Uint8Array) => {
  const files = unzipSync(bytes);
  return Object.keys(files).filter((n) => /charts\/chart\d+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((n) => strFromU8(files[n]));
};
const sheets = async (bytes: Uint8Array) => {
  const { default: read } = await import("read-excel-file/node");
  return (await read(Buffer.from(bytes))) as Array<{ sheet: string; data: unknown[][] }>;
};
async function pdfText(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 }).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) out.push((await (await doc.getPage(i)).getTextContent()).items.map((t) => ("str" in t ? t.str : "")).join(" "));
  await doc.loadingTask.destroy();
  return out;
}

describe("cambiar una sola cosa", () => {
  it("«no, una dona», «mejor horizontales», «verde y gris», «sin colores», «más grande»: solo cambia eso y lo demás queda igual", () => {
    const base = book();
    const steps: Array<[Change, Record<string, unknown>]> = [
      [{ accion: "poner", en: "h1.g1", valores: { grafica: "dona" } }, { grafica: "dona" }],
      [{ accion: "poner", en: "h1.g1", valores: { grafica: "barras" } }, { grafica: "barras" }],
      [{ accion: "poner", en: "h1.g1", valores: { colores: ["verde", "gris"] } }, { colores: ["verde", "gris"] }],
      [{ accion: "poner", en: "h1.g1", valores: { paleta: "grises" } }, { paleta: "grises" }],
      [{ accion: "poner", en: "h1.g1", valores: { ancho: 22, alto: 14 } }, { ancho: 22, alto: 14 }],
    ];
    for (const [c, expected] of steps) {
      const { spec, done } = change(base, c);
      expect(spec.hojas![0].graficas![0]).toMatchObject({ titulo: "Enero por región", categorias: "A", series: ["B"], ...expected });
      expect(spec.hojas![0].filas).toEqual(base.hojas![0].filas);
      expect(spec.hojas![1]).toEqual(base.hojas![1]);
      expect(done[0]).toMatch(/^Gráfica «Enero por región»: /);
    }
    // El original no se toca.
    expect(base).toEqual(book());
  });

  it("unos colores nuevos mandan sobre los anteriores, y al volver a torta no quedan ejes ni apilado", () => {
    const grey = change(book(), { accion: "poner", en: "h1.g1", valores: { paleta: "grises" } }).spec;
    const green = change(grey, { accion: "poner", en: "h1.g1", valores: { colores: ["verde"] } }).spec;
    expect(green.hojas![0].graficas![0]).not.toHaveProperty("paleta");
    const stacked = change(book(), { accion: "poner", en: "h1.g1", valores: { apilada: true, ejeY: "Pesos" } }).spec;
    const pie = change(stacked, { accion: "poner", en: "h1.g1", valores: { grafica: "torta" } }).spec;
    expect(pie.hojas![0].graficas![0]).toEqual({ grafica: "torta", titulo: "Enero por región", categorias: "A", series: ["B"] });
  });

  it("«ponla en la segunda hoja»: la gráfica se ve allá y sigue tomando los datos de la primera", async () => {
    const { spec, done } = change(book(), { accion: "mover", en: "h1.g1", a: "h2" });
    expect(done).toEqual(["Gráfica «Enero por región»: ahora en la hoja «Notas»"]);
    expect(spec.hojas![0].graficas).toEqual([]);
    const b = await buildDocument(spec, who);
    const files = unzipSync(b.bytes);
    expect(strFromU8(files["xl/worksheets/sheet2.xml"])).toContain("<drawing ");
    expect(strFromU8(files["xl/worksheets/sheet1.xml"])).not.toContain("<drawing ");
    expect(chartFiles(b.bytes)[0]).toContain("Datos!$B$2:$B$4");
  });

  it("una hoja nueva solo con gráficas: se agrega y la gráfica se mueve en el mismo pedido", async () => {
    const { spec } = change(book(), { accion: "agregar", valores: { hoja: { nombre: "Gráficas" } } }, { accion: "mover", en: "h1.g1", a: "h3" }, { accion: "poner", en: "h1.g1", valores: { ancho: 20 } });
    const b = await buildDocument(spec, who);
    expect((await sheets(b.bytes)).map((s) => s.sheet)).toEqual(["Datos", "Notas", "Gráficas"]);
    // Sigue siendo la misma pieza: la referencia de antes de moverla todavía la encuentra.
    expect(spec.hojas![2].graficas).toEqual([expect.objectContaining({ hoja: "Datos", ancho: 20 })]);
  });

  it("filas y columnas de una hoja: los totales, las fórmulas y la gráfica siguen cuadrando", async () => {
    const more = change(book(), { accion: "agregar", en: "h1", valores: { filas: [["Occidente", 8, 9]] } }, { accion: "agregar", en: "h1", valores: { columna: { titulo: "Doble", formato: "entero" }, formula: "D2*2" } });
    const b = await buildDocument(more.spec, who);
    const [data] = await sheets(b.bytes);
    expect(data.data).toEqual([
      ["Región", "Enero", "Febrero", "Suma", "Doble"],
      ["Norte", 12, 13, 25, 50],
      ["Sur", 9, 10, 19, 38],
      ["Oriente", 17, 7, 24, 48],
      ["Occidente", 8, 9, 17, 34],
      ["Total", 46, 39, 85, 170],
    ]);
    expect(chartFiles(b.bytes)[0]).toContain("$B$2:$B$5");
    const less = change(book(), { accion: "quitar", en: "h1", valores: { filas: [3] } }).spec;
    expect((await sheets((await buildDocument(less, who)).bytes))[0].data.at(-1)).toEqual(["Total", 29, 20, 49]);
    // Quitar una columna que una fórmula usa se rechaza diciendo cuál.
    expect(() => change(book(), { accion: "quitar", en: "h1", valores: { columnas: ["Febrero"] } })).toThrow(/fórmula de D2 en «Datos» usa una celda que se quita/);
  });

  it("unos totales que vienen solo como fórmulas quedan en su fila con rótulo; lo nuevo va antes de ellos", async () => {
    const sheet = { nombre: "V", columnas: [{ titulo: "Zona" }, { titulo: "Ventas" }], filas: [["Norte", 5], ["Sur", 7]], totales: true };
    const given = ensureAllTotals(docSpec.parse({ formato: "xlsx", titulo: "T", hojas: [{ ...sheet, formulas: [{ celda: "B4", formula: "SUM(B2:B3)" }] }] }));
    // Pedidos sin mandarlos: se agregan igual. Y una fila de totales que ya vino no se repite.
    const asked = ensureAllTotals(docSpec.parse({ formato: "xlsx", titulo: "T", hojas: [sheet] }));
    expect(asked).toEqual(given);
    expect(ensureAllTotals(structuredClone(asked))).toEqual(asked);
    expect(outline(given)[0]).toContain("filas 2 a 4 (la última, totales)");
    const { spec } = change(given, { accion: "agregar", en: "h1", valores: { filas: [["Centro", 6]] } }, { accion: "ordenar", en: "h1", valores: { columna: "B", orden: "mayor" } });
    expect((await sheets((await buildDocument(spec, who)).bytes))[0].data).toEqual([["Zona", "Ventas"], ["Sur", 7], ["Centro", 6], ["Norte", 5], ["Total", 18]]);
  });

  it("en un Word, los totales que eran la suma se recalculan al cambiar los datos; uno puesto a mano se respeta", () => {
    const doc = ensureAllTotals(docSpec.parse({ formato: "docx", titulo: "T", secciones: [{ titulo: "S", bloques: [{ tipo: "tabla", columnas: [{ titulo: "Zona" }, { titulo: "Ventas" }, { titulo: "Margen", formato: "porcentaje" }], filas: [["Norte", 5, 0.2], ["Sur", 7, 0.3]], totales: true }] }] }));
    const rows = (d: DocSpec) => (d.secciones![0].bloques[0] as { filas: unknown[][] }).filas;
    expect(rows(doc).at(-1)).toEqual(["Total", 12, null]);
    expect(rows(change(doc, { accion: "celdas", en: "s1.b1", valores: { B2: 10 } }).spec).at(-1)).toEqual(["Total", 17, null]);
    expect(rows(change(doc, { accion: "agregar", en: "s1.b1", valores: { filas: [["Centro", 3, 0.1]] } }).spec)).toEqual([["Norte", 5, 0.2], ["Sur", 7, 0.3], ["Centro", 3, 0.1], ["Total", 15, null]]);
    expect(rows(change(doc, { accion: "celdas", en: "s1.b1", valores: { B4: 99 } }).spec).at(-1)).toEqual(["Total", 99, null]);
  });

  it("una pieza mal armada se explica; lo que ya estaba igual no se anuncia como cambio", () => {
    expect(() => change(book(), { accion: "agregar", valores: { columnas: [] } })).toThrow(/una hoja nueva lleva «nombre»/);
    expect(change(book(), { accion: "celdas", en: "h1", valores: { B2: 12, A1: "Región" } }).done).toEqual(["Hoja «Datos»: ya estaba así"]);
  });

  it("ordenar lleva cada fórmula con su fila y deja los totales al final", async () => {
    const { spec, done } = change(book(), { accion: "ordenar", en: "Datos", valores: { columna: "Enero", orden: "mayor" } });
    expect(done).toEqual(["Hoja «Datos»: ordenada por «Enero», de mayor a menor"]);
    expect((await sheets((await buildDocument(spec, who)).bytes))[0].data.slice(1)).toEqual([["Oriente", 17, 7, 24], ["Norte", 12, 13, 25], ["Sur", 9, 10, 19], ["Total", 38, 30, 68]]);
  });

  it("celdas de una hoja, de una tabla y de los datos de una gráfica; una que empieza por = es fórmula solo en Excel", () => {
    const a = change(book(), { accion: "celdas", en: "h1", valores: { B2: 20, C3: "=B3*2", A1: "Zona" } }).spec.hojas![0];
    expect(a.filas[0][1]).toBe(20);
    expect(a.formulas).toContainEqual({ celda: "C3", formula: "B3*2" });
    expect(a.columnas[0].titulo).toBe("Zona");
    const doc = docSpec.parse(sample("docx"));
    const b = change(doc, { accion: "celdas", en: "s1.b6", valores: { B2: 99, A3: "Centro" } }, { accion: "celdas", en: "Ventas por región", valores: { B2: 1 } });
    const chart = b.spec.secciones![0].bloques[5];
    expect(chart).toMatchObject({ categorias: ["Norte", "Centro", "Oriente", "Occidente"], series: [{ nombre: "Enero", valores: [99, 9.8, 7.6, 8.8] }, {}, {}] });
    expect(b.spec.secciones![0].bloques[4]).toMatchObject({ filas: [["Norte", 1, 13200000, 14800000, 0.184], expect.anything(), expect.anything(), expect.anything()] });
  });

  it("quitar la tabla, cambiar el título, agregar y mover bloques, y reemplazar un texto en todo el documento", () => {
    const doc = docSpec.parse(sample("docx"));
    const { spec, done } = change(
      doc,
      { accion: "quitar", en: "s1.b5" },
      { accion: "poner", valores: { titulo: "Cierre comercial" } },
      { accion: "agregar", en: "s1.b1", valores: { tipo: "parrafo", texto: "Nuevo" } },
      { accion: "mover", en: "s1.b6", a: "s2" },
      { accion: "reemplazar", buscar: "Norte", reemplazo: "Centro" },
    );
    expect(spec.titulo).toBe("Cierre comercial");
    expect(spec.secciones![0].bloques.map((b) => b.tipo)).toEqual(["parrafo", "parrafo", "lista", "lista", "parrafo"]);
    expect(spec.secciones![1].bloques.at(-1)).toMatchObject({ grafica: "columnas", categorias: ["Centro", "Sur", "Oriente", "Occidente"] });
    expect(JSON.stringify(spec)).not.toContain("Norte");
    expect(done).toEqual([
      "Tabla «Ventas por región»: se quitó",
      "Documento: título, de Informe de ventas del primer trimestre a Cierre comercial",
      "Párrafo «Nuevo»: se agregó",
      "Gráfica «Ventas por región y mes»: se movió a Sección «Tendencia»",
      expect.stringMatching(/^«Norte» → «Centro» \(\d+ veces\)$/),
    ]);
  });

  it("diapositivas: cambiar su gráfica, pasarla a otra y quitar una", () => {
    const deck = docSpec.parse(sample("pptx"));
    const { spec } = change(deck, { accion: "poner", en: "d1.grafica", valores: { grafica: "lineas" } }, { accion: "agregar", en: "d1", valores: { titulo: "Conclusión", puntos: ["Crecer"] } }, { accion: "mover", en: "d1.grafica", a: "Conclusión" }, { accion: "quitar", en: "d2" });
    expect(spec.diapositivas!.map((s) => s.titulo)).toEqual(["Resultados del trimestre", "Conclusión", "Tabla de ventas"]);
    expect(spec.diapositivas![0].grafica).toBeUndefined();
    expect(spec.diapositivas![1].grafica).toMatchObject({ grafica: "lineas" });
  });

  it("lo que no existe se dice con las referencias que sí hay", () => {
    expect(() => change(book(), { accion: "poner", en: "h1.g4", valores: { grafica: "dona" } })).toThrow(/no existe «h1.g4». Este documento tiene: h1, h1.g1, h2/);
    expect(() => change(book(), { accion: "reemplazar", buscar: "Marte", reemplazo: "x" })).toThrow(/no aparece «Marte» en el documento/);
    expect(() => change(book(), { accion: "celdas", en: "h2", valores: { C9: 1 } })).toThrow(/C9 cae fuera de las 1 columnas/);
  });

  it("el esquema nombra cada pieza con su referencia", () => {
    expect(outline(book())).toEqual(["h1 hoja «Datos», datos en las filas 2 a 5 (la última, totales) (A Región, B Enero, C Febrero, D Suma), 6 fórmulas", "h1.g1 gráfica columnas «Enero por región» (A y B)", "h2 hoja «Notas», datos en las filas 2 a 2 (A Nota)"]);
  });

  it("las fórmulas se corren como en Excel", () => {
    const row = (text: string, at: number, n: number) => shiftFormula(text, { sheet: "Datos", own: true, axis: "row", at, n });
    expect(row("SUM(B2:B4)", 5, 1)).toBe("SUM(B2:B5)");
    expect(row("SUM(B2:B4)+B9", 3, -1)).toBe("(SUM(B2:B3)+B8)");
    expect(row("B3*2", 3, -1)).toBeNull();
    expect(shiftFormula("SUM(Datos!B2:B4)+B2", { sheet: "Datos", own: false, axis: "row", at: 2, n: 1 })).toBe("(SUM(Datos!B3:B5)+B2)");
    // La suma de una fila no se estira a la de abajo.
    expect(row("SUM(B2:D2)", 3, 1)).toBe("SUM(B2:D2)");
  });
});

describe("gráficas de cada tipo", () => {
  const one = [{ nombre: "Ventas", valores: [12.5, 9.8, 17.6, 8.8] }];
  const two = [...one, { nombre: "Meta", valores: [11, 10, 15, 9] }];
  const charts: Record<string, Record<string, unknown>> = {
    columnas: { categorias: regions, series: two, apilada: true },
    barras: { categorias: regions, series: one, orden: "mayor", etiquetas: "valor" },
    lineas: { categorias: regions, series: two },
    areas: { categorias: regions, series: two, porcentual: true },
    torta: { categorias: regions, series: one },
    dona: { categorias: regions, series: one, colores: ["verde", "#888888"] },
    combinada: { categorias: regions, series: [one[0], { nombre: "Margen", valores: [0.2, 0.3, 0.25, 0.1], tipo: "lineas", eje2: true }], ejeY2: "Margen" },
    dispersion: { series: [{ nombre: "Casos", x: [1, 2, 3, 5], valores: [3, 5, 4, 9] }], ejeX: "Horas" },
    histograma: { series: [{ nombre: "Minutos", valores: [3, 5, 8, 12, 13, 14, 15, 15, 17, 18, 22, 25] }] },
    cascada: { categorias: ["Ingresos", "Costos", "Otros", "Utilidad"], series: [{ nombre: "M", valores: [100, -60, 5, 45] }], totales: ["Ingresos", "Utilidad"] },
  };
  const NATIVE: Record<string, RegExp> = {
    columnas: /<c:barDir val="col"\/><c:grouping val="stacked"\/>/,
    barras: /<c:barDir val="bar"\/><c:grouping val="clustered"\/>/,
    lineas: /<c:lineChart>/,
    areas: /<c:areaChart><c:grouping val="percentStacked"\/>/,
    torta: /<c:pieChart>/,
    dona: /<c:doughnutChart>.*<c:holeSize val="58"\/>/,
    combinada: /<c:barChart>.*<c:lineChart>.*<c:crosses val="max"\/>/,
    dispersion: /<c:scatterChart>.*<c:xVal>/,
    histograma: /<c:gapWidth val="0"\/>/,
    cascada: /<a:noFill\/>.*<c:overlap val="100"\/>/,
  };

  it("hay una prueba por cada tipo", () => expect(Object.keys(charts).sort()).toEqual([...CHART_KINDS].sort()));

  it.each(Object.keys(charts))("%s: nativa y editable en Word, PowerPoint y Excel, con sus datos en un libro; dibujada en PDF sin salirse", async (grafica) => {
    const c = { grafica, titulo: "Prueba", ...charts[grafica] };
    const content = { titulo: "T", secciones: [{ titulo: "S", bloques: [{ tipo: "grafica", ...c }] }] };
    for (const formato of ["docx", "pptx", "xlsx"] as const) {
      const b = await buildDocument({ formato, ...content }, who);
      const [xml] = chartFiles(b.bytes);
      expect(xml.replace(/\n/g, ""), formato).toMatch(NATIVE[grafica]);
      expect(new DOMParser({ onError: (_l: unknown, m: string) => { throw new Error(m); } } as never).parseFromString(xml, "text/xml").documentElement!.nodeName).toBe("c:chartSpace");
      // Cada referencia apunta a celdas que existen y tienen lo que la gráfica dibuja.
      const files = unzipSync(b.bytes);
      const inner = formato === "xlsx" ? b.bytes : files[Object.keys(files).find((n) => n.endsWith(".xlsx"))!];
      const grid = new Map((await sheets(inner)).map((s) => [s.sheet, s.data]));
      for (const m of xml.matchAll(/<c:(?:val|yVal)><c:numRef><c:f>(.*?)<\/c:f><c:numCache>(.*?)<\/c:numCache>/g)) {
        const r = /^(?:'(.+)'|(\w+))!\$([A-Z]+)\$(\d+)(?::\$[A-Z]+\$(\d+))?$/.exec(m[1].replace(/&apos;/g, "'"))!;
        const col = [...r[3]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const cached = [...m[2].matchAll(/<c:pt idx="(\d+)"><c:v>(.*?)<\/c:v>/g)].map((p) => [Number(p[1]), Number(p[2])]);
        for (const [i, v] of cached) expect(grid.get(r[1] ?? r[2])![Number(r[4]) - 1 + i][col], `${formato} ${m[1]}`).toBe(v);
      }
    }
    const pdf = await buildDocument({ formato: "pdf", ...content }, who);
    expect((await pdfText(pdf.bytes)).join(" ")).toContain("Prueba");
    const ir = pdf.ir.secciones[0].bloques[0] as ChartIR;
    for (const [w, h] of [[468, 253], [300, 180], [720, 400]]) {
      const scene = chartScene(ir, w, h, "es");
      expect(JSON.stringify(scene)).not.toMatch(/NaN|Infinity/);
      for (const p of scene.items) {
        if (p.k === "rect") expect(p.x >= -0.1 && p.x + p.w <= w + 0.1 && p.y >= -0.1 && p.y + p.h <= h + 0.1, `${grafica} ${w}: ${JSON.stringify(p)}`).toBe(true);
        if (p.k === "text") expect(p.x >= -1 && p.x <= w + 1 && p.y >= 0 && p.y <= h + 1, `${grafica} ${w}: ${JSON.stringify(p)}`).toBe(true);
      }
    }
  });

  it("colores por nombre y por código, por serie y por punto; uno que no existe se rechaza con la salida", async () => {
    const colors = async (c: Record<string, unknown>) => chartFiles((await buildDocument({ formato: "docx", titulo: "T", secciones: [{ titulo: "S", bloques: [{ tipo: "grafica", grafica: "columnas", categorias: regions, ...c }] }] }, who)).bytes)[0];
    const green = parseColor("verde")!;
    expect(await colors({ series: two, colores: ["verde", "gris"] })).toContain(`<c:spPr><a:solidFill><a:srgbClr val="${green}"/>`);
    // Una sola serie y dos colores: alternan por columna.
    expect((await colors({ series: one, colores: ["verde", "gris"] })).match(/<c:dPt>/g)).toHaveLength(4);
    expect(await colors({ series: [{ ...one[0], color: "#123456" }] })).toContain("123456");
    await expect(colors({ series: one, colores: ["ultraverde"] })).rejects.toThrow(/no se reconoce el color «ultraverde»: usa su código/);
  });

  it("el histograma cuenta todos los datos y la cascada parte de donde quedó la anterior", async () => {
    const b = await buildDocument({ formato: "docx", titulo: "T", secciones: [{ titulo: "S", bloques: ["histograma", "cascada"].map((g) => ({ tipo: "grafica", grafica: g, ...charts[g] })) }] }, who);
    const [h, w] = chartFiles(b.bytes);
    const values = [...h.matchAll(/<c:v>(\d+)<\/c:v>/g)].map((m) => Number(m[1]));
    expect(values.reduce((a, x) => a + x, 0)).toBe(12);
    expect(w).toContain("<c:v>Aumento</c:v>");
    expect(w.match(/<c:v>Base<\/c:v>.*?<c:numCache>(.*?)<\/c:numCache>/s)![1].match(/<c:v>(\d+)/g)).toEqual(["<c:v>0", "<c:v>40", "<c:v>40", "<c:v>0"]);
  });
});

describe("los colores del documento", () => {
  it("el color principal se usa en encabezados con una tinta que se lee encima, y como título sobre papel", () => {
    for (const name of ["amarillo", "azul", "verde claro", "rosado", "negro", "beige"]) {
      const t = makeTheme({ principal: parseColor(name)! });
      expect(contrast(t.head, t.headInk), name).toBeGreaterThanOrEqual(3.3);
      expect(contrast(t.title, "FFFFFF"), name).toBeGreaterThanOrEqual(4.5);
      expect(inkOn(t.head)).toBe(t.headInk);
    }
    expect(readable("FFFF00")).not.toBe("FFFF00");
  });
});

describe("pasar de un formato a otro", () => {
  const shapes = { secciones: () => ({ ...sample("docx"), portada: undefined }), hojas: () => sample("xlsx"), diapositivas: () => sample("pptx") };
  /** Lo que una persona buscaría en cada uno, escrito como lo escribe su formato. */
  const MUST = { secciones: ["Norte lidera con 38", "Sur crece", "Oriente"], hojas: ["Norte", "Sur", "Enero"], diapositivas: ["Norte lidera", "Oriente cae por inventario", "Tabla de ventas"] };

  it.each(Object.keys(shapes) as Array<keyof typeof shapes>)("desde %s a todos los formatos, sin perder el contenido", async (shape) => {
    for (const formato of DOC_FORMATS.filter((f) => !["png", "jpg", "webp", "svg"].includes(f))) {
      const b = await buildDocument({ ...shapes[shape](), formato }, who);
      let text: string;
      if (formato === "docx" || formato === "pptx" || formato === "xlsx") {
        const files = unzipSync(b.bytes);
        text = Object.entries(files).filter(([n]) => /document\.xml$|slides\/slide\d+\.xml$|sharedStrings\.xml$|workbook\.xml$/.test(n)).map(([, v]) => strFromU8(v).replace(/<sheet name="([^"]*)"/g, "$1<x").replace(/<[^>]+>/g, " ")).join(" ");
      } else if (formato.startsWith("od")) {
        // OpenDocument, leído con un analizador de XML: el texto de cada celda, párrafo y lámina.
        const xml = new DOMParser().parseFromString(strFromU8(unzipSync(b.bytes)["content.xml"]), "text/xml");
        text = ["text:h", "text:p"].flatMap((tag) => Array.from(xml.getElementsByTagName(tag))).map((p) => p.textContent).join(" ") + Array.from(xml.getElementsByTagName("table:table")).map((t) => t.getAttribute("table:name")).join(" ");
      } else text = formato === "pdf" ? (await pdfText(b.bytes)).join(" ") : b.files.map((f) => `${f.part ?? ""} ${f.bytes.toString("utf8")}`).join(" ");
      // En RTF las tildes van escapadas; en PDF los renglones se parten: se compara sin espacios.
      const flat = (s: string) => s.replace(/\\u(-?\d+)\?/g, (_, n) => String.fromCharCode(Number(n) & 0xffff)).replace(/\s+/g, "");
      for (const m of MUST[shape]) expect(flat(text), `${shape} → ${formato}: ${m}`).toContain(flat(m));
      expect(text, formato).not.toMatch(/linky/i);
    }
  });

  it("como imagen salen sus gráficas, una por archivo; sin gráficas, su tabla; un texto solo se explica", async () => {
    const many = await buildDocument({ ...shapes.secciones(), formato: "svg" }, who);
    expect(many.files.map((f) => f.part)).toEqual(["Ventas por región y mes", "Ventas totales", "Participación", "Pedidos", "Acumulado"]);
    for (const f of many.files) new DOMParser().parseFromString(f.bytes.toString("utf8"), "text/xml");
    const table = await buildDocument({ formato: "svg", titulo: "T", secciones: [{ titulo: "S", bloques: [EXPECTED.table] }] }, who);
    expect(table.files).toHaveLength(1);
    expect(table.bytes.toString("utf8")).toContain("$12.500.000");
    await expect(buildDocument({ formato: "png", titulo: "T", secciones: [{ titulo: "S", bloques: [{ tipo: "parrafo", texto: "Hola" }] }] }, who)).rejects.toThrow(/No hay una gráfica, tabla o diagrama/);
  });

  it("de Excel a PDF y de vuelta: las fórmulas siguen ahí", async () => {
    const pdf = await buildDocument({ ...book(), formato: "pdf" }, who);
    const back = await buildDocument({ ...pdf.spec, formato: "xlsx" }, who);
    expect(strFromU8(unzipSync(back.bytes)["xl/worksheets/sheet1.xml"])).toContain("<f>SUM(B2:B4)</f>");
  });

  it("JSON y XML llevan los números crudos; HTML sale solo, sin scripts, con las gráficas dibujadas", async () => {
    const json = JSON.parse((await buildDocument({ ...book(), formato: "json" }, who)).bytes.toString("utf8"));
    expect(json.Datos[0]).toEqual({ Región: "Norte", Enero: 12, Febrero: 13, Suma: 25 });
    const xml = (await buildDocument({ ...sample("xlsx"), formato: "xml", titulo: "A & <B>" }, who)).bytes.toString("utf8");
    expect(new DOMParser().parseFromString(xml, "text/xml").getElementsByTagName("fila").length).toBe(4);
    const html = (await buildDocument({ ...sample("docx"), formato: "html", titulo: "<script>alert(1)</script>" }, who)).bytes.toString("utf8");
    expect(html).not.toMatch(/<script|\son\w+=|https?:\/\/(?!www\.w3\.org)/i);
    expect(html.match(/<svg /g)).toHaveLength(5);
  });

  it("texto plano: tablas alineadas y renglones que no pasan de 80", async () => {
    const txt = (await buildDocument({ ...sample("docx"), formato: "txt" }, who)).bytes.toString("utf8");
    expect(txt).toContain("Norte      $12.500.000  $13.200.000  $14.800.000      18,4%");
    for (const l of txt.split("\r\n")) expect(l.length, l).toBeLessThanOrEqual(82);
    expect(txt).not.toContain("**");
  });

  it("una tabla ancha acuesta la página y, si no cabe, se reparte repitiendo la primera columna", async () => {
    const wide = { titulo: "T", hojas: [{ nombre: "H", columnas: Array.from({ length: 30 }, (_, i) => ({ titulo: `Col ${i + 1}` })), filas: [Array.from({ length: 30 }, (_, i) => `v${i + 1}`)] }] };
    const b = await buildDocument({ ...wide, formato: "docx" }, who);
    expect(b.ir.orientacion).toBe("horizontal");
    const tables = b.ir.secciones[0].bloques.filter((x) => x.tipo === "tabla");
    expect(tables.map((t) => t.columnas[0].titulo)).toEqual(["Col 1", "Col 1", "Col 1"]);
    expect(new Set(tables.flatMap((t) => t.columnas.map((c) => c.titulo))).size).toBe(30);
  });
});

describe("páginas de verdad", () => {
  it("el PDF dice las que tiene, y con un máximo se compacta hasta donde se lee bien", async () => {
    const body = { titulo: "T", secciones: [{ titulo: "S", bloques: [{ tipo: "parrafo", texto: "Una frase con varias palabras para llenar el renglón completo. ".repeat(45) }, EXPECTED.columns, EXPECTED.table] }] };
    const free = await buildDocument({ ...body, formato: "pdf" }, who);
    expect(free.measure).toEqual({ unidad: "página", n: (await pdfText(free.bytes)).length });
    expect(free.measure!.n).toBe(2);
    const one = await buildDocument({ ...body, formato: "pdf", paginasMax: 1 }, who);
    expect((await pdfText(one.bytes)).length).toBe(1);
    expect(one.notes).toEqual([]);
    const word = await buildDocument({ ...body, formato: "docx", paginasMax: 1 }, who);
    expect(word.measure!.n).toBe(1);
    expect(strFromU8(unzipSync(word.bytes)["docProps/app.xml"])).toContain("<Pages>1</Pages>");
  });

  it("si no cabe, lo dice en vez de achicar hasta que no se lea", async () => {
    const b = await buildDocument({ ...sample("pdf"), paginasMax: 1 }, who);
    expect(b.measure!.n).toBeGreaterThan(1);
    expect(b.notes[0]).toMatch(/No cupo en 1 página .* quedó en \d/);
  });
});

/** Las filas tal como quedan en la base, sin pasar por el store. */
async function stored(t: TestStore): Promise<Uint8Array[]> {
  if (t.backend === "postgres") {
    const pool = rawPool(t.schema);
    try {
      return (await pool.query("SELECT body FROM file_docs")).rows.map((r) => r.body as Uint8Array);
    } finally {
      await pool.end();
    }
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path.join(t.dir, readdirSync(t.dir).find((n) => n.endsWith(".db"))!), { readOnly: true });
  try {
    return db.prepare("SELECT body FROM file_docs").all().map((r) => r.body as Uint8Array);
  } finally {
    db.close();
  }
}

async function setup(backend: Backend) {
  const t = await openTestStore(backend);
  const files = createFiles(t.dir, t.keys, t.store);
  const user = await t.store.createUser(AUTHOR, null, "usuario");
  const other = await t.store.createUser("Otra Persona", null, "usuario");
  const conv = await t.store.createConversation(user.id, "Chat");
  const cards: Delivered[] = [];
  const ctx = (u = user, conversationId = conv): ToolContext => ({ user: u, conversationId, ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never, deliver: (d) => void cards.push(d) });
  const run = async (name: string, input: Record<string, unknown>, c = ctx()) => {
    const r = await runTool(name, input, c);
    return { ...r, json: r.ok ? (JSON.parse(r.text) as Record<string, unknown>) : {} };
  };
  return { t, files, user, other, conv, cards, ctx, run };
}

describe.each(BACKENDS)("lo que ya está (%s)", (backend) => {
  it("dice cuánto dan los totales, y pedir algo que ya está no guarda otra versión igual", async () => {
    const { files, user, cards, run } = await setup(backend);
    const made = await run("hoja_crear", book());
    expect(made.json.totales).toEqual({ Datos: { Enero: 38, Febrero: 30, Suma: 68 } });
    const next = await run("documento_cambiar", { cambios: [{ accion: "celdas", en: "h1", valores: { B2: 20 } }] });
    expect(next.json).toMatchObject({ version: 2, totales: { Datos: { Enero: 46, Febrero: 30, Suma: 76 } } });
    const same = await run("documento_cambiar", { id: made.json.id, cambios: [{ accion: "celdas", en: "h1", valores: { B2: 20 } }] });
    expect(same.json).toMatchObject({ id: next.json.id, sinCambios: expect.stringContaining("Ya estaba así"), totales: next.json.totales });
    expect((await run("documento_leer", {})).json).toMatchObject({ id: next.json.id, totales: next.json.totales });
    expect(cards).toHaveLength(2);
    expect(await files.versions(user.id, String(made.json.id))).toHaveLength(2);
    // Con un nombre o un formato nuevos sí es otro archivo.
    expect((await run("documento_cambiar", { formato: "csv", cambios: [{ accion: "celdas", en: "h1", valores: { B2: 20 } }] })).json.formato).toBe("csv");
  });
});

describe.each(BACKENDS)("un archivo de otro chat (%s)", (backend) => {
  it("se encuentra por su nombre o por lo hablado, se cambia con todo lo que tenía y queda en este chat; el original no se toca", async () => {
    const { t, files, user, conv, ctx, run } = await setup(backend);
    const made = await run("hoja_crear", book());
    const last = await run("documento_cambiar", { cambios: [{ accion: "celdas", en: "h1", valores: { B2: 40 } }] });
    const nuevo = await t.store.createConversation(user.id, "Nuevo");
    const here = { ...ctx(user, nuevo), store: t.store };

    // Sin id, aquí no hay nada que cambiar: dice cómo encontrarlo.
    const none = await run("documento_cambiar", { cambios: [{ accion: "quitar", en: "h2" }] }, here);
    expect(none).toMatchObject({ ok: false, text: expect.stringContaining("memoria_buscar") });

    // Sale por su nombre aunque no se haya guardado nada de lo hablado, y solo su última versión.
    const found = (await runTool("memoria_buscar", { consulta: "el Excel de ventas" }, here)).text;
    expect(found).toContain(`«Ventas v2.xlsx» id=${last.json.id}`);
    expect(found).toContain("chat «Chat»");
    expect(found).not.toContain(String(made.json.id));
    const chat = (await runTool("otro_chat", { chat: conv, consulta: "ventas" }, here)).text;
    expect(chat).toContain(`id=${last.json.id}`);
    expect(chat).not.toContain(String(made.json.id));

    const done = await run("documento_cambiar", { id: last.json.id, cambios: [{ accion: "agregar", en: "h1", valores: { filas: [["Occidente", 5, 6, null]] } }] }, here);
    expect(done.ok, done.text).toBe(true);
    const [datos, notas] = await sheets((await files.read(user.id, String(done.json.id)))!.bytes);
    expect(datos.data.map((r) => r[0])).toEqual(["Región", "Norte", "Sur", "Oriente", "Occidente", "Total"]);
    expect(datos.data[1].slice(0, 3)).toEqual(["Norte", 40, 13]);
    expect(notas.data).toEqual([["Nota"], ["Revisar Oriente"]]);
    expect(await t.store.conversationFiles(user.id, nuevo)).toEqual([done.json.id]);
    expect((await sheets((await files.read(user.id, String(last.json.id)))!.bytes))[0].data).toHaveLength(5);
    // Ya se trabaja aquí: no vuelve a salir como de otro chat, y sin id es el de siempre.
    expect((await runTool("memoria_buscar", { consulta: "el Excel de ventas" }, here)).text).not.toContain("Archivos en otros chats");
    expect((await run("documento_leer", {}, here)).json.id).toBe(done.json.id);
  });

  it("nunca muestra ni abre el de otra persona, ni el de un mensaje que no se atendió", async () => {
    const { t, files, user, other, conv, ctx, run } = await setup(backend);
    const made = await run("hoja_crear", book());
    const suyo = await t.store.createConversation(other.id, "Suyo");
    const as = { ...ctx(other, suyo), store: t.store };
    expect((await runTool("memoria_buscar", { consulta: "ventas" }, as)).text).toBe("Sin resultados en la memoria.");
    expect((await runTool("otro_chat", { chat: conv, consulta: "ventas" }, as)).ok).toBe(false);
    expect((await run("documento_cambiar", { id: made.json.id, cambios: [{ accion: "quitar", en: "h2" }] }, as)).ok).toBe(false);
    expect(await t.store.linkedFiles(other.id, { conversationId: conv, limit: 10 })).toEqual([]);

    const up = await files.save(user.id, "Nómina.csv", Buffer.from("a,b\n1,2"));
    await files.link(user.id, conv, [up.id]);
    const nuevo = { ...ctx(user, await t.store.createConversation(user.id, "Nuevo")), store: t.store };
    const seen = async () => [(await runTool("memoria_buscar", { consulta: "nómina" }, nuevo)).text, (await runTool("otro_chat", { chat: conv, consulta: "nómina" }, nuevo)).text];
    for (const text of await seen()) expect(text).toContain(up.id);
    const file = { id: up.id, name: up.name, mediaType: up.mediaType, kind: "text" as const, size: up.size };
    await t.store.saveConversation(user.id, conv, { transcript: [{ id: "1", role: "user", createdAt: 1, text: "algo que no es de trabajo", attachments: [file], frenado: true }] as never, history: { messages: [], previews: {} } as never });
    for (const text of await seen()) expect(text).not.toContain(up.id);
  });
});

describe.each(BACKENDS)("versiones en %s", (backend) => {
  it("un cambio sobre el id de una versión anterior va sobre la última: no se pierde lo que se cambió en medio", async () => {
    const { t, files, user, run } = await setup(backend);
    const deck = { formato: "pptx", titulo: "Balance", diapositivas: [{ diseno: "portada", titulo: "Balance" }, { titulo: "Uno", puntos: ["a"] }, { diseno: "cierre", titulo: "Gracias" }] };
    const made = await run("presentacion_crear", deck);
    const notes = await run("documento_cambiar", { id: made.json.id, cambios: [{ accion: "poner", en: "d2", valores: { notas: "Decirlo despacio" } }] });
    expect(notes.json.base).toBeUndefined();
    // Con el id viejo, y diciendo el lugar con «a» como en mover.
    const added = await run("documento_cambiar", { id: made.json.id, cambios: [{ accion: "agregar", a: "d3", antes: true, valores: { titulo: "Dos", puntos: ["b"] } }, { accion: "agregar", antes: true, valores: { titulo: "Cero", puntos: ["c"] } }] });
    expect(added.json).toMatchObject({ version: 3, base: expect.stringContaining("última versión (2)"), tamano: "5 diapositivas" });
    const spec = (await t.store.fileDoc(user.id, String(added.json.id)))!.body.spec as { diapositivas: Array<{ titulo: string; notas?: string }> };
    expect(spec.diapositivas.map((d) => d.titulo)).toEqual(["Balance", "Cero", "Uno", "Dos", "Gracias"]);
    expect(spec.diapositivas[2].notas).toBe("Decirlo despacio");
    expect((await run("documento_leer", { id: made.json.id })).json.ultimaVersion).toBe(added.json.id);
    // El PDF es otro archivo del mismo documento: el PowerPoint se sigue cambiando desde el suyo.
    await run("documento_cambiar", { formato: "pdf" });
    expect((await run("documento_cambiar", { id: made.json.id, cambios: [{ accion: "quitar", en: "Cero" }] })).json).toMatchObject({ formato: "pptx", tamano: "4 diapositivas" });
    expect((await files.versions(user.id, String(made.json.id))).length).toBe(5);
  });

  it("una conversación completa: Excel, dona, horizontales, colores, PDF, txt y deshacer; cada paso es otra versión y nada se pierde", async () => {
    const { t, files, user, conv, cards, run } = await setup(backend);
    const made = await run("hoja_crear", book());
    expect(made.json).toMatchObject({ nombre: "Ventas.xlsx", version: 1, formato: "xlsx", tamano: "2 hojas", esquema: expect.arrayContaining([expect.stringMatching(/^h1\.g1 gráfica columnas/)]) });
    // Sin id: el último de la conversación.
    const dona = await run("documento_cambiar", { cambios: [{ accion: "poner", en: "h1.g1", valores: { grafica: "dona" } }] });
    expect(dona.json).toMatchObject({ nombre: "Ventas v2.xlsx", version: 2, cambios: ["Gráfica «Enero por región»: tipo, de columnas a dona"] });
    await run("documento_cambiar", { cambios: [{ accion: "poner", en: "h1.g1", valores: { grafica: "barras" } }] });
    const colors = await run("documento_cambiar", { cambios: [{ accion: "poner", en: "h1.g1", valores: { colores: ["verde", "gris"] } }] });
    const pdf = await run("documento_cambiar", { formato: "pdf" });
    expect(pdf.json).toMatchObject({ nombre: "Ventas.pdf", version: 1, formato: "pdf", tamano: "1 página", cambios: ["Formato: de xlsx a pdf"] });
    const txt = await run("documento_cambiar", { formato: "txt" });
    expect(txt.json).toMatchObject({ nombre: "Ventas.txt" });
    expect((await files.read(user.id, String(txt.json.id)))!.bytes.toString("utf8")).toContain("Oriente");

    // Volver una atrás desde el txt es el PDF; y de nuevo, el Excel de colores.
    const back = await run("documento_cambiar", { volver: 1 });
    expect(back.json).toMatchObject({ nombre: "Ventas v2.pdf", formato: "pdf", cambios: ["Se volvió a la versión 1"] });
    const again = await run("documento_cambiar", { volver: 1 });
    expect(again.json).toMatchObject({ formato: "xlsx", nombre: "Ventas v5.xlsx" });
    const at = (id: unknown) => t.store.fileDoc(user.id, String(id)).then((d) => d!.body.spec);
    expect(await at(again.json.id)).toEqual(await at(colors.json.id));

    expect(cards.map((c) => c.file.name)).toEqual(["Ventas.xlsx", "Ventas v2.xlsx", "Ventas v3.xlsx", "Ventas v4.xlsx", "Ventas.pdf", "Ventas.txt", "Ventas v2.pdf", "Ventas v5.xlsx"]);
    expect(cards[1]).toMatchObject({ version: 2, size: { unidad: "hoja", n: 2 }, changes: ["Gráfica «Enero por región»: tipo, de columnas a dona"] });
    const versions = await files.versions(user.id, String(again.json.id));
    expect(versions).toHaveLength(8);
    expect(versions.map((v) => v.name)).toEqual(cards.map((c) => c.file.name));
    // El primero sigue como se creó, y los números de la hoja no cambiaron en ninguno.
    const first = await files.read(user.id, String(made.json.id));
    expect(chartFiles(first!.bytes)[0]).toContain('<c:barDir val="col"/>');
    expect((await sheets((await files.read(user.id, String(colors.json.id)))!.bytes))[0].data[1]).toEqual(["Norte", 12, 13, 25]);
    expect((await t.store.conversationFiles(user.id, conv)).length).toBe(8);
  });

  it("lo que es de todo el documento también vale suelto, junto al formato", async () => {
    const { run } = await setup(backend);
    await run("documento_crear", { ...sample("docx"), portada: undefined });
    const r = await run("documento_cambiar", { formato: "pdf", paginasMax: 3, colorPrincipal: "verde" });
    expect(r.json).toMatchObject({ tamano: "3 páginas", cambios: ["Documento: páginas como máximo: 3", "Documento: color principal: verde", "Formato: de docx a pdf"] });
  });

  it("aislamiento: otra persona no lee, no cambia ni ve las versiones; en la base el contenido va cifrado", async () => {
    const { t, files, user, other, ctx, run } = await setup(backend);
    const made = await run("hoja_crear", book());
    const id = String(made.json.id);
    const theirs = await t.store.createConversation(other.id, "Suya");
    expect((await run("documento_cambiar", { id, formato: "pdf" }, ctx(other, theirs))).text).toBe("Documento no encontrado.");
    expect((await run("documento_leer", { id }, ctx(other, theirs))).ok).toBe(false);
    expect((await run("documento_cambiar", { formato: "pdf" }, ctx(other, theirs))).text).toMatch(/todavía no hay un documento/);
    expect(await files.versions(other.id, id)).toEqual([]);
    expect(await t.store.fileDoc(other.id, id)).toBeNull();
    if (t.backend === "sqlite") {
      const raw = await stored(t);
      expect(raw).toHaveLength(1);
      expect(Buffer.from(raw[0]).toString("latin1")).not.toContain("Norte");
    } else expect(await stored(t)).toEqual([]); // sin identificarse como la persona, la base no devuelve nada
    // Se borra con su archivo.
    await t.store.deleteUserData(user.id);
    expect(await stored(t)).toHaveLength(0);
  });

  it("un error no deja archivo ni versión, y dice qué corregir", async () => {
    const { files, user, conv, t, run } = await setup(backend);
    await run("hoja_crear", book());
    for (const [input, re] of [
      [{ cambios: [{ accion: "poner", en: "h1.g1", valores: { grafica: "espiral" } }] }, /debe ser columnas, barras/],
      [{ cambios: [{ accion: "pintar" }] }, /«accion» debe ser/],
      [{ volver: 3 }, /No hay una versión anterior/],
      [{}, /Di qué cambia/],
    ] as const) {
      const r = await run("documento_cambiar", input);
      expect(r.ok).toBe(false);
      expect(r.text).toMatch(re);
    }
    expect(await t.store.conversationFiles(user.id, conv)).toHaveLength(1);
    const upload = await files.save(user.id, "nota.txt", Buffer.from("hola"));
    // Uno que subió la persona se puede cambiar; traer una pieza suya a otro documento, no.
    expect((await run("documento_crear", { formato: "docx", titulo: "X", secciones: [{ titulo: "", bloques: [{ de: upload.id }] }] })).text).toMatch(/lo subió la persona/);
  });

  it("la vista previa de cada formato muestra lo que tiene el archivo", async () => {
    const { files, user, run } = await setup(backend);
    const made = await run("documento_crear", sample("docx"));
    const seen: Record<string, string> = {};
    for (const formato of DOC_FORMATS) {
      const r = formato === "docx" ? made : await run("documento_cambiar", { id: made.json.id, formato });
      expect(r.ok, formato).toBe(true);
      const p = (await files.preview(user.id, String(r.json.id)))!;
      seen[formato] = p.kind;
      if (p.kind === "document" && formato === "rtf") expect(p.doc.secciones.flatMap((s) => s.bloques).some((b) => b.tipo === "grafica")).toBe(false);
    }
    expect(seen).toEqual({ docx: "document", xlsx: "document", pptx: "document", html: "document", rtf: "document", pdf: "unsupported", csv: "sheet", md: "text", txt: "text", json: "text", xml: "text", png: "unsupported", svg: "unsupported", odt: "document", ods: "document", odp: "document", tsv: "sheet", jsonl: "text", jpg: "unsupported", webp: "unsupported" });
  });
});
