/**
 * PDF e imágenes para el asistente (files/pages.ts): el texto de cada página, las hojas escaneadas leídas una por una con quien tenga
 * visión y, sin ella, con el lector de texto del servidor (OCR, files/ocr.ts), y lo que se dice cuando nada las pudo leer. Los
 * proveedores con visión son simulados: nada llama a un modelo. Datos ficticios.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import PDFDocument from "pdfkit";
import type { Ai } from "../server/ai/providers.js";
import { describeAttachment } from "../server/files/describe.js";
import { imageSize } from "../server/files/extract/imageSize.js";
import { encodePng } from "../server/files/extract/images.js";
import { closeOcr, inTurn, ocrImage } from "../server/files/ocr.js";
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
    expect((p as { text: string }).text).toMatch(/Es una imagen y no se pudo leer: el lector de texto del servidor no encontró en ella texto.*hace falta un proveedor de IA que lea imágenes.*no inventes lo que muestra/);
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

/** Ningún proveedor conectado ve: solo queda el lector del servidor. */
const nobody = () => ai({ sees: () => false, readAttachment: async () => null });
const LINES = ["Señor Muñoz: la reunión de coordinación", "será el miércoles a las 9:30.", "Año 2026: ¿cuánto costará? $1.250.000"];

/** La captura, girada como queda una foto tomada de lado, o con una sombra encima. */
async function photo(lines: string[], o: { degrees?: number; shade?: boolean } = {}): Promise<Buffer> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const shot = await loadImage(await textPng(lines));
  const r = ((o.degrees ?? 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(r)), sin = Math.abs(Math.sin(r));
  const c = createCanvas(Math.round(shot.width * cos + shot.height * sin), Math.round(shot.width * sin + shot.height * cos));
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.translate(c.width / 2, c.height / 2);
  g.rotate(r);
  g.drawImage(shot, -shot.width / 2, -shot.height / 2);
  if (o.shade) {
    g.resetTransform();
    const dark = g.createLinearGradient(0, 0, c.width, c.height);
    dark.addColorStop(0, "rgba(0,0,0,0)");
    dark.addColorStop(1, "rgba(0,0,0,0.75)");
    g.fillStyle = dark;
    g.fillRect(0, 0, c.width, c.height);
  }
  return c.toBuffer("image/png");
}

describe("fotos difíciles sin nadie que las vea", () => {
  it.each([
    ["de lado", { degrees: 90 }],
    ["al revés", { degrees: 180 }],
    ["torcida", { degrees: 20 }],
    ["con sombra", { shade: true }],
    ["de lado y con sombra", { degrees: 90, shade: true }],
  ])("%s: se endereza y se lee con tildes y ñ, sin letras inventadas", async (_name, how) => {
    const read = await ocrImage(await photo(LINES, how));
    expect(typeof read).toBe("object");
    const { text } = read as { text: string };
    expect(text).toContain("Señor Muñoz: la reunión de coordinación");
    expect(text).toContain("será el miércoles a las 9:30.");
    expect(text).toMatch(/Año 2026.*¿[Cc]uánto costará\? \$1\.250/);
  }, 60_000);

  it("dibujos sin letras: no se entrega como texto lo que solo parece letras", async () => {
    const { createCanvas } = await import("@napi-rs/canvas");
    const c = createCanvas(600, 400);
    const g = c.getContext("2d");
    g.fillStyle = "#8ab";
    g.fillRect(0, 0, 600, 400);
    for (let i = 0; i < 60; i++) {
      g.strokeStyle = i % 2 ? "#123" : "#fc8";
      g.lineWidth = 1 + (i % 6);
      g.beginPath();
      g.arc((i * 137) % 600, (i * 89) % 400, 10 + (i % 40), 0, 1 + (i % 5));
      g.stroke();
    }
    expect(await ocrImage(c.toBuffer("image/png"))).toBe("sin_texto");
  }, 60_000);
});

