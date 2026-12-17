/** Correos .eml (RFC 822 / MIME): encabezados, cuerpo en texto y lista de adjuntos. Los adjuntos no se abren. */
import { MAX_TEXT_CHARS, Rejected, type Derived } from "./types.ts";

type Part = { headers: Map<string, string>; body: Buffer };

const MAX_PARTS = 200;

function splitHead(raw: Buffer): Part {
  const text = raw.toString("latin1");
  const m = /\r?\n\r?\n/.exec(text);
  const headEnd = m ? m.index : text.length;
  const bodyStart = m ? m.index + m[0].length : text.length;
  const headers = new Map<string, string>();
  const unfolded = text.slice(0, headEnd).replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) {
      const k = line.slice(0, i).trim().toLowerCase();
      if (!headers.has(k)) headers.set(k, line.slice(i + 1).trim());
    }
  }
  return { headers, body: raw.subarray(bodyStart) };
}

const decoder = (charset?: string) => {
  try {
    return new TextDecoder(charset?.replace(/["']/g, "").trim() || "utf-8");
  } catch {
    return new TextDecoder("utf-8");
  }
};

/** Palabras codificadas (=?charset?B|Q?...?=) de un encabezado. */
export function decodeWords(s: string): string {
  return s.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, cs: string, enc: string, data: string) => {
    const bytes = enc.toLowerCase() === "b" ? Buffer.from(data, "base64") : qp(Buffer.from(data.replace(/_/g, " "), "latin1"));
    return decoder(cs).decode(bytes);
  }).replace(/\?=\s+=\?/g, "");
}

function qp(b: Buffer): Buffer {
  const s = b.toString("latin1").replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "=" && /^[0-9a-f]{2}$/i.test(s.slice(i + 1, i + 3))) {
      out.push(parseInt(s.slice(i + 1, i + 3), 16));
      i += 2;
    } else out.push(s.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

function param(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const m = new RegExp(`${name}\\*?=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(header);
  const v = m?.[1] ?? m?.[2];
  if (v === undefined) return undefined;
  // RFC 2231: filename*=utf-8''nombre%20con%20tildes
  const ext = /^([^']*)'[^']*'(.*)$/.exec(v);
  if (ext) {
    try {
      return decodeURIComponent(ext[2]);
    } catch {
      return ext[2];
    }
  }
  return decodeWords(v);
}

function bodyText(part: Part): string {
  return decoder(param(part.headers.get("content-type"), "charset")).decode(bytesOf(part));
}

const stripHtml = (h: string) =>
  h.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n");

/** Un correo abierto: encabezados, cuerpo en texto y en HTML (tal como llegó: view/html.ts lo convierte a nodos para mostrarlo) y nombres de adjuntos. */
export type Mail = { head: Array<[string, string]>; text: string; html?: string; files: Array<{ name: string; type: string }> };
const MAX_INLINE = 8 * 1024 * 1024;

const bytesOf = (p: Part): Buffer => {
  const enc = (p.headers.get("content-transfer-encoding") ?? "7bit").toLowerCase();
  return enc === "base64" ? Buffer.from(p.body.toString("latin1").replace(/\s+/g, ""), "base64") : enc === "quoted-printable" ? qp(p.body) : p.body;
};

export function openEml(bytes: Uint8Array): Mail {
  const root = splitHead(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!root.headers.size) throw new Rejected("damaged", "Sin encabezados");
  const plain: string[] = [];
  const html: string[] = [];
  const files: Mail["files"] = [];
  const inline = new Map<string, Part>();
  let parts = 0;
  const walk = (p: Part, depth: number) => {
    if (++parts > MAX_PARTS || depth > 6) return;
    const type = (p.headers.get("content-type") ?? "text/plain").split(";")[0].trim().toLowerCase();
    const disp = p.headers.get("content-disposition");
    const filename = param(disp, "filename") ?? param(p.headers.get("content-type"), "name");
    if (type.startsWith("multipart/")) {
      const boundary = param(p.headers.get("content-type"), "boundary");
      if (!boundary) return;
      const body = p.body.toString("latin1");
      const sep = `--${boundary}`;
      const chunks = body.split(sep).slice(1);
      for (const c of chunks) {
        if (c.startsWith("--")) break;
        walk(splitHead(Buffer.from(c.replace(/^\r?\n/, ""), "latin1")), depth + 1);
      }
      return;
    }
    const cid = p.headers.get("content-id")?.replace(/^<|>$/g, "");
    if (cid && /^image\/(png|jpe?g|gif|webp)$/.test(type)) inline.set(cid, p);
    if (filename || /^attachment/i.test(disp ?? "") || type === "message/rfc822") files.push({ name: filename ?? "(sin nombre)", type });
    else if (type === "text/plain") plain.push(bodyText(p));
    else if (type === "text/html") html.push(bodyText(p));
  };
  walk(root, 0);
  const h = (k: string) => (root.headers.has(k) ? decodeWords(root.headers.get(k)!) : "");
  const head = ([["De", h("from")], ["Para", h("to")], ["Cc", h("cc")], ["Fecha", h("date")], ["Asunto", h("subject")]] as Array<[string, string]>).filter(([, v]) => v);
  const text = (plain.join("\n").trim() || stripHtml(html.join("\n"))).replace(/\r\n?/g, "\n").trim();
  // Las imágenes que van dentro del cuerpo se citan por su identificador.
  let room = MAX_INLINE;
  const rich = html.join("\n").replace(/cid:([^"'\s>)]+)/gi, (m, id: string) => {
    const p = inline.get(id);
    const data = p && bytesOf(p);
    if (!data || data.length > room) return m;
    room -= data.length;
    return `data:${p!.headers.get("content-type")!.split(";")[0].trim().toLowerCase().replace("jpg", "jpeg")};base64,${data.toString("base64")}`;
  });
  return { head, text, ...(rich.trim() ? { html: rich } : {}), files };
}

export function readEml(bytes: Uint8Array): Derived {
  const m = openEml(bytes);
  const text = `${m.head.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${m.text}`;
  return { text: text.slice(0, MAX_TEXT_CHARS), truncated: text.length > MAX_TEXT_CHARS, notes: m.files.length ? [`Adjuntos del correo, no leídos: ${m.files.map((f) => `${f.name} (${f.type})`).join(", ")}.`] : [] };
}
