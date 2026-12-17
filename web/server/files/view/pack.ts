/**
 * Un paquete de Office abierto por partes: el índice del ZIP se lee una vez y cada parte se descomprime solo cuando se pide, nunca
 * más de lo que declara. Las relaciones apuntan siempre a partes del mismo paquete; un enlace externo se deja como texto.
 */
import { Inflate, inflateSync } from "fflate";
import { MAX_XML_PART, Rejected } from "../extract/types.ts";
import { declaresEntities } from "../extract/xml.ts";
import { zipLimits } from "../extract/zip.ts";
import { parseXml, kids, type El } from "./dom.ts";

type Entry = { name: string; method: number; packed: number; size: number; at: number };
export type Rel = { id: string; type: string; target: string; external: boolean };

function index(b: Uint8Array): Map<string, Entry> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = b.length - 22;
  const floor = Math.max(0, b.length - 22 - 65_535);
  while (e >= floor && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < floor) throw new Rejected("damaged", "ZIP sin índice");
  const n = v.getUint16(e + 10, true);
  let p = v.getUint32(e + 16, true);
  const out = new Map<string, Entry>();
  let total = 0;
  if (n > zipLimits.entries) throw new Rejected("heavy", "demasiadas partes");
  for (let i = 0; i < n && p + 46 <= b.length; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const nameLen = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen)).replaceAll("\\", "/");
    const size = v.getUint32(p + 24, true);
    total += size;
    if (total > zipLimits.total) throw new Rejected("heavy", "el paquete declara demasiado contenido");
    out.set(name.toLowerCase(), { name, method: v.getUint16(p + 10, true), packed: v.getUint32(p + 20, true), size, at: v.getUint32(p + 42, true) });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

export class Pack {
  readonly bytes: Uint8Array;
  private readonly entries: Map<string, Entry>;
  private readonly trees = new Map<string, El | null>();
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.entries = index(bytes);
  }
  has(name: string) {
    return this.entries.has(name.toLowerCase());
  }
  names(re: RegExp): string[] {
    return [...this.entries.values()].map((e) => e.name).filter((n) => re.test(n));
  }
  size(name: string) {
    return this.entries.get(name.toLowerCase())?.size ?? 0;
  }
  private raw(e: Entry): Uint8Array {
    const v = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    if (e.at + 30 > this.bytes.length || v.getUint32(e.at, true) !== 0x04034b50) throw new Rejected("damaged", "parte ilegible");
    const from = e.at + 30 + v.getUint16(e.at + 26, true) + v.getUint16(e.at + 28, true);
    return this.bytes.subarray(from, from + e.packed);
  }
  read(name: string, max = MAX_XML_PART): Uint8Array | null {
    const e = this.entries.get(name.toLowerCase());
    if (!e) return null;
    if (e.size > max) throw new Rejected("heavy", `${name} es demasiado grande`);
    const raw = this.raw(e);
    try {
      return e.method === 0 ? raw.subarray(0, e.size) : inflateSync(raw, { out: new Uint8Array(e.size) });
    } catch {
      throw new Rejected("damaged", "parte ilegible");
    }
  }
  /** La parte en tramos, sin tenerla entera en memoria. `onText` devuelve false para no seguir. */
  stream(name: string, onText: (text: string, last: boolean) => boolean | void): void {
    const e = this.entries.get(name.toLowerCase());
    if (!e) return;
    const raw = this.raw(e);
    const dec = new TextDecoder();
    let out = 0;
    let go = true;
    const give = (chunk: Uint8Array, last: boolean) => {
      if (!go) return;
      out += chunk.length;
      if (out > e.size + 1024) throw new Rejected("damaged", "la parte trae más de lo que declara");
      if (onText(dec.decode(chunk, { stream: !last }), last) === false) go = false;
    };
    const STEP = 256 * 1024;
    if (e.method === 0) {
      for (let i = 0; i < raw.length && go; i += STEP) give(raw.subarray(i, i + STEP), i + STEP >= raw.length);
      return;
    }
    const inf = new Inflate((chunk, final) => give(chunk, final));
    try {
      for (let i = 0; i < raw.length && go; i += STEP / 4) inf.push(raw.subarray(i, i + STEP / 4), i + STEP / 4 >= raw.length);
    } catch (err) {
      if (err instanceof Rejected) throw err;
      throw new Rejected("damaged", "parte ilegible");
    }
  }
  text(name: string): string | null {
    const b = this.read(name);
    if (!b) return null;
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
    const s = new TextDecoder().decode(b);
    if (declaresEntities(s.slice(0, 4096))) throw new Rejected("damaged", `${name} define entidades XML`);
    return s;
  }
  xml(name: string): El | null {
    const key = name.toLowerCase();
    if (this.trees.has(key)) return this.trees.get(key)!;
    const s = this.text(name);
    const t = s === null ? null : parseXml(s);
    // Solo se guardan las partes chicas (temas, estilos, patrones), que se vuelven a pedir.
    if (!s || s.length < 2_000_000) this.trees.set(key, t);
    return t;
  }
  rels(part: string): Map<string, Rel> {
    const at = part.lastIndexOf("/");
    const dir = part.slice(0, at + 1);
    const out = new Map<string, Rel>();
    for (const r of kids(this.xml(`${dir}_rels/${part.slice(at + 1)}.rels`))) {
      const external = r.a.TargetMode === "External";
      const target = r.a.Target ?? "";
      out.set(r.a.Id ?? "", { id: r.a.Id ?? "", type: (r.a.Type ?? "").split("/").pop()!, external, target: external ? target : resolve(dir, target) });
    }
    return out;
  }
  /** La primera relación de ese tipo. */
  related(part: string, type: string): string | null {
    for (const r of this.rels(part).values()) if (r.type === type && !r.external) return r.target;
    return null;
  }
}

function resolve(dir: string, target: string): string {
  let t = target;
  try {
    t = decodeURI(target);
  } catch {
    /* se deja como viene */
  }
  const parts = (t.startsWith("/") ? t.slice(1) : dir + t).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
}
