/**
 * Vectores para encontrar herramientas y reglas por significado. Los propios (palabras y trozos de palabra, con peso por
 * rareza) se calculan aquí en menos de un milisegundo y sirven sin ningún proveedor. Si hay uno de vectores conectado, se
 * combinan con los suyos, que además entienden otros idiomas y sinónimos.
 */
import { tokens } from "../memory/terms.js";

type Sparse = Map<string, number>;
/** Lo parecido que debe ser algo para contar, y qué tanto frente a lo más parecido. */
const FLOOR = 0.1, NEAR_BEST = 0.5;
const GRAM = 4, GRAM_WEIGHT = 0.4;
/** El pasaje que más se parece manda; el documento entero desempata. */
const PASSAGE = 0.7;
/** Palabras que no dicen de qué se habla (además de las vacías de la memoria). */
const PLAIN = new Set("quiero quiere queria todo toda todos todas solo cada puede puedes hacer hace haz hizo hice tuve tengo tiene eso ese esa gracias favor ser son sea algo como donde cual ahora ver dime the that this did does any what can you please".split(" "));

function features(text: string): Sparse {
  const n: Sparse = new Map();
  const add = (k: string, w: number) => n.set(k, (n.get(k) ?? 0) + w);
  for (const t of tokens(text)) {
    if (PLAIN.has(t)) continue;
    add(t, 1);
    // Trozos: «horas», «hora» y «horario» se parecen aunque no sean la misma palabra.
    const p = `^${t}$`;
    for (let i = 0; i + GRAM <= p.length; i++) add(`#${p.slice(i, i + GRAM)}`, GRAM_WEIGHT);
  }
  for (const [k, v] of n) n.set(k, Math.log1p(v));
  return n;
}

/** Los pasajes de un texto: su título y cada frase, párrafo o viñeta. */
export const passages = (title: string, text: string): string[] => [title, ...text.split(/(?<=[.;:])\s+|\n(?=\s*(?:- |\d+\. )|\n)/).map((x) => x.trim()).filter((x) => x.length > 12)];

export type Ranked = { i: number; score: number };

/** Un documento es uno o varios pasajes: así una descripción larga no diluye lo que dice cada parte. */
export function createIndex(docs: Array<string | string[]>) {
  const owner: number[] = [];
  const raw = docs.flatMap((d, i) => (Array.isArray(d) ? d : [d]).map((p) => (owner.push(i), features(p))));
  const df = new Map<string, number>();
  for (const d of raw) for (const k of d.keys()) df.set(k, (df.get(k) ?? 0) + 1);
  const idf = (k: string) => Math.log(1 + raw.length / ((df.get(k) ?? 0) + 0.5));
  const unit = (v: Sparse): Sparse => {
    let sum = 0;
    const w: Sparse = new Map();
    for (const [k, x] of v) {
      const y = x * idf(k);
      sum += y * y; // lo que no está en ningún documento también cuenta: una coincidencia suelta no parece segura
      if (df.has(k)) w.set(k, y);
    }
    const len = Math.sqrt(sum) || 1;
    for (const [k, x] of w) w.set(k, x / len);
    return w;
  };
  // Por cada rasgo, dónde aparece: comparar solo mira lo que comparte algo con la consulta.
  type Postings = Map<string, Array<[number, number]>>;
  const invert = (vecs: Sparse[]): Postings => {
    const p: Postings = new Map();
    vecs.forEach((v, i) => v.forEach((x, k) => (p.get(k) ?? p.set(k, []).get(k)!).push([i, x])));
    return p;
  };
  const parts = invert(raw.map(unit));
  const wholes = invert(docs.map((d) => unit(features(Array.isArray(d) ? d.join("\n") : d))));
  const dots = (q: Sparse, p: Postings, n: number) => {
    const s = new Float64Array(n);
    for (const [k, x] of q) for (const [i, y] of p.get(k) ?? []) s[i] += x * y;
    return s;
  };
  const scores = (query: string): number[] => {
    const q = unit(features(query));
    const best = docs.map(() => 0);
    dots(q, parts, raw.length).forEach((x, p) => (best[owner[p]] = Math.max(best[owner[p]], x)));
    const all = dots(q, wholes, docs.length);
    return best.map((b, i) => PASSAGE * b + (1 - PASSAGE) * all[i]);
  };

  /**
   * Los más parecidos, del mejor al peor; vacío si nada se parece. `semantic`: parecido según el proveedor, uno por
   * documento. Cada lado aporta sus mejores y manda el puesto en las dos listas (sus puntajes no son comparables).
   */
  function search(query: string, k: number, semantic?: number[] | null): Ranked[] {
    const top = (s: number[], min: number) =>
      s
        .map((score, i) => ({ i, score }))
        .filter((r) => r.score >= min)
        .sort((a, b) => b.score - a.score)
        .slice(0, k);
    const own = scores(query);
    const lists = [top(own, Math.max(FLOOR, Math.max(0, ...own) * NEAR_BEST))];
    if (semantic?.length === docs.length) {
      const mean = semantic.reduce((a, b) => a + b, 0) / docs.length;
      const dev = Math.sqrt(semantic.reduce((a, b) => a + (b - mean) ** 2, 0) / docs.length);
      // Todo se parece un poco a todo: cuenta lo que sobresale.
      lists.push(top(semantic, mean + 1.5 * dev));
    }
    if (lists.length === 1) return lists[0];
    const rank = new Map<number, number>();
    for (const l of lists) l.forEach((r, n) => rank.set(r.i, (rank.get(r.i) ?? 0) + 1 / (10 + n)));
    return [...rank].map(([i, score]) => ({ i, score })).sort((a, b) => b.score - a.score).slice(0, k);
  }
  return { search, scores, size: docs.length };
}
