/**
 * Los formatos que Linky también genera y cambia: OpenDocument, TSV, JSON por líneas, JPG, WebP, código con su extensión y correos
 * como borrador; y los de Office anteriores a 2007, que se rehacen en el de hoy. Cada archivo se lee con otro lector distinto del que
 * lo escribió. Ninguna prueba llama a un modelo.
 */
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildDocument, type Delivered } from "../server/documents/index.js";
import { createFiles } from "../server/files/files.js";
import { openEml } from "../server/files/extract/email.js";
import { readOdf } from "../server/files/extract/office.js";
import { fromOdf, toOdf } from "../server/documents/odf/formulas.js";
import { inspect } from "../server/files/sniff.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import { DECK } from "./laminas-ejemplo.js";
import * as fx from "./archivos-fixtures.js";
import { phone, videoOf } from "./video-fixtures.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, type Backend } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const AUTHOR = "Jonathan Contreras";
const who = { author: AUTHOR, today: "2026-12-16", image: async () => ({ name: "foto.png", mediaType: "image/png", bytes: fx.fixture("foto.png") }) };
const TEXT = {
  titulo: "Informe de gestión",
  secciones: [
    { titulo: "Resumen", bloques: [{ tipo: "parrafo", texto: "Se cerraron **412 expedientes** en [el tablero](https://ejemplo.com)." }, { tipo: "lista", items: ["Inventario", "Capacitación"], ordenada: true }] },
    { titulo: "Datos", bloques: [{ tipo: "tabla", columnas: [{ titulo: "Sede" }, { titulo: "Recibidos", formato: "entero" }], filas: [["Norte", 1250], ["Sur", 640]] }, { tipo: "grafica", grafica: "columnas", titulo: "Por sede", categorias: ["Norte", "Sur"], series: [{ nombre: "Recibidos", valores: [1250, 640] }] }] },
  ],
};
const BOOK = {
  titulo: "Gastos",
  hojas: [
    { nombre: "Gastos 2026", columnas: [{ titulo: "Concepto" }, { titulo: "Cantidad", formato: "entero" }, { titulo: "Valor", formato: "moneda" }, { titulo: "Total", formato: "moneda" }, { titulo: "Fecha", formato: "fecha" }], filas: [["Papel", 10, 1200, null, "2026-03-01"], ["=CMD()", 4, 18000, null, "2026-04-15"], ["Total", null, null, null, null]], totales: true, formulas: [{ celda: "D2", formula: "B2*C2" }, { celda: "D3", formula: "B3*C3" }, { celda: "D4", formula: "SUM(D2:D3)" }] },
    { nombre: "Resumen", columnas: [{ titulo: "Dato" }, { titulo: "Valor", formato: "moneda" }], filas: [["Total", null]], formulas: [{ celda: "B2", formula: "'Gastos 2026'!D4" }] },
  ],
};
const parts = (b: Uint8Array) => unzipSync(b);
const xmlOf = (b: Uint8Array, part = "content.xml") => {
  const s = strFromU8(parts(b)[part]);
  // Un analizador estricto: si no es XML bien formado, falla.
  const errors: string[] = [];
  new DOMParser({ onError: (level, msg) => level !== "warning" && errors.push(msg) }).parseFromString(s, "text/xml");
  expect(errors).toEqual([]);
  return s;
};

