/**
 * Consultas sobre todas las filas de una hoja (files/query): lo que responde se compara con cuentas hechas aquí por separado.
 * Encabezados en otra fila, celdas combinadas, fechas, números en formato colombiano, totales, varias pestañas, cruces y miles de
 * filas. Todo con datos ficticios generados aquí.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { describeAttachment } from "../server/files/describe.js";
import { createFiles } from "../server/files/files.js";
import { parseDate, parseNumber } from "../server/files/query/table.js";
import { fileToolsFor, runFileTool } from "../server/files/tools.js";
import { serial, workbook, type Cell } from "./hojas-libro.js";
import { closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

async function setup() {
  const t = await openTestStore("sqlite");
  const files = createFiles(t.dir, t.keys, t.store);
  const user = await t.store.createUser("Jonathan Contreras", null, "usuario");
  return { t, files, user };
}
type Files = Awaited<ReturnType<typeof setup>>["files"];
type Answer = { filas_revisadas: number; filas_que_cumplen: number; hoja_completa: boolean; columnas: string[]; filas: unknown[][]; total_de_todas_las_filas?: Record<string, number>; avisos?: string[]; faltan_por_mostrar?: number; grupos?: number; encabezado_en_la_fila?: number };
const ask = async (files: Files, userId: string, id: string, input: Record<string, unknown>) => {
  const r = await runFileTool("hoja_consultar", { archivo: id, ...input }, { user: { id: userId }, conversationId: "c", files });
  return r.ok ? (JSON.parse(r.text) as Answer) : Promise.reject(new Error(r.text));
};

/** Ventas ficticias, siempre las mismas. */
function sales(n: number) {
  const sedes = ["Norte", "Centro", "Sur", "Occidente", "Bogotá"];
  return Array.from({ length: n }, (_, i) => {
    const day = new Date(Date.UTC(2026, 0, 1 + (i % 365)));
    return { id: `V-${String(i + 1).padStart(6, "0")}`, sede: sedes[(i * 7) % 5], fecha: day.toISOString().slice(0, 10), unidades: 1 + ((i * 37) % 90), valor: Math.round((1000 + ((i * 7919) % 250_000) + (i % 4) * 0.25) * 100) / 100 };
  });
}
const near = (a: unknown, b: number) => expect(Math.abs(Number(a) - b)).toBeLessThan(0.01);

describe("números y fechas como se escriben aquí", () => {
  it("separador de miles y decimales en español y en inglés, moneda, porcentaje, paréntesis y códigos", () => {
    expect(parseNumber("$ 1.234.567,89", ",")).toBe(1234567.89);
    expect(parseNumber("1.234", ",")).toBe(1234);
    expect(parseNumber("1,234.50", ".")).toBe(1234.5);
    expect(parseNumber("(2.500)", ",")).toBe(-2500);
    expect(parseNumber("12,5 %", ",")).toBe(0.125);
    expect(parseNumber("COP 45.000", ",")).toBe(45000);
    expect(parseNumber("00123", ",")).toBeNull();
    expect(parseNumber("Calle 12", ",")).toBeNull();
    expect(parseNumber("1.23.4", ",")).toBeNull();
  });
  it("fechas con números, con el mes en letras y con hora; una que no existe no se inventa", () => {
    const iso = (s: string) => parseDate(s)?.toISOString().slice(0, 16);
    expect(iso("5/03/2026")).toBe("2026-03-05T00:00");
    expect(iso("2026-03-05")).toBe("2026-03-05T00:00");
    expect(iso("5 de marzo de 2026")).toBe("2026-03-05T00:00");
    expect(iso("05-ene-26")).toBe("2026-01-05T00:00");
    expect(iso("5/03/2026 2:30 p. m.")).toBe("2026-03-05T14:30");
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("12345678")).toBeNull();
  });
});

