/**
 * Agregar, borrar y colorear filas desde el chat, con la forma que ya tiene la hoja: el mismo cronograma ficticio como Excel en Drive y
 * como hoja de Google (el Puente.gs real en el Apps Script simulado), pedido con las herramientas del asistente.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { workbookGrid } from "../server/documents/edit/index.js";
import { applySheet, runSheetTool } from "../server/linky/sheetTools.js";
import type { Google } from "../server/puente/index.js";
import { colorName } from "../server/puente/filas.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY, startGoogleApps, withMinutes } from "./e2e/googleApps.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { AMARILLO, AZUL, FORMA_GOOGLE, FORMA_LINK, FORMA_XID, GRIS, VERDE, formaBook } from "./hojas-forma-libro.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

vi.setConfig({ testTimeout: 240_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana@empresa.co", GID = "1CronogramaDeGoogle0123456789abcdefghijklmnop";
type Grid = { cell: (ref: string) => unknown; look: (ref: string) => string };

async function setup(kind: "excel" | "google") {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-forma-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let google!: Google;
  const a = await makeApp("sqlite", "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY }, FAST, true, { onRoutes: (r) => void (google = r.google), puente: { waitMs: 20_000, lapsPerMinute: 100_000, clock: () => Date.parse("2026-12-23T10:00:00-05:00") } });
  const g = await startGoogleApps(() => a.app, { linky: LINKY, direct: true });
  cleanup.push(g.close);
  if (kind === "excel") await g.file({ id: FORMA_XID, title: "Cronograma.xlsx", excel: true, xlsx: formaBook().toString("base64") });
  else await g.file({ id: GID, title: "Cronograma", sheets: [{ gid: 7, name: "Ana", maxCols: 10, maxRows: 60, ...FORMA_GOOGLE }] });
  const admin = await bootstrapAdmin(a);
  await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED });
  const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13");
  expect(await g.open(ANA, String((await ana.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
  const ctx = { user: (await a.store.userById(user.id))!, sheets: google.sheets };
  const hoja = kind === "excel" ? FORMA_LINK : `https://docs.google.com/spreadsheets/d/${GID}/edit`;
  const tool = (name: string, input: Record<string, unknown>) => withMinutes(g, ANA, runSheetTool(name, { hoja, ...input }, ctx));
  const grid = async (): Promise<Grid> => {
    if (kind === "google") {
      const s = await g.read(GID, 7);
      return { cell: (ref) => { const v = s.cells[ref]; return typeof v === "string" && v.startsWith("=") ? v.replaceAll(";", ",") : v; }, look: (ref) => s.looks[`${ref.slice(1)}:${ref.charCodeAt(0) - 64}`] ?? "" };
    }
    const s = (await workbookGrid("c.xlsx", Buffer.from((await g.drive(FORMA_XID)).xlsx, "base64")))[0];
    const key = (ref: string) => `${ref.slice(1)}:${ref.charCodeAt(0) - 64}`;
    return { cell: (ref) => s.cells[key(ref)]?.f ?? s.cells[key(ref)]?.v, look: (ref) => s.looks![key(ref)] ?? "" };
  };
  const prepare = async (input: Record<string, unknown>) => {
    const r = await tool("hoja_preparar", input);
    expect(r.ok, r.text).toBe(true);
    return { text: r.text, ...(JSON.parse(r.text) as { snapshotHash: string; siempre?: string; mostrarAlUsuario: string[]; id: string }) };
  };
  const apply = async (p: { text: string; snapshotHash: string }) => {
    const r = await withMinutes(g, ANA, applySheet(p.text, p.snapshotHash, ctx));
    expect(r, r.text).toMatchObject({ ok: true });
    return r;
  };
  return { tool, grid, prepare, apply, g, ctx, hoja };
}
const row = (g: Grid, r: number) => "ABCDEFGHIJ".split("").map((c) => g.look(`${c}${r}`).replace(GRIS, "gris").replace(VERDE, "verde").replace(AZUL, "azul").replace(AMARILLO, "amarillo") || "-").join(" ");

describe.each(["excel", "google"] as const)("la forma de la hoja (%s)", (kind) => {
  it("lee cómo se ve: hitos grises, totales y qué color lleva cada estado", async () => {
    const { tool } = await setup(kind);
    const r = JSON.parse((await tool("hoja_leer", {})).text);
    expect(r.columnas).toMatchObject({ C: "Tarea", H: "Noviembre · S4", J: "Diciembre · S4" });
    expect(r.filasDeTotales).toEqual([9]);
    expect(r.colores).toEqual({ columnas: "G–J", valores: { 0: "rojo", 1: "azul", 2: "verde", 3: "amarillo" } });
    expect(r.filas.find((f: { fila: number }) => f.fila === 3).formato).toBe("gris en A–F, negrita");
    expect(r.filas.find((f: { fila: number }) => f.fila === 4).formato).toBeUndefined();
    expect(r.formulasPorRevisar).toEqual(["La fila 3 suma hasta la 9, pero su grupo termina en la 5."]);
  });

  it("agrega un hito con sus tareas antes de los totales: gris solo el hito, cada semana con su color, y las fórmulas cuadran; se deshace", async () => {
    const { grid, prepare, apply } = await setup(kind);
    const before = await grid();
    const p = await prepare({
      insertar: [{ antes: 9, filas: [
        { valores: { A: "1.3", Tarea: "Correos", D: "HU", Tipo: "Hito", B: "100 %", F: "2026-12-21", "Diciembre · S4": 2 } },
        { valores: { A: "1.3.1", C: "Validar", D: "Tareas: 2001", E: "Tareas", F: "21/12/2026", J: 2 } },
        { valores: { A: "1.3.2", C: "Enviar", D: "Tarea: 2002", E: "Tareas", F: "2026-12-22", J: 1 } },
      ] }],
    });
    expect(p.siempre).toMatch(/Agrega filas/);
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/Fila 9: Nivel: 1\.3 · .*Diciembre · S4 \(J\): 2 en verde — formato de la fila 6 \(gris en A–F, negrita\), con sus fórmulas en B/);
    expect((await grid()).cell("A9")).toBeUndefined();
    await apply(p);
    const g = await grid();
    expect([9, 10, 11, 12].map((r) => row(g, r))).toEqual(["gris* gris* gris* gris* gris* gris* - - - verde", "- - - - - - - - - verde", "- - - - - - - - - azul", Array(10).fill("gris*").join(" ")]);
    // El nivel es un texto como los demás, no el número 1,3 (que con formato de porcentaje se vería 130 %).
    expect(g.cell("A9")).toBe("1.3");
    expect(g.cell("F10")).toEqual({ fecha: "2026-12-21" });
    expect(g.cell("B9")).toBe("=(SUM(B10:B11))/COUNTA(B10:B11)");
    expect(g.cell("B10")).toBe('=COUNTIF(G10:J10,"2")/1');
    // El grupo de arriba no suma lo nuevo, el primero deja de sumar de más y los totales sí lo cuentan.
    expect(g.cell("B6")).toBe("=(SUM(B7:B8))/COUNTA(B7:B8)");
    expect(g.cell("B3")).toBe("=(SUM(B4:B5))/COUNTA(B4:B5)");
    expect(g.cell("B12")).toBe('=AVERAGEIF(E3:E11,"Hito",B3:B11)');
    for (const r of [3, 4, 5, 6, 7, 8]) expect(row(g, r)).toBe(row(before, r));

    const undo = await prepare({ deshacer: p.id });
    expect(undo.siempre).toMatch(/Borra filas/);
    await apply(undo);
    const back = await grid();
    for (const r of [3, 4, 5, 6, 7, 8, 9, 10]) {
      expect(row(back, r)).toBe(row(before, r));
      for (const c of "ACDEFGHIJ") expect(back.cell(`${c}${r}`)).toEqual(before.cell(`${c}${r}`));
    }
  });

  it("una tarea al final de un grupo entra en su suma; unas filas en blanco no traen fórmulas ni el gris de los totales", async () => {
    const { grid, prepare, apply } = await setup(kind);
    await apply(await prepare({ insertar: [{ despues: 8, filas: [{ valores: { A: "1.2.3", C: "Pruebas", D: "Tareas: 3", E: "Tareas", I: 3 } }] }] }));
    let g = await grid();
    expect(g.cell("B6")).toBe("=(SUM(B7:B9))/COUNTA(B7:B9)");
    expect(row(g, 9)).toBe("- - - - - - - - amarillo -");
    await apply(await prepare({ insertar: [{ antes: 10, filas: [{ valores: {} }, { valores: {} }] }] }));
    g = await grid();
    expect([10, 11].map((r) => row(g, r))).toEqual([Array(10).fill("-").join(" "), Array(10).fill("-").join(" ")]);
    expect(g.cell("B10")).toBeUndefined();
    // Y al llenarlas toman la forma de las demás.
    await apply(await prepare({ cambios: [["A10", "1.3"], ["C10", "Correos"], ["D10", "HU"], ["E10", "Hito"], ["J10", 1], ["A11", "1.3.1"], ["C11", "Validar"], ["D11", "Tareas: 9"], ["E11", "Tareas"], ["J11", 1]].map(([celda, valor]) => ({ celda, valor })) }));
    g = await grid();
    expect([10, 11].map((r) => row(g, r))).toEqual(["gris* gris* gris* gris* gris* gris* - - - azul", "- - - - - - - - - azul"]);
    expect(g.cell("A10")).toBe("1.3");
    expect(g.cell("B10")).toBe("=(SUM(B11:B11))/COUNTA(B11:B11)");
  });

  it("cambiar el estado cambia el color; borrar filas y pedir formato pasan por la vista previa", async () => {
    const { tool, grid, prepare, apply } = await setup(kind);
    const p = await prepare({ cambios: [{ celda: "I8", valor: 2 }] });
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/I8 .*3 → 2 \(en verde\)/);
    await apply(p);
    expect((await grid()).look("I8")).toBe(VERDE);

    const del = await prepare({ borrar: [5] });
    expect(del.siempre).toMatch(/Borra filas/);
    expect(del.mostrarAlUsuario.join("\n")).toMatch(/Fila 5: 1\.1\.2 · Consulta/);
    await apply(del);
    let g = await grid();
    expect(g.cell("C5")).toBe("Migración");
    expect(row(g, 5)).toBe("gris* gris* gris* gris* gris* gris* - verde amarillo -");
    expect(g.cell("B5")).toBe("=(SUM(B6:B7))/COUNTA(B6:B7)");
    expect(await tool("hoja_preparar", { deshacer: del.id })).toMatchObject({ ok: false, text: expect.stringMatching(/Historial de versiones/) });

    await apply(await prepare({ formato: [{ celdas: "4", como: "3" }, { celdas: "C7", fondo: "amarillo", negrita: true }] }));
    g = await grid();
    expect(row(g, 4)).toBe("gris* gris* gris* gris* gris* gris* verde - - -");
    expect(g.look("C7")).toBe(`${AMARILLO}*`);
    expect(g.cell("C4")).toBe("Tablero");
    // Una fórmula que pide la persona, escrita como en español, en una celda y en una fila nueva.
    await apply(await prepare({ formulas: true, cambios: [{ celda: "C12", formula: "=REDONDEAR($G$3*1,5;0)" }], insertar: [{ despues: 7, filas: [{ valores: { A: "1.2.3", C: "Cierre", D: "=REDONDEAR(G3;0)", E: "Tareas" } }] }] }));
    g = await grid();
    const typed = await prepare({ formulas: true, insertar: [{ despues: 8, filas: [{ valores: { A: "1.2.4", C: "Lista", D: "=REDONDEAR(G3;0)", E: "Tareas" } }] }] });
    expect(typed.mostrarAlUsuario.join("\n")).toMatch(/Observación: fórmula =ROUND\(G3[,;]0\)/);
    if (kind === "google") expect((await prepare({ formulas: true, cambios: [{ celda: "C15", formula: "='a\"b'!A1+IMPORTRANGE(\"abc\";\"A1\")" }] })).siempre).toMatch(/otro sitio o archivo/);
    expect([g.cell("C13"), g.cell("D8")]).toEqual([kind === "google" ? "=ROUND($G$3*1,5,0)" : "=ROUND($G$3*1.5,0)", "=ROUND(G3,0)"]);
    // Los títulos no se borran, y un color que no existe se dice.
    expect(await tool("hoja_preparar", { borrar: [2] })).toMatchObject({ ok: false });
    expect(await tool("hoja_preparar", { formato: [{ celdas: "C7", fondo: "azulejo" }] })).toMatchObject({ ok: false, text: expect.stringMatching(/No conozco el color/) });
  });
});

it("lo aprobado dice el mes: si cambia el mes de encima no se escribe; las automatizaciones siguen viendo los títulos solos", async () => {
  const { tool, prepare, grid, g, ctx, hoja } = await setup("google");
  await tool("hoja_leer", {});
  const read = await withMinutes(g, ANA, ctx.sheets.read(ctx.user, { hoja }));
  expect(read.columnas).toMatchObject({ C: "Tarea", J: "S4" });
  const p = await prepare({ insertar: [{ despues: 8, filas: [{ valores: { A: "1.2.3", C: "Pruebas", D: "Tareas: 3", E: "Tareas", J: 1 } }] }] });
  await g.put(GID, 7, "I1", "Enero");
  const r = await withMinutes(g, ANA, applySheet(p.text, p.snapshotHash, ctx));
  expect(r).toMatchObject({ ok: false });
  expect(r.text).toMatch(/encima de los títulos/);
  expect((await grid()).cell("C9")).toBeUndefined();
  expect((await tool("hoja_leer", {})).text).toContain("Enero · S4");
});

it("los colores se dicen por su nombre", () => {
  expect([GRIS, VERDE, AZUL, AMARILLO, "CC0000", "FFFFFF", "F4CCCC"].map(colorName)).toEqual(["gris", "verde", "azul", "amarillo", "rojo", "blanco", "rojo claro"]);
});
