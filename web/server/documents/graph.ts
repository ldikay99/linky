/**
 * Cambios en un diagrama sin volver a describirlo: se agrega o se quita un paso y las flechas se vuelven a unir solas, así el flujo
 * no queda cortado.
 */
import type { Bad } from "./grid.js";
import { same, short } from "./pieces.js";
import type { DiagramSpec } from "./spec.js";

export type NodeSpec = DiagramSpec["nodos"][number];
export type LinkSpec = NonNullable<DiagramSpec["enlaces"]>[number];
const name = (n: NodeSpec) => `«${short(n.texto, 40)}»`;

/** Un nodo por su id o por su texto. */
export function nodeOf(d: DiagramSpec, raw: string): NodeSpec | undefined {
  const byText = d.nodos.filter((n) => same(n.texto, raw));
  return d.nodos.find((n) => n.id === raw) ?? d.nodos.find((n) => n.id.toLowerCase() === raw.toLowerCase()) ?? (byText.length === 1 ? byText[0] : undefined);
}

const freshId = (d: DiagramSpec, want?: unknown) => {
  const base = typeof want === "string" && want.trim() ? want.trim() : "nuevo";
  let id = base;
  for (let i = 2; d.nodos.some((n) => n.id === id); i++) id = `${base}_${i}`;
  return id;
};

/** Quita un paso: lo que llegaba a él sigue hacia lo que venía después. */
export function dropNode(d: DiagramSpec, n: NodeSpec): string {
  const links = (d.enlaces ??= []);
  const into = links.filter((e) => e.a === n.id && e.de !== n.id);
  const out = links.filter((e) => e.de === n.id && e.a !== n.id);
  const bridges = into.flatMap((i) => out.filter((o) => o.a !== i.de && !links.some((e) => e.de === i.de && e.a === o.a)).map((o): LinkSpec => ({ ...i, a: o.a, ...(i.texto || !o.texto || out.length < 2 ? {} : { texto: o.texto }) })));
  const at = links.findIndex((e) => into.includes(e) || out.includes(e));
  d.enlaces = links.filter((e) => e.de !== n.id && e.a !== n.id);
  d.enlaces.splice(Math.max(0, Math.min(at, d.enlaces.length)), 0, ...(out.length === 1 || into.length === 1 ? bridges : []));
  d.nodos.splice(d.nodos.indexOf(n), 1);
  return `Nodo ${name(n)}: se quitó`;
}

/** Agrega un nodo junto a otro (antes o después, sobre la misma línea), o suelto si trae sus propios enlaces. */
export function addNode(d: DiagramSpec, value: Record<string, unknown>, near: NodeSpec | null, before: boolean, bad: Bad): string {
  if (typeof value.texto !== "string") return bad("un nodo nuevo lleva su «texto»");
  const n = { ...value, id: freshId(d, value.id) } as NodeSpec;
  const links = (d.enlaces ??= []);
  if (!near) {
    const last = d.nodos.at(-1);
    d.nodos.push(n);
    if (last && !links.some((e) => e.a === n.id || e.de === n.id) && d.clase !== "linea_de_tiempo" && d.clase !== "gantt") links.push({ de: last.id, a: n.id });
    return `Nodo ${name(n)}: se agregó al final`;
  }
  if (n.grupo === undefined && near.grupo !== undefined) n.grupo = near.grupo;
  const tree = d.clase === "organigrama" || d.clase === "mapa_mental";
  d.nodos.splice(d.nodos.indexOf(near) + (before ? 0 : 1), 0, n);
  if (d.clase === "linea_de_tiempo" || d.clase === "gantt") return `Nodo ${name(n)}: se agregó ${before ? "antes de" : "después de"} ${name(near)}`;
  if (tree) {
    links.push({ de: near.id, a: n.id });
    return `Nodo ${name(n)}: se agregó debajo de ${name(near)}`;
  }
  if (before) {
    for (const e of links) if (e.a === near.id) e.a = n.id;
    links.push({ de: n.id, a: near.id });
  } else {
    for (const e of links) if (e.de === near.id) e.de = n.id;
    links.push({ de: near.id, a: n.id });
  }
  return `Nodo ${name(n)}: se agregó ${before ? "antes de" : "después de"} ${name(near)}`;
}

/** Los extremos de un enlace, por id o por texto. */
export function linkEnds(d: DiagramSpec, v: Record<string, unknown>, bad: Bad): { de: NodeSpec; a: NodeSpec } {
  const end = (k: "de" | "a") => nodeOf(d, String(v[k] ?? "")) ?? bad(`no hay un nodo «${String(v[k] ?? "")}»: tiene ${d.nodos.slice(0, 30).map((n) => n.id).join(", ")}`);
  return { de: end("de"), a: end("a") };
}
export const linkName = (d: DiagramSpec, e: LinkSpec) => `Flecha de ${name(nodeOf(d, e.de)!)} a ${name(nodeOf(d, e.a)!)}`;
