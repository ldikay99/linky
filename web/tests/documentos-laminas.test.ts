/**
 * Diapositivas: cada diseño con su contenido dentro de la lámina y sin encimarse, objetos de PowerPoint de verdad (títulos, tablas,
 * gráficas, formas, notas), el PDF lámina por lámina y los avisos de lo que no cabe. Ninguna prueba llama a un modelo.
 */
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { SLIDE_LAYOUTS } from "../shared/documents.js";
import { SLIDE, layoutSlide, parasHeight, type SlideEl } from "../shared/slides.js";
import { buildDocument } from "../server/documents/index.js";
import { encodePng } from "../server/files/extract/images.js";
import { AUTHOR, TODAY } from "./documents-sample.js";
import { DECK, PHOTO } from "./laminas-ejemplo.js";

const photo = Buffer.from(encodePng({ width: 64, height: 40, data: new Uint8ClampedArray(64 * 40 * 4).fill(140) }));
const who = { author: AUTHOR, today: TODAY, image: async (id: string) => (id === PHOTO ? { name: "foto.png", mediaType: "image/png", bytes: photo } : null) };
const deck = (diapositivas: unknown[], more: Record<string, unknown> = {}) => buildDocument({ formato: "pptx", titulo: "Plan comercial", diapositivas, ...more }, who);
const xml = (s: string) => new DOMParser({ onError: (_l: unknown, m: string) => { throw new Error(m); } } as never).parseFromString(s, "text/xml");
const solid = (e: SlideEl) => e.k !== "box" && !(e.k === "image" && e.w > 390 && e.h >= SLIDE.h);
const name = (e: SlideEl) => (e.k === "text" ? `${e.name} «${e.paras[0]?.runs.map((r) => r.t).join("").slice(0, 30)}»` : e.k);

/** Nada se sale de la lámina, ningún texto es más alto que su caja y nada tapa a otra cosa. */
function check(els: SlideEl[]) {
  for (const e of els) {
    expect(e.x >= -0.5 && e.y >= -0.5 && e.x + e.w <= SLIDE.w + 0.5 && e.y + e.h <= SLIDE.h + 0.5, `${name(e)} se sale`).toBe(true);
    if (e.k === "text") expect(parasHeight(e.paras, e.w), `${name(e)} no cabe en su caja`).toBeLessThanOrEqual(e.h + 1);
  }
  const all = els.filter(solid);
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i], all[j]];
      const hit = a.x + 1 < b.x + b.w && b.x + 1 < a.x + a.w && a.y + 1 < b.y + b.h && b.y + 1 < a.y + a.h;
      expect(hit, `${name(a)} tapa ${name(b)}`).toBe(false);
    }
}

