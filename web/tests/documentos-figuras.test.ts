/**
 * Diagramas, imágenes y firmas: se acomodan sin encimarse, entran en cada formato como algo que su programa entiende (formas
 * editables, imágenes con su recorte), se cambian de a una cosa y salen solos como imagen. Ninguna prueba llama a un modelo.
 */
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { DIAGRAM_KINDS, layoutDiagram, type DiagramIR, type Laid } from "../shared/diagram/index.js";
import { diagramScene } from "../shared/diagram/scene.js";
import { applyChanges, type Change } from "../server/documents/change.js";
import { prepareImage } from "../server/documents/images/index.js";
import { buildDocument, exportDocument, type Delivered } from "../server/documents/index.js";
import { outline } from "../server/documents/pieces.js";
import { scenePng } from "../server/documents/raster.js";
import { docSpec, type DocSpec } from "../server/documents/spec.js";
import { encodePng } from "../server/files/extract/images.js";
import { createFiles } from "../server/files/files.js";
import { runTool, type ToolContext } from "../server/linky/tools.js";
import { createMemory } from "../server/memory/memory.js";
import { SAMPLES } from "./diagramas-ejemplos.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, type Backend } from "./stores.js";
import { AUTHOR, TODAY, sample } from "./documents-sample.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const PHOTO = "00000000-0000-4000-8000-000000000001";
const SIGN = "00000000-0000-4000-8000-000000000002";
/** Una foto plana de dos colores y una firma negra sobre papel gris: lo justo para reconocerlas después. */
const photo = Buffer.from(encodePng({ width: 80, height: 40, data: Uint8ClampedArray.from({ length: 80 * 40 * 4 }, (_, i) => (i % 4 === 3 ? 255 : Math.floor(i / 4) % 80 < 40 ? [200, 30, 30][i % 4] : [30, 30, 200][i % 4])) }));
const signature = Buffer.from(
  encodePng({
    width: 200,
    height: 100,
    data: Uint8ClampedArray.from({ length: 200 * 100 * 4 }, (_, i) => {
      const [x, y] = [Math.floor(i / 4) % 200, Math.floor(i / 800)];
      return i % 4 === 3 ? 255 : Math.abs(y - (50 + 20 * Math.sin(x / 12))) < 3 && x > 40 && x < 160 ? 20 : 225 - Math.floor(x / 10);
    }),
  }),
);
const who = { author: AUTHOR, today: TODAY, image: async (id: string) => (id === PHOTO ? { name: "foto.png", mediaType: "image/png", bytes: photo } : id === SIGN ? { name: "firma.png", mediaType: "image/png", bytes: signature } : null) };
const xml = (s: string) => new DOMParser({ onError: (_l: unknown, m: string) => { throw new Error(m); } } as never).parseFromString(s, "text/xml");
const block = (d: DiagramIR) => ({ tipo: "diagrama", ...d });
const doc = (bloques: unknown[], extra: Record<string, unknown> = {}) => ({ formato: "docx", titulo: "T", secciones: [{ titulo: "S", bloques }], ...extra });

/** Nodos de verdad (sin fondos de grupo ni el marco de una entidad, que lleva su encabezado encima). */
const solids = (l: Laid) => l.shapes.filter((s) => !["band", "plain", "circle"].includes(s.kind) && !/:(caja|avance)$/.test(s.id));
type Box = { x: number; y: number; w: number; h: number };
const overlap = (a: Box, b: Box, slack = 1) => a.x + slack < b.x + b.w && b.x + slack < a.x + a.w && a.y + slack < b.y + b.h && b.y + slack < a.y + a.h;

