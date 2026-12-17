/**
 * Cualquier archivo suelto: imágenes convertidas a JPEG o PNG, documentos leídos, audio y video guardados, comprimidos
 * rechazados por su contenido (también disfrazados), y archivos pesados, dañados o maliciosos sin tumbar al servidor.
 * Todo con archivos de prueba generados aquí o fixtures diminutos y ficticios (tests/fixtures/archivos).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, onTestFinished } from "vitest";
import { strToU8, zipSync } from "fflate";
import { MSG } from "../shared/messages.js";
import type { Ai } from "../server/ai/providers.js";
import { describeAttachment } from "../server/files/describe.js";
import { biggestPreview } from "../server/files/extract/raw.js";
import { zipLimits } from "../server/files/extract/zip.js";
import { createFiles, type Files } from "../server/files/files.js";
import { createIsolate, IsolateError } from "../server/files/isolate.js";
import { inspect } from "../server/files/sniff.js";
import { closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";
import * as fx from "./archivos-fixtures.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

async function setup(opts: Parameters<typeof createFiles>[3] = {}) {
  const t = await openTestStore("sqlite");
  const files = createFiles(t.dir, t.keys, t.store, opts);
  const user = await t.store.createUser("Jonathan Contreras", null, "usuario");
  return { t, files, user };
}

const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPng = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { statusCode?: number }) => e);

/** Un modelo que no lee nada directo: todo debe llegar como texto extraído. */
const blindAi = (extra: Partial<Ai> = {}): Ai => ({ status: { configured: true, provider: "deepseek", model: "m" }, model: null, transcriber: null, embedder: null, problem: null, readsNatively: () => false, ...extra });

async function read(files: Files, userId: string, id: string, ai: Ai = blindAi()) {
  const parts = await describeAttachment({ files, ai }, userId, { id, name: "x", mediaType: "x" });
  return parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
}

