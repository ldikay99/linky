/**
 * Un archivo de Drive en el chat: hallarlo por su ruta, traerlo a la conversación, cambiarlo y dejarlo en el mismo archivo. El
 * Puente.gs real en el Apps Script simulado; nada llega a Google y ninguna prueba llama a una IA.
 */
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { runDocumentTool } from "../server/documents/index.js";
import { readXlsx } from "../server/files/extract/office.js";
import { createFiles } from "../server/files/files.js";
import { applyGoogle, googleCard, runGoogleTool } from "../server/linky/googleTools.js";
import { askReason } from "../server/linky/permissions.js";
import { runSheetTool } from "../server/linky/sheetTools.js";
import type { Google } from "../server/puente/index.js";
import { seenOutside } from "../shared/puente.js";
import type { Work } from "../server/work/index.js";
import { pdfOf } from "./archivos-fixtures.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { LINKY, startGoogleApps, withMinutes } from "./e2e/googleApps.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

vi.setConfig({ testTimeout: 240_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana.archivos@empresa.co";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const AREA = "1CarpetaDelAreaCorePositiva0123456789abcd";
const DIA = "1CarpetaDelDiaDeEntrega0123456789abcdefgh";
const ANTES = "1CarpetaDelDiaAnterior0123456789abcdefghi";
const WORD = "1ArchivoWordDeLaEntrega0123456789abcdefgh";
const VIEJO = "1ArchivoWordDelDiaAnterior0123456789abcde";
const GDOC = "1DocumentoDeGoogleDelArea0123456789abcdef";
const link = (id: string) => `https://drive.google.com/open?id=${id}`;

// Un Word que no hizo Linky: se cambia en su sitio, como el de cualquier persona.
const WORD_BYTES = readFileSync(new URL("./fixtures/ajenos/contrato.docx", import.meta.url));
const textOf = (b64: string) => strFromU8(unzipSync(Buffer.from(b64, "base64"))["word/document.xml"]);

async function setup(backend: (typeof BACKENDS)[number]) {
  let google!: Google;
  let work!: Work;
  const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY }, FAST, true, {
    onRoutes: (r) => {
      google = r.google;
      work = r.work;
    },
    puente: { waitMs: 20_000, lapsPerMinute: 100_000 },
  });
  const g = await startGoogleApps(() => a.app, { linky: LINKY, direct: true });
  cleanup.push(g.close);
  const bytes = WORD_BYTES.toString("base64");
  await g.item({ id: AREA, title: "416 - Core Positiva", folder: true });
  await g.item({ id: ANTES, title: "20261220", folder: true, parents: [AREA] });
  await g.item({ id: DIA, title: "20261221", folder: true, parents: [AREA] });
  await g.item({ id: VIEJO, title: "archivo.docx", mime: DOCX, parents: [ANTES], bytes });
  await g.item({ id: WORD, title: "archivo.docx", mime: DOCX, parents: [DIA], bytes });
  await g.item({ id: GDOC, title: "Notas del área", doc: "Notas", parents: [AREA], office: pdfOf("Notas del comite").toString("base64") });
  const admin = await bootstrapAdmin(a);
  expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
  const { browser, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.41");
  expect(await g.open(ANA, String((await browser.req("POST", "/api/connectors/google/puente/start")).body.url))).toMatch(/^Listo/);
  const me = (await a.store.userById(user.id))!;
  const files = createFiles(a.t.dir, a.t.keys, a.store);
  const ctx = { user: me, work, files, ws: a.workspaces.forUser(me), conversationId: await a.store.createConversation(me.id, "Chat") };
  const minutes = <T>(w: Promise<T>) => withMinutes(g, ANA, w);
  const call = async (name: string, input: Record<string, unknown>) => minutes(runGoogleTool(name, input, ctx));
  const json = async (name: string, input: Record<string, unknown>) => {
    const r = await call(name, input);
    expect(r.ok, r.text).toBe(true);
    return JSON.parse(r.text);
  };
  const change = async (id: string, cell: string) => {
    const r = await runDocumentTool("documento_cambiar", { id, cambios: [{ accion: "celdas", en: "t1", valores: { C2: cell } }] }, ctx);
    expect(r.ok, r.text).toBe(true);
    return JSON.parse(r.text).id as string;
  };
  return { a, g, ctx, google: () => google, minutes, call, json, change, bytes };
}

describe.each(BACKENDS)("archivos de Drive en el chat (%s)", (backend) => {
  it("halla por ruta y en subcarpetas, sin importar tildes, mayúsculas ni separadores; si no está, dice qué hay", async () => {
    const s = await setup(backend);
    for (const nombre of ["416 - Core Positiva\\20261221\\archivo.docx", "416-core positiva / 20261221 / ARCHIVO", "Core Positiva > 20261221 > Árchivo.docx"]) {
      const r = await s.json("drive_archivo", { nombre });
      expect(r.archivos, nombre).toEqual([expect.objectContaining({ id: WORD, ruta: "416 - Core Positiva / 20261221" })]);
    }
    // Una parte que no está justo debajo se busca más adentro.
    expect((await s.json("drive_archivo", { nombre: "416 - Core Positiva\\archivo.docx" })).archivos.map((x: { id: string }) => x.id).sort()).toEqual([VIEJO, WORD].sort());
    expect((await s.json("drive_archivo", { nombre: "archivo.docx", carpeta: link(AREA) })).archivos).toHaveLength(2);
    expect(await s.json("drive_archivo", { nombre: "416 - Core Positiva\\20261221\\otro.docx" })).toMatchObject({ archivos: [], noEncontrado: "otro.docx", loQueHay: ["archivo.docx"] });
  });

  it("lo trae, se lee y se cambia, y la versión nueva queda en el mismo archivo; se puede repetir y renombrar", async () => {
    const s = await setup(backend);
    const traido = await s.json("drive_traer", { enlace: link(WORD) });
    expect(traido).toMatchObject({ nombre: "archivo.docx", carpeta: "416 - Core Positiva / 20261221" });
    const leido = await runDocumentTool("documento_leer", { id: traido.id }, s.ctx);
    expect(leido.text).toContain("Contrato de servicios");

    const v2 = await s.change(traido.id, "1601");
    // Aunque se nombre la primera, va la última.
    const input = { accion: "reemplazar", archivo_id: traido.id };
    const card = await s.minutes(googleCard("drive_hacer", input, s.ctx));
    expect(card, JSON.stringify(card)).toMatchObject({ title: "Hacer en Drive", summary: [expect.stringMatching(/^Reemplazar el contenido de «archivo\.docx», en la carpeta «416 - Core Positiva \/ 20261221», con «archivo v2\.docx»/), expect.stringMatching(/versión anterior/)], backing: { ask: "Cambia archivos de tu Drive." } });
    expect(textOf((await s.g.content({ id: WORD })).bytes!)).not.toContain("1601");
    const done = await s.minutes(applyGoogle("drive_hacer", { ...input, shownPreview: card.shown }, s.ctx));
    expect(done.ok, done.text).toBe(true);
    const now = await s.g.content({ id: WORD });
    expect(textOf(now.bytes!)).toContain("1601");
    expect(now.previous).toEqual([s.bytes]);
    expect((await s.g.look({ id: WORD })).title).toBe("archivo.docx");
    // El otro archivo del mismo nombre no se tocó.
    expect((await s.g.content({ id: VIEJO })).bytes).toBe(s.bytes);

    // Otro cambio sobre lo que Linky subió, con nombre nuevo.
    const again = { accion: "reemplazar", archivo_id: await s.change(v2, "1702"), nombre: "Acta final" };
    const second = await s.minutes(googleCard("drive_hacer", again, s.ctx));
    expect(second.summary[0]).toMatch(/y renombrarlo como «Acta final\.docx»$/);
    expect((await s.minutes(applyGoogle("drive_hacer", { ...again, shownPreview: second.shown }, s.ctx))).ok).toBe(true);
    expect(textOf((await s.g.content({ id: WORD })).bytes!)).toContain("1702");
    expect((await s.g.look({ id: WORD })).title).toBe("Acta final.docx");
  });

  it("si cambió en Drive desde que se leyó, no lo pisa: ni al pedir la tarjeta ni con la tarjeta ya mostrada", async () => {
    const s = await setup(backend);
    const traido = await s.json("drive_traer", { enlace: link(WORD) });
    const input = { accion: "reemplazar", archivo_id: await s.change(traido.id, "1601") };
    const card = await s.minutes(googleCard("drive_hacer", input, s.ctx));
    expect(card.shown, card.blocked).toBeTruthy();
    const ajeno = Buffer.concat([WORD_BYTES, Buffer.from("x")]).toString("base64");
    const otraVez = () => s.g.item({ id: WORD, title: "archivo.docx", mime: DOCX, parents: [DIA], bytes: ajeno });
    await otraVez();
    const done = await s.minutes(applyGoogle("drive_hacer", { ...input, shownPreview: card.shown }, s.ctx));
    expect(done.ok).toBe(false);
    expect(done.text).toMatch(/cambió en Drive/);
    expect((await s.minutes(googleCard("drive_hacer", input, s.ctx))).blocked).toMatch(/cambió en Drive desde que se trajo/);
    expect((await s.g.content({ id: WORD })).bytes).toBe(ajeno);
  });

  it("pregunta en cualquier modo si el archivo no se trajo aquí o si lo ve gente de fuera", async () => {
    const s = await setup(backend);
    const traido = await s.json("drive_traer", { enlace: link(WORD) });
    const v2 = await s.change(traido.id, "1601");
    // Con el enlace de otro archivo, aunque el contenido salga de uno que sí se trajo.
    const otro = await s.minutes(googleCard("drive_hacer", { accion: "reemplazar", archivo: link(VIEJO), archivo_id: v2 }, s.ctx));
    expect(otro.backing).toEqual({ ask: expect.stringMatching(/no se trajo a esta conversación/), always: true });
    await s.g.item({ id: WORD, title: "archivo.docx", mime: DOCX, parents: [DIA], bytes: s.bytes, owner: "alguien@otra-empresa.co" });
    const fuera = await s.minutes(googleCard("drive_hacer", { accion: "reemplazar", archivo_id: v2 }, s.ctx));
    expect(fuera.backing).toEqual({ ask: expect.stringMatching(/gente de fuera/), always: true });
    expect(fuera.summary.join(" ")).toMatch(/Lo puede ver gente de fuera de tu empresa/);

    // Subir, copiar y mover: según quién ve la carpeta de destino.
    const subir = { accion: "subir", documento: "archivo", archivo_id: v2, carpeta: link(DIA) };
    expect((await s.minutes(googleCard("drive_hacer", subir, s.ctx))).backing).toEqual({ ask: "Cambia archivos de tu Drive." });
    await s.g.item({ id: ANTES, title: "20261220", folder: true, parents: [AREA], owner: "alguien@otra-empresa.co" });
    for (const input of [{ ...subir, carpeta: link(ANTES) }, { accion: "copiar", archivo: link(VIEJO), nombre: "Copia", carpeta: link(ANTES) }, { accion: "mover", archivo: link(WORD), carpeta: link(ANTES) }, { accion: "copiar", archivo: link(WORD), nombre: "Copia" }]) {
      const card = await s.minutes(googleCard("drive_hacer", input, s.ctx));
      expect(card.blocked, input.accion).toBeFalsy();
      expect(card.backing, JSON.stringify(input)).toEqual({ ask: expect.stringMatching(/gente de fuera/), always: true });
    }
  });

  it("halla el archivo como lo diría la persona: sin tildes, con palabras de más y «2» por «02»; si ninguno calza, los más cercanos", async () => {
    const s = await setup(backend);
    const INFORME = "1InformeDeSeguimientoDelArea0123456789abc", ANEXO = "1AnexoDosDelCronograma0123456789abcdefghi", REVISION = "1RevisionTecnicaDelTablero0123456789abcd";
    await s.g.item({ id: INFORME, title: "Informe_Seguimiento_AREA_Jun2026", doc: "Informe", parents: [DIA] });
    await s.g.item({ id: ANEXO, title: "Anexo 02 - Cronograma definitivo.docx", mime: DOCX, parents: [DIA] });
    await s.g.item({ id: "1AnexoDoceDelCronograma0123456789abcdefgh", title: "Anexo 12 - Cronograma de pagos.docx", mime: DOCX, parents: [DIA] });
    await s.g.item({ id: REVISION, title: "Revisión técnica del año.pdf", mime: "application/pdf", parents: [DIA] });
    const ids = async (nombre: string) => {
      const r = await s.json("drive_archivo", { nombre });
      return { ids: r.archivos.map((x: { id: string }) => x.id), cerca: Boolean(r.parecidos), falta: r.noEncontrado };
    };
    for (const [nombre, id] of [["informe de seguimiento del area jun2026", INFORME], ["el anexo 2 cronograma", ANEXO], ["revision tecnica del ano", REVISION], ["REVISIÓN TECNICA", REVISION]]) expect(await ids(nombre), nombre).toEqual({ ids: [id], cerca: false, falta: undefined });
    expect(await ids("informe de seguimiento del area julio")).toEqual({ ids: [INFORME], cerca: true, falta: undefined });
    expect(await ids("factura de energia marzo")).toEqual({ ids: [], cerca: false, falta: "factura de energia marzo" });
  });

  it("«Mi unidad» sirve de lugar: carpeta nueva y subida sin decir dónde, su enlace y una ruta que empieza por ella", async () => {
    const s = await setup(backend);
    const hacer = async (input: Record<string, unknown>) => {
      const card = await s.minutes(googleCard("drive_hacer", input, s.ctx));
      expect(card.blocked, card.blocked).toBeFalsy();
      expect(card.backing).toEqual({ ask: "Cambia archivos de tu Drive." }); // Solo la ve la persona: no es de fuera.
      const r = await s.minutes(applyGoogle("drive_hacer", { ...input, shownPreview: card.shown }, s.ctx));
      expect(r.ok, r.text).toBe(true);
      return { card, ...JSON.parse(r.text) };
    };
    const nueva = await hacer({ accion: "carpeta", nombre: "Pruebas" });
    expect(nueva.card.summary.join(" ")).toMatch(/Pruebas.*Mi unidad/);
    await hacer({ accion: "carpeta", nombre: "Actas", carpeta: "https://drive.google.com/drive/u/0/my-drive" });
    const doc = await s.json("drive_traer", { enlace: link(WORD) });
    await hacer({ accion: "subir", documento: "archivo", archivo_id: doc.id, nombre: "suelto" }); // Sin extensión: la pone Linky.
    const raiz = await s.json("drive_archivo", { nombre: "Mi unidad" });
    expect(raiz).toMatchObject({ nombre: "Mi unidad", carpeta: true });
    expect(raiz.contiene.map((x: { nombre: string }) => x.nombre).sort()).toEqual(["Actas", "Pruebas", "suelto.docx"]);
    expect((await s.json("drive_archivo", { nombre: "20261221" })).archivos).toMatchObject([{ carpeta: true, contiene: [{ nombre: "archivo.docx", carpeta: false, enlace: expect.stringContaining(WORD) }] }]);
    expect((await s.g.children({ id: raiz.id })).map((x) => x.title).sort()).toEqual(["Actas", "Pruebas", "suelto.docx"]);
    await hacer({ accion: "mover", archivo: (await s.json("drive_archivo", { nombre: "Mi unidad / suelto.docx" })).archivos[0].enlace, carpeta: nueva.enlace });
    expect((await s.json("drive_archivo", { nombre: "Mi unidad/Pruebas/suelto" })).archivos).toMatchObject([{ nombre: "suelto.docx", ruta: "Mi unidad / Pruebas" }]);
  });

  it("quién es de fuera: otro dominio, cualquiera con el enlace o no saberlo", () => {
    expect(seenOutside(["ana@empresa.co", "EMPRESA.co"], "luis@empresa.co")).toBe(false);
    for (const acceso of [["ana@empresa.co", "x@otra.co"], ["*"], ["otra.co"], ["x@noempresa.co"], undefined]) expect(seenOutside(acceso, "luis@empresa.co"), String(acceso)).toBe(true);
    expect(seenOutside([], "")).toBe(true);
  });

  it("un Doc de Google llega en PDF y su original no se reemplaza; un comprimido no entra", async () => {
    const s = await setup(backend);
    const traido = await s.json("drive_traer", { enlace: link(GDOC) });
    expect(traido).toMatchObject({ nombre: "Notas del área.pdf", deGoogle: expect.stringMatching(/PDF/) });
    const card = await s.minutes(googleCard("drive_hacer", { accion: "reemplazar", archivo_id: traido.id }, s.ctx));
    expect(card.blocked).toMatch(/documento de Google/);
    const zip = "1ComprimidoDeLaEntrega0123456789abcdefghi";
    await s.g.item({ id: zip, title: "todo.zip", mime: "application/zip", parents: [DIA], bytes: Buffer.from([0x50, 0x4b, 5, 6, ...Array(18).fill(0)]).toString("base64") });
    const no = await s.call("drive_traer", { enlace: link(zip) });
    expect(no).toMatchObject({ ok: false, text: expect.stringMatching(/comprimido|zip/i) });
  });

  it("con el enlace basta para cambiar una hoja; de otra persona, dice de quién es y pregunta; de solo lectura o protegida, lo dice antes de la tarjeta", async () => {
    const s = await setup(backend);
    const sheets = s.google().sheets;
    const ctx = { ...s.ctx, sheets, history: { messages: [], previews: {} } as never };
    const url = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`;
    const data = [["Tarea", "Horas", "Estado"], ["Tablero", 4, "Pendiente"], ["Reporte", 3, "Pendiente"]];
    const hoja = (id: string, title: string, o: object = {}) => s.g.file({ id, title, people: [ANA], sheets: [{ gid: 0, name: "Avance", data, ...(o as { closed?: unknown }).closed ? { closed: (o as { closed: unknown }).closed } : {} }], ...o } as never);
    const MIA = "1HojaPropiaDeAnaSinVincular0123456789abcdefg", DE_LUIS = "1HojaDeLuisConEdicion0123456789abcdefghijkl", VER = "1HojaDeLuisSoloLectura0123456789abcdefghijk", CERRADA = "1HojaDeLuisConCeldas0123456789abcdefghijklm";
    await hoja(MIA, "Avance mío");
    await hoja(DE_LUIS, "Avance de Luis", { owner: "luis@empresa.co" });
    await hoja(VER, "Tablero oficial", { owner: "luis@empresa.co", readers: [ANA] });
    await hoja(CERRADA, "Horas del área", { owner: "luis@empresa.co", closed: [{ at: "A1:C3", open: ["C2:C3"] }, { at: "C3", warn: true }] });
    const put = (id: string, celda: string, valor: unknown) => s.minutes(runSheetTool("hoja_preparar", { hoja: url(id), cambios: [{ celda, valor }] }, ctx));

    // Propia: con el enlace, sin vincularla antes; en Acceso total no pregunta.
    const mia = await put(MIA, "C3", "Terminado");
    expect(mia.ok, mia.text).toBe(true);
    const p = JSON.parse(mia.text);
    expect(p.siempre).toBeUndefined();
    const why = (text: string) => askReason("total", "hoja_aplicar", { messages: [], previews: { hoja_preparar: text } } as never, {});
    expect(await why(mia.text)).toBeNull();
    expect(await s.minutes(sheets.apply(s.ctx.user, p.id, p.snapshotHash))).toMatchObject({ ok: true });
    expect((await s.g.read(MIA, 0)).cells).toMatchObject({ C3: "Terminado", B3: 3 });

    // De otra persona, con edición: se puede, pero dice de quién es y pregunta en cualquier modo.
    const luis = await put(DE_LUIS, "B3", 5);
    expect(luis.ok, luis.text).toBe(true);
    expect(JSON.parse(luis.text).mostrarAlUsuario).toContainEqual(expect.stringMatching(/La hoja es de luis@empresa\.co/));
    expect(await why(luis.text)).toMatch(/es de luis@empresa\.co/);

    // Solo lectura: se lee, pero no se propone el cambio; se dice de quién es.
    expect((await s.minutes(runSheetTool("hoja_leer", { hoja: url(VER) }, ctx))).text).toContain("Tablero");
    expect(await put(VER, "B3", 5)).toMatchObject({ ok: false, text: expect.stringMatching(/Puedes ver «Tablero oficial», pero no editarlo: es de luis@empresa\.co\. Pide permiso de edición/) });

    // Celdas que el dueño protegió: no; las que dejó libres, sí.
    expect(await put(CERRADA, "B3", 5)).toMatchObject({ ok: false, text: expect.stringMatching(/la celda B3 está protegida.*luis@empresa\.co/) });
    expect((await put(CERRADA, "C3", "Listo")).ok).toBe(true);

    // Lo mismo con archivos y carpetas: qué se puede y de quién es, y sin tarjeta para lo que Google no dejaría.
    expect(await s.json("drive_archivo", { enlace: url(VER) })).toMatchObject({ acceso: "solo lectura", deQuien: "es de luis@empresa.co" });
    expect(await s.json("drive_archivo", { enlace: url(MIA) })).toMatchObject({ acceso: "puede editar", deQuien: "de la persona" });
    const AJENA = "1CarpetaDeLuisSoloLectura0123456789abcdefg";
    await s.g.item({ id: AJENA, title: "Oficiales", folder: true, owner: "luis@empresa.co", readers: [ANA] });
    const card = (input: Record<string, unknown>) => s.minutes(googleCard("drive_hacer", input, s.ctx));
    expect((await card({ accion: "renombrar", archivo: url(VER), nombre: "Otro" })).blocked).toMatch(/pero no renombrarlo: es de luis/);
    expect((await card({ accion: "mover", archivo: url(MIA), carpeta: link(AJENA) })).blocked).toMatch(/«Oficiales», pero no agregarle archivos/);
    expect((await card({ accion: "carpeta", carpeta: link(AJENA), nombre: "Nueva" })).blocked).toMatch(/no agregarle archivos/);
    expect((await card({ accion: "renombrar", archivo: url(DE_LUIS), nombre: "Otro" })).backing).toMatchObject({ always: true });
    expect((await card({ accion: "renombrar", archivo: url(MIA), nombre: "Otro" })).backing?.always).toBeFalsy();
  });

  it("una hoja de Google llega como Excel con los valores de cada pestaña", async () => {
    const s = await setup(backend);
    const id = "1HojaDeGoogleDelPlanDelArea0123456789abcdef";
    const largo = "Plan de trabajo del área de datos";
    await s.g.file({ id, title: "Plan del área", people: [ANA], sheets: [
      { gid: 0, name: "Avance: 2026/12", data: [["Tarea", "Horas", "Lista"], ["Tablero <A> & \"B\"", 8.5, true], ["", "", ""], ["Acta\u0007 de cierre", 0, false]] },
      { gid: 1, name: `${largo} uno`, data: [["1"]] }, { gid: 2, name: `${largo} dos`, data: [] },
    ] });
    const r = await s.json("drive_traer", { enlace: `https://docs.google.com/spreadsheets/d/${id}/edit` });
    expect(r).toMatchObject({ nombre: "Plan del área.xlsx", deGoogle: expect.stringMatching(/Excel/) });
    expect(r.incompleto).toBeUndefined();
    const { contenido } = await s.minutes(s.ctx.work.automations.google()!.work.drive().download(s.ctx.user, id));
    const bytes = Buffer.from(contenido, "base64");
    expect(strFromU8(unzipSync(bytes)["xl/workbook.xml"]).match(/sheet name="[^"]*"/g)).toEqual(["Avance  2026 12", largo.slice(0, 31), `${largo.slice(0, 27)} 2`].map((x) => `sheet name="${x}"`));
    const { sheets } = await readXlsx(bytes);
    expect(sheets!.map((x) => x.rows)).toEqual([[["Tarea", "Horas", "Lista"], ['Tablero <A> & "B"', "8.5", "true"], ["", "", ""], ["Acta de cierre", "0", "false"]], [["1"]], []]);

    // No cabe entera: la grande se recorta y se dice; la pequeña, aunque va después, llega completa.
    const grande = "1HojaDeGoogleMuyGrandeDelArea0123456789abcd";
    await s.g.file({ id: grande, title: "Grande", people: [ANA], sheets: [{ gid: 0, name: "Todo", data: [["inicio"]], maxRows: 300_010 }, { gid: 1, name: "Chica", data: [["a", "b"], ["c", "d"]] }] });
    await s.g.put(grande, 0, "A300001", "fin");
    const g = await s.json("drive_traer", { enlace: `https://docs.google.com/spreadsheets/d/${grande}/edit` });
    expect(g.incompleto).toMatch(/pestañas más grandes/);
    const cortada = await s.minutes(s.ctx.work.automations.google()!.work.drive().download(s.ctx.user, grande));
    const xml = unzipSync(Buffer.from(cortada.contenido, "base64"));
    expect(strFromU8(xml["xl/worksheets/sheet1.xml"])).toContain("inicio");
    expect(strFromU8(xml["xl/worksheets/sheet1.xml"])).not.toContain("fin<");
    expect(strFromU8(xml["xl/worksheets/sheet2.xml"]).match(/<c /g)).toHaveLength(4);
  });
});
