/**
 * Los formatos de texto que se piden en una oficina, desde el mismo contenido: texto plano (.txt, con las tablas alineadas),
 * página web (.html, sola y sin scripts, con las gráficas dibujadas), texto enriquecido (.rtf, para procesadores antiguos) y datos
 * (.json y .xml). Los números de los datos van crudos; los que lee una persona, con los separadores de su idioma.
 */
import { diagramAlt, diagramName, diagramText, fitDiagram } from "../../shared/diagram/index.js";
import { diagramScene } from "../../shared/diagram/scene.js";
import { DOC_TEXT, chartAlt, chartName, formatValue, imageBox, parseInline, plain, type BlockIR, type ChartIR, type DocIR, type Lang, type Scalar, type TableIR } from "../../shared/documents.js";
import { chartScene, onTheme, sceneToSvg } from "../../shared/chartScene.js";
import { assetKey, type Assets } from "./images/index.js";
import { esc } from "./ooxml.js";

type ChartBlock = Extract<BlockIR, { tipo: "grafica" }>;

/** Los datos de una gráfica como tabla: lo que queda de ella donde no se puede dibujar. */
export function chartTable(c: ChartIR, lang: Lang): TableIR {
  const num = (titulo: string, eje2?: boolean) => ({ titulo, ...(eje2 && c.formato2 ? c.formato2 : { formato: c.formato === "texto" ? ("decimal" as const) : c.formato, decimales: c.decimales }), alinear: "derecha" as const });
  const txt = (titulo: string) => ({ titulo, formato: "texto" as const, decimales: 0, alinear: "izquierda" as const });
  if (c.grafica === "dispersion") {
    const several = c.series.length > 1;
    return {
      columnas: [...(several ? [txt(lang === "es" ? "Serie" : "Series")] : []), { ...txt(c.ejeX ?? "X"), alinear: "derecha" }, num(several ? (c.ejeY ?? "Y") : c.series[0].nombre)],
      filas: c.series.flatMap((s) => s.valores.map((v, i): Scalar[] => [...(several ? [s.nombre] : []), s.x![i], v])),
      totales: false,
    };
  }
  return { columnas: [txt(c.ejeX ?? ""), ...c.series.map((s) => num(s.nombre, s.eje2))], filas: c.categorias.map((k, i): Scalar[] => [k, ...c.series.map((s) => s.valores[i] ?? null)]), totales: false };
}

/** Lo que queda en palabras de un diagrama, una imagen o unas firmas donde no se dibujan. */
export function figureText(b: BlockIR, lang: Lang): string[] | null {
  if (b.tipo === "diagrama") return [`${diagramName(b.clase, lang)}${b.titulo ? `: ${b.titulo}` : ""}`, ...diagramText(b, lang)];
  if (b.tipo === "imagen") return [`[${lang === "es" ? "Imagen" : "Picture"}${b.pie || b.alt ? `: ${b.pie ?? b.alt}` : ""}]`];
  if (b.tipo === "firmas") return b.firmantes.flatMap((s) => ["", "______________________________", ...[s.nombre, s.cargo, s.fecha].filter((x): x is string => !!x)]);
  return null;
}

const cells = (t: TableIR, lang: Lang) => t.filas.map((r) => t.columnas.map((c, j) => plain(formatValue(r[j] ?? null, c.formato, c.decimales, lang))));

// ---- texto plano
const WIDTH = 80;

function wrapText(text: string, width: number, indent = ""): string {
  return text
    .split("\n")
    .flatMap((line) => {
      const out: string[] = [];
      let now = "";
      for (const w of line.split(/\s+/).filter(Boolean)) {
        if (now && now.length + w.length + 1 > width) {
          out.push(now);
          now = indent + w;
        } else now = now ? `${now} ${w}` : w;
      }
      out.push(now);
      return out;
    })
    .join("\r\n");
}

const readableText = (s: string) => parseInline(s).map((r) => (r.l && r.l !== r.t ? `${r.t} (${r.l.replace(/^mailto:/, "")})` : r.t)).join("");

