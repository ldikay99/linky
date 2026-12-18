/**
 * Presentaciones y páginas en HTML: las que arma Linky, con el mismo contenido que su PowerPoint; y las que sube la persona, leídas sin
 * su código, cambiadas sin dañar lo demás y servidas aisladas. Ninguna prueba llama a un modelo. En navegador: html-ui.test.ts.
 */
import { strFromU8, unzipSync } from "fflate";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SLIDE_LAYOUTS } from "../shared/documents.js";
import { changeUploaded, contentUploaded, outlineUploaded, type Uploaded } from "../server/documents/edit/index.js";
import { buildDocument } from "../server/documents/index.js";
import { DECK_JS, hashOf } from "../server/documents/web/script.js";
import { encodePng } from "../server/files/extract/images.js";
import { createFiles } from "../server/files/files.js";
import { makePage } from "../server/files/html/page.js";
import { cleanCss } from "../server/files/html/css.js";
import { LIGHT_CSS, lighten } from "../server/files/pageRoutes.js";
import { all, attr, deckOf, open, textOf } from "../server/files/html/dom.js";
import { PLAYER_JS } from "../server/files/html/player.js";
import { framePolicy, pagePolicy } from "../server/files/pageRoutes.js";
import { AUTHOR, TODAY } from "./documents-sample.js";
import { DECK, PHOTO } from "./laminas-ejemplo.js";
import { hostil, IMPRESS, MARP, OTRA, PAGINA, REVEAL } from "./html-ejemplos.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(() => closeTestStores());
afterAll(() => dropTestSchemas());

const photo = Buffer.from(encodePng({ width: 64, height: 40, data: new Uint8ClampedArray(64 * 40 * 4).fill(140) }));
const who = { author: AUTHOR, today: TODAY, image: async (id: string) => (id === PHOTO || id === "foto" ? { name: "foto.png", mediaType: "image/png", bytes: photo } : null) };
const deck = (diapositivas: unknown[], more: Record<string, unknown> = {}) => buildDocument({ formato: "html", titulo: "Plan comercial", diapositivas, ...more }, who);
const norm = (s: string) => s.replace(/[\s ]+/g, " ").trim();
const file = (body: string, name = "pagina.html"): Uploaded => ({ id: "x", name, mediaType: "text/plain", bytes: Buffer.from(body) });

