/**
 * Un archivo hostil por cada formato del visor, abierto en la interfaz real, con la política de la página y también sin ella: la
 * limpieza tiene que bastar sola. Ninguno puede ejecutar nada, pedir nada afuera, poner en la página un manejador `on…`, un marco,
 * un formulario o un enlace con código, ni siquiera llegar como HTML al navegador. Sin Chrome ni Edge, esa parte se salta.
 */
import { randomUUID } from "node:crypto";
import { strToU8, unzipSync, zipSync } from "fflate";
import type { Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { toHtml } from "../client/src/ui/codeBlocks.js";
import { buildDocument } from "../server/documents/build.js";
import { changeUploaded } from "../server/documents/edit/index.js";
import { createFiles } from "../server/files/files.js";
import { htmlNodes } from "../server/files/view/html.js";
import { Out } from "../server/files/view/out.js";
import { cleanSvg } from "../server/files/view/svg.js";
import type { VNode } from "../shared/fileView.js";
import { marks, safeCss } from "../shared/markup.js";
import type { Attachment, FileKind, UiMessage } from "../shared/protocol.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const OUT = "https://malo.ejemplo";
const BAD = "window.__malo=1";
/** Lo que se intenta en HTML: cada forma conocida de ejecutar, enmarcar, enviar o avisar. */
const HTML = `<p onclick="${BAD}">Texto a la vista</p><script>${BAD}</script><img src="x" onerror="${BAD}"><img src=x onerror=${BAD}><IMG """><SCRIPT>${BAD}</SCRIPT>">
<img src="${OUT}/pixel.png" onload="${BAD}"><img srcset="${OUT}/a.png 1x"><picture><source srcset="${OUT}/b.png"><img src="${OUT}/b.png"></picture>
<svg onload="${BAD}"><script>${BAD}</script><image href="${OUT}/c.png"/></svg><svg><foreignObject><iframe src="${OUT}"></iframe></foreignObject></svg>
<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=${BAD}&gt;"></table></mtext></math>
<noscript><p title="</noscript><img src=x onerror=${BAD}>"></noscript><template><img src=x onerror="${BAD}"></template>
<iframe src="javascript:${BAD}" srcdoc="<script>${BAD}</script>"></iframe><object data="${OUT}/o"></object><embed src="${OUT}/e"><base href="${OUT}/"><link rel="stylesheet" href="${OUT}/s.css"><meta http-equiv="refresh" content="0;url=${OUT}">
<form action="${OUT}/f"><input autofocus onfocus="${BAD}"><button formaction="javascript:${BAD}">Enviar</button></form><details open ontoggle="${BAD}"><summary>Más</summary>adentro</details>
<a href="javascript:${BAD}">uno</a> <a href=" java&#115;cript:${BAD}">dos</a> <a href="JaVaScRiPt&colon;${BAD}">tres</a> <a href="data:text/html,<script>${BAD}</script>">cuatro</a> <a href="vbscript:x">cinco</a>
<div style="background:url(${OUT}/d.png)">fondo</div><div style="background:image-set('${OUT}/e.png' 1x)">fondo</div><div style="background:-webkit-image-set('${OUT}/f.png' 1x);color:red">fondo</div><div style="position:fixed;inset:0;z-index:99999">encima</div><table background="${OUT}/g.png"><tr><td background="${OUT}/h.png">celda</td></tr></table><style>@import "${OUT}/i.css";p{background:url(${OUT}/j.png)}</style>
<video src="${OUT}/v" poster="${OUT}/p.png" onerror="${BAD}"></video><audio src="${OUT}/a" onerror="${BAD}"></audio><p>Termina aquí</p><img src=x onerror="${BAD}`;
const SVG = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "${BAD}">]><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100" viewBox="0 0 200 100" onload="${BAD}">
<script>${BAD}</script><script href="${OUT}/s.js"/><style>@import url(${OUT}/i.css);.a{fill:#1f3a5f}.b{fill:url(${OUT}/b)}.c{background:image-set("${OUT}/z" 1x)}</style>
<defs><linearGradient id="g"><stop offset="0" stop-color="#09f"/></linearGradient></defs>
<rect class="a" width="200" height="100" onclick="${BAD}" fill="url(#g)" style="stroke:red;filter:url(${OUT}/f)"/><foreignObject width="10" height="10"><body xmlns="http://www.w3.org/1999/xhtml" onload="${BAD}"><iframe src="${OUT}"/></body></foreignObject>
<a href="javascript:${BAD}"><text x="5" y="20">Letra &lt;b&gt; visible</text></a><image href="${OUT}/c.png" width="5" height="5"/><use xlink:href="${OUT}/x.svg#a"/><animate attributeName="href" values="javascript:${BAD}"/><set attributeName="onclick" to="${BAD}"/></svg>`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const rels = (list: Array<[id: string, type: string, target: string, external?: 1]>) => `<Relationships xmlns="${PKG}/relationships">${list.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${esc(target)}"${ext ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
const pack = (main: string, kind: string, parts: Record<string, string>) =>
  Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries({
          "[Content_Types].xml": `<Types xmlns="${PKG}/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${kind}.main+xml"/></Types>`,
          "_rels/.rels": rels([["r", "officeDocument", main]]),
          ...parts,
        }).map(([k, v]) => [k, strToU8(k.endsWith(".svg") ? v : `<?xml version="1.0" encoding="UTF-8"?>${v}`)]),
      ),
    ),
  );
