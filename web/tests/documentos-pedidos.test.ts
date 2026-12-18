/**
 * Pedidos de documentos dichos como los dice un modelo: los casos de evals/documentos-casos.ts salen a la primera con el modelo
 * simulado; un sinónimo razonable llega a su campo, un campo sobrante inofensivo se quita con aviso, y lo que no se entiende se
 * rechaza diciendo el campo exacto y sus valores válidos. El tema oscuro y el de vidrio se ven en PDF y HTML, sin desenfoques.
 * Las páginas (.html) se guardan como text/html y clase html.
 */
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { medirDocumentos } from "../evals/documentos.js";
import { buildDocument, contentOf, parseSpec } from "../server/documents/build.js";
import { paletaDe, relaxInput, temaDe } from "../server/documents/lenient.js";
import { createFiles } from "../server/files/files.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import { KeyRing } from "../server/security/crypto.js";
import { closeTestStores, openTestStore } from "./stores.js";

afterAll(closeTestStores);

const meses = ["Ene", "Feb", "Mar"];
const informe = (extra: Record<string, unknown> = {}, bloque: Record<string, unknown> = {}) => ({ formato: "pdf", titulo: "Solicitudes", secciones: [{ titulo: "Trimestre", bloques: [{ tipo: "grafica", grafica: "columnas", categorias: meses, series: [{ nombre: "Atendidas", valores: [10, 12, 15] }], ...bloque }] }], ...extra });
const who = { author: "Ana Prueba", today: "2026-03-02" };

describe("pedidos de documentos a la primera", () => {
  it("los casos del arnés salen sin errores y cada entrega cumple", async () => {
    const medidas = await medirDocumentos();
    expect(medidas.map((m) => ({ caso: m.nombre, errores: m.errores, cumple: m.cumple, mensajes: m.mensajes }))).toEqual(medidas.map((m) => ({ caso: m.nombre, errores: 0, cumple: true, mensajes: [] })));
  }, 120_000);

  it("los sinónimos del aspecto llegan a tema y paleta", () => {
    expect(["glass", "Glassmorphism", "estilo vidrio", "moderno", "cristal"].map(temaDe)).toEqual(["vidrio", "vidrio", "vidrio", "vidrio", "vidrio"]);
    expect(["dark", "modo oscuro", "Noche"].map(temaDe)).toEqual(["oscuro", "oscuro", "oscuro"]);
    expect(["azul", "colores vivos", "corporativa", "gris", "naranja", "suave"].map(paletaDe)).toEqual(["azules", "viva", "sobria", "grises", "calidos", "pastel"]);
    const r = relaxInput(informe({ estilo: "glass", paleta: "azul" }, { unidad: "solicitudes", tipoGrafica: "barras" }));
    expect(r.value).toMatchObject({ tema: "vidrio", paleta: "azules", secciones: [{ bloques: [{ ejeY: "solicitudes", grafica: "columnas" }] }] });
    expect(r.value).not.toHaveProperty("estilo");
    expect(r.notes.join(" ")).toMatch(/estilo: glass.*tema «vidrio».*unidad.*eje Y/);
  });

  it("un campo sobrante inofensivo se quita con aviso; uno con contenido se rechaza con su lugar", () => {
    const notes: string[] = [];
    const spec = parseSpec(informe({ autorizadoPor: "Gerencia" }, { icono: "barras", animacion: true }), notes);
    expect(spec.secciones![0].bloques[0]).not.toHaveProperty("icono");
    expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(/se ignoró «autorizadoPor»/), expect.stringMatching(/se ignoró «icono» en secciones\[1\]\.bloques\[1\]/), expect.stringMatching(/se ignoró «animacion»/)]));
    // Una lista de datos en el lugar equivocado se perdería: no se quita en silencio.
    expect(() => parseSpec(informe({}, { datos: [1, 2, 3] }))).toThrow(/secciones\[1\]\.bloques\[1\]: no lleva «datos»/);
  });

  it("los errores dicen en una vuelta el campo, lo que falta y los valores válidos, en español", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, new KeyRing(randomBytes(32)), t.store);
    const user = await t.store.createUser("Ana Prueba", null, "usuario");
    const ctx: ToolContext = { user, conversationId: await t.store.createConversation(user.id, "Chat"), ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never };
    const r = await runTool("diagrama_crear", { titulo: "Proceso", clase: "piramide" }, ctx);
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/clase: debe ser flujo, carriles, .*arquitectura/);
    expect(r.text).toMatch(/nodos: faltan los nodos: \[\{"id": "a", "texto": "Recibir"\}/);
    expect(r.text).not.toMatch(/expected|Invalid/);
    const bad = await runTool("documento_crear", { formato: "pdf", titulo: "X", secciones: [{ titulo: "A", bloques: [{ tipo: "grafica", grafica: "columnas", categorias: meses }] }] }, ctx);
    expect(bad.text).toMatch(/series: falta \(es obligatorio: una lista/);
  });

  it("un diagrama que en realidad es una gráfica sale como gráfica y lo dice", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, new KeyRing(randomBytes(32)), t.store);
    const user = await t.store.createUser("Ana Prueba", null, "usuario");
    const ctx: ToolContext = { user, conversationId: await t.store.createConversation(user.id, "Chat"), ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never };
    const r = await runTool("diagrama_crear", { titulo: "Por mes", clase: "barras", categorias: meses, series: [{ nombre: "Atendidas", valores: [1, 2, 3] }] }, ctx);
    expect(r.ok).toBe(true);
    const out = JSON.parse(r.text) as { id: string; formato: string; avisos: string[] };
    expect(out.formato).toBe("png");
    expect(out.avisos.join(" ")).toMatch(/se armó como gráfica/);
    const spec = (await files.documentOf(user.id, out.id))!.body.spec as { secciones: Array<{ bloques: Array<{ tipo: string }> }> };
    expect(spec.secciones[0].bloques[0].tipo).toBe("grafica");
  });
});