describe("cada diseño", () => {
  it("el ejemplo los usa todos", () => expect(new Set(DECK.map((s) => s.diseno ?? "contenido"))).toEqual(new Set(SLIDE_LAYOUTS)));

  it("todo cabe, nada se encima y no hay avisos", async () => {
    const b = await deck(DECK);
    expect(b.notes).toEqual([]);
    expect(b.measure).toEqual({ unidad: "diapositiva", n: DECK.length });
    b.ir.diapositivas.forEach((s, i) => check(layoutSlide(s, b.ir, i).els));
  });

  it("en PowerPoint: un título por lámina en su marcador, objetos nativos, notas y paquete válido", async () => {
    const b = await deck(DECK);
    const files = unzipSync(b.bytes);
    const names = Object.keys(files);
    for (const n of names.filter((x) => /\.(xml|rels)$/.test(x))) xml(strFromU8(files[n]));
    DECK.forEach((s, i) => {
      const x = strFromU8(files[`ppt/slides/slide${i + 1}.xml`]);
      expect(x.match(/<p:ph type="title"\/>/g), `lámina ${i + 1}`).toHaveLength(1);
      const ids = [...x.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size).toBe(ids.length);
      if (s.tabla) expect(x).toContain("<a:tbl>");
      if (s.grafica) expect(x).toContain("<c:chart ");
      if (s.diagrama) expect(x).toContain("<p:grpSp>");
      if (s.imagen) expect(x).toContain("<p:pic>");
      expect(names.includes(`ppt/notesSlides/notesSlide${i + 1}.xml`)).toBe(Boolean(s.notas));
      // Toda relación apunta a algo que está en el paquete.
      for (const m of strFromU8(files[`ppt/slides/_rels/slide${i + 1}.xml.rels`]).matchAll(/Target="([^"]+)"(?! TargetMode)/g)) expect(names).toContain(new URL(m[1], "http://x/ppt/slides/").pathname.slice(1));
    });
    expect(strFromU8(files["ppt/notesSlides/notesSlide3.xml"])).toContain("Detenerse en el salto de marzo");
  });

  it("el PDF sale lámina por lámina, con el mismo número y el texto seleccionable", async () => {
    const b = await deck(DECK, { formato: "pdf" });
    expect(b.measure).toEqual({ unidad: "diapositiva", n: DECK.length });
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: new Uint8Array(b.bytes), useSystemFonts: false, verbosity: 0 }).promise;
    expect(doc.numPages).toBe(DECK.length);
    const page = await doc.getPage(3);
    expect(page.getViewport({ scale: 1 })).toMatchObject({ width: 960, height: 540 });
    expect((await page.getTextContent()).items.map((t) => ("str" in t ? t.str : "")).join(" ")).toContain("Marzo");
    await doc.loadingTask.destroy();
  });

  it("con otro color principal sigue siendo una sola paleta y se lee", async () => {
    const b = await deck(DECK, { colorPrincipal: "amarillo" });
    b.ir.diapositivas.forEach((s, i) => check(layoutSlide(s, b.ir, i).els));
    const cover = layoutSlide(b.ir.diapositivas[0], b.ir, 0);
    expect(cover.bg).toBe("E0B020");
    const title = cover.els.find((e) => e.k === "text" && e.title) as Extract<SlideEl, { k: "text" }>;
    expect(title.paras[0].color).toBe("1B2430");
  });
});

describe("lo que no cabe", () => {
  it("se avisa en qué lámina y cómo arreglarlo, en vez de salirse", async () => {
    const long = "Una explicación larga que nadie va a leer en una pantalla mientras alguien habla, con todos los detalles de cada cosa que pasó. ".repeat(2);
    const b = await deck([{ titulo: "Mucho texto", puntos: Array.from({ length: 9 }, () => long) }, { titulo: "Tabla larga", tabla: { columnas: [{ titulo: "A" }, { titulo: "B" }], filas: Array.from({ length: 18 }, (_, i) => [`Fila ${i}`, "Un texto de varias palabras que ocupa más de un renglón en su columna de la tabla y otro poco más"]) } }]);
    expect(b.notes).toEqual([expect.stringMatching(/^Diapositiva 2: tiene tanto texto que la letra queda en 14 pt/), expect.stringMatching(/^Diapositiva 3: la tabla no cabe \(18 filas\)/)]);
  });

  it("un diseño sin lo que necesita se rechaza diciendo qué falta", async () => {
    for (const [s, re] of [
      [{ diseno: "cifra", titulo: "X" }, /«cifra» lleva sus «cifras»/],
      [{ diseno: "comparacion", titulo: "X" }, /«comparacion» lleva sus «columnas»/],
      [{ diseno: "imagen", titulo: "X" }, /«imagen» lleva la imagen/],
      [{ diseno: "agenda", titulo: "X" }, /la agenda lleva sus temas/],
    ] as const)
      await expect(deck([s])).rejects.toThrow(re);
  });
});

it("a Word y a texto pasa todo lo que dice cada lámina", async () => {
  const b = await deck(DECK, { formato: "txt" });
  const t = b.bytes.toString("utf8").replace(/\s+/g, " ");
  for (const x of ["38 %", "Antes", "Ahora", "Medir antes de cambiar", "Marzo concentra la subida"]) expect(t).toContain(x);
});