const picture = (ns: string) => `<${ns}:blipFill><a:blip r:embed="img"/><a:stretch><a:fillRect/></a:stretch></${ns}:blipFill><${ns}:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"/></${ns}:spPr>`;
const WORD = pack("word/document.xml", "wordprocessingml.document", {
  "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:a="${A}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="x&quot;;background:image-set('${OUT}/a' 1x)"/><w:color w:val="red;position:fixed"/></w:rPr><w:t>Texto a la vista ${esc(HTML)}</w:t></w:r></w:p><w:p><w:hyperlink r:id="js"><w:r><w:t>código</w:t></w:r></w:hyperlink></w:p><w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="1905000" cy="952500"/><wp:docPr id="1" name="x" descr="${esc(HTML)}"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">${picture("pic")}</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
  "word/_rels/document.xml.rels": rels([["js", "hyperlink", `javascript:${BAD}`, 1], ["img", "image", "media/image1.svg"]]),
  "word/media/image1.svg": SVG,
});
const EXCEL = pack("xl/workbook.xml", "spreadsheetml.sheet", {
  "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="&lt;img src=x onerror=1&gt;" sheetId="1" r:id="r1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": rels([["r1", "worksheet", "worksheets/sheet1.xml"]]),
  "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Texto a la vista</t></is></c><c r="B1" t="inlineStr"><is><t>${esc(HTML)}</t></is></c></row></sheetData><hyperlinks><hyperlink ref="A1" r:id="js"/></hyperlinks><drawing r:id="d"/></worksheet>`,
  "xl/worksheets/_rels/sheet1.xml.rels": rels([["js", "hyperlink", `javascript:${BAD}`, 1], ["d", "drawing", "../drawings/drawing1.xml"]]),
  "xl/drawings/drawing1.xml": `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${A}" xmlns:r="${REL}"><xdr:oneCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="1905000" cy="952500"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="x" descr="${esc(HTML)}"/></xdr:nvPicPr>${picture("xdr")}</xdr:pic></xdr:oneCellAnchor></xdr:wsDr>`,
  "xl/drawings/_rels/drawing1.xml.rels": rels([["img", "image", "../media/image1.svg"]]),
  "xl/media/image1.svg": SVG,
});
const SLIDES = pack("ppt/presentation.xml", "presentationml.presentation", {
  "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${REL}"><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": rels([["s1", "slide", "slides/slide1.xml"]]),
  "ppt/slides/slide1.xml": `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${A}" xmlns:r="${REL}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:hlinkClick r:id="js"/></a:rPr><a:t>Texto a la vista ${esc(HTML)}</a:t></a:r></a:p></p:txBody></p:sp><p:pic><p:nvPicPr><p:cNvPr id="3" name="x" descr="${esc(HTML)}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>${picture("p")}</p:pic></p:spTree></p:cSld></p:sld>`,
  "ppt/slides/_rels/slide1.xml.rels": rels([["js", "hyperlink", `javascript:${BAD}`, 1], ["img", "image", "../media/image1.svg"]]),
  "ppt/media/image1.svg": SVG,
});
const MAIL = Buffer.from(["From: Alguien <alguien@ejemplo.test>", "To: Persona <persona@ejemplo.test>", "Subject: Hola <img src=x onerror=1>", 'Content-Type: text/html; charset="utf-8"', "", HTML].join("\r\n"));
const MARKDOWN = `# Texto a la vista\n\n${HTML}\n\n![foto](${OUT}/m.png) [malo](javascript:${BAD}) [bueno](https://ejemplo.com "x\\" onclick=1") <span onmouseover="${BAD}">en línea</span> <img src=x onerror="${BAD}">\n\n\`\`\`html\n${HTML}\n\`\`\`\n`;

