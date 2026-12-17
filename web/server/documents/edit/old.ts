/**
 * El contenido de un Office de 1997 a 2003 (doc, xls, ppt) y el de un correo, en la forma en que Linky arma documentos. Esos archivos
 * guardan el diseño en un formato binario que no se escribe: se rehacen en el formato de hoy. Corre en el hilo aislado.
 */
import { docMarks, readPpt, readXls } from "../../files/extract/ole.ts";
import { readRtf } from "../../files/extract/text.ts";
import type { Derived } from "../../files/extract/types.ts";
import type { Content } from "./content.ts";
import { EditError } from "./package.ts";

type Any = Record<string, unknown>;
const locked = (d: Pick<Derived, "notes">) => {
  if (d.notes.some((n) => /contraseña/.test(n))) throw new EditError("está protegido con contraseña: ábrelo, quítasela y súbelo de nuevo");
};
const number = (s: string) => /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s);
const chunk = (t: string) => (t.match(/[\s\S]{1,7500}(?=\s|$)|[\s\S]{1,7500}/g) ?? []).map((x) => x.trim()).filter(Boolean);

/**
 * Una tabla de Word viejo es una fila de textos con una marca al final de cada celda y otra más al final de cada fila: el ancho es el
 * primero en el que todas las marcas de fila caen donde deben.
 */
function tableOf(raw: string): Any | null {
  const cells = raw.split("\u0007").slice(0, -1).map((c) => c.trim());
  for (let n = 1; n <= 20; n++) {
    if (cells.length % (n + 1)) continue;
    const rows = Array.from({ length: cells.length / (n + 1) }, (_, i) => cells.slice(i * (n + 1), (i + 1) * (n + 1)));
    if (rows.some((r) => r[n])) continue;
    return { tipo: "tabla", columnas: rows[0].slice(0, n).map((t, j) => ({ titulo: t.slice(0, 80) || `Columna ${j + 1}` })), filas: rows.slice(1, 1_001).map((r) => r.slice(0, n).map((t) => (!t ? null : number(t) ? Number(t) : t))) };
  }
  return null;
}

export function oldContent(bytes: Uint8Array, kind: "doc" | "xls" | "ppt" | "rtf"): Content {
  if (kind === "rtf") {
    const text = readRtf(bytes).text ?? "";
    const bloques = text.split(/\n+/).flatMap(chunk).map((texto) => ({ tipo: "parrafo", texto }));
    if (!bloques.length) throw new EditError("no se encontró texto en el documento");
    return { secciones: [{ titulo: "", bloques }], lost: ["la letra, los títulos, los colores, las tablas y las imágenes"] };
  }
  if (kind === "doc") {
    const d = docMarks(bytes);
    locked(d);
    const bloques: Any[] = [];
    let table = "";
    const close = () => {
      if (!table) return;
      const t = tableOf(table);
      if (t) bloques.push(t);
      else bloques.push(...chunk(table.replace(/\u0007+/g, "\n")).map((texto) => ({ tipo: "parrafo", texto })));
      table = "";
    };
    for (const p of d.text.split("\n")) {
      // El texto de una celda puede traer varios párrafos: lo que no tiene marca se une con la celda que sigue.
      const at = p.lastIndexOf("\u0007");
      if (at >= 0) {
        table += p.slice(0, at + 1);
        close();
      }
      const rest = p.slice(at + 1).trim();
      if (rest) bloques.push(...chunk(rest).map((texto) => ({ tipo: "parrafo", texto })));
    }
    close();
    if (!bloques.length) throw new EditError("no se encontró texto en el documento");
    return { secciones: [{ titulo: "", bloques }], lost: ["la letra, los títulos y los colores", ...(d.pictures ? [`${d.pictures} ${d.pictures === 1 ? "imagen u objeto" : "imágenes u objetos"}`] : [])] };
  }
  if (kind === "xls") {
    const d = readXls(bytes, { rows: 5_001, cols: 50 });
    locked(d);
    const hojas = (d.sheets ?? []).filter((s) => s.rows.length).slice(0, 12).map((s) => {
      const wide = Math.max(...s.rows.map((r) => r.length));
      const head = wide > 1 ? Math.max(0, s.rows.slice(0, 20).findIndex((r) => r.filter(Boolean).length > 1)) : 0;
      const body = s.rows.slice(head + 1);
      const col = (j: number) => body.map((r) => r[j] ?? "").filter(Boolean);
      const numeric = Array.from({ length: wide }, (_, j) => col(j).length > 0 && col(j).every(number));
      const dates = Array.from({ length: wide }, (_, j) => col(j).length > 0 && col(j).every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)));
      return { nombre: s.name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31), columnas: Array.from({ length: wide }, (_, j) => ({ titulo: (s.rows[head][j] || `Columna ${j + 1}`).slice(0, 80), ...(dates[j] ? { formato: "fecha" } : {}) })), filas: body.map((r) => Array.from({ length: wide }, (_, j) => (!r[j] ? null : numeric[j] ? Number(r[j]) : r[j]))) };
    });
    if (!hojas.length) throw new EditError("no se encontraron datos en el libro");
    return { hojas, lost: ["los colores", "las fórmulas (queda su resultado)", "las gráficas"] };
  }
  const d = readPpt(bytes);
  locked(d);
  const diapositivas = (d.text ?? "")
    .split(/^# Diapositiva \d+$/m)
    .slice(1, 61)
    .map((t, i): Any => {
      const [body, notes] = t.split(/^Notas:$/m);
      const lines = body.split("\n").map((x) => x.trim()).filter(Boolean);
      const notas = notes?.trim().slice(0, 4_000);
      const titulo = lines[0]?.slice(0, 120) || `Lámina ${i + 1}`;
      const rest = lines.slice(1);
      return !i && rest.length <= 2 ? { diseno: "portada", titulo, ...(rest.length ? { subtitulo: rest.join(" · ").slice(0, 200) } : {}), ...(notas ? { notas } : {}) } : { titulo, ...(rest.length ? { puntos: rest.slice(0, 10).map((x) => x.slice(0, 300)) } : {}), ...(notas ? { notas } : {}) };
    });
  if (!diapositivas.length) throw new EditError("no se encontró texto en la presentación");
  return { diapositivas, lost: ["el diseño y las animaciones", "las imágenes, tablas y gráficas"] };
}
