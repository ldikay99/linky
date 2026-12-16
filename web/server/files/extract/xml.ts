/**
 * Lector mínimo de XML para sacar texto de Office y OpenDocument. No es un analizador de XML completo a propósito:
 * ignora `<!DOCTYPE>` y `<!ENTITY>` (jamás resuelve entidades externas ni expande entidades definidas por el archivo) y
 * solo entiende las cinco entidades estándar y las numéricas. Así un documento con XML malicioso no puede leer archivos
 * ni crecer en memoria.
 */

export type Tok = { t: "open" | "close" | "self"; name: string; attrs: string } | { t: "text"; text: string };

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : "";
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** Una etiqueta o un texto a la vez. Los comentarios, instrucciones y DOCTYPE se saltan; CDATA sale como texto. */
export function* tokens(xml: string): Generator<Tok> {
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[(?<cdata>[\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)[^>]*(?:\[[\s\S]*?\])?[^>]*>|<(?<close>\/?)(?<name>[A-Za-z_][\w:.-]*)(?<attrs>(?:"[^"]*"|'[^']*'|[^>"'])*?)(?<self>\/?)>|(?<text>[^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const g = m.groups!;
    if (g.text !== undefined) yield { t: "text", text: decodeEntities(g.text) };
    else if (g.name) yield { t: g.close ? "close" : g.self ? "self" : "open", name: g.name, attrs: g.attrs ?? "" };
    else if (g.cdata !== undefined) yield { t: "text", text: g.cdata };
  }
}

export function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name.replace(/[.:]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? "") : undefined;
}

/** ¿El XML trae definiciones de entidades? Un documento legítimo no las usa: se rechaza antes de leerlo. */
export const declaresEntities = (xml: string) => /<!ENTITY/i.test(xml);