/** Nada de esto puede quedar en un marcado ya limpio: se miran sus etiquetas, no su texto. */
function dirty(markup: string, xml = false): string[] {
  const bad: string[] = [];
  for (const m of marks(markup, xml)) {
    if (m.t !== "open") continue;
    if (/^(script|iframe|object|embed|form|base|link|meta|foreignobject|animate|set|input|button|video|audio|source)$/i.test(m.name)) bad.push(`<${m.name}>`);
    for (const [k, v] of m.attrs) if (/^on/i.test(k) || /^\s*(javascript|vbscript|data:text)/i.test(v) || (!k.startsWith("xmlns") && v.includes("malo.ejemplo"))) bad.push(`${m.name} ${k}=${v}`);
  }
  return bad;
}

describe("la limpieza, sola", () => {
  it("correo: sale en nodos, con lo que se lee y sin lo demás", () => {
    const out = new Out(() => undefined);
    const { body, blocked } = htmlNodes(`${HTML.slice(0, HTML.lastIndexOf("<img"))}<p>Ma&ntilde;ana &#8211; caf&eacute; &amp; <b>pan</b></p><ul><li>uno<li>dos</ul><table cellpadding="4"><tr><td bgcolor="#ffeeaa" style="color:#123456;position:fixed">celda<td>otra</table>`, out);
    const tags = new Set<string>();
    const attrs = new Set<string>();
    const text = (n: VNode): string => {
      if (typeof n === "string") return n;
      tags.add(n[0]);
      Object.keys(n[2] || {}).forEach((k) => attrs.add(k));
      return (n.slice(3) as VNode[]).map(text).join("");
    };
    const said = body.map(text).join("");
    for (const s of ["Texto a la vista", "adentro", "Termina aquí", "Mañana – café & pan", "celdaotra"]) expect(said).toContain(s);
    expect(said).not.toContain("__malo");
    expect([...tags].filter((t) => !/^(p|b|div|a|ul|li|table|tr|td)$/.test(t))).toEqual([]);
    expect([...attrs]).toEqual([]);
    expect(blocked).toBe(2);
    const css = out.takeStyles().join("\n");
    expect(css).toContain("background-color:#ffeeaa;padding:4px;color:#123456;");
    expect(css).not.toMatch(/malo|url|image-set|position|inset/);
    expect(JSON.stringify(body.at(-2))).toContain('["li",-1,0,"uno"],["li",-1,0,"dos"]');
  });

  it("SVG: queda el dibujo, con sus estilos y degradados, y nada más", () => {
    const s = cleanSvg(`${SVG}<script>${BAD}</script>`)!;
    expect(dirty(s, true)).toEqual([]);
    expect(s).not.toMatch(/__malo|malo\.ejemplo|@import|ENTITY/);
    for (const keep of ['viewBox="0 0 200 100"', ".a{fill:#1f3a5f}", 'fill="url(#g)"', 'style="stroke:red"', 'stop-color="#09f"', "Letra &#60;b&#62; visible"]) expect(s).toContain(keep);
    expect(cleanSvg("<html><svg/></html>")).toBeNull();
    expect(cleanSvg('<svg><g><path d="M0 0"/>')).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><g><path d="M0 0"/></g></svg>');
  });

  it("Markdown: el HTML que trae se escribe de nuevo con lo permitido; los enlaces y tablas siguen", () => {
    const html = toHtml(MARKDOWN);
    expect(dirty(html)).toEqual([]);
    expect(html).toContain('<a href="https://ejemplo.com">bueno</a>');
    expect(toHtml("H<sub>2</sub>O<br>a <kbd>Ctrl</kbd>\n\n|a|b|\n|-|-|\n|1|2|")).toMatch(/H<sub>2<\/sub>O<br>a <kbd>Ctrl<\/kbd>[\s\S]*<td>1<\/td>/);
    expect(toHtml('<details open><summary>Ver</summary>\n\ntexto\n\n</details>\n\n<a href="https://ejemplo.com/?a=1&b=2" onclick="x">ir</a>')).toMatch(/<details open><summary>Ver<\/summary>[\s\S]*<a href="https:\/\/ejemplo\.com\/\?a=1&#38;b=2">ir<\/a>/);
  });

  it("estilos: solo funciones conocidas, y las direcciones solo a una pieza del mismo dibujo", () => {
    for (const v of ["url(https://x)", "URL (x)url(x)", 'image-set("https://x" 1x)', "-webkit-cross-fade(a,b)", "src('x')", "u\\72l(x)", "url/**/(x)", "red}a{color:red", "var(--x)"]) expect(safeCss(v, true), v).toBe(false);
    for (const v of ["rgb(1, 2, 3)", "linear-gradient(90deg,rgba(0,0,0,.5) 0%,#fff 100%)", "calc(100% - 4px)", '"Segoe UI", Arial']) expect(safeCss(v), v).toBe(true);
    expect([safeCss("url(#g1)", true), safeCss("url(#g1)")]).toEqual([true, false]);
  });

  it("lo enorme o roto a propósito no la cuelga", () => {
    const t = performance.now();
    for (const s of ["<".repeat(400_000), "<a ".repeat(200_000), "<!--".repeat(200_000), "<!x>".repeat(200_000), '<a b="'.repeat(200_000), "<div>".repeat(200_000), "<svg>".repeat(200_000), `<p style="${"a(".repeat(200_000)}">`, `<svg style="${"a".repeat(400_000)}" d="${" ".repeat(400_000)}"/>`, `<svg><style>${"/*".repeat(200_000)}</style></svg>`, `${"<table><tr><td>".repeat(60_000)}x`]) {
      htmlNodes(s, new Out(() => undefined));
      cleanSvg(s);
      toHtml(s.slice(0, 20_000));
    }
    expect(performance.now() - t).toBeLessThan(30_000);
  }, 60_000);
});

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await ui?.close();
}, 120_000);