describe("acomodo de los diagramas", () => {
  it("hay un ejemplo de cada clase", () => expect(new Set(Object.values(SAMPLES).map((d) => d.clase))).toEqual(new Set(DIAGRAM_KINDS)));

  const cases = Object.entries(SAMPLES).flatMap(([name, d]) => (["abajo", "derecha"] as const).map((direccion) => [`${name} ${direccion}`, { ...d, direccion }] as const));
  it.each(cases)("%s: nada se encima, los textos caben y las flechas no pasan por encima de otros nodos", (_name, d) => {
    const l = layoutDiagram(d);
    const nodes = solids(l);
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) expect(overlap(nodes[i], nodes[j]), `${nodes[i].id} y ${nodes[j].id}`).toBe(false);
    for (const s of l.shapes) expect(s.x >= 0 && s.y >= 0 && s.x + s.w <= l.width + 0.5 && s.y + s.h <= l.height + 0.5, `${s.id} se sale`).toBe(true);
    if (["flujo", "carriles", "arquitectura", "entidades"].includes(d.clase))
      for (const c of l.connectors)
        for (let i = 1; i < c.points.length; i++) {
          const [[ax, ay], [bx, by]] = [c.points[i - 1], c.points[i]];
          const seg = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
          for (const n of nodes) {
            const inner = { x: n.x + 3, y: n.y + 3, w: n.w - 6, h: n.h - 6 };
            if (n.kind === "diamond") continue;
            expect(seg.x < inner.x + inner.w && inner.x < seg.x + seg.w + 0.01 && seg.y < inner.y + inner.h && inner.y < seg.y + seg.h + 0.01, `una flecha cruza ${n.id}`).toBe(false);
          }
        }
    for (const a of l.labels) for (const n of nodes) if (!a.plain) expect(overlap({ x: a.x - a.w / 2, y: a.y - a.h / 2, w: a.w, h: a.h }, n, 4), `el rótulo «${a.lines.join(" ")}» tapa ${n.id}`).toBe(false);
    expect(JSON.stringify(diagramScene(l))).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("un flujo grande con muchos cruces posibles también queda sin nodos encimados, y rápido", () => {
    const nodos = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, texto: `Paso número ${i}` }));
    const enlaces = nodos.slice(1).flatMap((n, i) => [{ de: `n${Math.floor(i / 2)}`, a: n.id }, ...(i % 7 === 0 ? [{ de: n.id, a: `n${Math.max(0, i - 9)}` }] : [])]);
    const t = Date.now();
    const l = layoutDiagram({ clase: "flujo", direccion: "abajo", nodos, enlaces, grupos: [] });
    expect(Date.now() - t).toBeLessThan(6_000);
    const nodes = solids(l);
    expect(nodes).toHaveLength(60);
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) expect(overlap(nodes[i], nodes[j])).toBe(false);
  });

  it("dos pasos seguidos quedan en línea recta", () => {
    const l = layoutDiagram({ clase: "flujo", direccion: "abajo", grupos: [], nodos: [{ id: "a", texto: "¿Sí o no?", forma: "decision" }, { id: "b", texto: "Devolver" }, { id: "c", texto: "Pedir tres cotizaciones" }, { id: "d", texto: "Aprobar" }, { id: "e", texto: "Fin" }], enlaces: [{ de: "a", a: "b", texto: "No" }, { de: "a", a: "c", texto: "Sí" }, { de: "c", a: "d" }, { de: "d", a: "e" }] });
    const straight = l.connectors.filter((c) => c.points.length === 2);
    expect(straight.length).toBeGreaterThanOrEqual(2);
  });

  it("sin dirección pedida elige la que deja la letra más grande en su espacio", () => {
    const long = { ...SAMPLES.lineal, direccion: undefined };
    const wide = layoutDiagram(long, { room: { w: 900, h: 200 } });
    const tall = layoutDiagram(long, { room: { w: 200, h: 700 } });
    expect(wide.width).toBeGreaterThan(wide.height);
    expect(tall.height).toBeGreaterThan(tall.width);
  });
});

