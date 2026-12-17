/**
 * El paquete de un Word, Excel o PowerPoint ajeno, abierto para cambiarlo: se leen solo las partes que hacen falta, se escriben solo
 * las que cambian y las demás vuelven al archivo con los mismos bytes (macros, extensiones y firmas de otros programas incluidas).
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { declaresEntities } from "../../files/extract/xml.ts";
import { listZip, zipLimits } from "../../files/extract/zip.ts";
import { XmlEditor } from "./xmlEdit.ts";

export class EditError extends Error {}
const MAX_PART = 64 * 1024 * 1024;

const dirOf = (part: string) => part.slice(0, part.lastIndexOf("/") + 1);
/** Ruta de una parte a partir de un destino relativo (o absoluto) escrito en las relaciones de otra. */
export function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const out = dirOf(from).split("/").filter(Boolean);
  for (const s of target.split("/")) s === ".." ? out.pop() : s !== "." && out.push(s);
  return out.join("/");
}
const relsOf = (part: string) => `${dirOf(part)}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels`;
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export class Package {
  private files: Record<string, Uint8Array>;
  private editors = new Map<string, XmlEditor>();
  private written = new Map<string, Uint8Array | null>();
  constructor(bytes: Uint8Array) {
    const z = listZip(bytes);
    if (!z) throw new EditError("el archivo está dañado");
    if (z.truncated || z.total > zipLimits.total / 2 || z.entries.some((e) => e.size > MAX_PART * 2)) throw new EditError("el archivo es demasiado pesado para cambiarlo");
    this.files = unzipSync(bytes);
  }
  names = () => [...new Set([...Object.keys(this.files), ...this.written.keys()])].filter((n) => this.has(n));
  has = (part: string) => (this.written.has(part) ? this.written.get(part) !== null : part in this.files);
  bytes = (part: string): Uint8Array | undefined => (this.written.has(part) ? (this.written.get(part) ?? undefined) : this.files[part]);

  /** Una parte XML abierta para cambiarla. La misma llamada devuelve el mismo editor hasta que se guarda. */
  xml(part: string): XmlEditor {
    let e = this.editors.get(part);
    if (!e) {
      const b = this.bytes(part);
      if (!b) throw new EditError(`al archivo le falta una parte (${part})`);
      if (b.length > MAX_PART) throw new EditError("el archivo es demasiado pesado para cambiarlo");
      const src = strFromU8(b);
      if (declaresEntities(src.slice(0, 4096))) throw new EditError("el archivo trae definiciones que Linky no abre por seguridad");
      e = new XmlEditor(src);
      this.editors.set(part, e);
    }
    return e;
  }
  /** Cose lo pendiente de una parte y la vuelve a abrir: hace falta para cambiar dos veces lo mismo. */
  commit(part: string): XmlEditor {
    const e = this.editors.get(part);
    if (e?.dirty) {
      this.written.set(part, strToU8(e.save()));
      this.editors.delete(part);
    }
    return this.xml(part);
  }
  write(part: string, data: Uint8Array | string) {
    this.editors.delete(part);
    this.written.set(part, typeof data === "string" ? strToU8(data) : data);
  }
  drop(part: string) {
    this.editors.delete(part);
    this.written.set(part, null);
  }

  // ---- relaciones y tipos
  rels(part: string): Array<{ id: string; type: string; target: string; external: boolean; part: string }> {
    const file = relsOf(part);
    if (!this.has(file)) return [];
    return this.commit(file)
      .root.all("Relationship")
      .map((n) => {
        const target = n.attr("Target") ?? "";
        const external = n.attr("TargetMode") === "External";
        return { id: n.attr("Id") ?? "", type: (n.attr("Type") ?? "").split("/").pop()!, target, external, part: external ? "" : resolvePart(part, target) };
      });
  }
  /** Agrega una relación y devuelve su id, sin repetir los que ya hay. */
  addRel(part: string, type: string, target: string, external = false): string {
    const file = relsOf(part);
    if (!this.has(file)) this.write(file, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${REL_NS}"></Relationships>`);
    const taken = new Set(this.rels(part).map((r) => r.id));
    let n = taken.size + 1;
    while (taken.has(`rId${n}`)) n++;
    const full = type.includes("://") ? type : `${R}/${type}`;
    const e = this.commit(file);
    e.append(e.find("Relationships")!, `<Relationship Id="rId${n}" Type="${full}" Target="${target.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"${external ? ' TargetMode="External"' : ""}/>`);
    this.commit(file);
    return `rId${n}`;
  }
  dropRel(part: string, id: string) {
    const file = relsOf(part);
    const e = this.commit(file);
    const n = e.root.all("Relationship").find((r) => r.attr("Id") === id);
    if (n) e.remove(n);
    this.commit(file);
  }
  /** El tipo de contenido de una parte nueva (o de una extensión). */
  addType(partOrExt: string, type: string) {
    const e = this.commit("[Content_Types].xml");
    const root = e.find("Types")!;
    if (partOrExt.includes("/")) {
      if (!root.kids("Override").some((o) => o.attr("PartName") === `/${partOrExt}`)) e.append(root, `<Override PartName="/${partOrExt}" ContentType="${type}"/>`);
    } else if (!root.kids("Default").some((o) => o.attr("Extension")?.toLowerCase() === partOrExt)) e.prepend(root, `<Default Extension="${partOrExt}" ContentType="${type}"/>`);
    this.commit("[Content_Types].xml");
  }
  dropType(part: string) {
    const e = this.commit("[Content_Types].xml");
    const n = e.root.all("Override").find((o) => o.attr("PartName") === `/${part}`);
    if (n) e.remove(n);
    this.commit("[Content_Types].xml");
  }
  /** Un nombre de parte libre: xl/worksheets/sheet7.xml. */
  fresh(prefix: string, ext: string): string {
    let n = 1;
    while (this.has(`${prefix}${n}.${ext}`)) n++;
    return `${prefix}${n}.${ext}`;
  }

  /** Qué partes cambiaron frente al original (para comprobar que lo demás quedó igual). */
  changed(): string[] {
    for (const p of [...this.editors.keys()]) this.commit(p);
    return [...this.written].filter(([n, b]) => (b === null ? n in this.files : !same(b, this.files[n]))).map(([n]) => n);
  }
  save(): Uint8Array {
    for (const p of [...this.editors.keys()]) this.commit(p);
    const out: Zippable = {};
    const order = [...Object.keys(this.files), ...[...this.written.keys()].filter((n) => !(n in this.files))];
    for (const n of order) {
      const b = this.bytes(n);
      // Las imágenes ya vienen comprimidas: volver a comprimirlas solo gasta tiempo.
      // «mimetype» es como OpenDocument se reconoce sin abrirlo: va sin comprimir.
      if (b) out[n] = [b, { level: n === "mimetype" || /\.(png|jpe?g|gif|mp4|m4a|mp3|zip|xlsx|docx|pptx)$/i.test(n) ? 0 : 6, mtime: new Date("1980-01-01T00:00:00") }];
    }
    return zipSync(out);
  }
}

const same = (a: Uint8Array, b: Uint8Array | undefined) => Boolean(b) && a.length === b!.length && Buffer.compare(a, b!) === 0;
