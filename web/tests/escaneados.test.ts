/**
 * PDF e imágenes para el asistente (files/pages.ts): el texto de cada página, las hojas escaneadas leídas una por una con quien tenga
 * visión, y lo que se dice cuando nadie la tiene. Los lectores son simulados: nada llama a un modelo. Datos ficticios.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import PDFDocument from "pdfkit";
import type { Ai } from "../server/ai/providers.js";
import { describeAttachment } from "../server/files/describe.js";
import { createFiles } from "../server/files/files.js";
import { parsePages, ranges } from "../server/files/pages.js";
import { fileToolsFor, runFileTool } from "../server/files/tools.js";
import * as fx from "./archivos-fixtures.js";
import { closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

async function setup() {
  const t = await openTestStore("sqlite");
  const files = createFiles(t.dir, t.keys, t.store);
  const user = await t.store.createUser("Jonathan Contreras", null, "usuario");
  return { t, files, user };
}

/** Un PDF donde cada página es texto o una foto («scan»), como sale de un escáner. */
const pdf = (pages: Array<string | "scan">) =>
  new Promise<Buffer>((resolve) => {
    const d = new PDFDocument({ autoFirstPage: false });
    const out: Buffer[] = [];
    d.on("data", (b: Buffer) => out.push(b));
    d.on("end", () => resolve(Buffer.concat(out)));
    for (const p of pages) {
      d.addPage();
      if (p === "scan") d.image(fx.fixture("foto.png"), 40, 40, { width: 500 });
      else d.fontSize(12).text(p);
    }
    d.end();
  });
const LONG = "El contrato de prestación de servicios se renueva cada año con la aprobación del comité. ";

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

  it("escaneado sin nadie que vea: dice qué páginas y qué hace falta, en el mensaje y en la herramienta", async () => {
    const { files, user } = await setup();
    const blind = ai({ sees: () => false, readAttachment: async () => null });
    const f = await files.save(user.id, "factura.pdf", await pdf(["scan", "scan"]));
    const [p] = await describeAttachment({ files, ai: blind }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toContain("Las páginas 1, 2 de 2 son hojas escaneadas, sin texto: no se pudieron leer.");
    expect(text).toContain("un proveedor de IA que lea imágenes; lo conecta un administrador en el panel Inteligencia artificial");
    expect(text).toContain("no inventes su contenido");
    const r = await runFileTool("archivo_leer", { archivo: f.id, paginas: "1" }, { user, conversationId: "c", files, ai: blind });
    expect(r.text).toContain("Hoja escaneada que no se pudo leer: hace falta un proveedor");
  });

  it("si la lectura falla en el momento, no se confunde con que no haya visión", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "a.pdf", await pdf(["scan"]));
    const [p] = await describeAttachment({ files, ai: ai({ sees: () => true, readAttachment: async () => null }) }, user.id, f);
    expect((p as { text: string }).text).toContain("La página 1 es una hoja escaneada y no se pudo leer ahora");
  });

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
  it("una foto sin nadie que la vea: se dice qué hace falta y no se inventa", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "tablero.png", fx.fixture("foto.png"));
    const [p] = await describeAttachment({ files, ai: ai({ sees: () => false, readAttachment: async () => null }) }, user.id, f);
    expect((p as { text: string }).text).toMatch(/Es una imagen y no se pudo leer: hace falta un proveedor de IA que lea imágenes.*no inventes lo que muestra/);
  });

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
