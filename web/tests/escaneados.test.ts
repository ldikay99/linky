/**
 * PDF e imágenes para el asistente (files/pages.ts): el texto de cada página, las hojas escaneadas leídas una por una con quien tenga
 * visión y, sin ella, con el lector de texto del servidor (OCR, files/ocr.ts), y lo que se dice cuando nada las pudo leer. Los
 * proveedores con visión son simulados: nada llama a un modelo. Datos ficticios.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import PDFDocument from "pdfkit";
import type { Ai } from "../server/ai/providers.js";
import { describeAttachment } from "../server/files/describe.js";
import { encodePng } from "../server/files/extract/images.js";
import { closeOcr } from "../server/files/ocr.js";
import { createFiles } from "../server/files/files.js";
import { parsePages, ranges } from "../server/files/pages.js";
import { fileToolsFor, runFileTool } from "../server/files/tools.js";
import * as fx from "./archivos-fixtures.js";
import { closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(async () => {
  await closeOcr();
  await dropTestSchemas();
});

async function setup() {
  const t = await openTestStore("sqlite");
  const files = createFiles(t.dir, t.keys, t.store);
  const user = await t.store.createUser("Jonathan Contreras", null, "usuario");
  return { t, files, user };
}

/** Una foto sin letras (un color parejo). */
const BLANK = Buffer.from(encodePng({ width: 120, height: 80, data: Uint8ClampedArray.from({ length: 120 * 80 * 4 }, (_, i) => [40, 160, 120, 255][i % 4]) }));

/** Un PDF donde cada página es texto o una foto («scan»: con letras; «blank»: sin letras), como sale de un escáner. */
const pdf = (pages: Array<string | "scan" | "blank">) =>
  new Promise<Buffer>((resolve) => {
    const d = new PDFDocument({ autoFirstPage: false });
    const out: Buffer[] = [];
    d.on("data", (b: Buffer) => out.push(b));
    d.on("end", () => resolve(Buffer.concat(out)));
    for (const p of pages) {
      d.addPage();
      if (p === "scan") d.image(fx.fixture("foto.png"), 40, 40, { width: 500 });
      else if (p === "blank") d.image(BLANK, 40, 40, { width: 500 });
      else d.fontSize(12).text(p);
    }
    d.end();
  });
const LONG = "El contrato de prestación de servicios se renueva cada año con la aprobación del comité. ";

/** Una captura de pantalla con renglones de texto, dibujada aquí (sin archivos de prueba). */
async function textPng(lines: string[]): Promise<Buffer> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const c = createCanvas(900, 80 + lines.length * 60);
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#111";
  g.font = "36px sans-serif";
  lines.forEach((l, i) => g.fillText(l, 40, 70 + i * 60));
  return c.toBuffer("image/png");
}

const ai = (extra: Partial<Ai>): Ai => ({ status: { configured: true, provider: "deepseek", model: "m" }, model: null, transcriber: null, embedder: null, problem: null, readsNatively: () => false, ...extra });
/** Otro proveedor que sí ve: anota lo que le piden leer. */
const seer = () => {
  const asked: Array<{ id: string; name: string; mediaType: string; jpeg: boolean }> = [];
  const a = ai({
    sees: (t) => t.startsWith("image/"),
    readAttachment: async (_u, f) => {
      asked.push({ id: f.id, name: f.name, mediaType: f.mediaType, jpeg: f.bytes[0] === 0xff && f.bytes[1] === 0xd8 });
      return `Texto de ${f.name}`;
    },
  });
  return { a, asked };
};