function textTable(t: TableIR, lang: Lang): string {
  const head = t.columnas.map((c) => c.titulo);
  const rows = cells(t, lang).map((r) => r.map((v) => v.replace(/\s*\n\s*/g, " ")));
  const w = head.map((h, j) => Math.max(h.length, ...rows.map((r) => r[j].length)));
  const line = (r: string[]) => r.map((v, j) => (t.columnas[j].alinear === "derecha" ? v.padStart(w[j]) : j === r.length - 1 ? v : v.padEnd(w[j]))).join("  ").trimEnd();
  const rule = w.map((n) => "-".repeat(n)).join("  ");
  const out = [line(head), rule, ...rows.map(line)];
  if (t.totales && rows.length > 1) out.splice(out.length - 1, 0, rule);
  return out.join("\r\n");
}

export function buildTxt(doc: DocIR): Buffer {
  const lang = doc.idioma;
  const t = DOC_TEXT[lang];
  const out: string[] = [`${wrapText(doc.titulo, WIDTH)}\r\n${"=".repeat(Math.min(WIDTH, doc.titulo.length))}`];
  if (doc.subtitulo) out.push(wrapText(doc.subtitulo, WIDTH));
  if (doc.portada?.detalle.length) out.push(doc.portada.detalle.join("\r\n"));
  if (doc.autoria) out.push(`${t.by} ${doc.autor} · ${formatValue(doc.fecha, "fecha", 0, lang)}`);
  for (const s of doc.secciones) {
    if (s.titulo) out.push(`\r\n${s.titulo}\r\n${"-".repeat(Math.min(WIDTH, s.titulo.length))}`);
    for (const b of s.bloques) {
      if (b.tipo === "parrafo") out.push(wrapText(readableText(b.texto), WIDTH));
      else if (b.tipo === "subtitulo") out.push(`${readableText(b.texto)}:`);
      else if (b.tipo === "lista") out.push(b.items.map((it, i) => wrapText(`${b.ordenada ? `${i + 1}.` : "-"} ${readableText(it)}`, WIDTH, "  ")).join("\r\n"));
      else if (b.tipo === "tabla" || b.tipo === "grafica") {
        const title = b.tipo === "grafica" ? `${b.titulo ?? ""}${b.titulo ? " " : ""}(${chartName(b.grafica, lang).toLowerCase()})` : b.titulo;
        out.push([...(title ? [title] : []), textTable(b.tipo === "tabla" ? b : chartTable(b, lang), lang), ...(b.fuente ? [`${t.source}: ${b.fuente}`] : [])].join("\r\n"));
      } else {
        const lines = figureText(b, lang);
        if (lines) out.push(lines.map((x, i) => wrapText(b.tipo === "diagrama" && i ? `- ${x}` : x, WIDTH, "  ")).join("\r\n"));
      }
    }
  }
  return Buffer.from(`\ufeff${out.join("\r\n\r\n")}\r\n`, "utf8");
}

