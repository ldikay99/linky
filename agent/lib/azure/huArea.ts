/**
 * Cómo titula, cuelga y etiqueta sus HU el área, deducido de las HU que ya hay en Azure (nada del área está escrito aquí):
 *
 * - Formato del título: si la mayoría de sus HU siguen `HU_<consecutivo>_<CÓDIGO DE SERVICIO>_<CECO>_<NOMBRE>` (ceco.ts),
 *   la HU nueva también, con el mismo número de dígitos y el nombre en mayúsculas si así lo escriben.
 * - Código de servicio: el que traen las HU de la Feature (cada Feature es un servicio y sus HU usan un solo código).
 * - Consecutivo: las HU que siguen de un sprint a otro conservan su número (mismo código, CECO y nombre); una HU de un tema
 *   nuevo lleva el siguiente al más alto de ese código en la carpeta de sprints del año. En Azure los números se repiten
 *   entre temas distintos, así que es una propuesta que la persona confirma o cambia.
 * - Etiqueta del líder: la que más llevan las HU de esa persona en ese servicio, luego las suyas, luego las del servicio y,
 *   sin ninguna, la que nombra a quien lleva la Feature. Es etiqueta de líder la que nombra a quien lleva una Feature o crea
 *   HU del proyecto, o la que el administrador definió.
 * - Etiquetas del servicio: las que repite al menos la mitad de las HU recientes de la Feature (p. ej. su código).
 *
 * Lógica pura y testeable; las lecturas las hace manage.ts.
 */
import { parseHuTitle } from "./ceco.js";
import { tagForNames, type Identity } from "./scope.js";

