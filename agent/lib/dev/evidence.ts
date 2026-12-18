/**
 * Qué repos cuentan como evidencia de trabajo. La persona marca los que no (personales, de práctica) o dice cuáles sí de lo
 * que se encuentra en GitHub (los de Azure ya son los que vinculó), y `dev day` (y lo que lo usa: `day`, `azure hours`,
 * `ripor suggest`) deja fuera lo demás antes de mostrarlo o pedir más a la API.
 * Un repo se nombra como quiera: «dueño/nombre», solo «nombre» o su dirección de GitHub o Azure Repos.
 */
import type { DevConfig } from "./git.js";

export type EvidenceRules = { noEvidence: string[]; onlyEvidence: string[] };

/** «https://github.com/a/b», «github.com/a/b.git», «…/_git/b», «a/b» o «b» → en minúsculas, sin dirección. */
export function repoKey(raw: string): string {
  let s = raw.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
  const git = /\/_git\/([^/?#]+)/i.exec(s);
  if (git) s = decodeURIComponent(git[1]);
  else s = s.replace(/^https?:\/\//i, "").replace(/^(www\.)?github\.com\//i, "").replace(/^[^/]*\.[^/]*\/(?=[^/]+\/[^/]+$)/, "");
  return s.toLowerCase();
}

const last = (k: string) => k.split("/").pop() ?? k;

/** El repo es el nombrado: igual completo, o por su nombre cuando uno de los dos no dice el dueño. */
export function repoMatches(pattern: string, repo: string): boolean {
  const p = repoKey(pattern);
  const r = repoKey(repo);
  if (!p || !r) return false;
  if (p === r) return true;
  if (!p.includes("/")) return last(r) === p;
  if (!r.includes("/")) return last(p) === r;
  return false;
}

export function evidenceRules(cfg: Pick<DevConfig, "noEvidence" | "onlyEvidence"> | null | undefined): EvidenceRules {
  return { noEvidence: cfg?.noEvidence ?? [], onlyEvidence: cfg?.onlyEvidence ?? [] };
}

/**
 * ¿Cuenta este repo como evidencia? Nunca los marcados como no evidencia. La lista de «solo» acota lo que se encuentra por la
 * cuenta (GitHub, en cualquier repo); un repo `linked` (de Azure o local, vinculado uno a uno) ya fue elegido y no la necesita.
 */
export function countsAsEvidence(rules: EvidenceRules, repo: string, opts: { linked?: boolean } = {}): boolean {
  if (rules.noEvidence.some((p) => repoMatches(p, repo))) return false;
  return Boolean(opts.linked) || !rules.onlyEvidence.length || rules.onlyEvidence.some((p) => repoMatches(p, repo));
}

/** Huella de las reglas: lo guardado en caché con otras reglas no se reutiliza. */
export const rulesKey = (rules: EvidenceRules) => JSON.stringify([[...rules.noEvidence].map(repoKey).sort(), [...rules.onlyEvidence].map(repoKey).sort()]);

const split = (values: string[]) => values.flatMap((v) => v.split(/[,;\n]/)).map((v) => v.trim()).filter(Boolean);
const same = (a: string, b: string) => repoMatches(a, b);
const without = (list: string[], names: string[]) => list.filter((x) => !names.some((n) => same(n, x)));
const plus = (list: string[], names: string[]) => [...list, ...names.filter((n) => !list.some((x) => same(x, n)))];

/**
 * Cambia las reglas. `exclude`: no usar como evidencia. `include`: volver a usar (sale de los excluidos y, si hay lista de
 * «solo», entra en ella). `only`: solo estos (reemplaza la lista). `all`: todo vuelve a contar.
 */
export function changeEvidence(rules: EvidenceRules, change: { exclude?: string[]; include?: string[]; only?: string[]; all?: boolean }): EvidenceRules {
  if (change.all) return { noEvidence: [], onlyEvidence: [] };
  let { noEvidence, onlyEvidence } = rules;
  const only = split(change.only ?? []);
  if (only.length) {
    onlyEvidence = plus([], only);
    noEvidence = without(noEvidence, only);
  }
  const include = split(change.include ?? []);
  if (include.length) {
    noEvidence = without(noEvidence, include);
    if (onlyEvidence.length) onlyEvidence = plus(onlyEvidence, include);
  }
  const exclude = split(change.exclude ?? []);
  if (exclude.length) {
    noEvidence = plus(noEvidence, exclude);
    onlyEvidence = without(onlyEvidence, exclude);
  }
  return { noEvidence, onlyEvidence };
}