// ---- página web
export function buildHtml(doc: DocIR, assets: Assets = new Map()): Buffer {
  const lang = doc.idioma;
  const t = DOC_TEXT[lang];
  const th = doc.tema;
  const inline = (s: string) =>
    parseInline(s)
      .map((r) => {
        const x = esc(r.t).replace(/\n/g, "<br>");
        return r.l ? `<a href="${esc(r.l)}">${x}</a>` : r.b ? `<strong>${x}</strong>` : r.i ? `<em>${x}</em>` : x;
      })
      .join("");
  const align = { izquierda: "", centro: ' class="c"', derecha: ' class="r"' } as const;
  const table = (b: TableIR) =>
    `<div class="tabla"><table><thead><tr>${b.columnas.map((c) => `<th${align[c.alinear]}>${inline(c.titulo)}</th>`).join("")}</tr></thead><tbody>${b.filas
      .map((r, i) => `<tr${b.totales && i === b.filas.length - 1 ? ' class="total"' : ""}>${b.columnas.map((c, j) => `<td${align[c.alinear]}>${inline(formatValue(r[j] ?? null, c.formato, c.decimales, lang))}</td>`).join("")}</tr>`)
      .join("")}</tbody></table></div>`;
  const chart = (c: ChartBlock) => {
    const w = c.ancho ? Math.min(760, (c.ancho * 96) / 2.54) : 760;
    return sceneToSvg(onTheme(chartScene(c, w, c.alto ? (c.alto * 96) / 2.54 : c.grafica === "torta" || c.grafica === "dona" ? 340 : 380, lang), th), chartAlt(c, lang));
  };
  const source = (s?: string) => (s ? `<p class="fuente">${t.source}: ${inline(s)}</p>` : "");
  const block = (b: BlockIR): string => {
    switch (b.tipo) {
      case "parrafo":
        return `<p${b.estilo !== "normal" ? ` class="${b.estilo}"` : b.alinear && b.alinear !== "izquierda" ? ` class="${{ centro: "c", derecha: "r", justificado: "j" }[b.alinear]}"` : ""}>${inline(b.texto)}</p>`;
      case "subtitulo":
        return `<h3>${inline(b.texto)}</h3>`;
      case "lista":
        return `<${b.ordenada ? "ol" : "ul"}>${b.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${b.ordenada ? "ol" : "ul"}>`;
      case "tabla":
        return `<figure>${b.titulo ? `<figcaption>${inline(b.titulo)}</figcaption>` : ""}${table(b)}${source(b.fuente)}</figure>`;
      case "grafica":
        return `<figure>${b.titulo ? `<figcaption>${inline(b.titulo)}</figcaption>` : ""}${chart(b)}${source(b.fuente)}</figure>`;
      case "diagrama": {
        const { laid, w } = fitDiagram(b, { w: 760, h: 900 }, { theme: th, lang });
        const svg = sceneToSvg(diagramScene(laid), diagramAlt(b, lang)).replace(/ width="[^"]*" height="[^"]*"/, ` style="max-width:${Math.round(w * 1.15)}px;display:block;margin:0 auto"`);
        return `<figure class="diagrama">${b.titulo ? `<figcaption>${inline(b.titulo)}</figcaption>` : ""}${svg}${source(b.fuente)}</figure>`;
      }
      case "imagen": {
        const a = assets.get(assetKey(b.archivo));
        if (!a) return "";
        const box = imageBox(b, 570);
        const side = b.alrededor ? (b.alinear === "izquierda" ? "float:left;margin:.3rem 1.2rem .8rem 0" : "float:right;margin:.3rem 0 .8rem 1.2rem") : `margin:1.5rem ${b.alinear === "derecha" ? "0 1.5rem auto" : b.alinear === "izquierda" ? "auto 1.5rem 0" : "auto"}`;
        return `<figure style="width:${Math.round((box.w * 4) / 3)}px;max-width:100%;${side}"><img src="data:image/${a.type};base64,${a.bytes.toString("base64")}" alt="${esc(b.alt ?? b.pie ?? "")}" style="width:100%;aspect-ratio:${box.w.toFixed(1)}/${box.h.toFixed(1)};object-fit:cover${b.recorte === "circulo" ? ";border-radius:50%" : ""}">${b.pie ? `<p class="fuente c">${inline(b.pie)}</p>` : ""}</figure>`;
      }
      case "firmas":
        return `<div class="firmas">${b.firmantes
          .map((s) => {
            const a = s.firma ? assets.get(assetKey(s.firma, true)) : undefined;
            return `<div><div class="trazo">${a ? `<img src="data:image/png;base64,${a.bytes.toString("base64")}" alt="Firma${s.nombre ? ` de ${esc(s.nombre)}` : ""}">` : ""}</div>${s.nombre ? `<strong>${esc(s.nombre)}</strong>` : ""}${[s.cargo, s.fecha].filter(Boolean).map((x) => `<span>${esc(x!)}</span>`).join("")}</div>`;
          })
          .join("")}</div>`;
      case "salto":
        return '<hr class="salto">';
    }
  };
  const c = (x: string) => `#${x}`;
  const css = `body{margin:0;background:#fff;color:${c(th.ink)};font:16px/1.6 "${th.font}",Calibri,"Segoe UI",Arial,sans-serif}main{max-width:50rem;margin:0 auto;padding:2.5rem 1.25rem}h1{color:${c(th.title)};font-size:2rem;line-height:1.2;margin:0 0 .5rem}h2{color:${c(th.title)};font-size:1.4rem;border-bottom:1px solid ${c(th.line)};padding-bottom:.3rem;margin:2.2rem 0 .8rem}h3{font-size:1.1rem;margin:1.5rem 0 .5rem}.sub{font-size:1.15rem;color:${c(th.muted)};margin:0 0 .5rem}.autor,.fuente{color:${c(th.muted)};font-size:.85rem}figure{margin:1.5rem 0}figcaption{font-weight:700;margin-bottom:.5rem}svg{width:100%;height:auto}.tabla{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.95rem}th{background:${c(th.head)};color:${c(th.headInk)};text-align:left}th,td{padding:.45rem .65rem;border-bottom:1px solid ${c(th.lineSoft)}}tbody tr:nth-child(even){background:${c(th.zebra)}}.total td{font-weight:700;border-top:2px solid ${c(th.ink)}}.r{text-align:right}.c{text-align:center}.j{text-align:justify}.destacado,.nota{border-left:4px solid ${c(th.accent)};background:${c(th.callout)};padding:.75rem 1rem}.nota{background:${c(th.note)};border-color:#B8A21E;color:${c(th.muted)}}a{color:${c(th.accent)}}.firmas{display:flex;flex-wrap:wrap;gap:2rem;clear:both;margin:2rem 0}.firmas>div{flex:1 1 11rem;max-width:16rem;display:flex;flex-direction:column}.firmas span{color:${c(th.muted)};font-size:.9rem}.trazo{height:4.2rem;display:flex;align-items:flex-end;border-bottom:1px solid ${c(th.ink)};margin-bottom:.3rem}.trazo img{max-height:4rem;max-width:90%}h2{clear:both}.salto{border:0;break-after:page}@media print{main{padding:0}}`;
  const css2 = th.tono && th.tono !== "claro" ? darkCss(th) : "";
  const body = [
    `<h1>${inline(doc.titulo)}</h1>`,
    doc.subtitulo ? `<p class="sub">${inline(doc.subtitulo)}</p>` : "",
    ...(doc.portada?.detalle ?? []).map((d) => `<p class="sub">${inline(d)}</p>`),
    doc.autoria ? `<p class="autor">${t.by} ${esc(doc.autor)} · ${formatValue(doc.fecha, "fecha", 0, lang)}</p>` : "",
    ...doc.secciones.map((s) => `<section>${s.titulo ? `<h2>${inline(s.titulo)}</h2>` : ""}${s.bloques.map(block).join("\n")}</section>`),
  ];
  return Buffer.from(`<!doctype html>\n<html lang="${lang}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${esc(plain(doc.titulo))}</title>\n<style>${css}${css2}</style>\n</head>\n<body>\n<main>\n${body.filter(Boolean).join("\n")}\n</main>\n</body>\n</html>\n`, "utf8");
}

