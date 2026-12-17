/** El contenido de un documento de Linky como texto plano: lo que lee el modelo cuando la persona lo adjunta de nuevo. */
import { formatValue, plain, type DocIR, type TableIR } from "../../shared/documents.js";
import { chartTable, figureText } from "./plain.js";

const row = (cells: string[]) => cells.join("\t");

function table(t: TableIR, lang: DocIR["idioma"]): string {
  return [row(t.columnas.map((c) => c.titulo)), ...t.filas.map((r) => row(t.columnas.map((c, j) => formatValue(r[j] ?? null, c.formato, c.decimales, lang))))].join("\n");
}

export function documentText(d: DocIR): string {
  const out: string[] = [d.titulo, ...(d.subtitulo ? [d.subtitulo] : [])];
  const chart = (b: Extract<DocIR["secciones"][number]["bloques"][number], { tipo: "grafica" }>) =>
    `Gráfica ${b.grafica}${b.titulo ? `: ${b.titulo}` : ""}\n${table(chartTable(b, d.idioma), d.idioma)}`;
  for (const s of d.secciones) {
    out.push(`# ${s.titulo}`);
    for (const b of s.bloques) {
      if (b.tipo === "parrafo" || b.tipo === "subtitulo") out.push(plain(b.texto));
      else if (b.tipo === "lista") out.push(b.items.map((it, i) => `${b.ordenada ? `${i + 1}.` : "-"} ${plain(it)}`).join("\n"));
      else if (b.tipo === "tabla") out.push(`${b.titulo ? `${b.titulo}\n` : ""}${table(b, d.idioma)}`);
      else if (b.tipo === "grafica") out.push(chart(b));
      else out.push((figureText(b, d.idioma) ?? []).join("\n"));
    }
  }
  for (const h of d.hojas) {
    const cell = (c: (typeof h.filas)[number][number]) => (c !== null && typeof c === "object" ? c.v : c);
    out.push(`# ${h.nombre}`, [row(h.columnas.map((c) => c.titulo)), ...h.filas.map((r) => row(h.columnas.map((c, j) => formatValue(cell(r[j] ?? null), c.formato, c.decimales, d.idioma))))].join("\n"));
  }
  d.diapositivas.forEach((s, i) => {
    out.push(`# Diapositiva ${i + 1}: ${s.titulo}`, ...(s.subtitulo ? [s.subtitulo] : []), ...s.puntos.map((p) => `- ${plain(p)}`), ...(s.columnas ?? []).map((c) => [c.titulo, c.texto, ...(c.puntos ?? []).map((p) => `- ${plain(p)}`)].filter(Boolean).join("\n")), ...(s.cifras ?? []).map((c) => `${c.valor}: ${c.texto}`), ...(s.cita ? [`«${s.cita.texto}» ${s.cita.autor ?? ""}`] : []), ...(s.conclusion ? [plain(s.conclusion)] : []), ...(s.notas ? [`Notas: ${s.notas}`] : []));
    if (s.tabla) out.push(table(s.tabla, d.idioma));
    if (s.diagrama) out.push((figureText({ tipo: "diagrama", ...s.diagrama }, d.idioma) ?? []).join("\n"));
    if (s.grafica) out.push(chart({ tipo: "grafica", ...s.grafica }));
  });
  return out.join("\n\n");
}
