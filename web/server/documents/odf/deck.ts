/** Presentación de OpenDocument (.odp): las mismas láminas del PowerPoint (shared/slides.ts), con títulos de verdad, tablas y notas. */
import { formatValue, plain, type DocIR } from "../../../shared/documents.js";
import { CHART_SCALE, SLIDE, layoutSlide, type Box, type Para, type SlideEl } from "../../../shared/slides.js";
import type { Assets } from "../images/index.js";
import { esc } from "../ooxml.js";
import { Pictures, Styles, ink, locale, packOdf, pageLayout, pt, runs, textOf, withCrops } from "./base.js";

export async function buildOdp(doc: DocIR, created: Date, raw: Assets): Promise<Buffer> {
  const { tema: theme, idioma: lang } = doc;
  const laid = doc.diapositivas.map((s, i) => layoutSlide(s, doc, i));
  // La imagen llena su caja sin estirarse: se recorta a su proporción.
  const ratioOf = (el: Extract<SlideEl, { k: "image" }>) => (el.round ? 1 : el.w / el.h);
  const assets = await withCrops(raw, laid.flatMap((l) => l.els.flatMap((el) => (el.k === "image" ? [{ image: { ...el.image, recorte: el.round ? ("circulo" as const) : el.image.recorte }, ratio: ratioOf(el) }] : []))));
  const auto = new Styles();
  const media = new Pictures();
  const place = (b: Box) => `svg:x="${pt(b.x)}" svg:y="${pt(b.y)}" svg:width="${pt(Math.max(0.1, b.w))}" svg:height="${pt(Math.max(0.1, b.h))}"`;
  const flat = (fill?: string) => `<style:graphic-properties draw:stroke="none" ${fill ? `draw:fill="solid" draw:fill-color="#${fill}"` : 'draw:fill="none"'} draw:shadow="hidden" draw:auto-grow-height="false" draw:auto-grow-width="false" fo:padding-top="0pt" fo:padding-bottom="0pt" fo:padding-left="0pt" fo:padding-right="0pt" fo:min-height="0pt" fo:wrap-option="wrap"`;
  const picture = auto.add("graphic", `${flat()}/>`);

  const para = (p: Para, first: boolean): string => {
    const align = p.align === "right" ? "end" : p.align === "center" ? "center" : "start";
    const indent = 20 * (p.size / 18);
    const style = auto.add("paragraph", `<style:paragraph-properties fo:text-align="${align}" fo:line-height="98%" fo:margin-top="${pt(first ? 0 : (p.gap ?? 0))}" fo:margin-bottom="0pt"${p.bullet ? ` fo:margin-left="${pt(indent)}" fo:text-indent="${pt(-indent)}"` : ' fo:margin-left="0pt" fo:text-indent="0pt"'}/>${ink({ size: p.size, color: p.color, b: Boolean(p.bold), i: p.italic })}`);
    const inner = `<text:p text:style-name="${style}">${p.runs.map((r) => runsOf(r, p)).join("")}</text:p>`;
    if (!p.bullet) return inner;
    const list = auto.raw(`l${p.bullet}${p.bulletColor}${indent}`, (n) => `<text:list-style style:name="${n}"><text:list-level-style-bullet text:level="1" text:bullet-char="${esc(p.bullet!)}"><style:list-level-properties text:space-before="0pt" text:min-label-width="${pt(indent)}"/><style:text-properties fo:font-family="Arial" fo:color="#${p.bulletColor ?? p.color}" fo:font-size="100%"/></text:list-level-style-bullet></text:list-style>`);
    return `<text:list text:style-name="${list}"><text:list-item>${inner}</text:list-item></text:list>`;
  };
  const runsOf = (r: Para["runs"][number], p: Para): string => {
    const style = auto.add("text", ink({ size: p.size, color: r.l ? theme.accent : p.color, b: Boolean(p.bold || r.b), i: p.italic || r.i, font: theme.font }));
    const span = `<text:span text:style-name="${style}">${textOf(r.t)}</text:span>`;
    return r.l ? `<text:a xlink:type="simple" xlink:href="${esc(r.l)}">${span}</text:a>` : span;
  };

  const table = (el: Extract<SlideEl, { k: "table" }>): string => {
    const t = el.table;
    const row = (cells: string, h: number) => `<table:table-row table:style-name="${auto.add("table-row", `<style:table-row-properties style:row-height="${pt(h)}"/>`)}">${cells}</table:table-row>`;
    const cell = (text: string, j: number, o: { head?: boolean; fill?: string; bold?: boolean; top?: boolean }) => {
      const align = { izquierda: "start", centro: "center", derecha: "end" }[t.columnas[j].alinear];
      const border = ` fo:border-left="none" fo:border-right="none" fo:border-top="${o.top ? `1pt solid #${theme.ink}` : "none"}" fo:border-bottom="${o.head ? "none" : `0.5pt solid #${theme.lineSoft}`}"`;
      const box = auto.add("table-cell", `<style:table-cell-properties style:vertical-align="middle"${o.fill ? ` fo:background-color="#${o.fill}"` : ""}${border} fo:padding-top="3pt" fo:padding-bottom="3pt" fo:padding-left="7pt" fo:padding-right="7pt"/><style:graphic-properties ${o.fill ? `draw:fill="solid" draw:fill-color="#${o.fill}"` : 'draw:fill="none"'} draw:textarea-vertical-align="middle" fo:padding-top="3pt" fo:padding-bottom="3pt" fo:padding-left="7pt" fo:padding-right="7pt"/><style:paragraph-properties${border}/>`);
      const p: Para = { runs: [], size: el.size, color: o.head ? theme.headInk : theme.ink, bold: o.head || o.bold };
      const style = auto.add("paragraph", `<style:paragraph-properties fo:text-align="${align}"/>${ink({ size: el.size, color: p.color, b: Boolean(p.bold) })}`);
      return `<table:table-cell table:style-name="${box}"><text:p text:style-name="${style}">${runs(text, auto, theme, { size: el.size, color: p.color, b: Boolean(p.bold), font: theme.font })}</text:p></table:table-cell>`;
    };
    const total = el.widths.reduce((a, b) => a + b, 0);
    return (
      `<draw:frame ${place(el)}><table:table table:name="Tabla">${el.widths.map((w) => `<table:table-column table:style-name="${auto.add("table-column", `<style:table-column-properties style:column-width="${pt((w / total) * el.w)}"/>`)}"/>`).join("")}` +
      row(t.columnas.map((c, j) => cell(c.titulo, j, { head: true, fill: theme.head })).join(""), el.heights[0]) +
      t.filas
        .map((r, i) => {
          const sum = t.totales && i === t.filas.length - 1;
          return row(t.columnas.map((c, j) => cell(formatValue(r[j] ?? null, c.formato, c.decimales, lang), j, { fill: sum || i % 2 ? theme.zebra : undefined, bold: sum, top: sum })).join(""), el.heights[i + 1]);
        })
        .join("") +
      `</table:table>${t.titulo ? `<svg:desc>${esc(plain(t.titulo))}</svg:desc>` : ""}</draw:frame>`
    );
  };

  const element = (el: SlideEl): string => {
    switch (el.k) {
      case "text": {
        const props = `${flat()} draw:textarea-vertical-align="${{ t: "top", ctr: "middle", b: "bottom" }[el.anchor ?? "t"]}"/>`;
        const own = el.title ? `presentation:style-name="${auto.add("presentation", props)}" presentation:class="title"` : `draw:style-name="${auto.add("graphic", props)}"`;
        return `<draw:frame ${own} draw:name="${esc(el.name)}" ${place(el)}><draw:text-box>${el.paras.map((p, i) => para(p, !i)).join("") || "<text:p/>"}</draw:text-box></draw:frame>`;
      }
      case "box":
        return `<draw:rect draw:style-name="${auto.add("graphic", `${flat(el.fill)}/>`)}" draw:name="${esc(el.name)}" ${place(el)}/>`;
      case "table":
        return table(el);
      case "chart": {
        const p = media.chart(el.chart, el.w, el.h, lang, { scale: CHART_SCALE });
        return media.frame(p.href, `draw:style-name="${picture}" ${place(el)}`, p.name, p.alt);
      }
      case "diagram": {
        const p = media.diagram(el.diagram, { w: el.w + 1, h: el.h + 1 }, theme, lang, 4);
        return media.frame(p.href, `draw:style-name="${picture}" ${place({ x: el.x + (el.w - p.w) / 2, y: el.y + (el.h - p.h) / 2, w: p.w, h: p.h })}`, p.name, p.alt);
      }
      case "image": {
        const p = media.image(el.image, assets, lang, ratioOf(el).toFixed(3));
        return p ? media.frame(p.href, `draw:style-name="${picture}" ${place(el)}`, p.name, p.alt) : "";
      }
    }
  };

  const names = new Set<string>();
  const body = laid
    .map((l, i) => {
      let name = plain(doc.diapositivas[i].titulo).slice(0, 60) || `${i + 1}`;
      while (names.has(name)) name = `${name} (${i + 1})`;
      names.add(name);
      const back = auto.add("drawing-page", `<style:drawing-page-properties draw:fill="solid" draw:fill-color="#${l.bg}" draw:background-size="border" presentation:background-visible="false" presentation:background-objects-visible="true"/>`);
      const notes = l.notes ? `<presentation:notes><draw:page-thumbnail ${place({ x: 70, y: 50, w: 472, h: 265 })} draw:page-number="${i + 1}" presentation:class="page"/><draw:frame presentation:class="notes" ${place({ x: 61, y: 340, w: 490, h: 380 })}><draw:text-box>${l.notes.split("\n").map((x) => `<text:p>${textOf(plain(x))}</text:p>`).join("")}</draw:text-box></draw:frame></presentation:notes>` : "";
      return `<draw:page draw:name="${esc(name)}" draw:style-name="${back}" draw:master-page-name="Lamina">${l.els.map(element).join("")}${notes}</draw:page>`;
    })
    .join("");
  return packOdf("odp", doc, {
    styles: `<style:default-style style:family="graphic"><style:graphic-properties draw:stroke="none" draw:fill="none"/><style:text-properties style:font-name="${esc(theme.font)}" fo:font-family="${esc(theme.font)}" fo:font-size="18pt" fo:color="#${theme.ink}" ${locale(lang)}/></style:default-style>`,
    auto,
    body,
    media,
    pageLayout: pageLayout("Lamina", SLIDE.w, SLIDE.h, { top: 0, side: 0, bottom: 0 }) + pageLayout("Notas", 612, 792, { top: 0, side: 0, bottom: 0 }),
    master: '<style:master-page style:name="Lamina" style:page-layout-name="Lamina"><presentation:notes style:page-layout-name="Notas"/></style:master-page>',
  }, created);
}
