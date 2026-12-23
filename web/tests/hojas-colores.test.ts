/**
 * Los colores de una hoja hecha en el chat: quedan en el archivo (que es lo que muestra el visor), siguen a sus filas al agregar,
 * quitar u ordenar, y lo que una hoja no lleva se dice en vez de contarlo como hecho. Un total no cuenta dos veces los subtotales.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildDocument, parseSpec } from "../server/documents/build.js";
import { applyChanges, type Change } from "../server/documents/change.js";
import { workbookGrid } from "../server/documents/edit/index.js";
import { outline } from "../server/documents/pieces.js";
import { doubleCounts, ensureAllTotals } from "../server/documents/totals.js";
import { cellAreas, sheetLook } from "../shared/documents.js";

const who = { author: "Ana Prueba", today: "2026-03-02" };
const spec = {
  formato: "xlsx",
  titulo: "Cronograma",
  hojas: [
    {
      nombre: "Plan",
      columnas: [{ titulo: "Nivel" }, { titulo: "Tarea" }, { titulo: "Horas", formato: "entero" }, { titulo: "Estado" }],
      filas: [["1.1", "Reportes", null, null], ["1.1.1", "Tablero", 3, "Terminado"], ["1.1.2", "Consulta", 2, "En curso"], ["1.2", "Correos", null, null], ["1.2.1", "Validar", 4, "En curso"], ["Total", null, null, null]],
      totales: true,
      formulas: [{ celda: "C2", formula: "SUM(C3:C4)" }, { celda: "C5", formula: "SUM(C6:C6)" }, { celda: "C7", formula: "C2+C5" }],
      estilos: [
        { celdas: "A2:D2,A5:D5", fondo: "#B7B7B7", negrita: true },
        { celdas: "D:D", valor: "terminado", fondo: "#38761D" },
        { celdas: "D3:D6", valor: "En curso", fondo: "#1155CC" },
      ],
    },
  ],
};
const looks = async (s: unknown) => (await workbookGrid("p.xlsx", (await buildDocument(s, who)).files[0].bytes))[0];
const change = (...c: Change[]) => applyChanges(parseSpec(spec), c);

describe("colores en una hoja hecha en el chat", () => {
  it("quedan en el Excel y en OpenDocument, con la letra que se lee encima", async () => {
    const g = await looks(spec);
    expect(g.looks!).toMatchObject({ "2:1": "B7B7B7*", "2:4": "B7B7B7*", "5:2": "B7B7B7*", "3:4": "38761D", "4:4": "1155CC", "6:4": "1155CC" });
    expect(g.looks!["3:2"] ?? "").toBe("");
    const x = strFromU8(unzipSync((await buildDocument(spec, who)).files[0].bytes)["xl/styles.xml"]);
    expect(x).toMatch(/<fonts count="(\d+)">/);
    expect((x.match(/<font>/g) ?? []).length).toBe(Number(/<fonts count="(\d+)"/.exec(x)![1]));
    expect((x.match(/<fill>/g) ?? []).length).toBe(Number(/<fills count="(\d+)"/.exec(x)![1]));
    const ods = await buildDocument({ ...spec, formato: "ods" }, who);
    expect(strFromU8(unzipSync(ods.files[0].bytes)["content.xml"])).toMatch(/fo:background-color="#38761D"/i);
    const pdf = await buildDocument({ ...spec, formato: "csv" }, who);
    expect(pdf.notes.join(" ")).toMatch(/colores de las celdas quedan en Excel/);
  });

  it("siguen a sus filas al agregar, quitar y ordenar", async () => {
    const r = change({ accion: "quitar", en: "h1", valores: { filas: [4] } }, { accion: "agregar", en: "h1", valores: { filas: [["1.2.2", "Enviar", 5, "En curso"]], lugar: 6 } });
    const g = await looks(r.spec);
    const row = (name: string) => r.spec.hojas![0].filas.findIndex((f) => f[1] === name) + 2;
    expect(g.looks![`${row("Correos")}:1`]).toBe("B7B7B7*");
    expect(g.looks![`${row("Enviar")}:4`]).toBe("1155CC");
    expect(g.looks![`${row("Validar")}:1`] ?? "").toBe("");
    const s = change({ accion: "poner", en: "h1!A3:D3", valores: { fondo: "amarillo" } }, { accion: "ordenar", en: "h1", valores: { columna: "B", orden: "mayor" } });
    expect(sheetLook(parseSpec(s.spec).hojas![0].estilos)(1, s.spec.hojas![0].filas.findIndex((f) => f[1] === "Tablero") + 2, "1.1.1")?.fondo).toBe("E0B020");
  });

  it("muchos colores sobre una hoja grande no traban el servidor, y pasarse del tope se dice", async () => {
    const zona = Array.from({ length: 10 }, (_, i) => `A${i + 2}:AX5000`).join(",");
    const grande = (n: number) => ({ formato: "xlsx", titulo: "Grande", hojas: [{ nombre: "Datos", columnas: Array.from({ length: 50 }, (_, i) => ({ titulo: `C${i}` })), filas: Array.from({ length: 5000 }, (_, r) => Array.from({ length: 50 }, (_, c) => `v${r}-${c}`)), estilos: Array.from({ length: n }, (_, i) => ({ celdas: zona, valor: `otro ${i}`, fondo: "#FFFF00" })) }] });
    const sheet = parseSpec(grande(100)).hojas![0];
    const look = sheetLook(sheet.estilos);
    const t = performance.now();
    sheet.filas.forEach((f, r) => f.forEach((v, c) => look(c + 1, r + 2, v)));
    expect(performance.now() - t).toBeLessThan(10_000);
    expect(() => parseSpec(grande(101))).toThrow(/1010 zonas de celdas y el máximo es 1000/);
  }, 20_000);

  it("la última que se pide manda, y un fondo nuevo elige su letra", () => {
    const l = (e: Parameters<typeof sheetLook>[0]) => sheetLook(e)(1, 3, "x");
    expect(l([{ celdas: "A:A", fondo: "FFFFFF", color: "FF0000" }, { celdas: "A3", fondo: "000000" }])).toMatchObject({ fondo: "000000", color: expect.not.stringMatching("FF0000") });
    expect(l([{ celdas: "A3", fondo: "FFFFFF" }, { celdas: "A3", color: "FF0000" }])).toMatchObject({ fondo: "FFFFFF", color: "FF0000" });
    expect(l([{ celdas: "A3", fondo: "FFFFFF", negrita: true }, { celdas: "A1:B9", fondo: null }])).toEqual({ negrita: true });
    expect(sheetLook([{ celdas: "A:A", fondo: "FFFFFF" }])(1, 1, "x")).toBeNull();
  });

  it("se cambian por celdas, y lo que una hoja no lleva se dice", async () => {
    const r = change({ accion: "poner", en: "h1!B3", valores: { fondo: "#FFFF00", negrita: true } }, { accion: "poner", en: "Plan", valores: { rango: "A2:D2", fondo: null } });
    expect(r.done).toEqual([expect.stringMatching(/Plan.*, B3: fondo #FFFF00, negrita/i), expect.stringMatching(/A2:D2: sin fondo/)]);
    const g = await looks(r.spec);
    expect(g.looks!["3:2"]).toBe("FFFF00*");
    expect(g.looks!["2:1"]).toBe("*");
    expect(outline(parseSpec(r.spec)).join(" ")).toMatch(/estilos: .*D:D «terminado» #38761D/);
    expect(() => change({ accion: "poner", en: "h1", valores: { congelar: 1 } })).toThrow(/no lleva «congelar»/);
    expect(() => change({ accion: "poner", en: "h1", valores: { fondo: "gris" } })).toThrow(/en qué celdas/);
    expect(() => change({ accion: "poner", en: "h1!B3", valores: { formato: "moneda" } })).toThrow(/no «formato»/);
    expect(["A2:D2", "D", "D:D", "3:3", "$A$1, C4"].map((x) => cellAreas(x)?.length)).toEqual([1, 1, 1, 1, 2]);
    expect(["A2:D", "hola mundo", "", "A0:B"].map(cellAreas)).toEqual([null, null, null, null]);
  });
});

describe("totales con subtotales", () => {
  const plan = (formulas: Array<{ celda: string; formula: string }>, total = true) => ({
    formato: "xlsx",
    titulo: "Horas",
    hojas: [{ nombre: "Plan", columnas: [{ titulo: "Tarea" }, { titulo: "Horas", formato: "entero" }], filas: [["Reportes", null], ["Tablero", 3], ["Consulta", 2], ["Correos", null], ["Validar", 4], ...(total ? [["Total", null]] : [])], totales: true, formulas: [{ celda: "B2", formula: "SUM(B3:B4)" }, { celda: "B5", formula: "SUM(B6:B6)" }, ...formulas] }],
  });
  const value = async (s: unknown, row: number) => (await buildDocument(s, who)).ir.hojas[0].filas[row - 2][1];

  it("el que pone Linky suma los subtotales y las filas sueltas, no todo otra vez", async () => {
    const s = ensureAllTotals(parseSpec(plan([], false)));
    expect(s.hojas![0].formulas!.at(-1)).toEqual({ celda: "B7", formula: "SUM(B2,B5)" });
    expect(await value(s, 7)).toMatchObject({ v: 9 });
    expect(doubleCounts(s)).toEqual([]);
  });

  it("uno que cuenta dos veces se señala con la fórmula que cuadra; los correctos pasan", () => {
    for (const mala of ["SUM(B2:B5)", "SUM(B2:B6)", "B2+B3+B5"]) expect(doubleCounts(parseSpec(plan([{ celda: "B7", formula: mala }])))).toEqual([expect.stringMatching(/B7.*cuenta dos veces.*Usa SUM\(B2,B5\)/)]);
    for (const buena of ["B2+B5", "SUM(B2,B5)", "SUM(B3:B4)+B6", "B2*2"]) expect(doubleCounts(parseSpec(plan([{ celda: "B7", formula: buena }])))).toEqual([]);
    // Miles de sumas sobre toda la columna no traban el servidor.
    const n = 5000;
    const muchas = parseSpec({ formato: "xlsx", titulo: "Muchas", hojas: [{ nombre: "M", columnas: [{ titulo: "a" }, { titulo: "b" }], filas: Array.from({ length: n }, () => [1, 1]), formulas: [] }] });
    muchas.hojas![0].formulas = Array.from({ length: n }, (_, i) => ({ celda: `B${i + 2}`, formula: `SUM(${Array.from({ length: 25 }, () => `B2:B${n}`).join(",")})` }));
    const t = performance.now();
    doubleCounts(muchas);
    expect(performance.now() - t).toBeLessThan(3000);
    // Una columna donde cada fila sale de la anterior no son subtotales.
    const crece = { formato: "xlsx", titulo: "Ventas", hojas: [{ nombre: "Mes", columnas: [{ titulo: "Mes" }, { titulo: "Ventas" }], filas: [["Ene", 100], ["Feb", null], ["Mar", null], ["Total", null]], formulas: [{ celda: "B3", formula: "B2*1.1" }, { celda: "B4", formula: "B3" }, { celda: "B5", formula: "SUM(B2:B4)" }] }] };
    expect(doubleCounts(parseSpec(crece))).toEqual([]);
  });
});