/**
 * Fondo oscuro o de vidrio. El vidrio es liviano a propósito: degradado fijo y tarjetas translúcidas con borde claro y sombra, sin
 * backdrop-filter ni filtros de desenfoque, que cuestan en cada cuadro y traban los equipos sin tarjeta de video.
 */
function darkCss(th: DocIR["tema"]): string {
  const c = (x: string) => `#${x}`;
  const glass = th.tono === "vidrio";
  const bg = glass && th.fondo ? `radial-gradient(ellipse at 12% 0%,${c(th.series[1] ?? th.accent)}33 0,transparent 55%),radial-gradient(ellipse at 95% 30%,${c(th.series[2] ?? th.accent)}26 0,transparent 50%),linear-gradient(160deg,${th.fondo.map(c).join(",")})` : c(th.paper);
  const card = glass ? "background:linear-gradient(160deg,rgba(255,255,255,.10),rgba(255,255,255,.03));border:1px solid rgba(255,255,255,.16);border-radius:18px;box-shadow:0 10px 30px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.14)" : `background:${c(th.zebra)};border:1px solid ${c(th.line)};border-radius:12px`;
  return `html{background:${c(th.paper)}}body{background:${bg};background-attachment:fixed;min-height:100vh}h1{${glass ? `text-shadow:0 0 28px ${c(th.accent)}66;` : ""}}figure{${card};padding:1rem 1.25rem}figure.diagrama svg{background:#fff;border-radius:12px}.tabla{border-radius:12px}th{background:${glass ? "rgba(255,255,255,.12)" : c(th.head)}}tbody tr:nth-child(even){background:${glass ? "rgba(255,255,255,.04)" : c(th.zebra)}}.destacado,.nota{${card};border-left:4px solid ${c(th.accent)}}.trazo img{background:#fff;border-radius:6px}@media print{body{background:${c(th.paper)}}}`;
}

// ---- texto enriquecido
/** Texto seguro para RTF: se escapan sus signos y lo que no es ASCII va como \\uN. */
const rtf = (s: string) =>
  [...s]
    .map((ch) => {
      if (ch === "\n") return "\\line ";
      if (/[\\{}]/.test(ch)) return `\\${ch}`;
      const cp = ch.codePointAt(0)!;
      if (cp < 32) return "";
      if (cp < 127) return ch;
      return Array.from({ length: ch.length }, (_, i) => `\\u${(ch.charCodeAt(i) << 16) >> 16}?`).join("");
    })
    .join("");

