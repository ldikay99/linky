/**
 * Un correo como archivo .eml: un borrador que la persona abre en su programa de correo, revisa y envía ella. Linky no envía nada.
 * Lleva el texto en dos formas (simple y con formato) y los archivos que se le pidan.
 */
import { randomUUID } from "node:crypto";
import { parseInline, plain } from "../../shared/documents.js";
import { expected } from "../errors.js";
import { esc } from "./ooxml.js";

export type MailDraft = { para?: string[]; cc?: string[]; cco?: string[]; asunto: string; texto: string; adjuntos?: string[] };
export type MailFile = { name: string; mediaType: string; bytes: Buffer };
const MAX_BYTES = 20 * 1024 * 1024;

/** Nada de lo que escribe el modelo puede abrir otro encabezado. */
const line = (s: string) => s.replace(/[\r\n\0]+/g, " ").trim();
const word = (s: string) => {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  // Cada palabra codificada tiene un tope de 75 caracteres y no puede partir una letra.
  const out: string[] = [];
  let now = "";
  for (const ch of s) {
    if (Buffer.byteLength(now + ch) > 42) {
      out.push(now);
      now = "";
    }
    now += ch;
  }
  return [...out, now].map((x) => `=?UTF-8?B?${Buffer.from(x).toString("base64")}?=`).join("\r\n ");
};
/** `Nombre <correo>` o el correo solo. */
function address(raw: string): string {
  const ADDR = "[^\\s<>@,;\"]+@[^\\s<>@,;\"]+\\.[^\\s<>@,;\"]+";
  const m = new RegExp(`^(?:"?([^"<>]*?)"?\\s*<(${ADDR})>|(${ADDR}))$`).exec(line(raw));
  if (m && !m[2]) m[2] = m[3];
  if (!m || !/^[\x21-\x7e]+$/.test(m[2])) throw expected(`«${line(raw).slice(0, 80)}» no es una dirección de correo: usa nombre@dominio o Nombre <nombre@dominio>.`, 422);
  const name = m[1]?.trim();
  return name ? `${/^[\w ]+$/.test(name) ? name : /^[\x20-\x7e]+$/.test(name) ? `"${name.replace(/\\/g, "")}"` : word(name)} <${m[2]}>` : m[2];
}
const b64 = (b: Buffer) => b.toString("base64").replace(/.{76}/g, "$&\r\n");

/** Párrafos, listas y enlaces de un texto, en HTML sencillo: es lo que cualquier programa de correo muestra igual. */
function html(text: string): string {
  const inline = (s: string) => parseInline(s).map((r) => {
    const t = esc(r.t).replace(/\n/g, "<br>");
    const x = r.b ? `<b>${t}</b>` : r.i ? `<i>${t}</i>` : t;
    return r.l ? `<a href="${esc(r.l)}">${x}</a>` : x;
  }).join("");
  const out: string[] = [];
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    let list: { tag: "ul" | "ol"; items: string[] } | null = null;
    let words: string[] = [];
    const flush = () => {
      if (words.length) out.push(`<p>${inline(words.join("\n"))}</p>`);
      if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.tag}>`);
      words = [];
      list = null;
    };
    for (const l of block.split("\n")) {
      const m = /^\s*(?:([-*•])|\d+[.)])\s+(.+)$/.exec(l);
      if (!m) {
        if (list) flush();
        if (l.trim()) words.push(l.trim());
        continue;
      }
      const tag = m[1] ? "ul" : "ol";
      if (words.length || (list && (list as { tag: string }).tag !== tag)) flush();
      (list ??= { tag, items: [] }).items.push(m[2]);
    }
    flush();
  }
  return `<html><body style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${out.join("\r\n")}</body></html>`;
}

export function buildEml(m: MailDraft, files: MailFile[]): Buffer {
  if (!m.asunto.trim() && !m.texto.trim()) throw expected("Un correo lleva al menos asunto o texto.", 422);
  if (files.reduce((n, f) => n + f.bytes.length, 0) > MAX_BYTES) throw expected("Los adjuntos pasan de 20 MB, que es lo que aceptan casi todos los correos: quita alguno o compártelo como enlace.", 422);
  const list = (k: string, v?: string[]) => (v?.length ? [`${k}: ${v.map(address).join(",\r\n ")}`] : []);
  const part = (type: string, body: string) => `Content-Type: ${type}; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64(Buffer.from(body, "utf8"))}\r\n`;
  const [alt, mix] = [randomUUID(), randomUUID()].map((x) => `=_${x}`);
  const bare = m.texto.replace(/\r\n?/g, "\n").split("\n").map((l) => plain(l)).join("\r\n");
  const body = `Content-Type: multipart/alternative; boundary="${alt}"\r\n\r\n--${alt}\r\n${part("text/plain", bare)}--${alt}\r\n${part("text/html", html(m.texto))}--${alt}--\r\n`;
  const attach = files.map((f) => {
    const name = line(f.name).replace(/["\\]/g, "");
    const ascii = name.normalize("NFKD").replace(/[^\x20-\x7e]/g, "");
    return `--${mix}\r\nContent-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(f.mediaType) ? f.mediaType : "application/octet-stream"}\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="${ascii === name ? name : word(name).replace(/\r\n /g, "")}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}\r\n\r\n${b64(f.bytes)}\r\n`;
  });
  // «X-Unsent» hace que Outlook y otros lo abran listo para editar y enviar, no como un correo recibido.
  const head = ["X-Unsent: 1", "MIME-Version: 1.0", ...list("To", m.para), ...list("Cc", m.cc), ...list("Bcc", m.cco), `Subject: ${word(line(m.asunto))}`];
  return Buffer.from(`${head.join("\r\n")}\r\n${files.length ? `Content-Type: multipart/mixed; boundary="${mix}"\r\n\r\n--${mix}\r\n${body}${attach.join("")}--${mix}--\r\n` : body}`, "latin1");
}
