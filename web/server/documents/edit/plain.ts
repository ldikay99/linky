/**
 * Cambios en un archivo de texto o de datos que subió la persona (txt, Markdown, CSV, JSON, XML, HTML…): se toca solo el renglón o la
 * celda que cambia. Se conservan la codificación, el separador, las comillas y los fines de línea.
 */
import { cellRef, colLetter, colNumber, short, type Change } from "./common.ts";
import { EditError } from "./package.ts";

type Coding = { name: "utf-8" | "utf-16le" | "utf-16be" | "windows-1252"; bom: boolean };
export const MAX_TEXT = 12 * 1024 * 1024;

export function openText(b: Uint8Array): { text: string; coding: Coding } {
  if (b.length > MAX_TEXT) throw new EditError("el archivo es demasiado pesado para cambiarlo");
  const bom = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? "utf-8" : null;
  if (bom) return { text: new TextDecoder(bom, { ignoreBOM: false }).decode(b), coding: { name: bom, bom: true } };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(b), coding: { name: "utf-8", bom: false } };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(b), coding: { name: "windows-1252", bom: false } };
  }
}
/** Los caracteres propios de Windows-1252 (comillas tipográficas, euro, raya) por su byte. */
const HIGH = new Map([...new TextDecoder("windows-1252").decode(Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i))].map((c, i) => [c, 0x80 + i]));
export function closeText(text: string, c: Coding): Uint8Array {
  if (c.name === "utf-8") return Buffer.from(c.bom ? `\ufeff${text}` : text, "utf8");
  if (c.name === "windows-1252") {
    const out = Buffer.alloc(text.length);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const byte = HIGH.get(text[i]) ?? (code < 256 ? code : -1);
      // Algo que esa codificación no tiene: el archivo pasa a UTF-8 en vez de perder la letra.
      if (byte < 0) return Buffer.from(`\ufeff${text}`, "utf8");
      out[i] = byte;
    }
    return out;
  }
  const b = Buffer.from(`\ufeff${text}`, "utf16le");
  return c.name === "utf-16be" ? b.swap16() : b;
}