export function buildRtf(doc: DocIR): Buffer {
  const lang = doc.idioma;
  const t = DOC_TEXT[lang];
  const th = doc.tema;
  const land = doc.orientacion === "horizontal";
  const width = land ? 12960 : 9360;
  const palette = [th.ink, th.title, th.muted, th.head, th.headInk, th.zebra, th.lineSoft, th.accent];
  const inline = (s: string) =>
    parseInline(s)
      .map((r) => (r.l ? `{\\field{\\*\\fldinst HYPERLINK "${r.l.replace(/[\\{}"]/g, "")}"}{\\fldrslt{\\cf8\\ul ${rtf(r.t)}}}}` : r.b ? `{\\b ${rtf(r.t)}}` : r.i ? `{\\i ${rtf(r.t)}}` : rtf(r.t)))
      .join("");
  const p = (props: string, text: string) => `{\\pard${props} ${text}\\par}\n`;
  const q = { izquierda: "\\ql", centro: "\\qc", derecha: "\\qr", justificado: "\\qj" } as const;
  const table = (b: TableIR) => {
    const n = b.columnas.length;
    const w = b.columnas.map((c, j) => Math.min(34, Math.max(6, c.titulo.length, ...cells(b, lang).slice(0, 80).map((r) => r[j].length))));
    const sum = w.reduce((x, y) => x + y, 0);
    let at = 0;
    const edges = w.map((x) => (at += Math.round((x / sum) * width)));
    edges[n - 1] = width;
    const row = (texts: string[], o: { head?: boolean; bold?: boolean; fill?: number }) =>
      `\\trowd\\trgaph100\\trkeep${o.head ? "\\trhdr" : ""}${edges.map((e) => `\\clbrdrb\\brdrs\\brdrw10\\brdrcf7\\clvertalc${o.fill ? `\\clcbpat${o.fill}` : ""}\\cellx${e}`).join("")}\n${texts.map((x, j) => `\\pard\\intbl${q[b.columnas[j].alinear]}\\sb50\\sa50\\fs20 ${o.head ? "\\cf5\\b " : o.bold ? "\\cf1\\b " : "\\cf1 "}${x}${o.head || o.bold ? "\\b0" : ""}\\cell`).join("")}\\row\n`;
    return (
      row(b.columnas.map((c) => inline(c.titulo)), { head: true, fill: 4 }) +
      b.filas.map((r, i) => row(b.columnas.map((c, j) => inline(formatValue(r[j] ?? null, c.formato, c.decimales, lang))), { bold: b.totales && i === b.filas.length - 1, fill: i % 2 ? 6 : undefined })).join("") +
      "\\pard\\par\n"
    );
  };
  const out: string[] = [p("\\sa120\\cf2\\fs52\\b", inline(doc.titulo))];
  if (doc.subtitulo) out.push(p("\\sa160\\cf3\\fs28", inline(doc.subtitulo)));
  for (const d of doc.portada?.detalle ?? []) out.push(p("\\sa60\\cf3\\fs24", inline(d)));
  if (doc.autoria) out.push(p("\\sa240\\cf3\\fs20", rtf(`${t.by} ${doc.autor} · ${formatValue(doc.fecha, "fecha", 0, lang)}`)));
  for (const s of doc.secciones) {
    if (s.titulo) out.push(p("\\keepn\\sb320\\sa140\\cf2\\fs32\\b", inline(s.titulo)));
    for (const b of s.bloques) {
      if (b.tipo === "parrafo") out.push(p(`${q[b.alinear ?? "izquierda"]}\\sa140\\sl276\\slmult1\\fs22${b.estilo === "normal" ? "\\cf1" : "\\li280\\ri140\\cbpat6\\cf1"}`, inline(b.texto)));
      else if (b.tipo === "subtitulo") out.push(p("\\keepn\\sb220\\sa100\\cf1\\fs25\\b", inline(b.texto)));
      else if (b.tipo === "lista") b.items.forEach((it, i) => out.push(p("\\li500\\fi-300\\sa60\\cf1\\fs22", `${b.ordenada ? `${i + 1}.` : "\\bullet"}\\tab ${inline(it)}`)));
      else if (b.tipo === "tabla" || b.tipo === "grafica") {
        const title = b.tipo === "grafica" ? `${b.titulo ?? ""}${b.titulo ? " " : ""}(${chartName(b.grafica, lang).toLowerCase()})` : b.titulo;
        if (title) out.push(p("\\keepn\\sb160\\sa80\\cf1\\fs21\\b", inline(title)));
        out.push(table(b.tipo === "tabla" ? b : chartTable(b, lang)));
        if (b.fuente) out.push(p("\\sa200\\cf3\\fs18\\i", rtf(`${t.source}: ${b.fuente}`)));
      } else if (b.tipo === "salto") out.push("\\page\n");
      else for (const [i, x] of (figureText(b, lang) ?? []).entries()) out.push(p(`\\sa40\\cf1\\fs22${i || b.tipo !== "diagrama" ? "" : "\\b"}`, `${b.tipo === "diagrama" && i ? "\\bullet  " : ""}${rtf(x)}`));
    }
  }
  const color = (x: string) => `\\red${parseInt(x.slice(0, 2), 16)}\\green${parseInt(x.slice(2, 4), 16)}\\blue${parseInt(x.slice(4), 16)};`;
  return Buffer.from(
    `{\\rtf1\\ansi\\ansicpg1252\\deff0\\deflang${lang === "es" ? 9226 : 1033}{\\fonttbl{\\f0\\fswiss ${th.font};}}{\\colortbl;${palette.map(color).join("")}}\n{\\info{\\title ${rtf(plain(doc.titulo))}}{\\author ${rtf(doc.autor)}}}\n${land ? "\\landscape\\paperw15840\\paperh12240" : "\\paperw12240\\paperh15840"}\\margl1440\\margr1440\\margt1440\\margb1300\\f0\\fs22\n${out.join("")}}`,
    "latin1",
  );
}