describe("imágenes: todo se guarda como JPEG o PNG que la IA y Azure leen", () => {
  const cases: Array<[string, string, string]> = [
    ["foto.heic", "HEIC convertida a JPEG", "jpg"],
    ["foto.avif", "AVIF convertida a JPEG", "jpg"],
    ["foto.tiff", "TIFF convertida a JPEG", "jpg"],
    ["foto.bmp", "BMP convertida a JPEG", "jpg"],
    ["icono.ico", "Icono ICO convertido a PNG", "png"],
  ];
  it.each(cases)("%s → %s", async (file, note, ext) => {
    const { files, user } = await setup();
    const saved = await files.save(user.id, file.toUpperCase(), fx.fixture(file));
    expect(saved.note).toBe(note);
    expect(saved.name).toBe(`${file.replace(/\.[a-z]+$/, "").toUpperCase()}.${ext}`);
    expect(saved.mediaType).toBe(ext === "png" ? "image/png" : "image/jpeg");
    expect(saved.kind).toBe("image");
    const bytes = (await files.read(user.id, saved.id))!.bytes;
    expect(ext === "png" ? isPng(bytes) : isJpeg(bytes)).toBe(true);
  });

  it("JPEG, PNG, GIF y WebP ya los leen: se guardan tal cual", async () => {
    const { files, user } = await setup();
    for (const [name, type] of [["foto.jpg", "image/jpeg"], ["foto.png", "image/png"], ["foto.webp", "image/webp"]] as const) {
      const bytes = fx.fixture(name);
      const saved = await files.save(user.id, name, bytes);
      expect(saved.mediaType).toBe(type);
      expect(saved.note).toBeUndefined();
      expect((await files.read(user.id, saved.id))!.bytes.equals(bytes)).toBe(true);
    }
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(30)]);
    expect((await files.save(user.id, "animada.gif", gif)).mediaType).toBe("image/gif");
  });

  it("una foto HEIC que se llama .jpg se detecta por su contenido y queda con su extensión real", async () => {
    const { files, user } = await setup();
    const saved = await files.save(user.id, "IMG_0001.jpg", fx.fixture("foto.heic"));
    expect(saved.note).toBe("HEIC convertida a JPEG");
    expect(saved.name).toBe("IMG_0001.jpg");
    const png = await files.save(user.id, "captura.pdf", fx.fixture("foto.png"));
    expect(png.name).toBe("captura.png");
  });

  it("RAW de cámara: se guarda la vista previa JPEG que trae; los datos del sensor no se leen", async () => {
    const { files, user } = await setup();
    const preview = fx.fixture("vista.jpg");
    const raw = fx.rawWithPreview(preview);
    expect(biggestPreview(raw)).toMatchObject({ width: 320, height: 240 });
    const saved = await files.save(user.id, "DSC_0042.NEF", raw);
    expect(saved.name).toBe("DSC_0042.jpg");
    expect(saved.note).toMatch(/Foto RAW.*320x240.*datos del sensor no se leen/);
    expect((await files.read(user.id, saved.id))!.bytes.equals(preview)).toBe(true);
    // Un RAW sin vista previa no se inventa: se rechaza con un mensaje claro.
    const bare = Buffer.concat([raw.subarray(0, 8 + 2 + 2 * 12 + 4 + 2 + 2 * 12 + 4)]);
    const e = await refused(files.save(user.id, "vacia.dng", bare));
    expect(e).toMatchObject({ statusCode: 422, message: MSG.fileUnreadable("vacia.dng") });
  });

  it("SVG: se guarda como imagen y el asistente lo recibe como texto", async () => {
    const { files, user } = await setup();
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><text x="2" y="12">Diagrama de flujo</text></svg>`);
    const saved = await files.save(user.id, "flujo.svg", svg);
    expect(saved).toMatchObject({ kind: "image", mediaType: "image/svg+xml" });
    const said = await read(files, user.id, saved.id);
    expect(said).toContain("Diagrama de flujo");
    expect(said).toContain("El SVG se lee como texto: no se dibuja.");
  });
});

describe("documentos: se lee lo que se pueda y lo demás se dice tal cual", () => {
  it("Word, Excel y PowerPoint nuevos", async () => {
    const { files, user } = await setup();
    const w = await files.save(user.id, "informe.docx", fx.docx(["Informe de avance ñandú", "Segundo párrafo"]));
    expect(w.kind).toBe("word");
    expect(await read(files, user.id, w.id)).toMatch(/Informe de avance ñandú[\s\S]*Segundo párrafo/);

    const x = await files.save(user.id, "horas.xlsx", fx.xlsx([["Día", "Horas"], ["lunes", "8,5"]]));
    expect(x.kind).toBe("sheet");
    expect(await read(files, user.id, x.id)).toMatch(/# Horas\nDía\tHoras\nlunes\t8,5/);

    const p = await files.save(user.id, "avance.pptx", fx.pptx([["Título del tablero", "Cifras de mayo"], ["Cierre"]], "Mencionar el riesgo"));
    expect(p.kind).toBe("slides");
    const said = await read(files, user.id, p.id);
    expect(said).toMatch(/# Diapositiva 1\nTítulo del tablero\nCifras de mayo\nNotas: Mencionar el riesgo[\s\S]*# Diapositiva 2\nCierre/);
    expect(said).toContain("imagen(es) o gráfico(s) de las diapositivas no se leyeron");
  });

  it("Word, Excel y PowerPoint antiguos (OLE)", async () => {
    const { files, user } = await setup();
    const d = await files.save(user.id, "viejo.doc", fx.doc("Acta de reunión\r", "Compromisos ñandú\r"));
    expect(d.kind).toBe("word");
    expect(await read(files, user.id, d.id)).toMatch(/Acta de reunión\nCompromisos ñandú/);

    const x = await files.save(user.id, "viejo.xls", fx.fixture("tabla.xls"));
    expect(x.kind).toBe("sheet");
    const said = await read(files, user.id, x.id);
    expect(said).toMatch(/# Horas\nDía\tHoras\tNota\nlunes\t8\.5\tPlaneación\nmartes\t8\.5\tDesarrollo ñandú/);
    expect(said).toContain("# Otra\nsegunda hoja");

    const p = await files.save(user.id, "viejo.ppt", fx.ppt("Hoja de ruta", "Siguientes pasos"));
    expect(p.kind).toBe("slides");
    expect(await read(files, user.id, p.id)).toMatch(/# Diapositiva 1\nHoja de ruta\nSiguientes pasos/);
  });

  it("OpenDocument (texto, hoja y presentación), RTF, Pages, Numbers y Keynote", async () => {
    const { files, user } = await setup();
    const odt = await files.save(user.id, "carta.odt", fx.odf("text", `<text:p>Estimada Ana:</text:p><text:p>Va el <text:span>resumen</text:span><text:s text:c="2"/>final.<text:line-break/>Fin</text:p>`));
    expect(odt).toMatchObject({ kind: "doc", mediaType: "application/vnd.oasis.opendocument.text" });
    expect(await read(files, user.id, odt.id)).toMatch(/Estimada Ana:\nVa el resumen {2}final\.\nFin/);

    const ods = await files.save(user.id, "cuentas.ods", fx.odf("spreadsheet", `<table:table table:name="Gastos"><table:table-row><table:table-cell office:value-type="string"><text:p>Concepto</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="12.5"><text:p>12,5</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="900000"><table:table-cell table:number-columns-repeated="1000000"/></table:table-row></table:table>`));
    expect(ods.kind).toBe("sheet");
    expect(await read(files, user.id, ods.id)).toMatch(/# Gastos\nConcepto\t12,5/);

    const odp = await files.save(user.id, "charla.odp", fx.odf("presentation", `<draw:page draw:name="Inicio"><text:p>Bienvenida</text:p></draw:page>`));
    expect(odp.kind).toBe("slides");
    expect(await read(files, user.id, odp.id)).toMatch(/# Inicio\nBienvenida/);

    const rtf = await files.save(user.id, "nota.rtf", Buffer.from(fx.rtf, "latin1"));
    expect(rtf).toMatchObject({ kind: "doc", mediaType: "application/rtf" });
    const said = await read(files, user.id, rtf.id);
    expect(said).toContain("Informe de prueba: mañana a las 3 – con ñandú.");
    expect(said).toContain("Segunda línea");
    expect(said).not.toMatch(/Arial|fonttbl|colortbl|Prueba;/);

    // Apple: el texto va en archivos .iwa que no se leen; sí la vista previa que trae el paquete.
    const jpg = fx.fixture("vista.jpg");
    const pages = await files.save(user.id, "propuesta.pages", fx.iwork({ name: "preview.jpg", bytes: jpg }));
    expect(pages).toMatchObject({ kind: "doc", name: "propuesta.pages" });
    const said2 = await read(files, user.id, pages.id);
    expect(said2).toContain("El texto de Pages está en un formato que no se lee; solo se pudo ver la vista previa del documento.");
    expect(said2).toContain("el modelo no la puede leer");
    // Un proveedor que lee imágenes recibe la vista previa.
    const parts = await describeAttachment({ files, ai: blindAi({ readsNatively: (t) => t === "image/jpeg" }) }, user.id, { id: pages.id, name: "propuesta.pages", mediaType: "x" });
    expect(parts.find((p) => p.type === "file")).toMatchObject({ mediaType: "image/jpeg", filename: "vista-previa.jpg" });
    const key = await files.save(user.id, "charla.key", fx.iwork({ name: "QuickLook/Preview.pdf", bytes: fx.pdfOf("hola") }, { "Index/Slide.iwa": new Uint8Array(4) }));
    expect(key.kind).toBe("slides");
    const numbers = await files.save(user.id, "cuentas.numbers", fx.iwork({ name: "preview.jpg", bytes: jpg }, { "Index/CalculationEngine.iwa": new Uint8Array(4) }));
    expect(numbers.kind).toBe("sheet");
    const bare = await files.save(user.id, "sin-vista.pages", zipSync({ "Index/Document.iwa": new Uint8Array(4) }));
    expect(await read(files, user.id, bare.id)).toContain("el archivo no trae vista previa");
  });

  it("texto, CSV, JSON, Markdown y código; el CSV de Excel en español (Windows-1252, «;») también", async () => {
    const { files, user } = await setup();
    const csv = await files.save(user.id, "ventas.csv", Buffer.from("Región;Total\nCundinamarca;1.200\nBoyacá;300\n", "latin1"));
    expect(csv).toMatchObject({ kind: "text", mediaType: "text/csv" });
    expect((await files.preview(user.id, csv.id)) as { sheets: Array<{ rows: string[][] }> }).toMatchObject({ kind: "sheet", sheets: [{ rows: [["Región", "Total"], ["Cundinamarca", "1.200"], ["Boyacá", "300"]] }] });
    for (const [name, text] of [["datos.json", `{"ok":true,"n":1}`], ["leeme.md", "# Título\n\nTexto"], ["script.py", "def hola():\n    return 'ñ'\n"], ["Main.java", "class Main {}"], ["tarea.ts", "export const x = 1;"]] as const) {
      const f = await files.save(user.id, name, Buffer.from(text));
      expect(f.kind).toBe("text");
      expect(f.name).toBe(name);
      expect(await read(files, user.id, f.id)).toContain(text);
    }
    // UTF-16 con marca de orden de bytes y sin extensión.
    const u16 = await files.save(user.id, "sin-extension", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Texto en UTF-16 ñ", "utf16le")]));
    expect(u16.name).toBe("sin-extension.txt");
    expect(await read(files, user.id, u16.id)).toContain("Texto en UTF-16 ñ");
  });

  it("correos .eml y .msg: encabezados, cuerpo y lista de adjuntos sin abrirlos", async () => {
    const { files, user } = await setup();
    const eml = await files.save(user.id, "revision.eml", Buffer.from(fx.eml));
    expect(eml).toMatchObject({ kind: "email", mediaType: "message/rfc822" });
    const said = await read(files, user.id, eml.id);
    expect(said).toContain("De: María Pérez <maria@ejemplo.test>");
    expect(said).toContain("Asunto: Revisión del informe");
    expect(said).toContain("Hola, adjunto la revisión de hoy. Gracias por el apoyo.");
    expect(said).toContain("Adjuntos del correo, no leídos: informe.pdf (application/pdf).");
    // Sin la extensión también se reconoce por sus encabezados.
    expect((await files.save(user.id, "mensaje-guardado", Buffer.from(fx.eml))).kind).toBe("email");

    const msg = await files.save(user.id, "aviso.msg", fx.msg("Cierre de sprint", "Recuerda registrar las horas.", "Equipo de Datos"));
    expect(msg).toMatchObject({ kind: "email", mediaType: "application/vnd.ms-outlook" });
    const said2 = await read(files, user.id, msg.id);
    expect(said2).toMatch(/De: Equipo de Datos\nFecha: 2026-12-03 14:30\nAsunto: Cierre de sprint\n\nRecuerda registrar las horas\./);
  });

  it("un documento con contraseña o ilegible se guarda y el asistente recibe que no se pudo leer", async () => {
    const { files, user } = await setup();
    // Word moderno con contraseña: contenedor OLE con EncryptedPackage.
    const enc = fx.docx(["x"]);
    void enc;
    const cfb = (await import("cfb")).default;
    const c = cfb.utils.cfb_new();
    cfb.utils.cfb_add(c, "/EncryptedPackage", Buffer.alloc(32));
    cfb.utils.cfb_add(c, "/EncryptionInfo", Buffer.alloc(32));
    const locked = await files.save(user.id, "reservado.docx", Buffer.from(cfb.write(c, { type: "buffer" }) as Uint8Array));
    expect(locked.kind).toBe("word");
    expect(locked.note).toBe(MSG.fileUnseen);

    // Un docx cuyo documento no es XML: el zip es válido, el contenido no se puede leer.
    const broken = await files.save(user.id, "roto.docx", fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("esto no es xml") }));
    expect(broken.note).toBe(MSG.fileUnseen);
    const said = await read(files, user.id, broken.id);
    expect(said).toMatch(/No se pudo leer: el archivo parece dañado o incompleto\. No inventes su contenido\./);
  });
});

describe("audio: se guarda y se transcribe si el servidor puede, y si no se dice (los videos, en video.test.ts)", () => {
  const media: Array<[string, Buffer, string, string]> = [
    ["nota.wav", fx.wav(), "audio", "audio/wav"],
    ["cancion.mp3", fx.fixture("voz.mp3"), "audio", "audio/mpeg"],
    ["voz.ogg", fx.fixture("voz.ogg"), "audio", "audio/ogg"],
    ["voz.m4a", fx.fixture("voz.m4a"), "audio", "audio/mp4"],
    ["dictado.webm", fx.fixture("voz.webm"), "audio", "audio/webm"],
    ["voz.flac", fx.fixture("voz.flac"), "audio", "audio/flac"],
    ["voz.aiff", fx.fixture("voz.aiff"), "audio", "audio/aiff"],
    ["voz.amr", fx.fixture("voz.amr"), "audio", "audio/amr"],
    ["voz.wma", fx.fixture("voz.wma"), "audio", "audio/x-ms-wma"],
  ];
  it.each(media)("%s", async (name, bytes, kind, mediaType) => {
    const { files, user } = await setup();
    const saved = await files.save(user.id, name, bytes);
    expect(saved).toMatchObject({ kind, mediaType, name });
    expect((await files.read(user.id, saved.id))!.bytes.equals(bytes)).toBe(true);
  });

  it("usa el transcriptor del servidor si existe, una sola vez por adjunto; sin transcriptor lo dice", async () => {
    const { files, user } = await setup();
    const saved = await files.save(user.id, "nota.wav", fx.wav());
    const ref = { id: saved.id, name: saved.name, mediaType: saved.mediaType };
    let calls = 0;
    const ai = blindAi({ dictation: "server", transcribe: async () => (calls++, "  hola equipo, cerramos el sprint  ") });
    const parts = await describeAttachment({ files, ai }, user.id, ref);
    expect(parts[0]).toMatchObject({ type: "text" });
    expect((parts[0] as { text: string }).text).toMatch(/<transcripcion>\nhola equipo, cerramos el sprint\n<\/transcripcion>/);
    await describeAttachment({ files, ai }, user.id, ref);
    expect(calls).toBe(1);

    const none = (await describeAttachment({ files, ai: blindAi({ dictation: "browser" }) }, user.id, { ...ref, id: (await files.save(user.id, "otra.wav", fx.wav())).id }))[0];
    expect((none as { text: string }).text).toContain("no tiene transcripción, así que no se pudo escuchar. No inventes su contenido.");

    const other = await files.save(user.id, "reunion.mp3", fx.fixture("voz.mp3"));
    const failing = blindAi({ dictation: "server", transcribe: async () => Promise.reject(new Error("proveedor caído")) });
    const failed = (await describeAttachment({ files, ai: failing }, user.id, { id: other.id, name: other.name, mediaType: other.mediaType }))[0];
    expect((failed as { text: string }).text).toContain("no se pudo transcribir ahora, así que no se pudo escuchar");

    const long = await files.save(user.id, "larga.wav", fx.wav(1));
    const tooBig = await describeAttachment({ files: { ...files, read: async (u: string, id: string) => ({ ...(await files.read(u, id))!, bytes: Buffer.alloc(13 * 1024 * 1024) }) } as Files, ai: blindAi({ dictation: "server", transcribe: async () => "x" }) }, user.id, { id: long.id, name: "larga.wav", mediaType: "audio/wav" });
    expect((tooBig[0] as { text: string }).text).toContain("demasiado largo para transcribirlo");
  });
});

describe("comprimidos: rechazados por su contenido, con la extensión que tengan", () => {
  const archives: Array<[string, Buffer, string]> = [
    ["zip", fx.zip({ "a.txt": strToU8("hola") }), "zip"],
    ["rar", fx.rar, "rar"],
    ["7z", fx.sevenZ, "7z"],
    ["gz", fx.gz("hola"), "gzip"],
    ["tar", fx.tar(), "tar"],
    ["bz2", fx.bz2, "bzip2"],
    ["xz", fx.xz, "xz"],
    ["iso", fx.iso, "iso"],
  ];
  it.each(archives)("un .%s se rechaza con un mensaje claro", async (ext, bytes, label) => {
    const { files, user } = await setup();
    const e = await refused(files.save(user.id, `entrega.${ext}`, bytes));
    expect(e).toMatchObject({ statusCode: 415, message: MSG.fileArchive(`entrega.${ext}`, label) });
    expect(e!.message).toMatch(/comprimido/);
  });

  it.each(archives)("un %s disfrazado de .pdf, .jpg o .docx también", async (_ext, bytes, label) => {
    const { files, user } = await setup();
    for (const disguise of ["pdf", "jpg", "docx", "txt", "xlsx"]) {
      const e = await refused(files.save(user.id, `informe.${disguise}`, bytes));
      expect(e).toMatchObject({ statusCode: 415, message: MSG.fileArchive(`informe.${disguise}`, label, disguise) });
    }
    // Sin extensión alguna.
    expect(await refused(files.save(user.id, "sin-nombre", bytes))).toMatchObject({ statusCode: 415 });
  });

  it("docx, xlsx, pptx, odt, pages, numbers y key son ZIP por dentro y sí se aceptan; se distinguen por contenido", async () => {
    const { files, user } = await setup();
    const docx = fx.docx(["hola"]);
    expect(inspect(docx, "x.zip")).toMatchObject({ ok: true, file: { ext: "docx" } });
    // Un docx que se llama .zip se acepta y su nombre se corrige.
    const saved = await files.save(user.id, "entrega.zip", docx);
    expect(saved).toMatchObject({ kind: "word", name: "entrega.docx" });
    expect(inspect(fx.xlsx([["a"]]), "x")).toMatchObject({ ok: true, file: { ext: "xlsx" } });
    expect(inspect(fx.pptx([["a"]]), "x")).toMatchObject({ ok: true, file: { ext: "pptx" } });
    expect(inspect(fx.odf("text", ""), "x")).toMatchObject({ ok: true, file: { ext: "odt" } });
    // Otros ZIP con partes parecidas pero sin lo propio de un documento (un .jar, un .epub) no engañan.
    expect(inspect(fx.zip({ "META-INF/MANIFEST.MF": strToU8("x"), "A.class": new Uint8Array(4) }), "app.docx")).toMatchObject({ ok: false, why: "archive" });
    expect(inspect(fx.zip({ mimetype: strToU8("application/epub+zip"), "META-INF/container.xml": strToU8("x") }), "libro.epub")).toMatchObject({ ok: false, why: "archive" });
  });

  it("un texto que empieza como una firma («LZIP…») sigue siendo texto", async () => {
    const { files, user } = await setup();
    const saved = await files.save(user.id, "notas.txt", Buffer.from("LZIP es un formato de compresión.\nOtra línea."));
    expect(saved.kind).toBe("text");
  });
});

describe("archivos pesados, dañados o maliciosos: ninguno tumba al servidor", () => {
  it("bomba de descompresión: un docx que declara gigabytes se rechaza sin descomprimir", async () => {
    const { files, user } = await setup();
    const real = fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": new Uint8Array(4 * 1024 * 1024) }); // 4 MB de ceros ≈ 4 KB
    const before = zipLimits.total;
    zipLimits.total = 1024 * 1024;
    onTestFinished(() => void (zipLimits.total = before));
    const e = await refused(files.save(user.id, "enorme.docx", real));
    expect(e).toMatchObject({ statusCode: 413, message: MSG.fileBomb("enorme.docx") });
    // El directorio central miente (declara mucho más de lo que cabe en lo comprimido): se rechaza como dañado.
    const forged = Buffer.from(real);
    const at = forged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), forged.length - 400);
    forged.writeUInt32LE(0x7fffffff, at + 24);
    expect(await refused(files.save(user.id, "mentiroso.docx", forged))).toMatchObject({ statusCode: 422, message: MSG.fileDamaged("mentiroso.docx") });
    // Miles de partes: tampoco.
    const many = fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w/>"), ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`p/${i}.xml`, strToU8("x")])) });
    const keep = zipLimits.entries;
    zipLimits.entries = 10;
    onTestFinished(() => void (zipLimits.entries = keep));
    expect(await refused(files.save(user.id, "partes.docx", many))).toMatchObject({ statusCode: 413 });
  });

  it("imagen con dimensiones absurdas (BMP, TIFF, HEIC y AVIF): se rechaza antes de reservar memoria", async () => {
    const { files, user } = await setup();
    const bmp = Buffer.from(fx.fixture("foto.bmp"));
    bmp.writeInt32LE(40_000, 18);
    bmp.writeInt32LE(40_000, 22);
    expect(await refused(files.save(user.id, "gigante.bmp", bmp))).toMatchObject({ statusCode: 413, message: MSG.fileHeavy("gigante.bmp") });
    const tiff = Buffer.from(fx.fixture("foto.tiff"));
    // El ancho y el alto viven en las entradas 256 y 257 del primer IFD (tipo SHORT, valor en línea).
    const ifd = tiff.readUInt32LE(4);
    for (let i = 0; i < tiff.readUInt16LE(ifd); i++) {
      const e = ifd + 2 + i * 12;
      if ([256, 257].includes(tiff.readUInt16LE(e))) {
        tiff.writeUInt16LE(3, e + 2);
        tiff.writeUInt32LE(60_000, e + 8);
      }
    }
    expect(await refused(files.save(user.id, "enorme.tiff", tiff))).toMatchObject({ statusCode: 413 });
    for (const name of ["foto.heic", "foto.avif"]) {
      const b = Buffer.from(fx.fixture(name));
      const i = b.indexOf("ispe");
      b.writeUInt32BE(30_000, i + 8);
      b.writeUInt32BE(30_000, i + 12);
      expect(await refused(files.save(user.id, name, b))).toMatchObject({ statusCode: 413 });
    }
  });

  it("imágenes truncadas o con basura: mensaje de archivo dañado", async () => {
    const { files, user } = await setup();
    for (const name of ["foto.heic", "foto.avif", "foto.tiff", "foto.bmp"]) {
      const b = fx.fixture(name);
      const e = await refused(files.save(user.id, name, b.subarray(0, Math.min(40, b.length - 1))));
      expect(e, name).toMatchObject({ statusCode: 422 });
      expect(e!.message, name).toMatch(/dañado|no se puede leer/);
    }
    // Basura aleatoria: un binario desconocido no se acepta.
    const noise = Buffer.from(Array.from({ length: 256 }, (_, i) => (i * 37 + 11) & 0xff));
    expect(await refused(files.save(user.id, "ruido.dat", noise))).toMatchObject({ statusCode: 415, message: MSG.fileType });
    // Ejecutables: tampoco.
    expect(await refused(files.save(user.id, "programa.exe", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)])))).toMatchObject({ statusCode: 415 });
    // Vacío.
    expect(await refused(files.save(user.id, "vacio.txt", Buffer.alloc(0)))).toMatchObject({ statusCode: 400, message: MSG.fileMissing });
  });

  it("Word truncado o con cabecera falsa: se rechaza como dañado y no se guarda nada", async () => {
    const { t, files, user } = await setup();
    const docx = fx.docx(["hola"]);
    expect(await refused(files.save(user.id, "cortado.docx", docx.subarray(0, docx.length - 30)))).toMatchObject({ statusCode: 422, message: MSG.fileDamaged("cortado.docx") });
    expect(await refused(files.save(user.id, "falso.docx", Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(100, 9)])))).toMatchObject({ statusCode: 422 });
    expect(await t.store.fileUsage(user.id)).toEqual({ files: 0, bytes: 0 });
  });

  it("XML con entidades externas (XXE): el archivo no lee nada del servidor y se dice que está dañado", async () => {
    const { files, user } = await setup();
    const secret = path.join(mkdtempSync(path.join(tmpdir(), "linky-xxe-")), "secreto.txt");
    onTestFinished(() => rmSync(path.dirname(secret), { recursive: true, force: true }));
    writeFileSync(secret, "CONTENIDO-SECRETO-DEL-SERVIDOR");
    const evil = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY leak SYSTEM "${pathToFileURL(secret).href}">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&leak;</w:t></w:r></w:p></w:body></w:document>`;
    const saved = await files.save(user.id, "xxe.docx", fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8(evil) }));
    const said = await read(files, user.id, saved.id);
    expect(said).not.toContain("CONTENIDO-SECRETO-DEL-SERVIDOR");
    expect(said).toContain("No se pudo leer");
    // Lo mismo en OpenDocument y PowerPoint, que se leen con el lector propio (que nunca resuelve entidades).
    const odt = await files.save(user.id, "xxe.odt", fx.zip({ mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }], "META-INF/manifest.xml": strToU8("<m/>"), "content.xml": strToU8(evil.replace("w:document", "office:document-content").replace(/<w:t>/g, "<text:p>").replace(/<\/w:t>/g, "</text:p>")) }));
    expect(await read(files, user.id, odt.id)).not.toContain("CONTENIDO-SECRETO-DEL-SERVIDOR");
    // El lector propio nunca expande entidades definidas por el archivo («billion laughs»).
    const laughs = `<!DOCTYPE d [<!ENTITY a "AAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><office:document-content xmlns:office="o" xmlns:text="t"><office:body><text:p>&b;</text:p></office:body></office:document-content>`;
    const bomb = await files.save(user.id, "risa.odt", fx.zip({ mimetype: [strToU8("application/vnd.oasis.opendocument.text"), { level: 0 }], "META-INF/manifest.xml": strToU8("<m/>"), "content.xml": strToU8(laughs) }));
    expect((await read(files, user.id, bomb.id)).length).toBeLessThan(2000);
  });

  it("el hilo de proceso muere si se cuelga o se queda sin memoria, y el servidor sigue", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "linky-hilo-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const entry = (name: string, body: string) => {
      const file = path.join(dir, name);
      writeFileSync(file, `import { parentPort } from "node:worker_threads";\n${body}`);
      return pathToFileURL(file);
    };
    const iso = createIsolate({ concurrency: 1 });
    const hang = entry("cuelga.mjs", "for (;;) {}");
    await expect(iso.run({ bytes: new Uint8Array(4) }, { entry: hang, timeoutMs: 300 })).rejects.toMatchObject({ reason: "timeout" });
    const hog = entry("memoria.mjs", "const a = []; for (;;) a.push(new Array(1e6).fill(Math.random()));");
    await expect(iso.run({ bytes: new Uint8Array(4) }, { entry: hog, memoryMb: 48, timeoutMs: 20_000 })).rejects.toBeInstanceOf(IsolateError);
    const dies = entry("muere.mjs", "process.exit(3);");
    await expect(iso.run({ bytes: new Uint8Array(4) }, { entry: dies })).rejects.toMatchObject({ reason: "crash" });
    // Después de tres hilos muertos, el siguiente trabajo sale bien (los hilos no se acumulan).
    const fine = entry("bien.mjs", "parentPort.postMessage({ ok: true });");
    await expect(iso.run({ bytes: new Uint8Array(4) }, { entry: fine })).resolves.toEqual({ ok: true });
  }, 60_000);

  it("un archivo que cuelga el proceso responde con «demasiado pesado» y el siguiente adjunto se guarda normal", async () => {
    const { files, user } = await setup({ isolate: { timeoutMs: 1 } });
    // Con 1 ms de plazo ni siquiera arranca el hilo: la conversión se corta y la persona recibe el mensaje.
    expect(await refused(files.save(user.id, "foto.heic", fx.fixture("foto.heic")))).toMatchObject({ statusCode: 413, message: MSG.fileHeavy("foto.heic") });
    expect((await files.save(user.id, "foto.png", fx.fixture("foto.png"))).kind).toBe("image");
  });

  it("los adjuntos convertidos siguen cifrados en disco", async () => {
    const { t, files, user } = await setup();
    const saved = await files.save(user.id, "foto.heic", fx.fixture("foto.heic"));
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = path.join(t.dir, "files");
    const blob = readdirSync(dir).flatMap((d) => readdirSync(path.join(dir, d)).map((f) => path.join(dir, d, f)));
    expect(blob).toHaveLength(1);
    expect(isJpeg(readFileSync(blob[0]))).toBe(false);
    expect(isJpeg((await files.read(user.id, saved.id))!.bytes)).toBe(true);
  });
});