describe("OpenDocument que se abre en LibreOffice y en Office", () => {
  it("texto, hoja y presentación: paquete válido, sin la herramienta en ningún lado, y lo que dicen vuelve a leerse", async () => {
    for (const [formato, spec, kind] of [["odt", TEXT, "text"], ["ods", BOOK, "spreadsheet"], ["odp", { titulo: "Plan", diapositivas: DECK }, "presentation"]] as const) {
      const b = await buildDocument({ ...spec, formato }, who);
      const z = parts(b.bytes);
      // «mimetype» primero y sin comprimir: así se reconoce sin abrirlo.
      expect(Object.keys(z)[0]).toBe("mimetype");
      expect(b.bytes.subarray(30, 38).toString()).toBe("mimetype");
      expect(b.bytes.readUInt16LE(8)).toBe(0);
      expect(strFromU8(z.mimetype)).toBe(`application/vnd.oasis.opendocument.${kind}`);
      for (const p of ["content.xml", "styles.xml", "meta.xml", "META-INF/manifest.xml"]) xmlOf(b.bytes, p);
      const manifest = strFromU8(z["META-INF/manifest.xml"]);
      for (const name of Object.keys(z).filter((n) => n !== "mimetype" && !n.startsWith("META-INF"))) expect(manifest).toContain(`manifest:full-path="${name}"`);
      for (const [n, v] of Object.entries(z)) if (!/\.(png|jpg)$/.test(n)) expect(strFromU8(v), n).not.toMatch(/linky/i);
      expect(strFromU8(z["meta.xml"])).toContain(`<dc:creator>${AUTHOR}</dc:creator>`);
      expect(inspect(b.bytes, `x.${formato}`)).toMatchObject({ ok: true, file: { ext: formato } });
      const read = readOdf(b.bytes, formato);
      const said = read.text ?? JSON.stringify(read.sheets);
      for (const s of formato === "odt" ? ["412 expedientes", "Capacitación", "Norte"] : formato === "ods" ? ["Papel", "=CMD()", "Resumen"] : ["Plan comercial del segundo trimestre", "El norte crece", "Gracias"]) expect(said, formato).toContain(s);
    }
  });

  it("la hoja: números, moneda y fechas con su tipo; fórmulas que se recalculan; un texto con «=» sigue siendo texto", async () => {
    const c = xmlOf((await buildDocument({ ...BOOK, formato: "ods" }, who)).bytes);
    expect(c).toContain('office:value-type="float" office:value="10"');
    expect(c).toContain('office:value-type="date" office:date-value="2026-03-01"');
    expect(c).toContain(`table:formula="of:=([.B2]*[.C2])"`);
    expect(c).toContain(`table:formula="of:=SUM([.D2:.D3])" office:value-type="float" office:value="84000"`);
    expect(c).toContain(`table:formula="of:=[$'Gastos 2026'.D4]"`);
    expect(c).toMatch(/office:value-type="string"><text:p>=CMD\(\)<\/text:p>/);
    expect(c).not.toMatch(/table:formula="[^"]*CMD/);
    expect(c).toContain("table:database-range");
  });

  it("las fórmulas van y vuelven entre Excel y OpenDocument", () => {
    for (const f of ["SUM(B2:B6)", "IF(A1>0,'Hoja uno'!B2,0)", "ROUND(AVERAGE(Ventas!$B$2:$B$9),2)", 'IF(A1="a,b",1,2)']) expect(fromOdf(toOdf(f)), f).toBe(f);
    expect(toOdf('IF(A1="x,y",B2,C3)')).toBe('of:=IF([.A1]="x,y";[.B2];[.C3])');
    expect(fromOdf("of:=[.A1]+#REF!")).toBeNull();
    expect(fromOdf("of:=['file:///x.ods'#$Hoja.A1]")).toBeNull();
  });
});

async function setup(backend: Backend) {
  const t = await openTestStore(backend);
  const files = createFiles(t.dir, t.keys, t.store);
  const user = await t.store.createUser(AUTHOR, null, "usuario");
  const conv = await t.store.createConversation(user.id, "Chat");
  const cards: Delivered[] = [];
  const ctx: ToolContext = { user, conversationId: conv, ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never, deliver: (d) => void cards.push(d) };
  const run = async (name: string, input: Record<string, unknown>) => {
    const r = await runTool(name, input, ctx);
    return { ...r, json: r.ok ? (JSON.parse(r.text) as Record<string, unknown>) : {} };
  };
  const upload = async (name: string, bytes: Buffer) => {
    const f = await files.save(user.id, name, bytes);
    await t.store.linkFiles(user.id, conv, [f.id]);
    return f.id;
  };
  const bytesOf = async (id: unknown) => (await files.read(user.id, String(id)))!.bytes;
  return { t, files, user, conv, cards, run, upload, bytesOf };
}

