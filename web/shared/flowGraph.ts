/**
 * Editar el flujo en el lienzo: agregar un nodo (después de otro o suelto), quitarlo, conectar y desconectar, y ordenar.
 * Trabaja sobre el mismo borrador que valida el servidor (shared/work.ts): `pasos` con las acciones y `grafo` con los nodos
 * y sus aristas. Cada operación devuelve un borrador nuevo; las reglas (un solo nodo anterior, sin vueltas, el disparador no
 * se quita) se cuidan aquí y el esquema las vuelve a revisar al guardar.
 */
import { EMPTY_CONDITIONS, GRID, START, childrenOf, layoutGraph, linearGraph, placed, type AutomationConditions, type AutomationDraft, type FlowGraph, type GraphNode } from "./work.js";

type Draft = AutomationDraft;
type Step = Draft["pasos"][number];
type Edge = FlowGraph["aristas"][number];
/** Dónde va un nodo nuevo: después de `de` (por la salida Sí o No si `de` es un Si). */
export type Anchor = { de: string; salida?: "si" | "no" };

/** El grafo del borrador, con sus valores por defecto (en fila si aún no tiene). */
export function graphFor(d: Pick<Draft, "pasos" | "grafo">): FlowGraph {
  const g = d.grafo;
  if (!g) return linearGraph(d.pasos.length);
  return {
    inicio: g.inicio ?? { x: 0, y: 0 },
    nodos: g.nodos.map((n) => (n.clase === "si" ? { ...n, si: { ...EMPTY_CONDITIONS, ...n.si }, x: n.x ?? 0, y: n.y ?? 0 } : { ...n, x: n.x ?? 0, y: n.y ?? 0 })) as GraphNode[],
    aristas: g.aristas.map((e) => ({ ...e })),
  };
}
const withG = (d: Draft, grafo: FlowGraph): Draft => ({ ...d, grafo });

export const nodeAt = (g: FlowGraph, id: string) => g.nodos.find((n) => n.id === id);
/** Un nombre interno que aún no se usa. */
export function freshId(g: FlowGraph): string {
  let i = g.nodos.length + 1;
  while (g.nodos.some((n) => n.id === `n${i}`)) i++;
  return `n${i}`;
}
/** La arista que llega a un nodo (su nodo anterior), si tiene. */
export const parentEdge = (g: FlowGraph, id: string): Edge | undefined => g.aristas.find((e) => e.a === id);
/** Los nodos anteriores, del disparador hacia el nodo (sin el disparador ni el nodo). */
export function ancestors(g: FlowGraph, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let e = parentEdge(g, id); e && e.de !== START && !seen.has(e.de); e = parentEdge(g, e.de)) {
    seen.add(e.de);
    out.unshift(e.de);
  }
  return out;
}
/** ¿`a` está debajo de `de` (o es el mismo)? Conectar así haría una vuelta. */
const below = (g: FlowGraph, de: string, a: string) => de === a || ancestors(g, de).includes(a);
/** Lo que cuelga de un nodo, sin él. */
function descendants(g: FlowGraph, id: string): string[] {
  const out: string[] = [];
  const go = (x: string) => {
    for (const e of g.aristas.filter((y) => y.de === x)) {
      if (out.includes(e.a)) continue;
      out.push(e.a);
      go(e.a);
    }
  };
  go(id);
  return out;
}
const position = (g: FlowGraph, id: string) => (id === START ? g.inicio : (nodeAt(g, id) ?? { x: 0, y: 0 }));
/** Un lugar libre cerca del pedido: baja de fila mientras haya otro nodo ahí. */
function freeSpot(g: FlowGraph, want: { x: number; y: number }, skip: string[] = []) {
  const taken = [g.inicio, ...g.nodos.filter((n) => !skip.includes(n.id))];
  const spot = { ...want };
  for (let k = 0; k < 40 && taken.some((p) => Math.abs(p.x - spot.x) < GRID.x * 0.8 && Math.abs(p.y - spot.y) < GRID.y * 0.7); k++) spot.y += GRID.y;
  return spot;
}

/** Al final del primer camino: donde se agrega un paso si no se eligió dónde. */
export function endOfMain(g: FlowGraph): Anchor {
  let at = START;
  for (let k = 0; k < 64; k++) {
    const [first] = childrenOf(g, at);
    if (!first) break;
    at = first.a;
  }
  return nodeAt(g, at)?.clase === "si" ? { de: at, salida: "si" } : { de: at };
}

/**
 * Agrega un nodo. Con `after`, va justo después de ese nodo: si ya seguía uno solo por ahí, queda entre los dos (lo que
 * seguía pasa a colgar del nuevo, por su Sí si el nuevo es un Si). Sin `after`, queda suelto en `at`.
 */