describe("PDF mixto y largo sin nadie que vea", () => {
  /** Una página con un encabezado escrito y el cuerpo escaneado. */
  const mixed = async () => {
    const shot = await textPng(LINES);
    return new Promise<Buffer>((resolve) => {
      const d = new PDFDocument({ size: [600, 400], margin: 20 });
      const out: Buffer[] = [];
      d.on("data", (b: Buffer) => out.push(b));
      d.on("end", () => resolve(Buffer.concat(out)));
      d.fontSize(10).text("Alcaldía ficticia de San Ejemplo, radicado 0001, hoja uno de uno");
      d.image(shot, 0, 60, { width: 600, height: 320 });
      d.end();
    });
  };

  it("encabezado escrito y cuerpo en imagen: van las dos cosas, y la búsqueda encuentra lo de la imagen ya leída", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "oficio.pdf", await mixed());
    const [p] = await describeAttachment({ files, ai: nobody() }, user.id, f);
    const text = (p as { text: string }).text;
    expect(text).toContain("radicado 0001");
    expect(text).toContain("[En la imagen de la página]");
    expect(text).toContain("la reunión de coordinación");
    const found = await runFileTool("archivo_leer", { archivo: f.id, buscar: "miercoles" }, { user, conversationId: "c", files, ai: nobody() });
    expect(JSON.parse(found.text)).toMatchObject({ coincidencias: 1 });
    expect(JSON.parse(found.text).avisos).toBeUndefined();
  }, 60_000);

  it("al pedir más hojas de las que se leen de una vez, las que sobran quedan pendientes, no como ilegibles", async () => {
    const { files, user } = await setup();
    const f = await files.save(user.id, "diez.pdf", await pdf(Array.from({ length: 10 }, () => "scan" as const)));
    const r = await runFileTool("archivo_leer", { archivo: f.id, paginas: "1-10" }, { user, conversationId: "c", files, ai: nobody() });
    const answer = JSON.parse(r.text);
    expect(answer.contenido).toContain("[Página 8, texto leído con OCR del servidor]");
    expect(answer.contenido).not.toContain("no se pudo leer");
    expect(answer.avisos).toEqual(["Faltan por leer de lo que pediste: 9, 10."]);
  }, 60_000);

  it("el turno del lector se reparte: quien pide una hoja no espera todas las de otra persona, y lo cancelado no se hace", async () => {
    const order: string[] = [];
    const work = (name: string) => async () => {
      await new Promise((r) => setTimeout(r, 5));
      order.push(name);
    };
    const stop = new AbortController();
    const jobs = [inTurn("a", work("a1")), inTurn("a", work("a2")), inTurn("a", work("a3")), inTurn("b", work("b1"))];
    const cancelled = inTurn("c", work("c1"), stop.signal);
    stop.abort();
    await expect(cancelled).rejects.toThrow("cancelado");
    await Promise.all(jobs);
    expect(order).toEqual(["a1", "a2", "b1", "a3"]);
  });
});

describe("tamaño que declara una imagen", () => {
  const u16 = (n: number) => [n & 255, n >> 8];
  const png = Buffer.from(encodePng({ width: 3, height: 2, data: new Uint8ClampedArray(24) }));
  /** Encabezados de pocos bytes que declaran 60 000 x 60 000 píxeles. */
  const huge = () => {
    const big = Buffer.from(png);
    big.writeUInt32BE(60_000, 16);
    big.writeUInt32BE(60_000, 20);
    return {
      png: big,
      jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0xea, 0x60, 0xea, 0x60, 1, 1, 0x11, 0]),
      // La pantalla dice 1 x 1; el cuadro, 60 000 x 60 000.
      gif: Buffer.from([...Buffer.from("GIF89a"), ...u16(1), ...u16(1), 0, 0, 0, 0x2c, ...u16(0), ...u16(0), ...u16(60_000), ...u16(60_000), 0, 2, 0, 0x3b]),
      webp: Buffer.from([...Buffer.from("RIFF"), 22, 0, 0, 0, ...Buffer.from("WEBPVP8X"), 10, 0, 0, 0, 0, 0, 0, 0, 0x5f, 0xea, 0, 0x5f, 0xea, 0]),
    };
  };

  it("se lee del encabezado, y una enorme o ilegible no se abre: se dice", async () => {
    expect(imageSize(png)).toEqual({ width: 3, height: 2 });
    expect(imageSize(await textPng(["a"]))).toEqual({ width: 900, height: 140 });
    for (const bytes of Object.values(huge())) {
      expect(imageSize(bytes)).toEqual({ width: 60_000, height: 60_000 });
      expect(await ocrImage(bytes)).toBe("enorme");
    }
    expect(await ocrImage(Buffer.from("no es una imagen"))).toBe("enorme");
    const { files, user } = await setup();
    const f = await files.save(user.id, "enorme.png", huge().png);
    const [p] = await describeAttachment({ files, ai: nobody() }, user.id, f);
    expect((p as { text: string }).text).toMatch(/no se pudo leer: tiene demasiados píxeles.*no inventes lo que muestra/);
  });
});