describe("consultar la hoja completa", () => {
  it("12.000 filas de Excel: sumas, grupos, filtros y orden cuadran con las cuentas hechas aparte, y dice cuántas revisó", async () => {
    const { files, user } = await setup();
    const data = sales(12_000);
    const f = await files.save(user.id, "ventas.xlsx", workbook([{ name: "Ventas", rows: [["Código", "Sede", "Fecha", "Unidades", "Valor"], ...data.map((d): Cell[] => [d.id, d.sede, { d: serial(d.fecha) }, d.unidades, d.valor])] }]));

    const all = await ask(files, user.id, f.id, { calcular: [{ operacion: "suma", columna: "Valor" }, { operacion: "cuenta" }, { operacion: "promedio", columna: "Unidades" }, { operacion: "unicos", columna: "sede" }, { operacion: "maximo", columna: "Fecha" }, { operacion: "mediana", columna: "Unidades" }] });
    expect(all).toMatchObject({ filas_revisadas: 12_000, filas_que_cumplen: 12_000, hoja_completa: true });
    const sorted = data.map((d) => d.unidades).sort((a, b) => a - b);
    near(all.filas[0][0], data.reduce((s, d) => s + Math.round(d.valor * 100), 0) / 100);
    expect(all.filas[0].slice(1)).toEqual([12_000, expect.any(Number), 5, "2026-12-31", (sorted[5999] + sorted[6000]) / 2]);
    near(all.filas[0][2], data.reduce((s, d) => s + d.unidades, 0) / 12_000);

    const march = data.filter((d) => d.fecha.startsWith("2026-03") && d.valor > 100_000);
    const g = await ask(files, user.id, f.id, { filtros: [{ columna: "Fecha", es: "igual", valor: "2026-03" }, { columna: "Valor", es: "mayor", valor: "100000" }], agrupar: [{ columna: "Sede" }], calcular: [{ operacion: "suma", columna: "Valor", nombre: "ventas" }, { operacion: "cuenta", nombre: "n" }], ordenar: [{ columna: "ventas", sentido: "desc" }] });
    expect(g.filas_que_cumplen).toBe(march.length);
    expect(g.filas).toHaveLength(5);
    for (const [sede, ventas, n] of g.filas as Array<[string, number, number]>) {
      const own = march.filter((d) => d.sede === sede);
      expect(n).toBe(own.length);
      near(ventas, own.reduce((s, d) => s + d.valor, 0));
    }
    expect((g.filas as number[][]).map((r) => r[1])).toEqual((g.filas as number[][]).map((r) => r[1]).sort((a, b) => b - a));
    near(g.total_de_todas_las_filas!.ventas, march.reduce((s, d) => s + d.valor, 0));

    const months = await ask(files, user.id, f.id, { agrupar: [{ columna: "Fecha", por: "mes" }], calcular: [{ operacion: "suma", columna: "Unidades" }, { operacion: "cuenta", nombre: "en Bogotá", filtros: [{ columna: "sede", es: "igual", valor: "BOGOTA" }] }] });
    expect(months.grupos).toBe(12);
    expect(months.filas[0]).toEqual(["2026-01", data.filter((d) => d.fecha < "2026-02").reduce((s, d) => s + d.unidades, 0), data.filter((d) => d.fecha < "2026-02" && d.sede === "Bogotá").length]);

    const top = await ask(files, user.id, f.id, { columnas: ["Código", "Valor"], ordenar: [{ columna: "Valor", sentido: "desc" }], limite: 3 });
    expect(top.filas.map((r) => r[2])).toEqual([...data].sort((a, b) => b.valor - a.valor).slice(0, 3).map((d) => d.valor));
    expect(top.faltan_por_mostrar).toBe(11_997);
  }, 120_000);

  it("CSV de Excel en español: «;», tildes en Windows-1252, 1.234,56 y dd/mm/aaaa, con celdas que no son números dichas en un aviso", async () => {
    const { files, user } = await setup();
    const rows = sales(3000);
    const money = (n: number) => n.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const text = ["Código;Región;Fecha de venta;Valor", ...rows.map((d, i) => `${d.id};${d.sede};${d.fecha.split("-").reverse().join("/")};${i === 10 ? "pendiente" : `"$ ${money(d.valor)}"`}`)].join("\r\n");
    const f = await files.save(user.id, "ventas.csv", Buffer.from(text, "latin1"));
    const r = await ask(files, user.id, f.id, { agrupar: [{ columna: "region" }], calcular: [{ operacion: "suma", columna: "valor", nombre: "total" }] });
    const good = rows.filter((_, i) => i !== 10);
    for (const [sede, total] of r.filas as Array<[string, number]>) near(total, good.filter((d) => d.sede === sede).reduce((s, d) => s + d.valor, 0));
    expect(r.filas.map((x) => x[0])).toContain("Bogotá");
    expect(r.avisos!.join(" ")).toContain("«Valor» tiene 1 celda que no es un número");
    const q1 = await ask(files, user.id, f.id, { filtros: [{ columna: "Fecha de venta", es: "entre", valores: ["2026-01-01", "2026-03-31"] }], calcular: [{ operacion: "cuenta" }] });
    expect(q1.filas[0][0]).toBe(rows.filter((d) => d.fecha <= "2026-03-31").length);
  }, 60_000);

  it("títulos encima, encabezado en otra fila y agrupado, combinadas hacia abajo, total al final y otra pestaña", async () => {
    const { files, user } = await setup();
    const f = await files.save(
      user.id,
      "seguimiento.xlsx",
      workbook([
        { name: "Portada", rows: [["Informe de seguimiento"], ["Elaborado por Operaciones"]] },
        {
          name: "Horas",
          merges: ["A1:E1", "C3:D3", "A5:A6", "A7:A8"],
          rows: [["Horas por equipo"], [], [null, null, "2026", null, null], ["Equipo", "Persona", "Enero", "Febrero", "Meta"], ["Datos", "Ana", 10, 20, { p: 0.5 }], [null, "Luis", 5, 5, { p: 0.4 }], ["Redes", "Eva", 7, 3, { p: 0.9 }], [null, "Iván", 8, 2, { p: 1 }], ["Total", null, 30, 30, null]],
        },
      ]),
    );
    const r = await ask(files, user.id, f.id, { agrupar: [{ columna: "Equipo" }], calcular: [{ operacion: "suma", columna: "2026 / Enero", nombre: "enero" }, { operacion: "suma", columna: "Febrero", nombre: "febrero" }] });
    expect(r.encabezado_en_la_fila).toBe(4);
    expect(r.filas).toEqual([["Datos", 15, 25], ["Redes", 15, 5]]);
    expect(r.filas_revisadas).toBe(4);
    expect(r.avisos!.join(" ")).toContain("La fila 9 es un total");
    const withTotal = await ask(files, user.id, f.id, { totales: true, calcular: [{ operacion: "suma", columna: "Febrero" }] });
    expect(withTotal.filas[0][0]).toBe(60);
    const new_ = await ask(files, user.id, f.id, { nuevas: [{ nombre: "suma", expresion: "([2026 / Enero] + [2026 / Febrero]) * 2" }], columnas: ["Persona", "suma"], ordenar: [{ columna: "suma", sentido: "desc" }], limite: 1 });
    expect(new_.filas).toEqual([[5, "Ana", 60]]);
    const cover = await ask(files, user.id, f.id, { hoja: "portada" });
    expect(cover.filas_revisadas).toBeLessThanOrEqual(2);
  });

  it("cruza dos pestañas y dos archivos; dice cuántas quedaron sin pareja y cuáles se repiten", async () => {
    const { files, user } = await setup();
    const a = await files.save(user.id, "pedidos.xlsx", workbook([{ name: "Pedidos", rows: [["Cliente", "Valor"], ["c-1", 100], ["C-2", 50], ["C-9", 25], ["C-1", 10]] }, { name: "Clientes", rows: [["Código", "Ciudad"], ["C-1", "Cali"], ["C-2", "Pasto"], ["C-2", "Neiva"]] }]));
    const r = await ask(files, user.id, a.id, { hoja: "Pedidos", cruzar: { hoja: "Clientes", columna: "Cliente", con: "Código", traer: ["Ciudad"] }, agrupar: [{ columna: "Ciudad" }], calcular: [{ operacion: "suma", columna: "Valor", nombre: "v" }], ordenar: [{ columna: "v", sentido: "desc" }] });
    expect(r.filas).toEqual([["Cali", 110], ["Pasto", 50], [null, 25]]);
    expect(r.avisos!.join(" ")).toMatch(/3 filas con pareja y 1 sin pareja.*1 fila que repite/);
    const b = await files.save(user.id, "ciudades.csv", Buffer.from("codigo,depto\nC-1,Valle\nC-2,Nariño\n"));
    const alone = await ask(files, user.id, a.id, { hoja: "Pedidos", cruzar: { archivo: b.id, columna: "Cliente", con: "codigo", tipo: "sin_pareja" } });
    expect(alone.filas).toEqual([[4, "C-9", 25, null]]);
  });

  it("una pregunta mal hecha responde con lo que sí hay; una hoja de otra persona no existe", async () => {
    const { t, files, user } = await setup();
    const f = await files.save(user.id, "a.csv", Buffer.from("Nombre,Valor\nUno,1\nDos,2\nTres,4\n"));
    await expect(ask(files, user.id, f.id, { calcular: [{ operacion: "suma", columna: "Precio" }] })).rejects.toThrow("No hay una columna llamada «Precio». Hay: Nombre | Valor.");
    await expect(ask(files, user.id, f.id, { calcular: [{ operacion: "suma", columna: "Nombre" }] })).rejects.toThrow("no es una columna de números");
    await expect(ask(files, user.id, f.id, { nuevas: [{ nombre: "x", expresion: "process.exit()" }] })).rejects.toThrow("La expresión usa columnas");
    const other = await t.store.createUser("Otra persona", null, "usuario");
    await expect(ask(files, other.id, f.id, {})).rejects.toThrow(/no encontrado/i);
    const note = await files.save(user.id, "nota.txt", Buffer.from("hola"));
    await expect(ask(files, user.id, note.id, {})).rejects.toThrow("no es una hoja de cálculo");
  });
});