type NewNode = { id: string; clase: "paso"; paso: number } | { id: string; clase: "si"; si: AutomationConditions };
function insert(d: Draft, node: NewNode, after: Anchor | null, at?: { x: number; y: number }): Draft {
  const g = graphFor(d);
  const id = node.id;
  if (!after) return withG(d, { ...g, nodos: [...g.nodos, { ...node, ...freeSpot(g, at ?? { x: g.inicio.x + GRID.x, y: g.inicio.y + GRID.y * 2 }) } as GraphNode] });
  const from = after.de === START ? null : nodeAt(g, after.de);
  const salida = from?.clase === "si" ? (after.salida ?? "si") : undefined;
  const next = g.aristas.filter((e) => e.de === after.de && (from?.clase !== "si" || e.salida === salida));
  const base = position(g, after.de);
  const spot = at ?? { x: base.x + GRID.x, y: base.y + (salida === "no" ? GRID.y : 0) };
  let aristas = [...g.aristas];
  let nodos = [...g.nodos];
  if (next.length === 1) {
    // Entre los dos: lo que seguía se corre a la derecha para dejarle lugar.
    const moved = new Set([next[0].a, ...descendants(g, next[0].a)]);
    nodos = nodos.map((n) => (moved.has(n.id) ? { ...n, x: n.x + GRID.x } : n));
    aristas = aristas.map((e) => (e === next[0] ? { de: id, a: e.a, ...(node.clase === "si" ? { salida: "si" as const } : {}) } : e));
    nodos.push({ ...node, ...spot } as GraphNode);
  } else nodos.push({ ...node, ...freeSpot({ ...g, nodos }, spot) } as GraphNode);
  aristas.push({ de: after.de, a: id, ...(salida ? { salida } : {}) });
  return withG(d, { ...g, nodos, aristas });
}

/** Un paso nuevo del catálogo (ya armado con lo que necesita para empezar). Devuelve el borrador y el id de su nodo. */
export function addStep(d: Draft, step: Step, after: Anchor | null, at?: { x: number; y: number }): { draft: Draft; id: string } {
  const g = graphFor(d);
  const id = freshId(g);
  const draft = insert({ ...d, pasos: [...d.pasos, step], grafo: g }, { id, clase: "paso", paso: d.pasos.length }, after, at);
  return { draft, id };
}
/** Un Si nuevo: mira lo que digan sus condiciones (al principio, las Tasks vencidas). */
export function addIf(d: Draft, after: Anchor | null, at?: { x: number; y: number }, si: Partial<AutomationConditions> = { fecha: "vencidas" }): { draft: Draft; id: string } {
  const g = graphFor(d);
  const id = freshId(g);
  return { draft: insert({ ...d, grafo: g }, { id, clase: "si", si: { ...EMPTY_CONDITIONS, ...si } }, after, at), id };
}

/**
 * Quita un nodo (el disparador no se quita). Lo que colgaba de él pasa a colgar de su nodo anterior, por la misma salida;
 * si era un paso, sale de `pasos` y los demás nodos apuntan a su número nuevo.
 */
export function removeNode(d: Draft, id: string): Draft {
  const g = graphFor(d);
  const node = nodeAt(g, id);
  if (!node) return d;
  const up = parentEdge(g, id);
  const aristas = g.aristas.filter((e) => e.a !== id && e.de !== id);
  if (up) for (const e of g.aristas.filter((x) => x.de === id)) aristas.push({ de: up.de, a: e.a, ...(up.salida ? { salida: up.salida } : {}) });
  let nodos = g.nodos.filter((n) => n.id !== id);
  let pasos = d.pasos;
  if (node.clase === "paso") {
    pasos = d.pasos.filter((_, i) => i !== node.paso);
    nodos = nodos.map((n) => (n.clase === "paso" && n.paso > node.paso ? { ...n, paso: n.paso - 1 } : n));
  }
  return { ...d, pasos, grafo: { ...g, nodos, aristas } };
}

/**
 * Conecta `de` (por su salida Sí o No si es un Si) con `a`. Un nodo va después de uno solo: si `a` ya tenía uno anterior,
 * se cambia. Devuelve el porqué si no se puede (al disparador, a sí mismo o haciendo una vuelta).
 */
export function connect(d: Draft, de: string, a: string, salida?: "si" | "no"): Draft | string {
  const g = graphFor(d);
  if (a === START) return "El disparador va primero: nada llega a él.";
  if (!nodeAt(g, a) || (de !== START && !nodeAt(g, de))) return "Ese nodo ya no está.";
  if (de !== START && below(g, de, a)) return "Así el flujo daría una vuelta: conecta hacia adelante.";
  const from = de === START ? null : nodeAt(g, de);
  const out = from?.clase === "si" ? (salida ?? "si") : undefined;
  const aristas = [...g.aristas.filter((e) => e.a !== a), { de, a, ...(out ? { salida: out } : {}) }];
  return withG(d, { ...g, aristas });
}
/** Quita la arista que llega a `a`: queda suelto (y lo marca el esquema hasta que se conecte otra vez). */
export function disconnect(d: Draft, a: string): Draft {
  const g = graphFor(d);
  return withG(d, { ...g, aristas: g.aristas.filter((e) => e.a !== a) });
}
/** Mueve un nodo (o el disparador) en el lienzo. */
export function moveNode(d: Draft, id: string, x: number, y: number): Draft {
  const g = graphFor(d);
  const p = { x: Math.round(x), y: Math.round(y) };
  return withG(d, id === START ? { ...g, inicio: p } : { ...g, nodos: g.nodos.map((n) => (n.id === id ? { ...n, ...p } : n)) });
}
/** Cambia lo que mira un Si. */
export function setIf(d: Draft, id: string, si: AutomationConditions): Draft {
  const g = graphFor(d);
  return withG(d, { ...g, nodos: g.nodos.map((n) => (n.id === id && n.clase === "si" ? { ...n, si } : n)) });
}

/** Ordena el lienzo de izquierda a derecha (ver `layoutGraph`). */
export const layout = (d: Draft): Draft => withG(d, layoutGraph(graphFor(d)));

/** El borrador siempre con su grafo: lo de antes del lienzo, en fila y ordenado. */
export const ensureGraph = (d: Draft): Draft => (d.grafo ? { ...d, grafo: placed(graphFor(d)) } : layout({ ...d, grafo: linearGraph(d.pasos.length) }));
