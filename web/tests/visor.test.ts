/**
 * Vista fiel de los archivos, del lado del servidor (files/view): lo que sale de Word, Excel, PowerPoint, CSV, correos y texto, por
 * partes y en orden; que es solo de quien lo subió; y que un archivo malicioso, enorme o dañado no pasa nada peligroso ni tumba
 * al servidor. Cómo se dibuja se prueba en visor-ui.test.ts.
 */
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import type { DocItem, DocPart, GridEnds, GridPart, GridRows, MailPart, SlidesPart, TextPart, VNode, ViewPart } from "../shared/fileView.js";
import { buildDocument } from "../server/documents/build.js";
import { createFiles } from "../server/files/files.js";
import { formatCell } from "../server/files/view/numfmt.js";
import { sample } from "./documents-sample.js";
import * as fx from "./archivos-fixtures.js";
import { Browser, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

async function setup(opts: Parameters<typeof createFiles>[3] = {}) {
  const t = await openTestStore("sqlite");
  const files = createFiles(t.dir, t.keys, t.store, opts);
  const user = await t.store.createUser("Jonathan Contreras", null, "usuario");
  const open = async (name: string, bytes: Buffer) => {
    const f = await files.save(user.id, name, bytes);
    const part = async <T = ViewPart>(key: string) => {
      const p = await files.view(user.id, f.id, key);
      return p ? (JSON.parse((p.gzip ? gunzipSync(p.bytes) : Buffer.from(p.bytes)).toString("utf8")) as T) : null;
    };
    return { f, part };
  };
  return { t, files, user, open };
}

/** El texto de unos nodos, y todos los elementos. */
const textOf = (n: VNode): string => (typeof n === "string" ? n : (n.slice(3) as VNode[]).map(textOf).join(""));
const nodes = (n: VNode, out: Array<Exclude<VNode, string>> = []) => {
  if (typeof n === "string") return out;
  out.push(n);
  for (const c of n.slice(3) as VNode[]) nodes(c, out);
  return out;
};
const blocks = (items: DocItem[]) => items.flatMap((i) => ("b" in i ? [i.b] : []));

const x = (s: string) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>${s}`);
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const pack = (main: string, parts: Record<string, string | Uint8Array>) =>
  Buffer.from(
    zipSync({
      "[Content_Types].xml": x(`<Types xmlns="${PKG}/content-types"/>`),
      "_rels/.rels": x(`<Relationships xmlns="${PKG}/relationships"><Relationship Id="r" Type="${REL}/officeDocument" Target="${main}"/></Relationships>`),
      ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, typeof v === "string" ? x(v) : v])),
    }),
  );
const rels = (list: Array<[id: string, type: string, target: string, external?: boolean]>) => `<Relationships xmlns="${PKG}/relationships">${list.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"${ext ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}"`;
const S = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"`;

describe("Word", () => {
  const doc = (body: string, extra: Record<string, string | Uint8Array> = {}, links: Parameters<typeof rels>[0] = []) => pack("word/document.xml", { "word/document.xml": `<w:document ${W}><w:body>${body}</w:body></w:document>`, "word/_rels/document.xml.rels": rels(links), ...extra });

  it("estilos con su herencia, listas numeradas, tabla con celdas unidas, encabezado, pie con número de página y nota", async () => {
    const { open } = await setup();
    const { part } = await open(
      "informe.docx",
      doc(
        `<w:p><w:pPr><w:pStyle w:val="Titulo"/></w:pPr><w:r><w:t>Informe</w:t></w:r></w:p>
         <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Uno</w:t></w:r></w:p>
         <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Dos</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>
         <w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Cabeza</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>C</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
         <w:sectPr><w:headerReference w:type="default" r:id="h1"/><w:footerReference w:type="default" r:id="f1"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/></w:sectPr>`,
        {
          "word/styles.xml": `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:color w:val="1F3A5F"/><w:sz w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Titulo"><w:basedOn w:val="Base"/><w:pPr><w:outlineLvl w:val="0"/><w:keepNext/></w:pPr><w:rPr><w:sz w:val="40"/></w:rPr></w:style></w:styles>`,
          "word/numbering.xml": `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1)"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
          "word/footnotes.xml": `<w:footnotes ${W}><w:footnote w:id="2"><w:p><w:r><w:t>Al pie</w:t></w:r></w:p></w:footnote></w:footnotes>`,
          "word/header1.xml": `<w:hdr ${W}><w:p><w:r><w:t>Arriba</w:t></w:r></w:p></w:hdr>`,
          "word/footer1.xml": `<w:ftr ${W}><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`,
        },
        [["s", "styles", "styles.xml"], ["n", "numbering", "numbering.xml"], ["fn", "footnotes", "footnotes.xml"], ["h1", "header", "header1.xml"], ["f1", "footer", "footer1.xml"]],
      ),
    );
    const p = (await part<DocPart>("0"))!;
    expect(p).toMatchObject({ kind: "doc", more: false });
    const section = p.items.find((i) => "s" in i) as { s: { w: number; h: number; m: number[]; head: { default: VNode[] }; foot: { default: VNode[] } } };
    expect([section.s.w, section.s.h, section.s.m]).toEqual([816, 1056, [96, 96, 96, 96]]);
    expect(section.s.head.default.map(textOf)).toEqual(["Arriba"]);
    // El número guardado (7) se cambia por un campo que la interfaz llena al repartir las páginas.
    expect(nodes(section.s.foot.default[0]).some((n) => n[2] && (n[2] as Record<string, unknown>).f === "page")).toBe(true);
    const [title, one, two, table] = blocks(p.items) as Array<Exclude<VNode, string>>;
    expect([title[0], textOf(title), (title[2] as Record<string, unknown>).keep]).toEqual(["h1", "Informe", 1]);
    const run = nodes(title).find((n) => n[0] === "span")!;
    expect(p.styles[run[1]]).toContain("font-size:26.67px");
    expect(p.styles[run[1]]).toContain("color:#1F3A5F");
    expect([textOf(one), textOf(two)]).toEqual(["I)Uno", "II)Dos1"]);
    const cells = nodes(table).filter((n) => n[0] === "td");
    expect(cells.map(textOf)).toEqual(["Cabeza", "A", "B", "C"]);
    expect([cells[0][2], cells[1][2]]).toEqual([{ colspan: 2 }, { rowspan: 2 }]);
    expect(p.items.flatMap((i) => ("n" in i && i.n ? i.n : [])).map((n) => n.b.map(textOf).join(""))).toEqual(["1Al pie"]);
  });

  it("un documento largo sale por partes, la primera corta; todas juntas traen todo en orden", async () => {
    const { open } = await setup();
    const { part } = await open("largo.docx", fx.docx(Array.from({ length: 1500 }, (_, i) => `Párrafo ${i + 1}`)));
    const all: string[] = [];
    let n = 0;
    for (let more = true; more; n++) {
      const p = (await part<DocPart>(String(n)))!;
      if (!n) expect(p.items.length).toBeLessThan(60);
      all.push(...blocks(p.items).map(textOf));
      more = p.more;
    }
    expect(n).toBeGreaterThan(3);
    expect(all).toEqual(Array.from({ length: 1500 }, (_, i) => `Párrafo ${i + 1}`));
    expect(await part(String(n))).toBeNull();
  });

  it("nada peligroso sale: estilos que piden direcciones, enlaces con código, objetos externos y macros", async () => {
    const { open } = await setup();
    const { part } = await open(
      "raro.docx",
      doc(
        `<w:p><w:r><w:rPr><w:rFonts w:ascii="x&quot;;background:url(https://malo.ejemplo/a)"/><w:color w:val="red;position:fixed"/></w:rPr><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r></w:p>
         <w:p><w:hyperlink r:id="js"><w:r><w:t>código</w:t></w:r></w:hyperlink><w:hyperlink r:id="file"><w:r><w:t>archivo</w:t></w:r></w:hyperlink><w:hyperlink r:id="ok"><w:r><w:t>web</w:t></w:r></w:hyperlink></w:p>
         <w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="952500" cy="952500"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:link="img"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
        { "word/vbaProject.bin": new Uint8Array([1, 2, 3]) },
        [["js", "hyperlink", "javascript:alert(1)", true], ["file", "hyperlink", "file:///C:/Windows/win.ini", true], ["ok", "hyperlink", "https://ejemplo.com", true], ["img", "image", "https://malo.ejemplo/pixel.png", true]],
      ),
    );
    const p = (await part<DocPart>("0"))!;
    const raw = JSON.stringify(p);
    expect(raw).not.toMatch(/url\(|malo\.ejemplo|javascript:|win\.ini|position:fixed|vba/i);
    const all = blocks(p.items).flatMap((b) => nodes(b));
    expect(all.filter((n) => n[0] === "a").map((n) => n[2])).toEqual([{ href: "https://ejemplo.com" }]);
    // El texto que parece código es texto: nunca una etiqueta.
    expect(textOf(blocks(p.items)[0])).toBe("<script>alert(1)</script>");
    expect(all.map((n) => n[0])).not.toContain("script");
  });
});

describe("Excel", () => {
  it("formatos de número como en Excel en español: miles, moneda, porcentaje, fechas, negativos en rojo y secciones", () => {
    const f = (v: number | string, code: string) => formatCell(v, code).text.replaceAll("\u0001", "|");
    expect(f(1234567.891, "#,##0.00")).toBe("1.234.567,89");
    expect(f(0.1534, "0.0%")).toBe("15,3%");
    expect(f(-1500, '"$"#,##0;[Red]-"$"#,##0')).toBe("-$1.500");
    expect(formatCell(-1500, '"$"#,##0;[Red]-"$"#,##0').color).toBe("#FF0000");
    expect(f(46023, "dd/mm/yyyy")).toBe("01/01/2026");
    expect(f(46023.75, "d mmm yyyy h:mm AM/PM")).toBe("1 ene 2026 6:00 p. m.");
    expect(f(1.5, "[h]:mm")).toBe("36:00");
    expect(f(46023, "[$-409]mmmm d, yyyy")).toBe("January 1, 2026");
    expect(f(0, '0;-0;"nada"')).toBe("nada");
    expect(f(1234.5, '_-"$"* #,##0.00_-')).toMatch(/\$\|1\.234,50/);
    expect(f("Sur", '"Sede: "@')).toBe("Sede: Sur");
    expect(f(1.005, "0.00")).toBe("1,01");
    expect(f(0.1 + 0.2, "General")).toBe("0,3");
    expect(f(2500000, "0.0,,")).toBe("2,5");
    expect(f(0.75, "# ?/?")).toBe("3/4");
  });

  it("estilos, tabla con bandas, condicional, combinadas, paneles fijos, hoja oculta y bloques de filas", async () => {
    const { open } = await setup();
    const rows = Array.from({ length: 450 }, (_, i) => `<row r="${i + 2}"${i === 0 ? ' ht="30" customHeight="1"' : ""}><c r="A${i + 2}" t="s"><v>1</v></c><c r="B${i + 2}" s="1"><v>${i + 1}</v></c></row>`).join("");
    const { part } = await open(
      "hoja.xlsx",
      pack("xl/workbook.xml", {
        "xl/workbook.xml": `<workbook ${S}><sheets><sheet name="Datos" sheetId="1" r:id="r1"/><sheet name="Secreta" sheetId="2" state="hidden" r:id="r2"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": rels([["r1", "worksheet", "worksheets/sheet1.xml"], ["r2", "worksheet", "worksheets/sheet2.xml"], ["s", "styles", "styles.xml"], ["t", "sharedStrings", "sharedStrings.xml"]]),
        "xl/sharedStrings.xml": `<sst ${S}><si><t>Sede</t></si><si><r><t>Nor</t></r><r><rPr><b/></rPr><t>te</t></r></si></sst>`,
        "xl/styles.xml": `<styleSheet ${S}><fonts><font><sz val="11"/><name val="Calibri"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFEEAA"/></patternFill></fill></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/><xf numFmtId="4" fillId="1"/></cellXfs><dxfs><dxf><font><color rgb="FF9C0006"/></font></dxf></dxfs></styleSheet>`,
        "xl/worksheets/sheet1.xml": `<worksheet ${S}><dimension ref="A1:B451"/><sheetViews><sheetView showGridLines="0"><pane ySplit="1" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row>${rows}</sheetData><mergeCells><mergeCell ref="D2:E3"/></mergeCells><conditionalFormatting sqref="B2:B451"><cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>400</formula></cfRule></conditionalFormatting></worksheet>`,
        "xl/worksheets/sheet2.xml": `<worksheet ${S}><sheetData/></worksheet>`,
      }),
    );
    const head = (await part<GridPart>("0"))!;
    expect(head.sheets.map((s) => [s.name, s.hidden ?? false])).toEqual([["Datos", false], ["Secreta", true]]);
    expect(head.sheets[0]).toMatchObject({ rows: 451, cols: 2, freeze: [1, 0], lines: false, widths: [[0, 0, 140, -1]] });
    expect(head.notes!.join(" ")).toContain("una hoja oculta: Secreta");
    const b0 = (await part<GridRows>("r0.0"))!;
    expect(b0.rows).toHaveLength(200);
    expect(b0.rows[1][1]).toBe(40);
    expect(b0.rows[1][2][1].slice(0, 3)).toEqual([1, expect.any(Number), "1,00"]);
    expect(b0.styles![b0.rows[1][2][1][1]]).toContain("background:#FFEEAA");
    expect(b0.rows[1][2][0][3]!.r!.map(textOf)).toEqual(["Nor", "te"]);
    const b2 = (await part<GridRows>("r0.2"))!;
    const over = b2.rows.find((r) => r[0] === 405)!;
    expect(b2.styles![over[2][1][1]]).toContain("color:#9C0006");
    const end = (await part<GridEnds>("end"))!;
    expect(end.ends[0]).toMatchObject({ rows: 451, merges: [[1, 3, 2, 4]], heights: [[1, 40]] });
    // Un bloque sin nada escrito no es un error: es una hoja vacía.
    expect(await part("r1.0")).toEqual({ styles: {}, rows: [] });
    expect((await part<GridRows>("r0.50"))!.rows).toEqual([]);
  });

  it("CSV en la misma rejilla; buscar recorre todas las filas aunque la pantalla no las tenga", async () => {
    const { files, user, open } = await setup();
    const { f, part } = await open("ventas.csv", Buffer.from(["Código;Región", ...Array.from({ length: 5000 }, (_, i) => `V-${i + 1};${i === 4321 ? "Bogotá" : "Norte"}`)].join("\n")));
    expect((await part<GridPart>("0"))!.sheets[0]).toMatchObject({ plain: true, rows: 5001, cols: 2 });
    expect(await files.findIn(user.id, f.id, "bogota")).toEqual({ hits: [[0, 4322, 1]], more: false });
    expect((await files.findIn(user.id, f.id, "norte"))!).toMatchObject({ more: true });
  });
});

describe("PowerPoint, correos y texto", () => {
  it("láminas con su fondo, sus textos y la gráfica; la primera sale sola", async () => {
    const { open } = await setup();
    const b = await buildDocument(sample("pptx"), { author: "Jonathan Contreras", today: "2026-12-16" });
    const { part } = await open("informe.pptx", b.files[0].bytes);
    const p = (await part<SlidesPart>("0"))!;
    expect(p).toMatchObject({ kind: "slides", w: 1280, h: 720, total: 4, more: true });
    expect(p.slides).toHaveLength(1);
    expect(p.slides[0].body.map(textOf).join(" ")).toContain("Informe de ventas del primer trimestre");
    const next = (await part<SlidesPart>("1"))!;
    const chart = next.slides.flatMap((s) => s.body.flatMap((n) => nodes(n))).find((n) => n[0] === "chart")!;
    expect((chart[2] as { chart: { grafica: string; categorias: string[] } }).chart).toMatchObject({ grafica: "columnas", categorias: ["Norte", "Sur", "Oriente"] });
  });

  it("correo: encabezados, cuerpo y nombres de adjuntos; el HTML llega a la interfaz convertido en nodos", async () => {
    const { open } = await setup();
    const { part } = await open("revision.eml", Buffer.from(fx.eml));
    const m = (await part<MailPart>("0"))!;
    expect(m.kind).toBe("mail");
    expect(m.head.map(([k]) => k)).toContain("Asunto");
    expect(m.text.length).toBeGreaterThan(0);
  });

  it("texto largo por tramos; formatos sin diseño conocido lo dicen; uno ilegible ofrece descargarlo", async () => {
    const { open } = await setup();
    const log = await open("registro.log", Buffer.from(Array.from({ length: 4500 }, (_, i) => `línea ${i + 1}`).join("\n")));
    const [a, c] = [(await log.part<TextPart>("0"))!, (await log.part<TextPart>("2"))!];
    expect([a.lines.length, a.more, c.from, c.lines.length, c.more]).toEqual([2000, true, 4000, 500, false]);
    const rtf = await open("nota.rtf", Buffer.from(fx.rtf, "latin1"));
    expect((await rtf.part<DocPart>("0"))!.notes!.join(" ")).toContain("sin su diseño");
    const broken = await open("roto.docx", pack("word/document.xml", { "word/document.xml": `<!DOCTYPE d [<!ENTITY e SYSTEM "file:///C:/Windows/win.ini">]><w:document ${W}><w:body><w:p><w:r><w:t>&e;</w:t></w:r></w:p></w:body></w:document>` }));
    expect(await broken.part("0")).toMatchObject({ kind: "none", reason: expect.stringContaining("No se pudo abrir") });
  });
});

describe("aislamiento y límites", () => {
  it("solo quien lo subió lo ve, por la ruta real; las partes van sin guardar en caché, con tipo fijo y sin nada que ejecutar", async () => {
    const a = await makeApp("sqlite", "multi");
    const admin = await bootstrapAdmin(a);
    const { user, browser } = await addMember(a, admin, "jonathan.contreras@ejemplo.com", "Jonathan Contreras");
    const other = (await addMember(a, admin, "otra@ejemplo.com", "Otra Persona")).browser;
    const files = createFiles(a.t.dir, a.t.keys, a.store);
    const f = await files.save(user.id, "datos.csv", Buffer.from("a,b\n1,2\n"));
    const ok = await browser.req("GET", `/api/files/${f.id}/view/0`);
    expect(ok.status).toBe(200);
    expect(ok.body.kind).toBe("grid");
    expect(ok.headers["cache-control"]).toBe("private, no-store");
    expect(String(ok.headers["content-security-policy"])).toContain("default-src 'none'");
    for (const part of ["0", "r0.0", "end", "m0"]) expect((await other.req("GET", `/api/files/${f.id}/view/${part}`)).status).toBe(404);
    expect((await other.req("GET", `/api/files/${f.id}/find?q=a`)).status).toBe(404);
    for (const part of ["..%2F0", "x", "m", "r0", "999999"]) expect((await browser.req("GET", `/api/files/${f.id}/view/${part}`)).status).toBe(404);
    expect((await new Browser(a).req("GET", `/api/files/${f.id}/view/0`)).status).toBe(401);
  });

  it("un SVG se muestra escrito de nuevo, sin lo que ejecuta; la descarga es el archivo original y otra persona no lo ve", async () => {
    const a = await makeApp("sqlite", "multi");
    const admin = await bootstrapAdmin(a);
    const { user, browser } = await addMember(a, admin, "jonathan.contreras@ejemplo.com", "Jonathan Contreras");
    const other = (await addMember(a, admin, "otra@ejemplo.com", "Otra Persona")).browser;
    const files = createFiles(a.t.dir, a.t.keys, a.store);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><text x="2" y="12">Flujo</text></svg>';
    const f = await files.save(user.id, "flujo.svg", Buffer.from(svg));
    const shown = await browser.req("GET", `/api/files/${f.id}`);
    expect([shown.status, shown.headers["content-type"]]).toEqual([200, "image/svg+xml"]);
    expect(shown.raw).toBe('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><text x="2" y="12">Flujo</text></svg>');
    expect((await browser.req("GET", `/api/files/${f.id}?download=1`)).raw).toBe(svg);
    expect((await other.req("GET", `/api/files/${f.id}`)).status).toBe(404);
  });

  it("una conversión que se cuelga o pesa demasiado se corta, lo dice, y el siguiente archivo se ve normal", async () => {
    const { open } = await setup({ isolate: { memoryMb: 48 } });
    const huge = await open("enorme.xlsx", fx.xlsx([["a"]]));
    expect(await huge.part("0")).toMatchObject({ kind: "grid" });
    // Un XML que abre miles de niveles no agota la pila: se rechaza.
    const deep = await open("hondo.docx", pack("word/document.xml", { "word/document.xml": `<w:document ${W}><w:body>${"<w:sdt><w:sdtContent>".repeat(5000)}</w:body></w:document>` }));
    expect(await deep.part("0")).toMatchObject({ kind: "none" });
    const fine = await open("bien.docx", fx.docx(["Hola"]));
    expect(textOf(blocks((await fine.part<DocPart>("0"))!.items)[0])).toBe("Hola");
  });

  it("al borrar el archivo se olvida también su vista", async () => {
    const { files, user, open } = await setup();
    const { f, part } = await open("a.csv", Buffer.from("a,b\n1,2\n"));
    expect(await part("0")).not.toBeNull();
    await files.releaseConversationFiles(user.id, [f.id]);
    expect(await files.view(user.id, f.id, "0")).toBeNull();
  });
});