describe("PDF para el asistente", () => {
  it("con texto: va por páginas aunque el modelo no lea PDF, sin gastar visión", async () => {
    const { files, user } = await setup();
    const { a, asked } = seer();
    const f = await files.save(user.id, "contrato.pdf", await pdf([`Primera. ${LONG}`, `Segunda. ${LONG}`]));
    const [p] = await describeAttachment({ files, ai: a }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toContain("<contenido paginas=2>");
    expect(text).toMatch(/\[Página 1\]\nPrimera\.[\s\S]*\[Página 2\]\nSegunda\./);
    expect(asked).toEqual([]);
  });

  it("escaneado: lee hoja por hoja con quien tenga visión, y dice cuáles quedan; las demás se piden con la herramienta", async () => {
    const { files, user } = await setup();
    const { a, asked } = seer();
    const f = await files.save(user.id, "acta-escaneada.pdf", await pdf([`Portada. ${LONG}`, ...Array.from({ length: 9 }, () => "scan" as const)]));
    const [p] = await describeAttachment({ files, ai: a }, user.id, f);
    const text = (p as { text: string }).text;
    expect(asked).toHaveLength(6);
    expect(asked.every((x) => x.jpeg && x.mediaType === "image/jpeg")).toBe(true);
    expect(text).toContain("[Página 2, leída de la imagen]\nTexto de acta-escaneada.pdf, página 2");
    expect(text).toContain("Las páginas 8 a 10 son hojas escaneadas que no se han leído");
    const r = await runFileTool("archivo_leer", { archivo: f.id, paginas: "9-10" }, { user, conversationId: "c", files, ai: a });
    expect(JSON.parse(r.text).contenido).toBe("[Página 9]\nTexto de acta-escaneada.pdf, página 9\n\n[Página 10]\nTexto de acta-escaneada.pdf, página 10");
  }, 60_000);

  it("escaneado sin nadie que vea: el lector de texto del servidor (OCR) lee sus letras, en el mensaje y en la herramienta", async () => {
    const { files, user } = await setup();
    const blind = ai({ sees: () => false, readAttachment: async () => null });
    const f = await files.save(user.id, "factura.pdf", await pdf(["scan", "scan"]));
    const [p] = await describeAttachment({ files, ai: blind }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toMatch(/\[Página 1, texto leído con OCR del servidor\]\nLinky prueba/i);
    expect(text).toContain("Las páginas 1, 2 son hojas escaneadas leídas con el lector de texto del servidor (OCR): solo su texto");
    const r = await runFileTool("archivo_leer", { archivo: f.id, paginas: "2" }, { user, conversationId: "c", files, ai: blind });
    expect(JSON.parse(r.text).contenido).toMatch(/^\[Página 2, texto leído con OCR del servidor\]\nLinky prueba/i);
  }, 60_000);

  it("escaneado sin letras y sin nadie que vea: dice qué páginas y qué hace falta, en el mensaje y en la herramienta", async () => {
    const { files, user } = await setup();
    const blind = ai({ sees: () => false, readAttachment: async () => null });
    const f = await files.save(user.id, "factura.pdf", await pdf(["blank", "blank"]));
    const [p] = await describeAttachment({ files, ai: blind }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toContain("Las páginas 1, 2 de 2 son hojas escaneadas, sin texto: no se pudieron leer.");
    expect(text).toContain("un proveedor de IA que lea imágenes; lo conecta un administrador en el panel Inteligencia artificial");
    expect(text).toContain("no inventes su contenido");
    const r = await runFileTool("archivo_leer", { archivo: f.id, paginas: "1" }, { user, conversationId: "c", files, ai: blind });
    expect(r.text).toContain("Hoja escaneada que no se pudo leer: hace falta un proveedor");
  }, 60_000);

  it("si la lectura con visión falla en el momento, no se confunde con que no haya visión y el OCR lee lo que tenga letras", async () => {
    const { files, user } = await setup();
    const failing = ai({ sees: () => true, readAttachment: async () => null });
    const blank = await files.save(user.id, "a.pdf", await pdf(["blank"]));
    const [p] = await describeAttachment({ files, ai: failing }, user.id, blank);
    expect((p as { text: string }).text).toContain("La página 1 es una hoja escaneada y no se pudo leer ahora");
    const scan = await files.save(user.id, "b.pdf", await pdf(["scan"]));
    const [q] = await describeAttachment({ files, ai: failing }, user.id, scan);
    expect((q as { text: string }).text).toMatch(/\[Página 1, texto leído con OCR del servidor\]\nLinky prueba/i);
  }, 60_000);

  it("un modelo que lee PDF lo recibe tal cual; si lee imágenes pero no PDF, recibe las hojas como imagen", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "a.pdf", await pdf(["scan"]));
    const native = await describeAttachment({ files, ai: ai({ readsNatively: () => true }) }, user.id, f);
    expect(native[1]).toMatchObject({ type: "file", mediaType: "application/pdf" });
    const photos = await describeAttachment({ files, ai: ai({ readsNatively: (t) => t.startsWith("image/") }) }, user.id, f);
    expect(photos[1]).toMatchObject({ type: "file", mediaType: "image/jpeg", filename: "pagina-1.jpg" });
  });

  it("uno largo no se manda entero en cada mensaje: va el comienzo, lo dice, y buscar recorre todas las páginas", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "manual.pdf", await pdf(Array.from({ length: 80 }, (_, i) => `${LONG.repeat(6)}${i === 70 ? "La cláusula de confidencialidad vence en tres años." : ""}`)));
    // Pasa de las páginas que un modelo lee directo: también va por páginas.
    const parts = await describeAttachment({ files, ai: ai({ readsNatively: () => true }) }, user.id, f);
    expect(parts).toHaveLength(1);
    const text = (parts[0] as { text: string }).text;
    expect(text.length).toBeLessThan(14_000);
    expect(text).toContain("Este es solo el comienzo: el documento tiene 80 páginas.");
    const r = await runFileTool("archivo_leer", { archivo: f.id, buscar: "clausula de CONFIDENCIALIDAD" }, { user, conversationId: "c", files });
    expect(JSON.parse(r.text)).toMatchObject({ paginas: 80, coincidencias: 1, donde: [{ página: 71, texto: expect.stringContaining("vence en tres años") }] });
  }, 60_000);

  it("protegido o dañado: se dice; el de otra persona no existe", async () => {
    const { t, files, user } = await setup();
    const f = await files.save(user.id, "roto.pdf", Buffer.from("%PDF-1.7\nnada que sirva"));
    const [p] = await describeAttachment({ files, ai: ai({}) }, user.id, f);
    expect((p as { text: string }).text).toContain("No se pudo abrir el PDF");
    const other = await t.store.createUser("Otra persona", null, "usuario");
    expect(await runFileTool("archivo_leer", { archivo: f.id }, { user: other, conversationId: "c", files })).toEqual({ ok: false, text: "Ese archivo no existe." });
  });
});