describe("lo que ve el asistente de una hoja", () => {
  const blind: Ai = { status: { configured: true, provider: "deepseek", model: "m" }, model: null, transcriber: null, embedder: null, problem: null, readsNatively: () => false };
  it("corta: completa. Larga: columnas, un ejemplo y el aviso de que no es toda, sin gastar el mensaje", async () => {
    const { files, user } = await setup();
    const see = async (name: string, bytes: Buffer, type: string) => {
      const f = await files.save(user.id, name, bytes);
      const p = await describeAttachment({ files, ai: blind }, user.id, { id: f.id, name, mediaType: f.mediaType });
      expect(f.mediaType).toContain(type);
      return (p[0] as { text: string }).text;
    };
    const short = await see("corta.csv", Buffer.from("Nombre,Valor\nUno,1\nDos,2\n"), "csv");
    expect(short).toContain("<contenido completo>");
    expect(short).toContain("Dos\t2");
    const data = sales(8000);
    const long = await see("larga.xlsx", workbook([{ name: "Ventas", rows: [["Código", "Sede", "Fecha", "Unidades", "Valor"], ...data.map((d): Cell[] => [d.id, d.sede, { d: serial(d.fecha) }, d.unidades, d.valor])] }]), "spreadsheet");
    expect(long).toContain("no son todas las filas");
    expect(long).toContain("8000 filas de datos");
    expect(long).toContain("Sede (texto; valores: Norte, Sur, Bogotá, Centro, Occidente)");
    expect(long).toContain("Fecha (fecha; de 2026-01-01 a 2026-12-31)");
    expect(long.length).toBeLessThan(6000);
  }, 60_000);
  it("con una hoja adjunta la herramienta está a la vista; sin ella, no se gasta su esquema", () => {
    expect(fileToolsFor(["text/csv"])).toContain("hoja_consultar");
    expect(fileToolsFor(["image/png"])).toEqual([]);
  });
});