export type HuRef = { id: number; title: string; iteration: string; tags: string[]; assigned: Identity | null; createdBy: Identity | null; parent?: number };
export type FeatureRef = { id: number; title: string; owner: Identity | null };

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
const wordsOf = (s: string) => plain(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const mode = <T>(list: T[], key: (x: T) => string = String) => {
  const n = new Map<string, { value: T; n: number }>();
  for (const x of list) {
    const k = key(x);
    n.set(k, { value: n.get(k)?.value ?? x, n: (n.get(k)?.n ?? 0) + 1 });
  }
  return [...n.values()].sort((a, b) => b.n - a.n)[0];
};

export type Convention = { formato: boolean; digitos: number; mayusculas: boolean; ejemplo?: string };

/** El formato que siguen sus HU (60 % o más de una muestra de al menos tres). */
export function conventionOf(titles: string[]): Convention {
  const parsed = titles.map((t) => ({ t: t.trim(), p: parseHuTitle(t) })).filter((x) => x.p);
  const whole = parsed.filter((x) => /^\d+$/.test(x.p!.numero));
  const digitos = Number(mode(whole.map((x) => String(x.p!.numero.length)))?.value ?? 3);
  const upper = parsed.filter((x) => x.p!.resto === x.p!.resto.toLocaleUpperCase("es")).length;
  return { formato: titles.length >= 3 && parsed.length / titles.length >= 0.6, digitos, mayusculas: parsed.length > 0 && upper / parsed.length >= 0.6, ejemplo: parsed[0]?.t };
}

/** «421», «421 - PROYECTO BALÚ» o «CECO 421» → "421". */
export function cecoCode(raw: string | undefined): string | undefined {
  return /(?:^|\D)(\d{3})(?!\d)/.exec(raw ?? "")?.[1];
}

/** El nombre de una HU sin el sprint al final («… - S17»): así se reconoce el mismo tema en otro sprint. */
export const topicKey = (name: string) =>
  wordsOf(name.replace(/\s*-\s*(?:s|sprint)[ _-]?\d+\s*$/i, ""))
    .join(" ")
    .trim();

/** El nombre como lo escribe el área: sin espacios de más ni punto final, en mayúsculas si sus HU así lo traen. */
export function huName(raw: string, conv: Convention): string {
  const s = raw.trim().replace(/\s+/g, " ").replace(/[.\s]+$/, "");
  return conv.mayusculas ? s.toLocaleUpperCase("es") : s;
}

export const buildHuTitle = (conv: Convention, numero: number, tipo: string, ceco: string, nombre: string) =>
  `HU_${String(numero).padStart(conv.digitos, "0")}_${tipo}_${ceco}_${nombre}`;

export type Consecutive = { numero: number; razon: string; continua?: number };

/**
 * Consecutivo de una HU: el de la HU del mismo tema (mismo código, CECO y nombre) si ya existe; si no, el siguiente al más
 * alto de ese código entre `hus` (las de la carpeta de sprints) y los ya usados en la misma propuesta (`reservados`).
 */
export function consecutiveFor(input: { hus: Array<{ id: number; title: string }>; tipo: string; ceco: string; nombre: string; carpeta: string; reservados?: Iterable<number> }): Consecutive {
  const mine = input.hus.flatMap((h) => {
    const p = parseHuTitle(h.title);
    return p && p.tipo === input.tipo && /^\d+$/.test(p.numero) ? [{ id: h.id, title: h.title.trim(), n: Number(p.numero), ceco: p.codigo, key: topicKey(p.resto) }] : [];
  });
  const key = topicKey(input.nombre);
  const same = mine.filter((x) => x.ceco === input.ceco && x.key === key).sort((a, b) => b.id - a.id)[0];
  if (same) return { numero: same.n, continua: same.id, razon: `el de #${same.id} «${same.title}»: mismo tema y CECO` };
  const top = mine.sort((a, b) => b.n - a.n || b.id - a.id)[0];
  const reserved = Math.max(0, ...(input.reservados ?? []));
  const max = Math.max(top?.n ?? 0, reserved);
  const why = top
    ? `el siguiente de ${input.tipo} en ${input.carpeta}: el más alto es ${top.n} (#${top.id})${reserved > top.n ? ` y en esta misma propuesta va hasta ${reserved}` : ""}`
    : reserved
      ? `el siguiente de ${input.tipo} en esta misma propuesta`
      : `el primero de ${input.tipo} en ${input.carpeta}: no hay otra HU con ese código`;
  return { numero: max + 1, razon: why };
}

/** Código de servicio de una Feature: el que usan sus HU. */
export function serviceCodeOf(hus: HuRef[]): { tipo: string; n: number; de: number } | undefined {
  const codes = hus.flatMap((h) => parseHuTitle(h.title)?.tipo ?? []);
  const top = mode(codes);
  return top ? { tipo: top.value, n: top.n, de: codes.length } : undefined;
}

export type FeatureMatch = { feature?: FeatureRef; opciones: FeatureRef[] };

/**
 * La Feature de un servicio por su nombre o parte de él («administración y monitoreo», «FSW_INTELIGENCIA_DE_NEGOCIOS_BI»)
 * o su id. Con varias que calzan, la de nombre exacto o la de menos palabras de más; con un empate, ninguna (se pregunta).
 */
export function matchFeature(features: FeatureRef[], query: string): FeatureMatch {
  const q = query.trim().replace(/^#/, "");
  if (/^\d+$/.test(q)) {
    const f = features.find((x) => x.id === Number(q));
    return { feature: f, opciones: f ? [f] : [] };
  }
  const want = wordsOf(q).filter((w) => w.length >= 3);
  if (!want.length) return { opciones: [] };
  const hits = features
    .map((f) => ({ f, w: wordsOf(f.title) }))
    .filter((x) => want.every((w) => x.w.some((v) => v === w || (w.length >= 5 && v.startsWith(w)))))
    .map((x) => ({ f: x.f, extra: x.w.length - want.length }))
    .sort((a, b) => a.extra - b.extra);
  if (hits.length <= 1 || hits[0].extra < hits[1].extra) return { feature: hits[0]?.f, opciones: hits.map((h) => h.f) };
  return { opciones: hits.map((h) => h.f) };
}

/**
 * Etiquetas de líder: las que el administrador definió (`conocidas`) y las de `hus` que nombran a quien lleva una Feature o
 * creó alguna de esas HU.
 */
export function leaderTagsOf(hus: HuRef[], features: FeatureRef[], conocidas: string[] = []): string[] {
  const names = [...features.map((f) => f.owner), ...hus.map((h) => h.createdBy)].flatMap((p) => [p?.displayName, p?.uniqueName]).filter((x): x is string => Boolean(x));
  const tags = [...new Map(hus.flatMap((h) => h.tags).map((t) => [plain(t), t])).values()];
  const found = tags.filter((t) => tagForNames([t], names));
  return [...new Map([...conocidas, ...found].map((t) => [plain(t), t.trim()])).values()];
}

/** `tags` más las etiquetas de líder que lleva su HU, si aún no traen ninguna: una Task se sigue por la misma etiqueta que su HU. */
export function withHuLeaderTag(tags: string[], huTags: string[], lideres: string[]): string[] {
  const valid = new Set(lideres.map(plain));
  if (tags.some((t) => valid.has(plain(t)))) return tags;
  return [...tags, ...huTags.filter((t) => valid.has(plain(t)))];
}

export type LeaderTag = { tag?: string; origen: string };

/** La etiqueta del líder de la HU de una persona en un servicio (ver el encabezado). */
export function leaderTagFor(input: { candidatas: string[]; persona: HuRef[]; servicio: HuRef[]; feature?: FeatureRef }): LeaderTag {
  const valid = new Map(input.candidatas.map((t) => [plain(t), t]));
  const pick = (hus: HuRef[], origen: (n: number, de: number) => string): LeaderTag | undefined => {
    const tags = hus.flatMap((h) => h.tags.filter((t) => valid.has(plain(t))).map((t) => valid.get(plain(t))!));
    const top = mode(tags);
    const de = hus.filter((h) => h.tags.some((t) => valid.has(plain(t)))).length;
    return top ? { tag: top.value, origen: origen(top.n, de) } : undefined;
  };
  const f = input.feature;
  const owner = f?.owner ? tagForNames(input.candidatas, [f.owner.displayName, f.owner.uniqueName]) : undefined;
  return (
    (f && pick(input.persona.filter((h) => h.parent === f.id), (n, de) => `la de sus HU en ${f.title} (${n} de ${de})`)) ??
    pick(input.persona, (n, de) => `la de sus HU anteriores (${n} de ${de})`) ??
    (f && pick(input.servicio, (n, de) => `la de las HU de ${f.title} (${n} de ${de})`)) ??
    (owner ? { tag: owner, origen: `la de quien lleva ${f!.title}` } : { origen: "ni sus HU ni las del servicio llevan etiqueta de líder" })
  );
}

/** Etiquetas que repite al menos la mitad de las HU recientes del servicio (y tres o más), sin las de líder. */
export function serviceTagsOf(hus: HuRef[], lideres: string[]): string[] {
  const skip = new Set(lideres.map(plain));
  const recent = hus.slice(0, 20);
  const count = new Map<string, { tag: string; n: number }>();
  for (const h of recent) for (const t of new Set(h.tags.map((x) => x.trim()))) if (!skip.has(plain(t))) count.set(plain(t), { tag: count.get(plain(t))?.tag ?? t, n: (count.get(plain(t))?.n ?? 0) + 1 });
  return [...count.values()].filter((x) => x.n >= 3 && x.n * 2 >= recent.length).map((x) => x.tag);
}

/** La Feature donde la persona suele poner sus HU (la mitad o más de las recientes, y dos o más). */
export function usualFeature(persona: HuRef[], features: FeatureRef[], tipo?: string): { feature: FeatureRef; n: number; de: number } | undefined {
  const open = new Map(features.map((f) => [f.id, f]));
  const hus = persona.filter((h) => h.parent && open.has(h.parent) && (!tipo || parseHuTitle(h.title)?.tipo === tipo)).slice(0, 20);
  const top = mode(hus.map((h) => String(h.parent)));
  return top && top.n >= 2 && top.n * 2 >= hus.length ? { feature: open.get(Number(top.value))!, n: top.n, de: hus.length } : undefined;
}