describe("tema oscuro y de vidrio", () => {
  it("el HTML de vidrio lleva degradado y tarjetas translúcidas, sin desenfoques; las gráficas toman la tinta clara", async () => {
    const b = await buildDocument(informe({ formato: "html", tema: "vidrio" }), who);
    const html = b.bytes.toString("utf8");
    expect(html).toMatch(/linear-gradient\(160deg,#0B1020/);
    expect(html).toMatch(/rgba\(255,255,255,\.10\)/);
    expect(html).not.toMatch(/backdrop-filter|filter:\s*blur/);
    // La cuadrícula y los rótulos de la gráfica ya no son los oscuros del papel blanco.
    expect(html).not.toMatch(/fill="#5B6572"/);
    expect(html).toMatch(/fill="#B4BEDF"/);
  });

  it("el PDF oscuro pinta su fondo; en Word el papel queda blanco y se avisa", async () => {
    const dark = await buildDocument(informe({ tema: "oscuro" }), who);
    const light = await buildDocument(informe(), who);
    expect(dark.ir.tema.tono).toBe("oscuro");
    expect(dark.bytes.length).not.toBe(light.bytes.length);
    expect(contentOf(parseSpec(informe({ tema: "vidrio" })), who).tema).toMatchObject({ tono: "vidrio", paper: "0B1020" });
    const word = await buildDocument(informe({ formato: "docx", tema: "vidrio" }), who);
    expect(word.ir.tema.tono).toBeUndefined();
    expect(word.notes.join(" ")).toMatch(/El tema «vidrio».*se ve en PDF y en página web/);
  });
});

describe("páginas HTML", () => {
  it("se guardan como text/html, clase html; la hecha a mano con desenfoques trae un aviso", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, new KeyRing(randomBytes(32)), t.store);
    const user = await t.store.createUser("Ana Prueba", null, "usuario");
    const up = await files.save(user.id, "subida.html", Buffer.from("<!doctype html><title>Hola</title><p>Hola</p>"));
    expect({ mediaType: up.mediaType, kind: up.kind }).toEqual({ mediaType: "text/html", kind: "html" });
    const ctx: ToolContext = { user, conversationId: await t.store.createConversation(user.id, "Chat"), ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never };
    const blur = ".a{backdrop-filter:blur(14px)}.b{backdrop-filter:blur(18px)}.c{backdrop-filter:blur(22px)}";
    const r = await runTool("archivo_crear", { nombre: "panel.html", contenido: `<!doctype html><style>${blur}</style><div class="a">1</div>` }, ctx);
    const out = JSON.parse(r.text) as { id: string; avisos: string[] };
    const row = (await files.read(user.id, out.id))!.row;
    expect({ mediaType: row.mediaType, kind: row.kind }).toEqual({ mediaType: "text/html", kind: "html" });
    expect(out.avisos.join(" ")).toMatch(/3 desenfoques.*tema «vidrio»/);
    const made = await runTool("documento_crear", informe({ formato: "html" }), ctx);
    const doc = (await files.read(user.id, (JSON.parse(made.text) as { id: string }).id))!.row;
    expect({ mediaType: doc.mediaType, kind: doc.kind }).toEqual({ mediaType: "text/html", kind: "html" });
  });
});