describe("imágenes y documentos largos", () => {
  it("una foto sin letras y sin nadie que la vea: se dice qué hace falta y no se inventa", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "tablero.png", BLANK);
    const [p] = await describeAttachment({ files, ai: ai({ sees: () => false, readAttachment: async () => null }) }, user.id, f);
    expect((p as { text: string }).text).toMatch(/Es una imagen y no se pudo leer: hace falta un proveedor de IA que lea imágenes.*no inventes lo que muestra/);
  }, 60_000);

  it("una captura con texto y sin nadie que la vea: va su texto leído con OCR, dicho como tal", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "captura.png", await textPng(["Factura número 2045", "Total a pagar: 350.000 pesos"]));
    const [p] = await describeAttachment({ files, ai: ai({ sees: () => false, readAttachment: async () => null }) }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toContain('<texto_de_la_imagen leido_con="lector de texto del servidor (OCR)">');
    expect(text).toMatch(/Factura n.mero 2045\nTotal a pagar: 350\.000 pesos/);
    expect(text).toContain("no sabes qué más muestra");
  }, 60_000);

  it("un Word largo se lee por tramos y se busca completo", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "largo.docx", fx.docx(Array.from({ length: 700 }, (_, i) => `${i + 1}. ${LONG}`)));
    const [p] = await describeAttachment({ files, ai: ai({}) }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toContain("Este es solo el comienzo");
    expect(text.length).toBeLessThan(25_000);
    const ctx = { user, conversationId: "c", files };
    const found = JSON.parse((await runFileTool("archivo_leer", { archivo: f.id, buscar: "650. El contrato" }, ctx)).text);
    expect(found.coincidencias).toBe(1);
    const at = found.donde[0].tramo;
    expect(JSON.parse((await runFileTool("archivo_leer", { archivo: f.id, paginas: String(at) }, ctx)).text).contenido).toContain("650. El contrato");
  }, 60_000);

  it("páginas pedidas y dichas en palabras; la herramienta solo está a la vista con un documento", () => {
    expect(parsePages("1-3, 8 y 12", 10)).toEqual([1, 2, 3, 8]);
    expect(parsePages("5 a 2", 9)).toEqual([2, 3, 4, 5]);
    expect(ranges([1, 2, 3, 7, 9, 10])).toBe("1 a 3, 7 y 9, 10");
    expect(fileToolsFor(["application/pdf", "text/csv"])).toEqual(["hoja_consultar", "archivo_leer"]);
    expect(fileToolsFor(["audio/mpeg"])).toEqual([]);
  });
});