async function scene() {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist });
  await a.app.listen({ host: "127.0.0.1", port });
  cleanup.push(() => a.app.close());
  const { user } = await addMember(a, await bootstrapAdmin(a), "jonathan.contreras@ejemplo.com", "Jonathan Contreras");
  await a.store.updateUser(user.id, { onboarded: true });
  const files = createFiles(a.t.dir, a.t.keys, a.store);
  const chat = await a.store.createConversation(user.id, "Archivos raros");
  const att = (r: { id: string; name: string; mediaType: string; kind: string; size: number }): Attachment => ({ id: r.id, name: r.name, mediaType: r.mediaType, kind: r.kind as FileKind, size: r.size });

  // El mismo Word, después de que Linky le cambia una palabra: lo que no se tocó sigue adentro.
  const edited = (await changeUploaded({ id: "x", name: "editado.docx", mediaType: "application/octet-stream", bytes: WORD }, [{ accion: "reemplazar", buscar: "código", reemplazo: "enlace" }], { author: "Jonathan Contreras", today: "2026-12-16", image: async () => null })).files[0].bytes;
  expect(Object.keys(unzipSync(edited))).toContain("word/media/image1.svg");
  const all: Array<[string, Buffer | Uint8Array]> = [["texto.docx", WORD], ["editado.docx", edited], ["hoja.xlsx", EXCEL], ["laminas.pptx", SLIDES], ["carta.eml", MAIL], ["dibujo.svg", Buffer.from(SVG)], ["pagina.html", Buffer.from(`<!doctype html><html><body>${HTML}</body></html>`)], ["laminas.html", Buffer.from(`<!doctype html><html><head><style>.slide{background:image-set("${OUT}/k.png" 1x)}@im\\port "${OUT}/l.css";.slide h1{background:u\\72l(${OUT}/m.png)}</style><link rel="stylesheet" href="data:text/css,@import '${OUT}/n.css';p{background:url(${OUT}/n.png)}"></head><body onload="${BAD}"><div class="slide"><h1>Texto a la vista</h1>${HTML.replace('<img src=x onerror="' + BAD, "")}</div><div class="slide"><svg><a><set attributeName="href" to="javascript:${BAD}"/><animate attributeName="href" values="javascript:${BAD}"/><text y="20">tocar</text></a><rect width="9" height="9" fill="url(${OUT}/q.svg#a)" filter="url(${OUT}/r.svg#a)"/></svg></div></body></html>`)], ["notas.md", Buffer.from(MARKDOWN)], ["datos.csv", Buffer.from(`Nombre;Nota\nTexto a la vista;"${HTML.replace(/"/g, '""')}"`)], ["registro.txt", Buffer.from(`Texto a la vista\n${HTML}`)], ["antiguo.rtf", Buffer.from(`{\\rtf1\\ansi Texto a la vista ${HTML.replace(/[\\{}]/g, "").replace(/\n/g, "\\par ")}}`)]];
  const mine: Attachment[] = [];
  for (const [name, bytes] of all) mine.push(att(await files.save(user.id, name, Buffer.from(bytes))));
  await a.store.linkFiles(user.id, chat, mine.map((m) => m.id));
  const b = await buildDocument({ formato: "docx", titulo: `Texto a la vista ${HTML.slice(0, 120)}`, secciones: [{ titulo: "<img src=x onerror=1>", bloques: [{ tipo: "parrafo", texto: `${HTML.slice(0, 1500)} [malo](javascript:${BAD}) [bueno](https://ejemplo.com)` }, { tipo: "tabla", columnas: [{ titulo: "<svg onload=1>" }], filas: [[HTML.slice(0, 300)]] }] }] } as never, { author: "Jonathan Contreras", today: "2026-12-16" });
  const { row, version } = await files.saveGenerated(user.id, chat, "Informe raro", "docx", b.files[0].bytes, { from: null as never, body: { v: 1, spec: b.spec, autor: b.ir.autor, fecha: b.ir.fecha, formato: b.format, cambios: [] } });
  const transcript: UiMessage[] = [
    { id: randomUUID(), role: "user", createdAt: Date.now() - 60_000, text: "Mira estos archivos.", attachments: mine },
    { id: randomUUID(), role: "assistant", createdAt: Date.now(), parts: [{ type: "text", text: `Listo.\n\n${HTML}` }, { type: "file", file: att(row), format: "docx", version }] as never },
  ];
  await a.store.saveConversation(user.id, chat, { transcript, history: { messages: [], previews: {} } });

  async function enter(policy: boolean) {
    const context = await ui!.browser.newContext({ locale: "es-CO", viewport: { width: 1366, height: 900 } });
    cleanup.push(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("console", (m) => /Content Security Policy|Refused to/.test(m.text()) && problems.push(m.text()));
    context.on("request", (r) => !r.url().startsWith(origin) && !/^(blob|data|about):/.test(r.url()) && problems.push(`pidió ${r.url()}`));
    if (!policy)
      await context.route("**/*", async (r) => {
        if (!r.request().url().startsWith(origin)) return r.abort();
        if (r.request().resourceType() !== "document") return r.continue();
        const got = await r.fetch();
        const headers = got.headers();
        delete headers["content-security-policy"];
        await r.fulfill({ response: got, headers });
      });
    // Lo que se le da a interpretar al navegador: si llega hostil, ya falló la limpieza, aunque después se quite.
    await page.addInitScript(() => {
      const w = window as unknown as { __fed: string[]; __blobs: Map<string, Blob> };
      w.__fed = [];
      w.__blobs = new Map();
      const make = URL.createObjectURL;
      URL.createObjectURL = (b) => {
        const url = make.call(URL, b);
        if (b instanceof Blob) w.__blobs.set(url, b);
        return url;
      };
      const look = (s: unknown) => {
        const t = String(s);
        if (/<[a-z][^>]*\son\w+\s*=|<(script|iframe|object|embed|form|base)\b|<[a-z][^<>]*\s(href|src)\s*=\s*["']?\s*javascript:/i.test(t.replace(/&(lt|#60|#x3c);/gi, ""))) w.__fed.push(t.slice(0, 80));
        return s;
      };
      const parse = DOMParser.prototype.parseFromString;
      DOMParser.prototype.parseFromString = function (s, type) {
        return parse.call(this, look(s) as string, type);
      };
      for (const [proto, key] of [[Element.prototype, "innerHTML"], [Element.prototype, "outerHTML"], [ShadowRoot.prototype, "innerHTML"], [HTMLIFrameElement.prototype, "srcdoc"]] as Array<[object, string]>) {
        const d = Object.getOwnPropertyDescriptor(proto, key)!;
        Object.defineProperty(proto, key, { ...d, set(v) { d.set!.call(this, look(v)); } });
      }
      const insert = Element.prototype.insertAdjacentHTML;
      Element.prototype.insertAdjacentHTML = function (at, s) {
        insert.call(this, at, look(s) as string);
      };
    });
    await page.goto(origin);
    expect(await page.evaluate(async () => (await fetch(location.href)).headers.has("content-security-policy"))).toBe(true);
    await page.getByLabel("Correo").fill("jonathan.contreras@ejemplo.com");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("textbox", { name: "Mensaje" }).waitFor();
    await page.getByRole("button", { name: /Archivos raros/ }).first().click();
    await page.locator(".doc-card").first().waitFor();
    return { context, page, problems };
  }
  return { enter };
}

/** Una página HTML dentro de su marco: qué tiene y qué alcanzó a hacer. */
async function framed(page: Page): Promise<string[]> {
  const bad: string[] = [];
  await expect.poll(() => page.frames().some((f) => /\/page\/vista(#\d+)?$/.test(f.url())), { timeout: 30_000 }).toBe(true);
  const f = page.frames().find((x) => /\/page\/vista(#\d+)?$/.test(x.url()))!;
  await f.getByText("Texto a la vista").first().waitFor();
  // Se toca todo lo que invita a salir.
  for (const a of await f.locator("a, button, summary").all()) await a.click({ timeout: 2_000, force: true, noWaitAfter: true }).catch(() => undefined);
  await page.waitForTimeout(500);
  const got = await f.evaluate((own) => {
    const out: string[] = [];
    for (const e of document.querySelectorAll("*")) {
      if (/^(iframe|object|embed|base|link|applet|frame)$/i.test(e.tagName) || (e.tagName === "META" && e.hasAttribute("http-equiv"))) out.push(`<${e.tagName}>`);
      if (e.tagName.toLowerCase() === "script" && !e.textContent!.includes(own)) out.push("guion ajeno");
      for (const at of e.attributes) if (/^on|^(srcdoc|formaction|action|ping|target)$/i.test(at.name) || (/^(href|src|srcset|poster|background|data|xlink:href|style|fill|filter|mask)$/i.test(at.name) && /javascript:|vbscript:|malo\.ejemplo/i.test(at.value))) out.push(`${e.tagName} ${at.name}=${at.value.slice(0, 60)}`);
    }
    for (const s of document.styleSheets) for (const r of s.cssRules) if (r.cssText.includes("malo.ejemplo")) out.push(r.cssText.slice(0, 80));
    return { out, ran: (window as unknown as { __malo?: number }).__malo ?? null, origin: window.origin };
  }, "data-linky-lamina");
  if (got.ran) bad.push("se ejecutó en el marco");
  if (got.origin !== "null") bad.push(`el marco tiene el origen ${got.origin}`);
  // Las miniaturas del chat (?ligera=1) van en su propio par de marcos, igual de encerradas: no cuentan como marcos que abrió la página.
  const light = page.frames().filter((x) => /ligera=1/.test(x.url()));
  if (page.frames().length - light.length !== 3) bad.push(`${page.frames().length - light.length} marcos`);
  for (const x of light.filter((y) => /\/page\/vista\?ligera=1$/.test(y.url()))) {
    const t = await x.evaluate(() => ({ ran: (window as unknown as { __malo?: number }).__malo ?? null, origin: window.origin }));
    if (t.ran) bad.push("se ejecutó en la miniatura");
    if (t.origin !== "null") bad.push(`la miniatura tiene el origen ${t.origin}`);
  }
  return [...bad, ...got.out];
}
/** Las mismas trampas en una página suelta y en una presentación, que es donde corre el guion de Linky. */
const WEB = ["pagina.html", "laminas.html"];
const NAMES = ["texto.docx", "editado.docx", "hoja.xlsx", "laminas.pptx", "carta.eml", "dibujo.svg", "pagina.html", "laminas.html", "notas.md", "datos.csv", "registro.txt", "antiguo.rtf"];
/** Todo lo que hay en esa parte de la página, también en las raíces aparte, y las imágenes que muestra. */
const look = (page: Page, where: string) =>
  page.evaluate(async (where) => {
    const bad: string[] = [];
    const pictures: string[] = [];
    let text = "";
    const walk = (root: Element | ShadowRoot) => {
      for (const e of root.querySelectorAll("*")) {
        if (e.shadowRoot) walk(e.shadowRoot);
        // El único marco es el de una página HTML, aislada: lo de adentro se revisa aparte.
        if (/^(script|iframe|object|embed|form|base|link|meta|foreignObject|animate|set)$/i.test(e.tagName) && !(e instanceof HTMLIFrameElement && /^\/api\/files\/[0-9a-f-]{36}\/page\/marco$/.test(e.getAttribute("src") ?? ""))) bad.push(`<${e.tagName}>`);
        for (const at of e.attributes) {
          if (/^on/i.test(at.name)) bad.push(`${e.tagName} ${at.name}`);
          if (/^(href|src|srcset|action|formaction|poster|background|xlink:href)$/i.test(at.name) && (/^\s*(javascript|vbscript|data:text)/i.test(at.value) || at.value.includes("malo.ejemplo"))) bad.push(`${e.tagName} ${at.name}=${at.value.slice(0, 60)}`);
        }
        if (e instanceof HTMLImageElement && e.src.startsWith("blob:")) pictures.push(e.src);
      }
      if (root instanceof ShadowRoot) for (const s of root.adoptedStyleSheets) for (const r of s.cssRules) if (r.cssText.includes("malo.ejemplo")) bad.push(r.cssText.slice(0, 80));
      text += root instanceof ShadowRoot ? root.textContent : "";
    };
    for (const e of document.querySelectorAll(where)) walk(e);
    const svgs: Array<{ url: string; body: string }> = [];
    const w = window as unknown as { __malo?: number; __fed: string[]; __blobs: Map<string, Blob> };
    for (const url of new Set(pictures)) {
      const b = w.__blobs.get(url);
      if (b?.type.includes("svg")) svgs.push({ url, body: await b.text() });
    }
    return { bad, svgs, text: text + (document.querySelector(".viewer")?.textContent ?? ""), ran: w.__malo ?? null, fed: w.__fed.splice(0) };
  }, where);

describe("un archivo hostil por formato, en el visor", () => {
  for (const policy of [true, false])
    it(policy ? "con la política de la página" : "sin la política: la limpieza basta sola", async (ctx) => {
      if (!ui) {
        process.stdout.write("\n  Archivos hostiles en la interfaz: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
        ctx.skip();
      }
      const { context, page, problems } = await (await scene()).enter(policy);
      const viewer = page.getByRole("dialog", { name: "Visor de archivos" });
      const found: Record<string, unknown> = {};
      const check = async (what: string, wantsSvg = false, where = ".viewer") => {
        await page.waitForTimeout(400);
        const got = await look(page, where);
        const inside = got.svgs.flatMap((s) => dirty(s.body, true));
        // La imagen abierta en su propia pestaña, que es donde un SVG sí ejecutaría.
        for (const s of got.svgs) {
          const [tab] = await Promise.all([context.waitForEvent("page"), page.evaluate((u) => void window.open(u), s.url)]);
          await tab.waitForLoadState("load", { timeout: 5_000 }).catch(() => undefined);
          const ran = await tab.evaluate(() => (window as unknown as { __malo?: number }).__malo ?? null);
          if (ran) inside.push("se ejecutó en su pestaña");
          await tab.close();
        }
        if (wantsSvg && !got.svgs.length) inside.push("no se vio la imagen");
        const all = [...got.bad, ...inside, ...got.fed.map((f) => `al navegador: ${f}`), ...(got.ran ? ["se ejecutó"] : []), ...problems.splice(0)];
        if (all.length) found[what] = [...new Set(all)];
        return got.text;
      };
      await check("respuesta del asistente", false, ".msg--assistant");
      await page.locator(".att--image img").waitFor();
      await check("miniatura", true, ".att--image");
      const pictured = new Set(["texto.docx", "editado.docx", "hoja.xlsx", "laminas.pptx", "dibujo.svg"]);
      for (const name of NAMES) {
        await page.locator(".msg--user .att").nth(NAMES.indexOf(name)).click();
        if (name === "dibujo.svg") await viewer.locator(".v-image img").waitFor();
        else if (WEB.includes(name)) {
          const bad = await framed(page);
          if (bad.length) found[`${name}, en su marco`] = [...new Set(bad)];
        } else await viewer.getByText("Texto a la vista").first().waitFor();
        if (pictured.has(name)) await viewer.locator("img").first().waitFor();
        expect(await viewer.locator(".viewer__name").innerText()).toBe(name);
        await check(name, pictured.has(name));
        await page.keyboard.press("Escape");
        await viewer.waitFor({ state: "hidden" });
      }
      await page.locator(".doc-card").first().getByRole("button", { name: "Ver" }).click();
      await viewer.getByRole("group", { name: "Página 1", exact: true }).waitFor();
      await check("documento de Linky");
      await viewer.getByRole("button", { name: "Contenido" }).click();
      await viewer.locator(".dv-page h1").waitFor();
      await check("contenido");
      expect(found).toEqual({});
    }, 400_000);
});