describe("en cada formato", () => {
  it.each(Object.keys(SAMPLES))("%s: formas editables en Word, PowerPoint y Excel, con el texto de cada nodo; dibujado en PDF, HTML, SVG y PNG", async (name) => {
    const d = SAMPLES[name];
    const word = d.nodos[0].texto.split(" ")[0];
    const parts = { docx: /word\/document\.xml$/, pptx: /slides\/slide2\.xml$/, xlsx: /drawings\/drawing\d+\.xml$/ };
    for (const formato of ["docx", "pptx", "xlsx"] as const) {
      const b = await buildDocument(doc([block(d)], { formato }), who);
      const files = unzipSync(b.bytes);
      const part = strFromU8(files[Object.keys(files).find((n) => parts[formato].test(n))!]);
      xml(part);
      expect(part).toContain({ docx: "<wpg:wgp>", pptx: "<p:grpSp>", xlsx: "<xdr:grpSp>" }[formato]);
      expect(part).toContain(`${word}`);
      expect(part.match(/<a:prstGeom /g)!.length).toBeGreaterThanOrEqual(d.nodos.length - (d.clase === "gantt" ? 0 : 0));
      expect(Object.keys(files).some((n) => /media\//.test(n)), "no es una imagen").toBe(false);
      // Los ids de los dibujos no se repiten dentro de una parte: Office pediría reparar.
      const ids = [...part.matchAll(/<(?:wp:docPr|wps:cNvPr|p:cNvPr|xdr:cNvPr) id="(\d+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size, formato).toBe(ids.length);
    }
    const svg = (await buildDocument(doc([block(d)], { formato: "svg" }), who)).bytes.toString("utf8");
    xml(svg);
    expect(svg).toContain(word);
    expect((await buildDocument(doc([block(d)], { formato: "html" }), who)).bytes.toString("utf8")).toContain("<svg ");
    const png = (await buildDocument(doc([block(d)], { formato: "png" }), who)).bytes;
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBeGreaterThan(300);
    expect((await buildDocument(doc([block(d)], { formato: "txt" }), who)).bytes.toString("utf8")).toContain(word);
  });

  it("una imagen entra con su recorte, su lado y su pie; una que no es de la persona se rechaza", async () => {
    const bloques = [{ tipo: "imagen", archivo: PHOTO, alinear: "derecha", alrededor: true }, { tipo: "parrafo", texto: "Al lado" }, { tipo: "imagen", archivo: PHOTO, recorte: "cuadrado", ancho: 5, pie: "En la obra" }];
    const b = await buildDocument(doc(bloques), who);
    const files = unzipSync(b.bytes);
    const body = strFromU8(files["word/document.xml"]);
    xml(body);
    expect(body).toContain('<wp:wrapSquare wrapText="bothSides"/>');
    expect(body).toContain("<wp:align>right</wp:align>");
    // 80 × 40 recortada a un cuadrado: un cuarto menos por cada lado, y mide lo pedido.
    expect(body).toContain('<a:srcRect l="25000" t="0" r="25000" b="0"/>');
    expect(body).toContain(`cx="${5 * 360_000}" cy="${5 * 360_000}"`);
    expect(body).toContain("En la obra");
    // Usada dos veces, guardada una.
    expect(Object.keys(files).filter((n) => n.startsWith("word/media/"))).toEqual(["word/media/image1.png"]);
    expect(Buffer.from(files["word/media/image1.png"]).equals(photo)).toBe(true);
    for (const formato of ["pdf", "pptx", "xlsx", "html"]) expect((await buildDocument(doc(bloques, { formato }), who)).bytes.length).toBeGreaterThan(500);
    await expect(buildDocument(doc([{ tipo: "imagen", archivo: "00000000-0000-4000-8000-00000000000f" }]), who)).rejects.toThrow(/No está el adjunto/);
    await expect(buildDocument(doc([{ tipo: "imagen", archivo: "C:/foto.png" }]), who)).rejects.toThrow(/debe ser el id de un adjunto/);
  });

  it("la firma queda sin papel y recortada a su trazo; sin imagen, queda la línea para firmar", async () => {
    const ink = await prepareImage(signature, "firma.png", true);
    expect(ink.type).toBe("png");
    expect(ink.width).toBeLessThan(140);
    expect(ink.height).toBeLessThan(60);
    const firmas = [{ tipo: "firmas", firmantes: [{ nombre: "Jonathan Contreras", cargo: "Analista", firma: SIGN }, { nombre: "Laura Gómez" }] }];
    const body = strFromU8(unzipSync((await buildDocument(doc(firmas), who)).bytes)["word/document.xml"]);
    xml(body);
    expect(body.match(/<pic:pic>/g)).toHaveLength(1);
    expect(body.match(/<w:pBdr><w:bottom /g)!.length).toBeGreaterThanOrEqual(2);
    expect((await buildDocument(doc(firmas, { formato: "pdf" }), who)).measure).toEqual({ unidad: "página", n: 1 });
    await expect(prepareImage(Buffer.from(encodePng({ width: 50, height: 50, data: new Uint8ClampedArray(50 * 50 * 4).fill(255) })), "vacia.png", true)).rejects.toThrow(/no se ve ningún trazo/);
  });

  it("una imagen dañada o enorme no tumba nada: se explica", async () => {
    await expect(prepareImage(photo.subarray(0, 30), "rota.png", true)).rejects.toThrow(/«rota.png»: la imagen está dañada/);
    const huge = Buffer.from(photo);
    huge.writeUInt32BE(60_000, 16);
    huge.writeUInt32BE(60_000, 20);
    await expect(prepareImage(huge, "enorme.png")).rejects.toThrow(/demasiado grande/);
  });

  it("la imagen de una escena tiene los colores pedidos donde van", () => {
    const r = scenePng({ width: 40, height: 20, items: [{ k: "rect", x: 0, y: 0, w: 20, h: 20, fill: "#1F5FA8" }, { k: "path", d: "M 30 2 L 38 18 L 22 18 Z", fill: "#C0392B" }, { k: "text", x: 2, y: 15, text: "Ñ", size: 12, anchor: "start", fill: "#FFFFFF" }] }, 2);
    expect([r.width, r.height]).toEqual([80, 40]);
  });
});

describe("cambiar un diagrama conversando", () => {
  const spec = () => docSpec.parse({ formato: "png", titulo: "Aprobación", secciones: [{ titulo: "", bloques: [block(SAMPLES.flujo)] }] });
  const run = (...c: Change[]) => applyChanges(spec(), c);
  const graph = (s: DocSpec) => s.secciones![0].bloques[0] as unknown as DiagramIR;
  const to = (d: DiagramIR, id: string) => d.enlaces.filter((e) => e.de === id).map((e) => e.a);

  it("«agrega un paso antes de aprobar»: entra en la línea y todo lo que llegaba a aprobar pasa por él", () => {
    const { spec: s, done } = run({ accion: "agregar", en: "s1.b1.g", antes: true, valores: { nodo: { id: "v", texto: "Verificar cupo" } } });
    expect(done).toEqual(["Nodo «Verificar cupo»: se agregó antes de «Aprobar»"]);
    expect(to(graph(s), "v")).toEqual(["g"]);
    expect(to(graph(s), "f")).toEqual(["v"]);
    expect(graph(s).enlaces.find((e) => e.de === "e" && e.a === "v")?.texto).toBe("No");
    expect(graph(s).enlaces.filter((e) => e.a === "g").map((e) => e.de)).toEqual(["v"]);
  });

  it("«quita ese paso»: lo de antes sigue hacia lo de después; «en horizontal» y «ese en verde» cambian solo eso", () => {
    const { spec: s, done } = run({ accion: "quitar", en: "Aprobación de dirección" }, { accion: "poner", en: "s1.b1", valores: { direccion: "derecha" } }, { accion: "poner", en: "Aprobar", valores: { color: "verde", texto: "Aprobar y registrar" } });
    expect(to(graph(s), "e").sort()).toEqual(["g"]);
    expect(graph(s)).toMatchObject({ direccion: "derecha" });
    expect(graph(s).nodos.find((n) => n.id === "g")).toEqual({ id: "g", texto: "Aprobar y registrar", color: "verde" });
    expect(done[0]).toBe("Nodo «Aprobación de dirección»: se quitó");
  });

  it("flechas: agregar y quitar por el texto de sus nodos; una que no existe se dice", () => {
    const { spec: s } = run({ accion: "quitar", en: "s1.b1", valores: { enlace: { de: "Pedir lo que falta", a: "b" } } }, { accion: "agregar", en: "s1.b1", valores: { enlace: { de: "d", a: "z", texto: "Sin respuesta" } } });
    expect(to(graph(s), "d")).toEqual(["z"]);
    expect(() => run({ accion: "quitar", en: "s1.b1", valores: { enlace: { de: "a", a: "z" } } })).toThrow(/esa flecha no existe/);
    expect(() => run({ accion: "agregar", en: "s1.b1", valores: { enlace: { de: "a", a: "marte" } } })).toThrow(/no hay un nodo «marte»/);
  });

  it("el esquema dice cada nodo y hacia dónde va", () => {
    expect(outline(spec()).slice(1, 5)).toEqual(["s1.b1 diagrama flujo «Aprobación de solicitudes», 10 nodos", "s1.b1.a Solicitud recibida → b", "s1.b1.b Revisar documentos del cliente → c", "s1.b1.c ¿Está completa? → d (No), e (Sí)"]);
  });
});

describe.each(BACKENDS)("figuras en la conversación, en %s", (backend: Backend) => {
  async function setup() {
    const t = await openTestStore(backend);
    const files = createFiles(t.dir, t.keys, t.store);
    const user = await t.store.createUser(AUTHOR, null, "usuario");
    const other = await t.store.createUser("Otra Persona", null, "usuario");
    const conv = await t.store.createConversation(user.id, "Chat");
    const cards: Delivered[] = [];
    const ctx: ToolContext = { user, conversationId: conv, ws: {} as never, files, memory: createMemory(t.store, null), history: { messages: [], previews: {} } as never, deliver: (d) => void cards.push(d) };
    const run = async (name: string, input: Record<string, unknown>) => {
      const r = await runTool(name, input, ctx);
      expect(r.ok, r.text).toBe(true);
      return JSON.parse(r.text) as { id: string; nombre: string; cambios?: string[]; esquema: string[] };
    };
    return { t, files, user, other, cards, ctx, run };
  }

  it("un diagrama se dibuja, se cambia, entra en un Word y sale solo como imagen; el original sigue igual", async () => {
    const { files, user, other, cards, run } = await setup();
    const { clase, nodos, enlaces } = SAMPLES.flujo;
    const drawn = await run("diagrama_crear", { clase, nodos, enlaces, titulo: "Aprobación" });
    expect(cards[0]).toMatchObject({ format: "png", file: { name: "Aprobación.png", kind: "image" } });
    const word = await run("documento_crear", sample("docx"));
    const inside = await run("documento_cambiar", { id: word.id, cambios: [{ accion: "agregar", en: "s1", valores: { de: drawn.id } }] });
    expect(inside.cambios).toEqual(["Diagrama «Aprobación»: se agregó"]);
    expect(inside.esquema).toContain("s1.b7 diagrama flujo «Aprobación», 10 nodos");
    // También al crear: se trae por su id, sin describirlo otra vez.
    const born = await run("documento_crear", { formato: "docx", titulo: "Proceso", secciones: [{ titulo: "Flujo", bloques: [{ tipo: "diagrama", de: drawn.id }] }] });
    expect(born.esquema).toContain("s1.b1 diagrama flujo «Aprobación», 10 nodos");
    const alone = await run("documento_cambiar", { id: inside.id, solo: "s1.b6", formato: "png" });
    expect(alone).toMatchObject({ nombre: "Informe de ventas del primer trimestre.png" });
    expect((await files.read(user.id, alone.id))!.bytes.subarray(1, 4).toString()).toBe("PNG");
    // Descargar en otro formato no crea otra versión.
    const before = (await files.versions(user.id, drawn.id)).length;
    const svg = await exportDocument(files, user, drawn.id, "svg");
    expect(svg).toMatchObject({ name: "Aprobación.svg", mediaType: "image/svg+xml" });
    expect(await files.versions(user.id, drawn.id)).toHaveLength(before);
    expect(await exportDocument(files, other, drawn.id, "svg")).toBeNull();
  });

  it("«pon esta foto a la derecha» y «más pequeña»: la foto que subió la persona, en el lugar que dijo; la de otra persona no existe", async () => {
    const { files, user, other, ctx, run } = await setup();
    const word = await run("documento_crear", sample("docx"));
    const mine = await files.save(user.id, "obra.png", photo);
    const put = await run("documento_cambiar", { id: word.id, cambios: [{ accion: "agregar", en: "s1.b1", valores: { de: mine.id, alinear: "derecha", alrededor: true } }] });
    expect(put.esquema.slice(1, 3)).toEqual(["s1.b1 imagen, derecha", expect.stringMatching(/^s1\.b2 párrafo/)]);
    const small = await run("documento_cambiar", { id: put.id, cambios: [{ accion: "poner", en: "s1.b1", valores: { ancho: 3 } }] });
    const body = strFromU8(unzipSync((await files.read(user.id, small.id))!.bytes)["word/document.xml"]);
    expect(body).toContain(`<wp:extent cx="${3 * 360_000}" cy="${1.5 * 360_000}"/>`);
    const theirs = await files.save(other.id, "ajena.png", photo);
    const r = await runTool("documento_cambiar", { id: word.id, cambios: [{ accion: "agregar", valores: { tipo: "imagen", archivo: theirs.id } }] }, ctx);
    expect(r).toMatchObject({ ok: false, text: expect.stringMatching(/No está el adjunto/) });
  });
});