describe.each(BACKENDS)("generar y cambiar en %s", (backend) => {
  it("OpenDocument subido: un texto o una celda cambian en su sitio y todo lo demás queda igual, byte por byte", async () => {
    const { run, upload, bytesOf, cards } = await setup(backend);
    const odt = await buildDocument({ ...TEXT, formato: "odt" }, who);
    const id = await upload("informe.odt", odt.bytes);
    const r = await run("documento_cambiar", { id, cambios: [{ accion: "reemplazar", buscar: "412 expedientes", reemplazo: "415 expedientes" }] });
    expect(r.json).toMatchObject({ formato: "odt", nombre: "informe v2.odt", cambios: ["«412 expedientes» → «415 expedientes» (1 vez)"] });
    const after = parts(await bytesOf(r.json.id));
    const before = parts(odt.bytes);
    expect(Object.keys(after)).toEqual(Object.keys(before));
    for (const n of Object.keys(before)) if (n !== "content.xml") expect(Buffer.compare(after[n], before[n]), n).toBe(0);
    // El resto del texto, con su negrita, queda donde estaba.
    const c = strFromU8(after["content.xml"]);
    expect(c.replace("415", "412")).toBe(strFromU8(before["content.xml"]));
    expect(cards.at(-1)).toMatchObject({ format: "odt", version: 2 });

    const ods = await upload("gastos.ods", (await buildDocument({ ...BOOK, formato: "ods" }, who)).bytes);
    const cell = await run("documento_cambiar", { id: ods, cambios: [{ accion: "celdas", en: "Gastos 2026", valores: { B2: 20, A9: "Nueva fila" } }] });
    expect(cell.json.cambios).toEqual(["«Gastos 2026» B2: de 10 a 20", "«Gastos 2026» A9: de nada a Nueva fila"]);
    const x = xmlOf(await bytesOf(cell.json.id));
    // Las fórmulas que dependen de la celda guardan su valor nuevo, también en la otra hoja.
    expect(x).toContain('office:value="24000"><text:p>24000</text:p>');
    expect(x).toMatch(/of:=SUM\(\[\.D2:\.D3\]\)" office:value-type="float" office:value="96000"/);
    expect(x).toMatch(/\[\$'Gastos 2026'\.D4\]" office:value-type="float" office:value="96000"/);
    expect(x).toContain("<text:p>Nueva fila</text:p>");
  });

  it("un cambio de fondo en un OpenDocument, o cualquiera en un Office de antes de 2007, se rehace con su contenido y lo dice", async () => {
    const { run, upload, bytesOf } = await setup(backend);
    const odp = await upload("plan.odp", (await buildDocument({ titulo: "Plan", diapositivas: DECK, formato: "odp" }, who)).bytes);
    const read = await run("documento_leer", { id: odp });
    expect(String(read.json.esquema)).toMatch(/d2 .*Lo que veremos/);
    const slide = await run("documento_cambiar", { id: odp, cambios: [{ accion: "quitar", en: "d2" }] });
    expect(slide.json).toMatchObject({ formato: "odp", nombre: "plan v2.odp", tamano: "12 diapositivas" });
    expect(String((slide.json.avisos as string[]).join(" "))).toMatch(/se rehízo con su contenido.*No se conservan la letra, los colores/);
    expect(readOdf(await bytesOf(slide.json.id), "odp").text).not.toContain("Lo que veremos");

    const doc = await upload("acta.doc", fx.doc("Acta del comité ", "con dos acuerdos"));
    const d = await run("documento_cambiar", { id: doc, cambios: [{ accion: "reemplazar", buscar: "con dos", reemplazo: "con tres" }] });
    expect(d.json).toMatchObject({ formato: "docx", nombre: "acta.docx" });
    expect((d.json.avisos as string[]).join(" ")).toMatch(/es doc, un formato que no se puede escribir: se entrega en docx/);
    expect(strFromU8(parts(await bytesOf(d.json.id))["word/document.xml"])).toContain("con tres acuerdos");
    const xls = await upload("tabla.xls", fx.fixture("tabla.xls"));
    const x = await run("documento_cambiar", { id: xls, formato: "ods" });
    expect(x.json).toMatchObject({ formato: "ods" });
    const ppt = await upload("viejo.ppt", fx.ppt("Balance anual", "Ventas arriba"));
    const p = await run("documento_cambiar", { id: ppt, cambios: [{ accion: "reemplazar", buscar: "arriba", reemplazo: "estables" }] });
    expect(p.json).toMatchObject({ formato: "pptx" });
  });

  it("TSV y JSON por líneas: una tabla por archivo, con lo que dice cada celda", async () => {
    const { run, bytesOf } = await setup(backend);
    const tsv = await run("hoja_crear", { ...BOOK, formato: "tsv" });
    expect((tsv.json.archivos as unknown[]).length).toBe(2);
    expect(strFromU8(await bytesOf(tsv.json.id)).split("\r\n")[2]).toBe("'=CMD()\t4\t18000\t72000\t2026-04-15");
    const jl = await run("hoja_crear", { ...BOOK, formato: "jsonl" });
    const lines = strFromU8(await bytesOf(jl.json.id)).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({ Concepto: "Papel", Cantidad: 10, Valor: 1200, Total: 12000, Fecha: "2026-03-01" });
  });

  it("imágenes en JPG y WebP: las figuras de un documento, y una foto de la persona en otro formato", async () => {
    const { run, upload, bytesOf, cards } = await setup(backend);
    const jpg = await run("diagrama_crear", { formato: "jpg", clase: "flujo", titulo: "Trámite", nodos: [{ id: "a", texto: "Recibir" }, { id: "b", texto: "Archivar" }], enlaces: [{ de: "a", a: "b" }] });
    expect([...(await bytesOf(jpg.json.id)).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const photo = await upload("foto.png", fx.fixture("foto.png"));
    const webp = await run("documento_cambiar", { id: photo, formato: "webp" });
    const b = await bytesOf(webp.json.id);
    expect(strFromU8(b.subarray(8, 12))).toBe("WEBP");
    expect(cards.at(-1)).toMatchObject({ format: "webp", photo: true });
    expect((await run("documento_cambiar", { id: photo, cambios: [{ accion: "reemplazar", buscar: "a", reemplazo: "b" }] })).text).toMatch(/imagen/);
  });

  it("código y texto con su extensión: se guarda como lo escribió, nunca como programa", async () => {
    const { run, bytesOf, cards } = await setup(backend);
    const sql = "SELECT sede, COUNT(*)\nFROM expedientes\nGROUP BY sede;\n";
    const r = await run("archivo_crear", { nombre: "consulta.sql", contenido: sql });
    expect(r.json).toMatchObject({ nombre: "consulta.sql", formato: "sql" });
    expect(strFromU8(await bytesOf(r.json.id))).toBe(sql);
    expect(cards.at(-1)!.file).toMatchObject({ kind: "text", mediaType: "text/plain" });
    const again = await run("documento_cambiar", { id: r.json.id, cambios: [{ accion: "reemplazar", buscar: "sede", reemplazo: "oficina" }] });
    expect(strFromU8(await bytesOf(again.json.id))).toContain("SELECT oficina");
    for (const [nombre, why] of [["arranque.exe", /programa/], ["acceso.lnk", /programa/], ["paquete.zip", /comprimidos/], ["informe.docx", /documento_crear/], ["datos.csv", /hoja_crear/], ["sin-extension", /extensión/]] as const) expect((await run("archivo_crear", { nombre, contenido: "x" })).text, nombre).toMatch(why);
    expect((await run("archivo_crear", { nombre: "malo.json", contenido: "{a:1}" })).text).toMatch(/no es un JSON válido/);
    expect((await run("archivo_crear", { nombre: "eventos.jsonl", contenido: '{"a":1}\n{"a":2}\n' })).ok).toBe(true);
  });

  it("un correo como borrador: se abre en cualquier programa de correo, con sus adjuntos, y nada lo envía", async () => {
    const { run, upload, bytesOf } = await setup(backend);
    const att = await upload("acta.txt", Buffer.from("Acta del comité"));
    const r = await run("correo_crear", { para: ["Ana Pérez <ana@ejemplo.com>", "luis@ejemplo.com"], asunto: "Acta del comité de diciembre", texto: "Hola, Ana:\n\nTe envío el acta con **tres acuerdos**:\n\n- Ampliar el piloto\n- Revisar el inventario\n\nSaludos.", adjuntos: [att] });
    expect(r.json).toMatchObject({ nombre: "Acta del comité de diciembre.eml", formato: "eml" });
    expect(r.json.avisos).toContain("Es un borrador: no se envió. La persona lo descarga, lo abre en su correo, lo revisa y lo envía.");
    const raw = await bytesOf(r.json.id);
    expect(strFromU8(raw)).toMatch(/^X-Unsent: 1\r\n/);
    const m = openEml(raw);
    expect(Object.fromEntries(m.head)).toMatchObject({ Para: "Ana Pérez <ana@ejemplo.com>, luis@ejemplo.com", Asunto: "Acta del comité de diciembre" });
    expect(m.text).toContain("tres acuerdos");
    expect(m.html).toContain("<li>Ampliar el piloto</li>");
    expect(m.files).toEqual([{ name: "acta.txt", type: "text/plain" }]);
    // Un cambio parte del mismo borrador: lo que no se manda queda igual.
    const v2 = await run("correo_crear", { id: r.json.id, asunto: "Acta final" });
    const m2 = openEml(await bytesOf(v2.json.id));
    expect(Object.fromEntries(m2.head)).toMatchObject({ Asunto: "Acta final", Para: "Ana Pérez <ana@ejemplo.com>, luis@ejemplo.com" });
    expect(m2.files).toHaveLength(1);
    expect(v2.json).toMatchObject({ nombre: "Acta del comité de diciembre v2.eml", cambios: ["Cambió el asunto"] });
    // Nada de lo que escribe el modelo abre otro encabezado.
    const bad = await run("correo_crear", { para: ["ana@ejemplo.com\r\nBcc: todos@ejemplo.com"], asunto: "x" });
    expect(bad.text).toMatch(/no es una dirección de correo/);
    const sneaky = await run("correo_crear", { asunto: "Hola\r\nBcc: todos@ejemplo.com", texto: "x" });
    expect(strFromU8(await bytesOf(sneaky.json.id))).not.toMatch(/^Bcc:/m);
    // Uno recibido no se cambia: se arma un borrador nuevo desde él.
    const got = await upload("recibido.eml", Buffer.from(fx.eml));
    const reply = await run("correo_crear", { id: got, para: ["ana@ejemplo.com"] });
    expect(reply.ok).toBe(true);
  });
});

describe("comprimidos y bombas: se siguen rechazando, y el mensaje dice qué hacer", () => {
  it("un comprimido con otra extensión y documentos que por dentro son una bomba (tamaño, cantidad y proporción)", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, t.keys, t.store);
    const user = await t.store.createUser(AUTHOR, null, "usuario");
    const refused = (name: string, b: Buffer) => files.save(user.id, name, b).then(() => null, (e: Error & { statusCode?: number }) => e);
    for (const [name, b] of [["informe.docx", fx.zip({ "nota.txt": strToU8("hola") })], ["foto.jpg", fx.rar], ["datos.ods", fx.sevenZ], ["hoja.xlsx", fx.gz("hola")], ["libro.odt", fx.tar()]] as const) {
      const e = await refused(name, b);
      expect(e?.statusCode, name).toBe(415);
      expect(e?.message, name).toMatch(/es un comprimido .*aunque su nombre diga .*ábrelo y adjunta cada archivo por separado/);
    }
    const zeros = (n: number) => new Uint8Array(n);
    const bombs: Array<[string, Buffer]> = [
      // Proporción: 40 MB de ceros caben en unos 40 KB.
      ["proporcion.docx", fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": zeros(40 * 1024 * 1024) })],
      ["proporcion.ods", fx.zip({ mimetype: [strToU8("application/vnd.oasis.opendocument.spreadsheet"), { level: 0 }], "META-INF/manifest.xml": strToU8("<m/>"), "content.xml": zeros(40 * 1024 * 1024) })],
      // Cantidad: más partes de las que tiene un documento.
      ["partes.pptx", fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "ppt/presentation.xml": strToU8("<p/>"), ...Object.fromEntries(Array.from({ length: 20_001 }, (_, i) => [`ppt/x/${i}.xml`, strToU8("")])) })],
    ];
    for (const [name, b] of bombs) {
      const e = await refused(name, b);
      expect(e?.statusCode, name).toBe(413);
      expect(e?.message, name).toMatch(/ocupa por dentro muchísimo más de lo que pesa.*guárdalo con otro nombre o divídelo, y adjunta esa copia/);
    }
    // Un libro grande de verdad, con datos repetidos, sí pasa.
    const rows = Array.from({ length: 60_000 }, (_, i) => [`Sede ${i % 7}`, String(i), "Activo"]);
    expect(await refused("grande.xlsx", fx.xlsx(rows))).toBeNull();
  }, 60_000);
});

describe("los topes de las bombas y los de los videos no se pisan", () => {
  it("un MP4 de 25 MB entra como video; uno con cajas tocadas nunca llega a la ruta de los documentos", async () => {
    const { run, files, user, upload } = await setup("sqlite");
    // Treinta cuadros con relleno: pesa 25 MB y se comprime muchísimo, como una bomba, pero no es un ZIP.
    const big = await videoOf(30, { pad: 880_000 });
    expect(big.length).toBeGreaterThan(25 * 1024 * 1024);
    const ok = await files.save(user.id, "grabacion.mp4", big);
    expect(ok).toMatchObject({ kind: "video", mediaType: "video/mp4" });
    // Con nombre de documento sigue siendo un video: se mira el contenido.
    const named = await upload("informe.docx", phone());
    expect((await files.read(user.id, named))!.row).toMatchObject({ kind: "video", name: "informe.mp4" });
    for (const [tool, input] of [["documento_cambiar", { id: named, cambios: [{ accion: "reemplazar", buscar: "a", reemplazo: "b" }] }], ["documento_leer", { id: named }], ["documento_cambiar", { id: named, formato: "pdf" }]] as const) expect((await run(tool, input)).ok, tool).toBe(false);
    // Un MP4 con un ZIP pegado al final (un archivo con dos caras) se lee por su comienzo: video, no documento.
    const twoFaced = Buffer.concat([phone(), fx.zip({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w/>") })]);
    expect(inspect(twoFaced, "x.docx")).toMatchObject({ ok: true, file: { kind: "video" } });
    // Cajas con tamaños falsos: el video no se puede comprobar y se rechaza como video, sin abrirlo como otra cosa.
    const broken = Buffer.from(phone());
    const moov = broken.indexOf("moov") - 4;
    broken.writeUInt32BE(0x7fffffff, moov);
    const e = await files.save(user.id, "roto.mp4", broken).then(() => null, (x: Error & { statusCode?: number }) => x);
    expect(e).toMatchObject({ statusCode: 422 });
    expect(e!.message).toMatch(/como video|comprobar/);
    // archivo_crear no escribe un .mp4 con texto adentro.
    expect((await run("archivo_crear", { nombre: "video.mp4", contenido: "x" })).text).toMatch(/no es un archivo de texto/);
  }, 120_000);
});
