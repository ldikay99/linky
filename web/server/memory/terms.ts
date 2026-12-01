/**
 * Términos de la memoria: cómo se parte un texto en palabras para buscarlo y la fórmula BM25.
 * Los almacenes guardan cada término como huella HMAC con la clave de la persona (ver sealed.ts) y puntúan en la
 * base con la misma fórmula que `bm25` (las pruebas comparan las dos).
 */
const STOP = new Set(
  "a al algo ante como con cual cuando de del desde donde el ella ellos en entre era es esa ese eso esta este esto fue ha hay la las le les lo los mas me mi mis muy no nos o para pero por que se si sin sobre su sus te tu un una uno unos y ya yo the and for".split(" "),
);

/** Parámetros de BM25 (los mismos en la consulta de SQLite y de PostgreSQL). */
export const BM25 = { k1: 1.2, b: 0.75 } as const;

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOP.has(t));
}

/** Frecuencia de cada término y largo del texto en términos (lo que guarda el índice). */
export function termCounts(text: string): { counts: Map<string, number>; length: number } {
  const all = tokens(text);
  const counts = new Map<string, number>();
  for (const t of all) counts.set(t, (counts.get(t) ?? 0) + 1);
  return { counts, length: all.length };
}

/** Forma normalizada de un recuerdo: dos textos con las mismas palabras en el mismo orden son el mismo recuerdo. */
export const normalized = (text: string) => tokens(text).join(" ");

/** BM25 sobre los textos dados: referencia de la consulta que hacen los almacenes en la base. */
export function bm25(query: string, docs: string[]): number[] {
  const q = [...new Set(tokens(query))];
  if (!q.length || !docs.length) return docs.map(() => 0);
  const toks = docs.map(tokens);
  const avg = toks.reduce((n, t) => n + t.length, 0) / toks.length || 1;
  const df = new Map(q.map((w) => [w, toks.filter((t) => t.includes(w)).length]));
  const { k1, b } = BM25;
  return toks.map((t) => {
    let s = 0;
    for (const w of q) {
      const f = t.filter((x) => x === w).length;
      if (!f) continue;
      const idf = Math.log(1 + (docs.length - df.get(w)! + 0.5) / (df.get(w)! + 0.5));
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * t.length) / avg)));
    }
    return s;
  });
}