// ---- datos
const rowsOf = (t: { columnas: TableIR["columnas"]; filas: unknown[][] }) => {
  const names = uniqueNames(t.columnas.map((c) => plain(c.titulo)));
  const raw = (v: unknown): Scalar => (v !== null && typeof v === "object" ? (v as { v: Scalar }).v : ((v ?? null) as Scalar));
  return t.filas.map((r) => Object.fromEntries(names.map((n, j) => [n, raw(r[j])])));
};
function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    return k === 1 ? n : `${n} (${k})`;
  });
}
const chartRows = (c: ChartIR, lang: Lang) => rowsOf(chartTable({ ...c, ejeX: c.ejeX ?? (c.grafica === "dispersion" ? "X" : lang === "es" ? "Categoría" : "Category") }, lang));

/** El contenido como datos: una sola tabla, su lista de filas; lo demás, con su estructura. */
export function buildJson(doc: DocIR): Buffer {
  const lang = doc.idioma;
  const head = { titulo: doc.titulo, ...(doc.subtitulo ? { subtitulo: doc.subtitulo } : {}) };
  const block = (b: BlockIR): unknown => {
    if (b.tipo === "tabla") return { tipo: "tabla", ...(b.titulo ? { titulo: b.titulo } : {}), filas: rowsOf(b), ...(b.fuente ? { fuente: b.fuente } : {}) };
    if (b.tipo === "grafica") return { tipo: "grafica", clase: b.grafica, ...(b.titulo ? { titulo: b.titulo } : {}), datos: chartRows(b, lang), ...(b.fuente ? { fuente: b.fuente } : {}) };
    if (b.tipo === "lista") return { tipo: "lista", items: b.items.map(plain) };
    if (b.tipo === "diagrama") return { tipo: "diagrama", clase: b.clase, ...(b.titulo ? { titulo: b.titulo } : {}), nodos: b.nodos, enlaces: b.enlaces };
    if (b.tipo === "imagen") return { tipo: "imagen", ...(b.pie ? { pie: b.pie } : {}) };
    if (b.tipo === "firmas") return { tipo: "firmas", firmantes: b.firmantes.map(({ firma: _f, px: _p, ...s }) => s) };
    return b.tipo === "salto" ? null : { tipo: b.tipo, texto: plain(b.texto) };
  };
  let value: unknown;
  if (doc.hojas.length === 1) value = rowsOf(doc.hojas[0]);
  else if (doc.hojas.length) value = Object.fromEntries(uniqueNames(doc.hojas.map((h) => h.nombre)).map((n, i) => [n, rowsOf(doc.hojas[i])]));
  else if (doc.diapositivas.length)
    value = { ...head, diapositivas: doc.diapositivas.map((s) => ({ titulo: s.titulo, ...(s.subtitulo ? { subtitulo: s.subtitulo } : {}), ...(s.puntos.length ? { puntos: s.puntos.map(plain) } : {}), ...(s.tabla ? { tabla: rowsOf(s.tabla) } : {}), ...(s.grafica ? { grafica: { clase: s.grafica.grafica, datos: chartRows(s.grafica, lang) } } : {}) })) };
  else value = { ...head, secciones: doc.secciones.map((s) => ({ titulo: s.titulo, contenido: s.bloques.map(block).filter(Boolean) })) };
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** JSON por líneas: un objeto por fila, como lo leen los programas de datos. Una hoja por archivo. */
export const buildJsonl = (doc: DocIR, index = 0): Buffer => Buffer.from(rowsOf(doc.hojas[index]).map((r) => `${JSON.stringify(r)}\n`).join(""), "utf8");

export function buildXml(doc: DocIR): Buffer {
  const lang = doc.idioma;
  const at = (k: string, v?: string) => (v ? ` ${k}="${esc(v)}"` : "");
  const rows = (list: Array<Record<string, Scalar>>, pad: string) => list.map((r) => `${pad}<fila>\n${Object.entries(r).map(([k, v]) => `${pad}  <campo nombre="${esc(k)}"${v === null ? "/>" : `>${esc(String(v))}</campo>`}`).join("\n")}\n${pad}</fila>`).join("\n");
  const table = (tag: string, attrs: string, list: Array<Record<string, Scalar>>, pad: string) => `${pad}<${tag}${attrs}>\n${rows(list, `${pad}  `)}\n${pad}</${tag}>`;
  const out: string[] = [`<?xml version="1.0" encoding="UTF-8"?>`, `<documento${at("titulo", plain(doc.titulo))}${at("subtitulo", doc.subtitulo)}${at("idioma", lang)}>`];
  for (const h of doc.hojas) out.push(table("hoja", at("nombre", h.nombre), rowsOf(h), "  "));
  for (const s of doc.diapositivas)
    out.push(`  <diapositiva${at("titulo", plain(s.titulo))}${at("subtitulo", s.subtitulo)}>`, ...s.puntos.map((x) => `    <punto>${esc(plain(x))}</punto>`), ...(s.tabla ? [table("tabla", "", rowsOf(s.tabla), "    ")] : []), ...(s.grafica ? [table("grafica", at("clase", s.grafica.grafica), chartRows(s.grafica, lang), "    ")] : []), "  </diapositiva>");
  for (const s of doc.secciones) {
    out.push(`  <seccion${at("titulo", plain(s.titulo))}>`);
    for (const b of s.bloques) {
      if (b.tipo === "tabla") out.push(table("tabla", at("titulo", b.titulo) + at("fuente", b.fuente), rowsOf(b), "    "));
      else if (b.tipo === "grafica") out.push(table("grafica", at("clase", b.grafica) + at("titulo", b.titulo) + at("fuente", b.fuente), chartRows(b, lang), "    "));
      else if (b.tipo === "lista") out.push("    <lista>", ...b.items.map((x) => `      <item>${esc(plain(x))}</item>`), "    </lista>");
      else if (b.tipo === "diagrama") out.push(`    <diagrama${at("clase", b.clase)}${at("titulo", b.titulo)}>`, ...b.nodos.map((n) => `      <nodo${at("id", n.id)}>${esc(n.texto)}</nodo>`), ...b.enlaces.map((e) => `      <enlace${at("de", e.de)}${at("a", e.a)}>${esc(e.texto ?? "")}</enlace>`), "    </diagrama>");
      else if (b.tipo === "imagen") out.push(`    <imagen>${esc(b.pie ?? b.alt ?? "")}</imagen>`);
      else if (b.tipo === "firmas") out.push("    <firmas>", ...b.firmantes.map((s) => `      <firmante${at("cargo", s.cargo)}${at("fecha", s.fecha)}>${esc(s.nombre ?? "")}</firmante>`), "    </firmas>");
      else if (b.tipo !== "salto") out.push(`    <${b.tipo}>${esc(plain(b.texto))}</${b.tipo}>`);
    }
    out.push("  </seccion>");
  }
  out.push("</documento>");
  return Buffer.from(`${out.join("\n")}\n`, "utf8");
}
