/** Las fórmulas, entre la escritura de Excel (la que usa Linky) y la de OpenDocument. No depende de nada: también corre en el hilo aislado. */

const REF = "\\$?[A-Za-z]{1,3}\\$?[1-9]\\d{0,6}";
/** Texto entre comillas, hoja con comillas, referencia con o sin hoja, o un separador. */
const EXCEL = new RegExp(`"(?:[^"]|"")*"|(?:('(?:[^']|'')+'|[A-Za-z_][\\w.]*)!)?(${REF})(?::(${REF}))?(?![\\w(.])|,`, "g");

/** `SUM(Ventas!B2:B6,3)` → `of:=SUM([$Ventas.B2:.B6];3)`. */
export function toOdf(f: string): string {
  return `of:=${f.replace(/^=/, "").replace(EXCEL, (m, sheet: string | undefined, a: string | undefined, b: string | undefined) => (m === "," ? ";" : a ? `[${sheet ? `$${sheet}` : ""}.${a}${b ? `:.${b}` : ""}]` : m))}`;
}

const ODF = /"(?:[^"]|"")*"|\[([^\]]+)\]|;/g;
/** Al revés. null: no es una fórmula que se pueda pasar (otra escritura, referencia perdida o a otro archivo). */
export function fromOdf(f: string): string | null {
  const body = /^(?:of|oooc):=([\s\S]+)$/.exec(f)?.[1];
  if (!body || /#REF!|file:|\{|~|\[[^\]]*#/.test(body)) return null;
  let ok = true;
  const out = body.replace(ODF, (m, ref: string | undefined) => {
    if (m === ";") return ",";
    if (!ref) return m;
    const ends = [...ref.matchAll(/(?:\$?('(?:[^']|'')+'|[^.':\[\]]+))?\.(\$?[A-Za-z]{1,3}\$?\d+)/g)];
    if (!ends.length || ends.length > 2 || ends.map((e) => e[0]).join(":") !== ref) ok = false;
    const sheet = ends[0]?.[1];
    return `${sheet ? `${sheet}!` : ""}${ends.map((e) => e[2]).join(":")}`;
  });
  return ok ? out : null;
}
