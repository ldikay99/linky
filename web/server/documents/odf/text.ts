/** Texto de OpenDocument (.odt): la misma estructura del Word, con estilos con nombre, encabezados de verdad y tablas que repiten el suyo. */
import { DOC_TEXT, SIGN, formatValue, imageBox, type BlockIR, type DocIR, type ImageIR, type SignerIR, type TableIR } from "../../../shared/documents.js";
import { assetKey, type Assets } from "../images/index.js";
import { chartBox, columnShares, figureRoom, pageOf, signRows, tableSize } from "../layout.js";
import { esc } from "../ooxml.js";
import { Pictures, Styles, ink, locale, packOdf, pageLayout, pt, runs, textOf, withCrops, type Ink } from "./base.js";

const ALIGN = { izquierda: "start", centro: "center", derecha: "end", justificado: "justify" } as const;

export async function buildOdt(doc: DocIR, created: Date, raw: Assets): Promise<Buffer> {
  const assets = await withCrops(raw, doc.secciones.flatMap((s) => s.bloques.flatMap((b) => (b.tipo === "imagen" && b.recorte ? [{ image: b as ImageIR }] : []))));
  const { tema: theme, idioma: lang } = doc;
  const t = DOC_TEXT[lang];
  const page = pageOf(doc);
  const auto = new Styles();
  const media = new Pictures();
  let tables = 0;
  /** Un salto pendiente va en lo que sigue: un párrafo solo con el salto deja un renglón vacío arriba. */
  let jump = false;

  const para = (style: string, inner: string, props = "", more: Ink | null = null) => {
    const extra = `${props}${jump ? ' fo:break-before="page"' : ""}`;
    jump = false;
    const name = extra || more ? auto.add("paragraph", `${extra ? `<style:paragraph-properties${extra}/>` : ""}${more ? ink(more) : ""}`, { parent: style }) : style;
    return `<text:p text:style-name="${name}">${inner}</text:p>`;
  };
  const say = (s: string, base?: Ink) => runs(s, auto, theme, base);
  const heading = (level: 1 | 2, s: string) => {
    const name = jump ? auto.add("paragraph", '<style:paragraph-properties fo:break-before="page"/>', { parent: `Heading_20_${level}` }) : `Heading_20_${level}`;
    jump = false;
    return `<text:h text:style-name="${name}" text:outline-level="${level}">${say(s)}</text:h>`;
  };
  const inline = (p: { href: string; name: string; alt: string }, box: { w: number; h: number }) => media.frame(p.href, `draw:style-name="${auto.add("graphic", '<style:graphic-properties style:vertical-pos="bottom" style:vertical-rel="baseline" fo:border="none" fo:padding="0pt"/>')}" text:anchor-type="as-char" svg:width="${pt(box.w)}" svg:height="${pt(box.h)}"`, p.name, p.alt);

  const table = (b: TableIR): string => {
    const name = `Tabla${++tables}`;
    const shares = columnShares(b, lang, page.textW);
    const size = tableSize(b);
    const own = auto.add("table", `<style:table-properties style:width="${pt(page.textW)}" table:align="left" table:border-model="collapsing"${jump ? ' fo:break-before="page"' : ""}/>`);
    jump = false;
    const cell = (text: string, j: number, o: { head?: boolean; fill?: string; bold?: boolean; top?: boolean; last?: boolean }) => {
      const box = auto.add("table-cell", `<style:table-cell-properties style:vertical-align="middle" fo:padding-top="3pt" fo:padding-bottom="3pt" fo:padding-left="5pt" fo:padding-right="5pt"${o.fill ? ` fo:background-color="#${o.fill}"` : ""} fo:border-left="none" fo:border-right="none" fo:border-top="${o.top ? `1pt solid #${theme.ink}` : "none"}" fo:border-bottom="${o.last ? `1pt solid #${theme.head}` : `0.5pt solid #${theme.lineSoft}`}"/>`);
      const p = auto.add("paragraph", `<style:paragraph-properties fo:text-align="${ALIGN[b.columnas[j].alinear]}"/>${ink({ size, ...(o.head ? { b: true, color: theme.headInk } : o.bold ? { b: true } : {}) })}`, { parent: "Table_20_Contents" });
      return `<table:table-cell table:style-name="${box}" office:value-type="string"><text:p text:style-name="${p}">${say(text)}</text:p></table:table-cell>`;
    };
    const row = auto.add("table-row", '<style:table-row-properties fo:keep-together="always"/>');
    const tr = (cells: string) => `<table:table-row table:style-name="${row}">${cells}</table:table-row>`;
    return (
      `<table:table table:name="${name}" table:style-name="${own}">${shares.map((x) => `<table:table-column table:style-name="${auto.add("table-column", `<style:table-column-properties style:column-width="${pt(page.textW * x)}"/>`)}"/>`).join("")}` +
      `<table:table-header-rows>${tr(b.columnas.map((c, j) => cell(c.titulo, j, { head: true, fill: theme.head })).join(""))}</table:table-header-rows>` +
      b.filas
        .map((r, i) => {
          const last = i === b.filas.length - 1;
          const sum = b.totales && last;
          return tr(b.columnas.map((c, j) => cell(formatValue(r[j] ?? null, c.formato, c.decimales, lang), j, { fill: sum || i % 2 ? theme.zebra : undefined, bold: sum, top: sum, last })).join(""));
        })
        .join("") +
      "</table:table>"
    );
  };

  const image = (b: ImageIR): string => {
    const room = figureRoom(page);
    const box = imageBox(b, room.w, room.h);
    const p = media.image(b, assets, lang);
    if (!p) return "";
    if (b.alrededor) {
      const left = b.alinear === "izquierda";
      const style = auto.add("graphic", `<style:graphic-properties style:wrap="${left ? "right" : "left"}" style:number-wrapped-paragraphs="no-limit" style:horizontal-pos="${left ? "left" : "right"}" style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-${left ? "right" : "left"}="11pt" fo:margin-bottom="7pt" fo:border="none" fo:padding="0pt"/>`);
      return para("Standard", media.frame(p.href, `draw:style-name="${style}" text:anchor-type="paragraph" svg:width="${pt(box.w)}" svg:height="${pt(box.h)}"`, p.name, p.alt), ' fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="1pt" fo:keep-with-next="always"');
    }
    const align = ` fo:text-align="${ALIGN[b.alinear ?? "centro"]}"`;
    return para("Figure", inline(p, box), `${align}${b.pie ? ' fo:keep-with-next="always"' : ""}`) + (b.pie ? para("Source", say(b.pie), align) : "");
  };

  const signatures = (list: SignerIR[]): string =>
    signRows(list, page)
      .map((r, _i, all) => {
        const per = all[0].length;
        const width = Math.min(215, page.textW / per);
        const col = auto.add("table-column", `<style:table-column-properties style:column-width="${pt(width)}"/>`);
        const own = auto.add("table", `<style:table-properties style:width="${pt(width * per)}" table:align="left"/>`);
        const tight = "Signature";
        const sign = (s?: SignerIR) => {
          const size = s?.px ?? { w: 3, h: 1 };
          const k = Math.min(SIGN.space / size.h, (width - 30) / size.w);
          const a = s?.firma ? assets.get(assetKey(s.firma, true)) : undefined;
          const pic = a ? inline({ href: media.add(assetKey(s!.firma!, true), a.bytes, a.type), name: lang === "es" ? "Firma" : "Signature", alt: s!.nombre ? `Firma de ${s!.nombre}` : "Firma" }, { w: size.w * k, h: size.h * k }) : "";
          const line = auto.add("paragraph", `<style:paragraph-properties fo:keep-with-next="always" fo:margin-right="18pt"${s ? ` fo:border-bottom="0.75pt solid #${theme.ink}" fo:padding-bottom="1pt"` : ""}/>`, { parent: tight });
          return `<table:table-cell table:style-name="${auto.add("table-cell", '<style:table-cell-properties style:vertical-align="bottom" fo:border="none" fo:padding="0pt"/>')}" office:value-type="string"><text:p text:style-name="${line}">${pic}</text:p></table:table-cell>`;
        };
        const data = (s?: SignerIR) => {
          const lines = s ? [s.nombre && say(s.nombre, { b: true, size: 10.5 }), s.cargo && say(s.cargo, { color: theme.muted, size: 9.5 }), s.fecha && say(s.fecha, { color: theme.muted, size: 9.5 })].filter((x): x is string => !!x) : [];
          return `<table:table-cell table:style-name="${auto.add("table-cell", '<style:table-cell-properties fo:border="none" fo:padding="0pt"/>')}" office:value-type="string">${(lines.length ? lines : [""]).map((x) => `<text:p text:style-name="${tight}">${x}</text:p>`).join("")}</table:table-cell>`;
        };
        const cells = Array.from({ length: per }, (_, i) => r[i] as SignerIR | undefined);
        const tall = auto.add("table-row", `<style:table-row-properties style:min-row-height="${pt(SIGN.space + 6)}" fo:keep-together="always"/>`);
        return `${para(tight, "", ' fo:keep-with-next="always"')}<table:table table:name="Firmas${++tables}" table:style-name="${own}"><table:table-column table:style-name="${col}" table:number-columns-repeated="${per}"/><table:table-row table:style-name="${tall}">${cells.map(sign).join("")}</table:table-row><table:table-row>${cells.map(data).join("")}</table:table-row></table:table>`;
      })
      .join("") + para(tightGap, "");
  const tightGap = "Gap";

  const block = (b: BlockIR): string => {
    const caption = (s?: string) => (s ? para("Caption", say(s)) : "");
    const end = (f?: string) => (f ? para("Source", say(`${t.source}: ${f}`)) : para(tightGap, ""));
    switch (b.tipo) {
      case "parrafo":
        return para(b.estilo === "destacado" ? "Callout" : b.estilo === "nota" ? "Note" : "Standard", say(b.texto), b.alinear ? ` fo:text-align="${ALIGN[b.alinear]}"` : "");
      case "subtitulo":
        return heading(2, b.texto);
      case "lista": {
        const items = b.items.map((it) => `<text:list-item>${para("List_20_Contents", say(it))}</text:list-item>`).join("");
        return `<text:list text:style-name="${b.ordenada ? "Numbered" : "Bulleted"}"${b.ordenada ? ' text:continue-numbering="false"' : ""}>${items}</text:list>`;
      }
      case "tabla":
        return caption(b.titulo) + table(b) + end(b.fuente);
      case "grafica": {
        const box = chartBox(b, page);
        return caption(b.titulo) + para("Figure", inline(media.chart(b, box.w, box.h, lang), box), ` fo:text-align="${ALIGN[b.alinear ?? "centro"]}"`) + end(b.fuente);
      }
      case "diagrama": {
        const d = media.diagram(b, figureRoom(page), theme, lang);
        return caption(b.titulo) + para("Figure", inline(d, d), ` fo:text-align="${ALIGN[b.alinear ?? "centro"]}"`) + end(b.fuente);
      }
      case "imagen":
        return image(b);
      case "firmas":
        return signatures(b.firmantes);
      case "salto":
        jump = true;
        return "";
    }
  };

  const head: string[] = [];
  if (doc.portada) {
    const gap = page.landscape ? 60 : 130;
    head.push(para("Standard", "", ` fo:margin-top="${pt(gap)}" fo:margin-bottom="12pt" fo:border-bottom="4.5pt solid #${theme.accent}"`), para("Title", say(doc.titulo), "", { size: 36 }));
    if (doc.subtitulo) head.push(para("Subtitle", say(doc.subtitulo)));
    for (const d of doc.portada.detalle) head.push(para("Standard", say(d), ' fo:margin-bottom="3pt"', { color: theme.muted, size: 12 }));
    if (doc.autoria) head.push(para("Standard", `${textOf(`${t.by} ${doc.autor}`)}<text:line-break/>${say(formatValue(doc.fecha, "fecha", 0, lang), { color: theme.muted, size: 11 })}`, ` fo:margin-top="${pt(gap + 50)}"`, { size: 12 }));
    jump = true;
  } else {
    head.push(para("Title", say(doc.titulo)));
    if (doc.subtitulo) head.push(para("Subtitle", say(doc.subtitulo)));
    if (doc.autoria) head.push(para("Standard", say(`${t.by} ${doc.autor} · ${formatValue(doc.fecha, "fecha", 0, lang)}`), ` fo:border-bottom="0.75pt solid #${theme.line}" fo:padding-bottom="6pt" fo:margin-bottom="10pt"`, { color: theme.muted, size: 10 }));
  }
  const body = head.join("") + doc.secciones.map((s) => (s.titulo ? heading(1, s.titulo) : "") + s.bloques.map(block).join("")).join("");

  const style = (name: string, shown: string, props: string, o: Ink = {}, more = "", tabs = "") => `<style:style style:name="${name}" style:display-name="${shown}" style:family="paragraph" style:parent-style-name="Standard" style:class="text"${more}><style:paragraph-properties ${props}>${tabs}</style:paragraph-properties>${ink(o)}</style:style>`;
  const note = (bar: string, fill: string) => `fo:background-color="#${fill}" fo:border-left="3pt solid #${bar}" fo:padding-left="8pt" fo:padding-right="7pt" fo:padding-top="6pt" fo:padding-bottom="6pt" fo:margin-top="8pt" fo:margin-bottom="8pt"`;
  const level = (n: number, kind: string) => `${kind}<style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" fo:text-indent="-18pt" fo:margin-left="${36 + (n - 1) * 20}pt"/></style:list-level-properties>`;
  const styles =
    `<style:default-style style:family="paragraph"><style:paragraph-properties fo:orphans="2" fo:widows="2"/><style:text-properties style:font-name="${esc(theme.font)}" fo:font-family="${esc(theme.font)}" fo:font-size="11pt" fo:color="#${theme.ink}" ${locale(lang)}/></style:default-style>` +
    '<style:style style:name="Standard" style:family="paragraph" style:class="text"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="6pt" fo:line-height="120%"/></style:style>' +
    style("Title", "Title", 'fo:margin-bottom="6pt" fo:keep-with-next="always" fo:line-height="100%"', { b: true, size: 30, color: theme.title }) +
    style("Subtitle", "Subtitle", 'fo:margin-bottom="10pt"', { size: 15, color: theme.muted }) +
    style("Heading_20_1", "Heading 1", `fo:margin-top="20pt" fo:margin-bottom="8pt" fo:keep-with-next="always" fo:line-height="100%" fo:border-bottom="0.75pt solid #${theme.line}" fo:padding-bottom="3pt"`, { b: true, size: 17, color: theme.title }, ' style:default-outline-level="1"') +
    style("Heading_20_2", "Heading 2", 'fo:margin-top="14pt" fo:margin-bottom="5pt" fo:keep-with-next="always" fo:line-height="100%"', { b: true, size: 13 }, ' style:default-outline-level="2"') +
    style("Caption", "Caption", 'fo:margin-top="12pt" fo:margin-bottom="5pt" fo:keep-with-next="always" fo:line-height="100%"', { b: true, size: 10.5 }) +
    style("Source", "Source", 'fo:margin-top="4pt" fo:margin-bottom="12pt" fo:line-height="100%"', { i: true, size: 9, color: theme.muted }) +
    style("Figure", "Figure", 'fo:margin-top="3pt" fo:margin-bottom="3pt" fo:line-height="100%"') +
    style("Callout", "Callout", note(theme.accent, theme.callout)) +
    style("Note", "Note", note("B8A21E", theme.note), { color: theme.muted }) +
    style("List_20_Contents", "List Contents", 'fo:margin-bottom="3pt"') +
    style("Table_20_Contents", "Table Contents", 'fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="105%"', { size: 10 }) +
    style("Signature", "Signature", 'fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="100%"') +
    style("Gap", "Gap", 'fo:margin-top="0pt" fo:margin-bottom="0pt" fo:line-height="8pt"', { size: 4 }) +
    style("Footer", "Footer", `fo:margin-bottom="0pt" fo:border-top="0.5pt solid #${theme.line}" fo:padding-top="6pt"`, { size: 9, color: theme.muted }, "", `<style:tab-stops><style:tab-stop style:position="${pt(page.textW)}" style:type="right"/></style:tab-stops>`) +
    '<style:style style:name="Bullet_20_Symbols" style:display-name="Bullet Symbols" style:family="text"/>' +
    `<text:outline-style style:name="Outline">${[1, 2].map((n) => `<text:outline-level-style text:level="${n}" style:num-format=""/>`).join("")}</text:outline-style>` +
    `<text:list-style style:name="Bulleted">${["•", "–", "·"].map((c, i) => `${level(i + 1, `<text:list-level-style-bullet text:level="${i + 1}" text:bullet-char="${c}">`)}<style:text-properties fo:color="#${theme.accent}"/></text:list-level-style-bullet>`).join("")}</text:list-style>` +
    `<text:list-style style:name="Numbered">${["1", "a", "i"].map((f, i) => `${level(i + 1, `<text:list-level-style-number text:level="${i + 1}" style:num-suffix="." style:num-format="${f}">`)}<style:text-properties fo:color="#${theme.title}" fo:font-weight="bold"/></text:list-level-style-number>`).join("")}</text:list-style>`;

  const short = doc.titulo.length > 70 ? `${doc.titulo.slice(0, 69)}…` : doc.titulo;
  const foot = `<style:footer><text:p text:style-name="Footer">${textOf(short)}<text:tab/>${t.page} <text:page-number text:select-page="current">1</text:page-number> ${t.of} <text:page-count>1</text:page-count></text:p></style:footer>`;
  return packOdf("odt", doc, {
    styles,
    auto,
    body,
    media,
    pageLayout: pageLayout("Pagina", page.w, page.h, { top: page.top, side: page.side, bottom: 30 }, '<style:footer-style><style:header-footer-properties fo:min-height="35pt" fo:margin-top="12pt"/></style:footer-style>'),
    master: `<style:master-page style:name="Standard" style:page-layout-name="Pagina">${foot}</style:master-page>`,
  }, created);
}