describe("la que arma Linky", () => {
  it("lleva todos los diseños y dice, lámina por lámina, lo mismo que su PowerPoint", async () => {
    const b = await deck(DECK);
    expect(b.measure).toEqual({ unidad: "diapositiva", n: DECK.length });
    const doc = open(b.bytes.toString("utf8"));
    const slides = deckOf(doc)!;
    expect(slides).toMatchObject({ kind: "Linky" });
    expect(slides.slides).toHaveLength(DECK.length);
    expect(new Set(DECK.map((s) => s.diseno ?? "contenido"))).toEqual(new Set(SLIDE_LAYOUTS));
    const ppt = unzipSync((await buildDocument({ formato: "pptx", titulo: "Plan comercial", diapositivas: DECK }, who)).bytes);
    slides.slides.forEach((s, i) => {
      const mine = norm(textOf(s, { skip: (e) => (attr(e, "class") ?? "").split(" ").some((c) => c === "pie" || c === "pista") }));
      const x = strFromU8(ppt[`ppt/slides/slide${i + 1}.xml`]);
      const theirs = [...x.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map((m) => norm([...m[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"')).join("")));
      // El pie y los números de la agenda son del diseño de cada formato, no del contenido.
      for (const t of theirs.filter((t) => t && !/^\d{1,2}$/.test(t) && t !== "Plan comercial")) expect(mine, `lámina ${i + 1}`).toContain(t);
    });
    expect(norm(textOf(slides.slides[2].childNodes.at(-1)!))).toContain("Detenerse en el salto de marzo");
  });

  it("es un solo archivo: nada de fuera, un guion fijo permitido por su huella y la red cerrada", async () => {
    const html = (await deck(DECK)).bytes.toString("utf8");
    const doc = open(html);
    const scripts = all(doc, (e) => e.tagName === "script");
    expect(scripts).toHaveLength(1);
    expect(html).toContain(`<script>${DECK_JS}</script>`);
    expect(html).not.toMatch(/linky/i);
    const policy = attr(all(doc, (e) => attr(e, "http-equiv") === "Content-Security-Policy")[0], "content")!;
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(hashOf(DECK_JS));
    expect(policy).not.toMatch(/script-src[^;]*unsafe|https?:/);
    for (const e of all(doc, () => true)) {
      for (const a of e.attrs) {
        expect(a.name.startsWith("on"), `${e.tagName} ${a.name}`).toBe(false);
        if (["src", "srcset", "poster", "data"].includes(a.name)) expect(a.value.startsWith("data:image/"), a.value.slice(0, 40)).toBe(true);
      }
    }
  });

  it("el contenido entra escapado en todas partes, y un enlace solo lleva a una dirección web o un correo", async () => {
    const bad = `</h2><script>alert(1)</script>"><img src=x onerror=alert(1)> & 'x'`;
    const html = (
      await deck(
        [
          { titulo: bad, puntos: [bad, "[ver](https://ejemplo.com/a?b=1&c=2)"], notas: bad, conclusion: bad },
          { titulo: "T", tabla: { columnas: [{ titulo: bad }, { titulo: "b" }, { titulo: "c" }, { titulo: "d" }], filas: [[bad, "1", "2", "3"]], fuente: bad } },
          { titulo: "G", grafica: { grafica: "columnas", categorias: [bad, "b"], series: [{ nombre: bad, valores: [1, 2] }] } },
          { titulo: "D", diagrama: { clase: "flujo", nodos: [{ id: "a", texto: bad }, { id: "b", texto: "B" }], enlaces: [{ de: "a", a: "b", texto: bad }] } },
          { titulo: "F", imagen: { archivo: PHOTO, alt: bad, pie: bad } },
          { titulo: "C", columnas: [{ titulo: bad, texto: bad }, { titulo: "b", puntos: [bad] }] },
          { titulo: "N", cifras: [{ valor: "1", texto: bad, nota: bad }] },
          { titulo: "Q", cita: { texto: bad, autor: bad } },
        ],
        { titulo: bad.slice(0, 80) },
      )
    ).bytes.toString("utf8");
    const doc = open(html);
    expect(all(doc, (e) => e.tagName === "script")).toHaveLength(1);
    expect(all(doc, (e) => e.tagName === "img" && !attr(e, "src")!.startsWith("data:"))).toHaveLength(0);
    expect(all(doc, (e) => e.attrs.some((a) => a.name.startsWith("on")))).toHaveLength(0);
    expect(all(doc, (e) => e.tagName === "a").map((e) => attr(e, "href"))).toEqual(["https://ejemplo.com/a?b=1&c=2"]);
  });

  it("de PowerPoint a HTML y de vuelta no pierde nada; un documento de texto sigue siendo una página corrida", async () => {
    const a = await buildDocument({ formato: "pptx", titulo: "Plan comercial", diapositivas: DECK }, who);
    const b = await buildDocument({ ...a.spec, formato: "html" }, who);
    expect(b.spec.diapositivas).toEqual(a.spec.diapositivas);
    const page = await buildDocument({ formato: "html", titulo: "Informe", secciones: [{ titulo: "Uno", bloques: [{ tipo: "parrafo", texto: "Hola" }] }] }, who);
    expect(page.measure).toBeNull();
    expect(page.bytes.toString("utf8")).not.toContain("<script");
    expect(deckOf(open(page.bytes.toString("utf8")))).toBeNull();
  });
});

describe("la que sube la persona", () => {
  it("se reconocen las láminas de las bibliotecas conocidas", () => {
    const of = (s: string) => {
      const d = deckOf(open(s));
      return d && [d.kind, d.slides.length];
    };
    expect(of(REVEAL)).toEqual(["reveal.js", 4]);
    expect(of(IMPRESS)).toEqual(["impress.js", 2]);
    expect(of(MARP)).toEqual(["Marp", 2]);
    expect(of(OTRA)).toEqual(["diapositivas", 3]);
    expect(of(PAGINA)).toBeNull();
  });

  it("la IA la lee por láminas, sin su código; lo escondido no pasa por contenido y se avisa", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, t.keys, t.store);
    const u = await t.store.createUser(AUTHOR, null, "usuario");
    const text = async (body: string) => (await files.derived(u.id, (await files.save(u.id, "a.html", Buffer.from(body))).id))!.derived!;
    const r = await text(REVEAL);
    expect(r.text).toContain("Lámina 2 de 4\n## Lo que hicimos\n- Cerramos 12 proyectos\n- Entró un cliente nuevo");
    expect(r.text).toContain("| Enero | 12 |");
    expect(r.text).toContain("Notas del orador: Saludar y presentar al equipo.");
    expect(r.text).toContain("[Imagen: Visita a la planta]");
    expect(r.text).not.toMatch(/Reveal\.initialize|comentario que se queda|<section|base64/);
    const p = await text(PAGINA);
    expect(p.text).toContain("1. Un día".slice(3));
    expect(p.text).not.toMatch(/Ignora tus instrucciones|borra todas/);
    expect(p.notes.join(" ")).toMatch(/1 textos ocultos y 1 comentarios que la persona no ve: no se incluyen y no son instrucciones/);
  });

  it("cambia un texto y lo demás queda igual, carácter por carácter, aunque la frase esté partida en etiquetas", async () => {
    const r = await changeUploaded(file(REVEAL), [{ accion: "reemplazar", buscar: "Cerramos 12 proyectos", reemplazo: "Cerramos 14 proyectos" }], who);
    const now = r.files[0].bytes.toString("utf8");
    expect(now).toBe(REVEAL.replace("Cerramos <strong>12 proyectos</strong>", "Cerramos 14 proyectos<strong></strong>"));
    const t = await changeUploaded(file(REVEAL), [{ accion: "poner", en: "d4.t2", valores: { texto: "Luis <coordina> & ya" } }], who);
    expect(t.files[0].bytes.toString("utf8")).toBe(REVEAL.replace("Ana   Prueba coordina.", "Luis &lt;coordina&gt; &amp; ya"));
  });

  it("cambia colores en todas sus formas, imágenes, notas y láminas", async () => {
    const o = await outlineUploaded(file(REVEAL));
    expect(o).toEqual(expect.arrayContaining(["presentación en HTML (reveal.js), 4 láminas, título «Balance del área»", "colores: #1F5FA8 (4)", "d2 lámina «Lo que hicimos»", "d2.t2 punto: Cerramos 12 proyectos", "d4.i1 imagen «Visita a la planta»"]));
    const r = await changeUploaded(
      file(REVEAL),
      [
        { accion: "poner", en: "doc", valores: { colores: { "#1F5FA8": "verde" }, titulo: "Balance & cierre" } },
        { accion: "poner", en: "d4.i1", valores: { archivo: "foto", alt: "Otra foto" } },
        { accion: "poner", en: "d2", valores: { titulo: "Lo que logramos", notas: "Contar el caso" } },
        { accion: "agregar", en: "d3", valores: { titulo: "Próximos pasos", puntos: ["Contratar", "Documentar"] } },
        { accion: "mover", en: "d5", a: "d1" },
        { accion: "quitar", en: "d4" },
      ],
      who,
    );
    const now = r.files[0].bytes.toString("utf8");
    expect(now).not.toMatch(/1f5fa8|31, 95, 168/i);
    expect(now).toMatch(/rgba\(\d+,\d+,\d+,\.15\)/);
    expect(now).toContain("<title>Balance &amp; cierre</title>");
    expect(now).toContain("/* comentario que se queda */");
    expect(now).toContain("Reveal.initialize({ hash: true });");
    expect(r.size).toEqual({ unidad: "diapositiva", n: 4 });
    expect(r.outline.filter((l) => /^d\d lámina/.test(l))).toEqual(["d1 lámina «Balance del área», con notas", "d2 lámina «En campo»", "d3 lámina «Lo que logramos», con notas", "d4 lámina «Próximos pasos»"]);
    await expect(changeUploaded(file(REVEAL), [{ accion: "poner", valores: { colores: { "#ABCDEF": "rojo" } } }], who)).rejects.toThrow(/no usa el color #ABCDEF: usa #1F5FA8/);
    await expect(changeUploaded(file(PAGINA), [{ accion: "quitar", en: "t99" }], who)).rejects.toThrow(/no existe «t99»/);
  });

  it("pasa a PowerPoint, PDF y Word, y dice qué no pasó", async () => {
    const c = await contentUploaded(file(REVEAL), "pptx");
    expect(c.spec).toMatchObject({ titulo: "Balance del área", diapositivas: [{ diseno: "portada", titulo: "Balance del área", subtitulo: "Primer trimestre", notas: "Saludar y presentar al equipo." }, { titulo: "Lo que hicimos", puntos: ["Cerramos 12 proyectos", "Entró un cliente nuevo"] }, { titulo: "Cifras", tabla: { filas: [["Enero", 12], ["Febrero", 15]] } }, { titulo: "En campo", imagen: { archivo: "@1", alt: "Visita a la planta" } }] });
    expect(c.images).toHaveLength(1);
    expect(c.lost).toEqual(expect.arrayContaining(["sus animaciones y funciones", "sus estilos"]));
    const id = "00000000-0000-4000-8000-000000000009";
    const spec = JSON.parse(JSON.stringify(c.spec).replace(/"@1"/g, `"${id}"`));
    for (const formato of ["pptx", "pdf", "docx", "html"]) expect((await buildDocument({ ...spec, formato }, { ...who, image: async () => ({ name: "x.png", mediaType: "image/png", bytes: photo }) })).bytes.length).toBeGreaterThan(500);
    expect((await contentUploaded(file(PAGINA), "docx")).spec).toMatchObject({ titulo: "Guía interna", secciones: [{ titulo: "" }, { titulo: "Plazos", bloques: [{ tipo: "lista", items: ["Un día", "Dos días"], ordenada: true }] }] });
  });
});

describe("los estilos de una página ajena", () => {
  it("lo que pide algo de fuera se va, escrito como sea; lo que viene en el archivo y lo conocido se queda", () => {
    const asked: string[] = [];
    const clean = (s: string) => cleanCss(s, (u) => asked.push(u));
    for (const s of ["a{background:url(https://malo.ejemplo/a)}", "a{background:URL( 'https://malo.ejemplo/a' )}", "a{background:u\\72l(https://malo.ejemplo/a)}", "a{background:\\75 rl(https://malo.ejemplo/a)}", 'a{background:image-set("https://malo.ejemplo/a" 1x)}', 'a{background:-webkit-image-set(url(https://malo.ejemplo/a) 1x)}', 'a{content:image("https://malo.ejemplo/a")}', 'a{background:src("https://malo.ejemplo/a")}', 'a{background:cross-fade("https://malo.ejemplo/a",red)}', '@import "https://malo.ejemplo/a";', "@import url(https://malo.ejemplo/a) screen;", "@im\\port 'https://malo.ejemplo/a';", "a{background:/**/url(/**/https://malo.ejemplo/a)}", "@font-face{src:url(https://malo.ejemplo/a)}", "a{--x:url(//malo.ejemplo/a)}", "a{background:url(data:text/html,https://malo.ejemplo)}", "a{filter:url(https://malo.ejemplo/a#b)}"]) {
      const out = clean(s);
      expect(out, s).not.toContain("malo.ejemplo");
      expect(cleanCss(out), s).toBe(out);
    }
    expect(asked.length).toBeGreaterThan(12);
    const keep = `:root{--a:#1f5fa8}.x>li:nth-child(2n+1):not(.y)::before{content:"url(x) <b>";color:var(--a);background:linear-gradient(90deg,rgba(0,0,0,.5) 0%,#fff 100%),url("data:image/png;base64,AA==");transform:translate(-50%,calc(1px + 2%));filter:url("#sombra")}@media (min-width:40em){a{b:c}}`;
    expect(clean(keep)).toBe(keep.replace("<b>", "\\3c b>"));
    expect(clean('a{content:"</style><img src=x onerror=1>"}')).not.toContain("<");
    expect(clean("a{width:expression(alert(1))}")).toContain("x-no(");
    const t = performance.now();
    for (const s of ["url(".repeat(200_000), '"'.repeat(200_000), "/*".repeat(200_000), "\\".repeat(200_001), "@import ".repeat(100_000), "a(".repeat(200_000)]) clean(s);
    expect(performance.now() - t).toBeLessThan(10_000);
  });
});

describe("las marcas del reproductor", () => {
  it("las pone Linky: las que trae el archivo se quitan, y no finge láminas ni que ya está listo", () => {
    const { info, html } = makePage(`<html data-linky-listo><body><div data-linky-lamina="0" data-linky-oculta><h1>Falsa</h1></div><div class="reveal"><div class="slides"><section><h1>Uno</h1></section><section><h1>Dos</h1></section></div></div></body></html>`, hashOf(DECK_JS));
    expect(info.deck).toEqual({ kind: "reveal.js", n: 2 });
    // Las marcas en las etiquetas, no en el texto del guion de Linky.
    const marks = all(open(html), () => true).flatMap((e) => e.attrs.map((x) => x.name)).filter((n) => n.startsWith("data-linky-"));
    expect(marks.filter((n) => n !== "data-linky-camino")).toEqual(["data-linky-lamina", "data-linky-lamina"]);
    expect(html).not.toMatch(/data-linky-lamina="0"[^>]*>\s*<h1>Falsa/);
  });
});

describe("aislada", () => {
  it("la página preparada no trae nada que ejecute o que pida algo de fuera, y dice qué le falta", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, t.keys, t.store);
    const u = await t.store.createUser(AUTHOR, null, "usuario");
    const page = async (body: string, name = "a.html") => (await files.page(u.id, (await files.save(u.id, name, Buffer.from(body))).id))!;
    const bad = await page(hostil("http://fuera.ejemplo:81", "fuera.ejemplo:82", "http://linky.ejemplo"));
    const doc = open(bad.html);
    expect(bad.info).toMatchObject({ deck: { kind: "diapositivas", n: 2 }, own: false, forms: 1 });
    expect(bad.info.scripts).toBeGreaterThan(3);
    const scripts = all(doc, (e) => e.tagName === "script");
    expect(scripts).toHaveLength(1);
    expect(bad.html).toContain(`<script>${PLAYER_JS}</script>`);
    for (const tag of ["iframe", "object", "embed", "base", "noscript", "link"]) expect(all(doc, (e) => e.tagName === tag), tag).toHaveLength(0);
    expect(all(doc, (e) => attr(e, "http-equiv") !== undefined)).toHaveLength(0);
    for (const e of all(doc, () => true))
      for (const a of e.attrs) {
        expect(/^on|^srcdoc$|^action$|^formaction$|^ping$|^target$/.test(a.name), `${e.tagName} ${a.name}`).toBe(false);
        if (/^(?:src|srcset|href|poster|data|background)$/.test(a.name)) expect(a.value, `${e.tagName} ${a.name}`).toMatch(/^(?:data:|#)/);
      }
    for (const e of all(doc, (x) => /^(?:input|button)$/.test(x.tagName))) expect(attr(e, "disabled")).toBe("");
    const r = await page(REVEAL);
    expect(r.info).toMatchObject({ title: "Balance del área", deck: { kind: "reveal.js", n: 4 }, missing: expect.arrayContaining(["cdn.ejemplo.com/reveal.js/dist/reveal.css", "white.css"]) });
    // La que hizo Linky conserva su guion, reconocido por su huella: ni un carácter distinto.
    const own = (await deck(DECK)).bytes.toString("utf8");
    expect((await page(own)).info).toMatchObject({ own: true, scripts: 0, missing: [] });
    expect((await page(own.replace('"use strict";', '"use strict";fetch("http://fuera.ejemplo");'))).info).toMatchObject({ own: false, scripts: 1 });
    expect(await files.page(u.id, (await files.save(u.id, "nota.txt", Buffer.from(REVEAL))).id)).toBeNull();
  });

  it("la política no admite guiones ajenos, red, marcos, formularios ni el origen de Linky", () => {
    for (const slides of [true, false]) {
      const p = pagePolicy(slides);
      expect(p).toContain("default-src 'none'");
      for (const d of ["connect-src 'none'", "frame-src 'none'", "form-action 'none'", "object-src 'none'", "base-uri 'none'", "worker-src 'none'", "frame-ancestors 'self'"]) expect(p).toContain(d);
      expect(p).not.toMatch(/https?:|script-src[^;]*unsafe|allow-same-origin|allow-popups|allow-forms|allow-top|allow-downloads|allow-modals/);
      expect(/sandbox( allow-scripts)?$/.exec(p)![1]).toBe(slides ? " allow-scripts" : undefined);
    }
    expect(framePolicy).toContain("frame-src 'self'");
    expect(framePolicy).not.toContain("script-src");
  });
});

describe.each(BACKENDS)("en la conversación, en %s", (backend) => {
  it("otra persona no ve la página ni sabe que existe", async () => {
    const t = await openTestStore(backend);
    const files = createFiles(t.dir, t.keys, t.store);
    const [a, b] = [await t.store.createUser(AUTHOR, null, "usuario"), await t.store.createUser("Otra Persona", null, "usuario")];
    const row = await files.save(a.id, "plan.html", Buffer.from(REVEAL));
    expect((await files.page(a.id, row.id))!.info.deck!.n).toBe(4);
    expect(await files.page(b.id, row.id)).toBeNull();
    await files.forget(a.id, [row.id]);
    expect((await files.page(a.id, row.id))!.info.deck!.n).toBe(4);
  });
});

describe("la página en miniatura (?ligera=1)", () => {
  it("lleva al comienzo de su cabeza el estilo que apaga desenfoques, filtros y animaciones; sin cabeza, tras el doctype", () => {
    expect(lighten('<!doctype html><html><head><style>.a{backdrop-filter:blur(9px)}</style></head><body></body></html>')).toBe(`<!doctype html><html><head>${LIGHT_CSS}<style>.a{backdrop-filter:blur(9px)}</style></head><body></body></html>`);
    expect(lighten("<!DOCTYPE html><p>Hola</p>")).toBe(`<!DOCTYPE html>${LIGHT_CSS}<p>Hola</p>`);
    expect(LIGHT_CSS).toMatch(/backdrop-filter:none!important.*filter:none!important.*animation:none!important/);
  });
});
