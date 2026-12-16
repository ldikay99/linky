/**
 * Markdown: el mismo contenido en texto plano. Las gráficas van como su tabla de datos (el formato no dibuja). Los «<» del texto
 * se escapan para que ningún lector lo tome por HTML.
 */
import { DOC_TEXT, formatChartValue, formatValue, type BlockIR, type DocIR, type TableIR } from "../../shared/documents.js";

const esc = (s: string) => s.replace(/</g, "&lt;");
const cell = (s: string) => esc(s).replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");

function table(t: TableIR, lang: DocIR["idioma"]): string {
  const align = (a: string) => (a === "derecha" ? "---:" : a === "centro" ? ":---:" : "---");
  const head = `| ${t.columnas.map((c) => cell(c.titulo)).join(" | ")} |\n| ${t.columnas.map((c) => align(c.alinear)).join(" | ")} |`;
  const rows = t.filas.map((r, i) => {
    const total = t.totales && i === t.filas.length - 1;
    return `| ${t.columnas.map((c, j) => (total ? `**${cell(formatValue(r[j] ?? null, c.formato, c.decimales, lang))}**` : cell(formatValue(r[j] ?? null, c.formato, c.decimales, lang)))).join(" | ")} |`;
  });
  return [head, ...rows].join("\n");
}

export function buildMarkdown(doc: DocIR): Buffer {
  const lang = doc.idioma;
  const t = DOC_TEXT[lang];
  const kind = { columnas: "columnas", barras: "barras", lineas: lang === "es" ? "líneas" : "line", areas: lang === "es" ? "áreas" : "area", torta: lang === "es" ? "torta" : "pie" } as const;
  const out: string[] = [`# ${esc(doc.titulo)}`];
  if (doc.subtitulo) out.push(`_${esc(doc.subtitulo)}_`);
  out.push(`${t.by} ${esc(doc.autor)} · ${formatValue(doc.fecha, "fecha", 0, lang)}`);
  if (doc.portada?.detalle.length) out.push(doc.portada.detalle.map((d) => `- ${esc(d)}`).join("\n"));
  const block = (b: BlockIR) => {
    switch (b.tipo) {
      case "parrafo":
        out.push(b.estilo === "normal" ? esc(b.texto) : b.estilo === "nota" ? `> _${esc(b.texto)}_` : `> ${esc(b.texto)}`);
        break;
      case "subtitulo":
        out.push(`### ${esc(b.texto)}`);
        break;
      case "lista":
        out.push(b.items.map((it, i) => `${b.ordenada ? `${i + 1}.` : "-"} ${esc(it)}`).join("\n"));
        break;
      case "tabla":
        if (b.titulo) out.push(`**${esc(b.titulo)}**`);
        out.push(table(b, lang));
        if (b.fuente) out.push(`_${t.source}: ${esc(b.fuente)}_`);
        break;
      case "grafica": {
        out.push(`**${t.chart} (${kind[b.grafica]})${b.titulo ? `: ${esc(b.titulo)}` : ""}**`);
        const head = `| ${[b.ejeX ?? "", ...b.series.map((s) => s.nombre)].map(cell).join(" | ")} |\n| --- | ${b.series.map(() => "---:").join(" | ")} |`;
        const rows = b.categorias.map((c, i) => `| ${cell(c)} | ${b.series.map((s) => (s.valores[i] == null ? "" : formatChartValue(s.valores[i] as number, b, lang))).join(" | ")} |`);
        out.push([head, ...rows].join("\n"));
        if (b.fuente) out.push(`_${t.source}: ${esc(b.fuente)}_`);
        break;
      }
      case "salto":
        break;
    }
  };
  for (const s of doc.secciones) {
    out.push(`## ${esc(s.titulo)}`);
    s.bloques.forEach(block);
  }
  return Buffer.from(`${out.join("\n\n")}\n`, "utf8");
}