// ---- CSV
type Field = { raw: string; value: string };
type Line = { fields: Field[]; end: string };
export function parseCsv(text: string, sep: string): Line[] {
  const out: Line[] = [];
  let i = 0;
  while (i < text.length) {
    const fields: Field[] = [];
    let end = "";
    for (;;) {
      const start = i;
      let value = "";
      if (text[i] === '"') {
        i++;
        for (;;) {
          const q = text.indexOf('"', i);
          if (q < 0) {
            value += text.slice(i);
            i = text.length;
            break;
          }
          value += text.slice(i, q);
          i = q + 1;
          if (text[i] !== '"') break;
          value += '"';
          i++;
        }
      }
      while (i < text.length && text[i] !== sep && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
      fields.push({ raw: text.slice(start, i), value });
      if (text[i] === sep) {
        i++;
        if (i === text.length) fields.push({ raw: "", value: "" });
        if (i < text.length) continue;
      }
      if (text[i] === "\r") end += text[i++];
      if (text[i] === "\n") end += text[i++];
      break;
    }
    out.push({ fields, end });
  }
  return out;
}
export function separatorOf(text: string): string {
  const head = text.split(/\r?\n/, 12).join("\n");
  const count = (s: string) => head.split(s).length;
  return [",", ";", "\t", "|"].reduce((a, b) => (count(b) > count(a) ? b : a));
}
const TRIGGER = /^[=+\-@\t\r]/;
function field(v: unknown, sep: string): Field {
  // Un texto que parece fórmula se escribe con un apóstrofo: al abrirlo en Excel no se ejecuta. Un número negativo sigue siendo número.
  const s = v === null || v === undefined ? "" : typeof v === "string" && TRIGGER.test(v) && !Number.isFinite(Number(v)) ? `'${v}` : String(v);
  return { raw: s.includes(sep) || /["\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s, value: s };
}

export function editCsv(text: string, changes: Change[]): { text: string; done: string[] } {
  const sep = separatorOf(text);
  const lines = parseCsv(text, sep);
  const eol = lines[0]?.end || "\r\n";
  const done: string[] = [];
  changes.forEach((c, at) => {
    const bad = (why: string): never => {
      throw new EditError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    const v = c.valores ?? {};
    const heads = () => lines[0]?.fields.map((f) => f.value.trim()) ?? [];
    const column = (raw: unknown): number => {
      const t = String(raw ?? "").trim();
      const i = heads().findIndex((h) => h.toLowerCase() === t.toLowerCase());
      if (i >= 0) return i;
      if (/^[A-Za-z]{1,2}$/.test(t) && colNumber(t) <= heads().length) return colNumber(t) - 1;
      return bad(`no hay una columna «${t}»: tiene ${heads().map((h) => `«${short(h, 24)}»`).join(", ")}`);
    };
    const wide = () => heads().length;
    if (c.accion === "celdas") {
      for (const [raw, value] of Object.entries((v.celdas as Record<string, unknown>) ?? v)) {
        const ref = cellRef(raw) ?? bad(`«${raw}» no es una celda, por ejemplo B3`);
        const line = lines[ref.row - 1] ?? bad(`la fila ${ref.row} no existe (tiene ${lines.length}, con el encabezado)`);
        while (line.fields.length < ref.col) line.fields.push({ raw: "", value: "" });
        done.push(`${colLetter(ref.col)}${ref.row}: de ${short(line.fields[ref.col - 1].value || "nada", 40)} a ${short(String(value ?? "nada"), 40)}`);
        line.fields[ref.col - 1] = field(value, sep);
      }
    } else if (c.accion === "reemplazar") {
      if (!c.buscar) bad("falta «buscar»");
      let n = 0;
      for (const exact of [true, false]) {
        if (n) break;
        const re = new RegExp(c.buscar!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), exact ? "g" : "gi");
        for (const l of lines) l.fields.forEach((f, i) => {
          const next = f.value.replace(re, () => (n++, c.reemplazo ?? ""));
          if (next !== f.value) l.fields[i] = field(next, sep);
        });
      }
      if (!n) bad(`no aparece «${short(c.buscar!, 60)}»`);
      done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${n} ${n === 1 ? "vez" : "veces"})`);
    } else if (c.accion === "agregar" && Array.isArray(v.filas)) {
      const rows = (v.filas as unknown[]).map((r): Line => ({ fields: (Array.isArray(r) ? r : r && typeof r === "object" ? Object.entries(r).reduce<unknown[]>((out, [k, x]) => ((out[column(k)] = x), out), Array(wide()).fill("")) : bad("cada fila es una lista de valores o {columna: valor}")).map((x) => field(x, sep)), end: eol }));
      for (const r of rows) while (r.fields.length < wide()) r.fields.push({ raw: "", value: "" });
      const to = typeof v.lugar === "number" ? Math.max(1, Math.min(lines.length, v.lugar - 1)) : lines.length;
      if (to === lines.length && lines.length && !lines[lines.length - 1].end) (lines[lines.length - 1].end = eol), (rows[rows.length - 1].end = "");
      lines.splice(to, 0, ...rows);
      done.push(rows.length === 1 ? `Se agregó la fila ${to + 1} (${short(rows[0].fields.map((f) => f.value).join(" · "), 60)})` : `Se agregaron ${rows.length} filas`);
    } else if (c.accion === "agregar" && v.columna) {
      const title = String((v.columna as { titulo?: unknown })?.titulo ?? v.columna);
      const data = Array.isArray(v.datos) ? v.datos : [];
      const to = v.lugar === undefined ? wide() : typeof v.lugar === "number" ? v.lugar - 1 : column(v.lugar);
      lines.forEach((l, i) => l.fields.splice(to, 0, field(i ? data[i - 1] : title, sep)));
      done.push(`Se agregó la columna «${short(title, 40)}»`);
    } else if (c.accion === "quitar" && (Array.isArray(v.filas) || Array.isArray(v.columnas))) {
      if (Array.isArray(v.filas)) {
        const list = [...new Set(v.filas.map(Number))].sort((a, b) => b - a);
        for (const r of list) lines.splice(r >= 1 && r <= lines.length ? r - 1 : bad(`la fila ${r} no existe`), 1);
        done.push(list.length === 1 ? `Se quitó la fila ${list[0]}` : `Se quitaron ${list.length} filas`);
      }
      if (Array.isArray(v.columnas)) {
        const list = [...new Set(v.columnas.map(column))].sort((a, b) => b - a);
        const names = list.map((i) => heads()[i]);
        for (const i of list) for (const l of lines) l.fields.splice(i, 1);
        done.push(`Se quitó ${names.reverse().map((x) => `«${short(x, 30)}»`).join(", ")}`);
      }
    } else if (c.accion === "ordenar") {
      const i = column(v.por ?? v.columna);
      const down = /^(mayor|desc)/i.test(String(v.orden ?? "")) || v.descendente === true;
      const num = (s: string) => (s.trim() ? Number(s.replace(/\s/g, "").replace(/^(-?\d{1,3}(?:\.\d{3})+)(?:,(\d+))?$/, (_, a: string, b?: string) => a.replace(/\./g, "") + (b ? `.${b}` : "")).replace(/^(-?\d+),(\d+)$/, "$1.$2")) : NaN);
      const body = lines.slice(1);
      const last = body[body.length - 1]?.end;
      body.sort((a, b) => {
        const [x, y] = [a.fields[i]?.value ?? "", b.fields[i]?.value ?? ""];
        const [p, q] = [num(x), num(y)];
        const n = Number.isFinite(p) && Number.isFinite(q) ? p - q : x.localeCompare(y, "es", { numeric: true, sensitivity: "base" });
        return down ? -n : n;
      });
      body.forEach((l, k) => (l.end = k === body.length - 1 ? last : eol));
      lines.splice(1, lines.length, ...body);
      done.push(`${body.length} filas ordenadas por «${heads()[i]}», de ${down ? "mayor a menor" : "menor a mayor"}`);
    } else bad("en un CSV sirven celdas, reemplazar, agregar y quitar filas o columnas, y ordenar");
  });
  return { text: lines.map((l) => l.fields.map((f) => f.raw).join(sep) + l.end).join(""), done };
}
export function outlineCsv(text: string, full = false): string[] {
  const sep = separatorOf(text);
  const lines = parseCsv(text, sep);
  return [`datos separados por «${sep === "\t" ? "tabulación" : sep}», ${lines.length} filas con el encabezado: ${lines[0]?.fields.map((f, i) => `${colLetter(i + 1)} ${short(f.value, 30)}`).join(", ") ?? ""}`, ...lines.slice(1, full ? 400 : 4).map((l, i) => `  ${i + 2}: ${l.fields.map((f) => short(f.value, full ? 200 : 40)).join(" | ")}`)];
}

// ---- texto
/** Los renglones se nombran l1, l2…; una sección de Markdown, por su título. */
export function editText(text: string, changes: Change[], markdown: boolean): { text: string; done: string[] } {
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  type Row = { id: number; text: string };
  let n = 0;
  let rows: Row[] = text.split(/\r?\n/).map((t) => ({ id: ++n, text: t }));
  const done: string[] = [];
  changes.forEach((c, at) => {
    const bad = (why: string): never => {
      throw new EditError(`cambio ${at + 1} (${c.accion}): ${why}`);
    };
    const level = (t: string) => (markdown ? (/^(#{1,6})\s/.exec(t)?.[1].length ?? 0) : 0);
    /** Un tramo: l12, l12-l15 o el título de una sección con todo lo que tiene debajo. */
    const find = (raw?: string): [number, number] => {
      const m = /^l(\d+)(?:\s*-\s*l?(\d+))?$/i.exec((raw ?? "").trim());
      if (m) {
        const a = rows.findIndex((r) => r.id === Number(m[1]));
        const b = m[2] ? rows.findIndex((r) => r.id === Number(m[2])) : a;
        if (a < 0 || b < a) bad(`no existe ${raw}: el archivo tiene ${n} renglones`);
        return [a, b + 1];
      }
      const name = (raw ?? "").trim().toLowerCase();
      const hits = rows.flatMap((r, i) => (name && r.text.replace(/^#+\s*/, "").trim().toLowerCase() === name ? [i] : []));
      if (hits.length !== 1) return bad(hits.length ? `«${raw}» aparece ${hits.length} veces: usa el número de renglón (l12)` : `no existe «${raw}»: usa el renglón (l12) o el título de la sección`);
      const own = level(rows[hits[0]].text);
      if (!own) return [hits[0], hits[0] + 1];
      const end = rows.findIndex((r, i) => i > hits[0] && level(r.text) > 0 && level(r.text) <= own);
      return [hits[0], end < 0 ? rows.length : end];
    };
    const v = c.valores ?? {};
    const make = (t: string): Row[] => t.split(/\r?\n/).map((x) => ({ id: ++n, text: x }));
    if (c.accion === "reemplazar") {
      if (!c.buscar) bad("falta «buscar»");
      const [a, b] = c.en ? find(c.en) : [0, rows.length];
      let k = 0;
      for (const exact of [true, false]) {
        if (k) break;
        const re = new RegExp(c.buscar!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\r?\n/g, "\n"), exact ? "g" : "gi");
        const part = rows.slice(a, b).map((r) => r.text).join("\n");
        const next = part.replace(re, () => (k++, c.reemplazo ?? ""));
        if (!k) continue;
        const list = next.split("\n");
        const same = list.length === b - a;
        rows.splice(a, b - a, ...list.map((t, i) => (same ? { ...rows[a + i], text: t } : { id: ++n, text: t })));
      }
      if (!k) bad(`no aparece «${short(c.buscar!, 60)}»`);
      done.push(`«${short(c.buscar!, 40)}» → «${short(c.reemplazo ?? "", 40)}» (${k} ${k === 1 ? "vez" : "veces"})`);
    } else if (c.accion === "quitar") {
      const [a, b] = find(c.en);
      done.push(`${b - a === 1 ? `Renglón «${short(rows[a].text, 40)}»` : `«${short(rows[a].text.replace(/^#+\s*/, ""), 40)}» y ${b - a - 1} renglones más`}: se quitó`);
      rows.splice(a, b - a);
    } else if (c.accion === "poner" && typeof v.texto === "string") {
      const [a, b] = find(c.en);
      done.push(`«${short(rows[a].text, 40)}» → «${short(v.texto, 40)}»`);
      rows.splice(a, b - a, ...make(v.texto));
    } else if (c.accion === "agregar" && (typeof v.texto === "string" || Array.isArray(v.items))) {
      const t = typeof v.texto === "string" ? v.texto : (v.items as unknown[]).map((x) => `- ${String(x)}`).join("\n");
      const where = c.en ?? c.a;
      if (where) {
        const [a, b] = find(where);
        rows.splice(c.antes ? a : b, 0, ...make(t));
      } else if (c.antes) rows = [...make(t), ...rows];
      else {
        // El salto final del archivo sigue siendo el final.
        const blank = rows.length > 1 && rows[rows.length - 1].text === "";
        rows.splice(blank ? rows.length - 1 : rows.length, 0, ...make(t));
      }
      done.push(`Se agregó «${short(t, 50)}»`);
    } else if (c.accion === "mover") {
      const [a, b] = find(c.en);
      const [x, y] = find(c.a);
      if (x >= a && x < b) bad("no se puede mover dentro de sí mismo");
      const piece = rows.slice(a, b);
      const to = c.antes ? x : y;
      rows.splice(a, b - a);
      rows.splice(to > a ? to - piece.length : to, 0, ...piece);
      done.push(`«${short(piece[0].text.replace(/^#+\s*/, ""), 40)}»: se movió`);
    } else bad("en un texto sirven reemplazar, poner y agregar «texto», quitar y mover");
  });
  return { text: rows.map((r) => r.text).join(eol), done };
}
export function outlineText(text: string, full = false): string[] {
  const rows = text.split(/\r?\n/);
  const out = rows.slice(0, full ? 2_000 : 40).map((t, i) => (t.trim() ? `l${i + 1} ${full ? t : short(t, 90)}` : "")).filter(Boolean);
  return [`${rows.length} renglones`, ...out, ...(rows.length > (full ? 2_000 : 40) ? ["…"] : [])];
}
