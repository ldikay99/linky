/**
 * Diagramas por capas (flujo, carriles, arquitectura, entidades): cada nodo en una capa según de quién depende, ordenados para que
 * las flechas se crucen lo menos posible y unidos con líneas rectas que no pasan por encima de ningún nodo. Se calcula en un plano
 * abstracto, `u` a lo ancho de la capa y `v` en el sentido del flujo, y quien lo usa lo pone hacia abajo o hacia la derecha.
 */
export type LaidNode = { id: string; /** Tamaño a lo ancho de la capa y en el sentido del flujo. */ w: number; h: number; lane: number; u: number; v: number };
export type LaidEdge = { index: number; points: Array<[number, number]>; back: boolean };
export type Layered = { nodes: Map<string, LaidNode>; edges: LaidEdge[]; width: number; height: number; lanes: Array<{ from: number; to: number }> };

type Item = LaidNode & { dummy: boolean; layer: number; order: number; diamond: boolean };
type Chain = { index: number; items: Item[] };

export type LayeredInput = {
  nodes: Array<{ id: string; w: number; h: number; lane: number; /** Rombo: sus salidas pueden ir por las puntas. */ diamond?: boolean }>;
  edges: Array<{ from: string; to: string; /** Cuánto ocupa su rótulo en el sentido del flujo y a lo ancho. */ label?: { along: number; across: number } }>;
  lanes: number;
  /** Ancho mínimo de cada carril (para su título) y espacio interior. */
  laneMin?: number[];
  lanePad?: number;
  /** Lo que ocupa el título al comienzo de cada carril, cuando va a lo ancho de la capa. */
  laneHead?: number;
  gapU?: number;
  gapV?: number;
};

const GAP_DUMMY = 16;
const TRACK = 13;

export function layered(input: LayeredInput): Layered {
  const gapU = input.gapU ?? 30;
  const gapV = input.gapV ?? 34;
  const pad = input.lanePad ?? 0;
  const headRoom = input.laneHead ?? 0;
  const items = new Map<string, Item>(input.nodes.map((n) => [n.id, { ...n, diamond: n.diamond ?? false, dummy: false, layer: 0, order: 0, u: 0, v: 0 }]));
  const edges = input.edges.map((e, index) => ({ ...e, index })).filter((e) => items.has(e.from) && items.has(e.to) && e.from !== e.to);

  // ---- ciclos: las flechas que regresan no cuentan para las capas y se dibujan por fuera
  const back = new Set<number>();
  const state = new Map<string, 1 | 2>();
  const outOf = new Map<string, typeof edges>();
  for (const e of edges) outOf.set(e.from, [...(outOf.get(e.from) ?? []), e]);
  const incoming = new Set(edges.map((e) => e.to));
  const visit = (id: string) => {
    const stack: Array<{ id: string; k: number }> = [{ id, k: 0 }];
    state.set(id, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const e = (outOf.get(top.id) ?? [])[top.k++];
      if (!e) {
        state.set(top.id, 2);
        stack.pop();
      } else if (state.get(e.to) === 1) back.add(e.index);
      else if (!state.has(e.to)) {
        state.set(e.to, 1);
        stack.push({ id: e.to, k: 0 });
      }
    }
  };
  for (const n of input.nodes) if (!incoming.has(n.id) && !state.has(n.id)) visit(n.id);
  for (const n of input.nodes) if (!state.has(n.id)) visit(n.id);
  const forward = edges.filter((e) => !back.has(e.index));

  // ---- capas: el camino más largo; un nodo sin nada antes se acerca a lo que sigue
  const order = topo(input.nodes.map((n) => n.id), forward);
  for (const id of order) for (const e of forward) if (e.from === id) items.get(e.to)!.layer = Math.max(items.get(e.to)!.layer, items.get(id)!.layer + 1);
  for (const id of [...order].reverse()) {
    const next = forward.filter((e) => e.from === id).map((e) => items.get(e.to)!.layer);
    if (next.length && !forward.some((e) => e.to === id)) items.get(id)!.layer = Math.max(items.get(id)!.layer, Math.min(...next) - 1);
  }
  const count = Math.max(0, ...[...items.values()].map((i) => i.layer)) + 1;

  // ---- una flecha que salta capas lleva un punto de paso en cada una, que guarda su lugar
  const layers: Item[][] = Array.from({ length: count }, () => []);
  for (const n of input.nodes) layers[items.get(n.id)!.layer].push(items.get(n.id)!);
  const chains: Chain[] = [];
  for (const e of forward) {
    const [a, b] = [items.get(e.from)!, items.get(e.to)!];
    const chain: Item[] = [a];
    for (let l = a.layer + 1; l < b.layer; l++) {
      const d: Item = { id: `·${e.index}.${l}`, w: 4, h: 0, lane: l < (a.layer + b.layer) / 2 ? a.lane : b.lane, u: 0, v: 0, dummy: true, layer: l, order: 0, diamond: false };
      layers[l].push(d);
      chain.push(d);
    }
    chain.push(b);
    chains.push({ index: e.index, items: chain });
  }
  const links = chains.flatMap((c) => c.items.slice(1).map((b, i) => [c.items[i], b] as const));
  const up = new Map<Item, Item[]>();
  const down = new Map<Item, Item[]>();
  for (const [a, b] of links) {
    down.set(a, [...(down.get(a) ?? []), b]);
    up.set(b, [...(up.get(b) ?? []), a]);
  }

  // ---- orden dentro de cada capa: cada uno cerca de sus vecinos, y se guarda el que menos cruces deja
  const number = (l: Item[]) => l.forEach((x, i) => (x.order = i));
  layers.forEach((l) => {
    l.sort((a, b) => a.lane - b.lane);
    number(l);
  });
  const crossings = () => {
    let n = 0;
    for (let l = 0; l < count - 1; l++) {
      const here = links.filter(([a]) => a.layer === l);
      for (let i = 0; i < here.length; i++) for (let j = i + 1; j < here.length; j++) if ((here[i][0].order - here[j][0].order) * (here[i][1].order - here[j][1].order) < 0) n++;
    }
    return n;
  };
  let best = layers.map((l) => [...l]);
  let least = crossings();
  const sweep = (l: Item[], near: Map<Item, Item[]>) => {
    const key = new Map(l.map((x) => [x, mean((near.get(x) ?? []).map((n) => n.order / Math.max(1, layers[n.layer].length - 1 || 1))) ?? x.order / Math.max(1, l.length - 1)]));
    l.sort((a, b) => a.lane - b.lane || key.get(a)! - key.get(b)! || a.order - b.order);
    number(l);
  };
  for (let it = 0; it < 12 && least > 0; it++) {
    if (it % 2 === 0) for (let l = 1; l < count; l++) sweep(layers[l], up);
    else for (let l = count - 2; l >= 0; l--) sweep(layers[l], down);
    // Vecinos que se cruzan menos al revés, se intercambian.
    for (const l of layers)
      for (let i = 0; i + 1 < l.length; i++) {
        if (l[i].lane !== l[i + 1].lane) continue;
        const was = crossings();
        [l[i], l[i + 1]] = [l[i + 1], l[i]];
        number(l);
        if (crossings() >= was) {
          [l[i], l[i + 1]] = [l[i + 1], l[i]];
          number(l);
        }
      }
    const n = crossings();
    if (n < least) {
      least = n;
      best = layers.map((l) => [...l]);
    }
  }
  best.forEach((l, i) => {
    layers[i] = l;
    number(l);
  });

  // ---- posición a lo ancho: lo más derecho posible sin encimarse, cada uno dentro de su carril
  const sep = (a: Item, b: Item) => (a.w + b.w) / 2 + (a.dummy || b.dummy ? GAP_DUMMY : gapU);
  const laneCount = Math.max(1, input.lanes);
  const lanes: Array<{ from: number; to: number }> = [];
  {
    let at = 0;
    for (let k = 0; k < laneCount; k++) {
      const need = Math.max(input.laneMin?.[k] ?? 0, ...layers.map((l) => {
        const own = l.filter((x) => x.lane === k);
        return own.length ? own.reduce((n, x, i) => n + (i ? sep(own[i - 1], x) : 0), 0) + (own[0].w + own[own.length - 1].w) / 2 : 0;
      })) + pad * 2 + headRoom;
      lanes.push({ from: at, to: at + need });
      at += need;
    }
  }
  const free = input.lanes <= 1;
  for (const l of layers) {
    for (let k = 0; k < laneCount; k++) {
      const own = l.filter((x) => x.lane === k);
      const total = own.reduce((n, x, i) => n + (i ? sep(own[i - 1], x) : 0), 0);
      let u = (lanes[k].from + headRoom + lanes[k].to) / 2 - total / 2;
      own.forEach((x, i) => (x.u = u += i ? sep(own[i - 1], x) : 0));
    }
  }
  const place = (l: Item[], wish: (x: Item) => { at: number; weight: number }) => {
    for (let k = 0; k < laneCount; k++) {
      const own = l.filter((x) => x.lane === k);
      if (!own.length) continue;
      const off: number[] = [];
      own.forEach((x, i) => (off[i] = i ? off[i - 1] + sep(own[i - 1], x) : 0));
      // Mínimos cuadrados con separación: se juntan en bloque los que quedarían encimados.
      const blocks: Array<{ sum: number; weight: number; n: number }> = [];
      own.forEach((x, i) => {
        const w = wish(x);
        blocks.push({ sum: (w.at - off[i]) * w.weight, weight: w.weight, n: 1 });
        while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].weight > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].weight) {
          const b = blocks.pop()!;
          const a = blocks[blocks.length - 1];
          a.sum += b.sum;
          a.weight += b.weight;
          a.n += b.n;
        }
      });
      let i = 0;
      for (const b of blocks) for (let j = 0; j < b.n; j++, i++) own[i].u = b.sum / b.weight + off[i];
      if (free) continue;
      const [lo, hi] = [lanes[k].from + pad + headRoom, lanes[k].to - pad];
      own.forEach((x, i) => (x.u = Math.max(x.u, i ? own[i - 1].u + sep(own[i - 1], x) : lo + x.w / 2)));
      for (let i = own.length - 1; i >= 0; i--) own[i].u = Math.min(own[i].u, i < own.length - 1 ? own[i + 1].u - sep(own[i], own[i + 1]) : hi - own[i].w / 2);
    }
  };
  const pull = (x: Item, near: Array<[Item[], number]>) => {
    let [s, w] = [x.u * 0.02, 0.02];
    for (const [list, k] of near)
      for (const n of list) {
        // Lo que pasa de largo tira más fuerte: así una flecha larga queda derecha.
        const weight = k * (x.dummy && n.dummy ? 8 : x.dummy || n.dummy ? 2 : 1);
        s += n.u * weight;
        w += weight;
      }
    return { at: s / w, weight: Math.max(1, w) };
  };
  for (let it = 0; it < 30; it++) {
    for (let l = 1; l < count; l++) place(layers[l], (x) => pull(x, [[up.get(x) ?? [], 1], [down.get(x) ?? [], it > 15 ? 0.6 : 0]]));
    for (let l = count - 2; l >= 0; l--) place(layers[l], (x) => pull(x, [[down.get(x) ?? [], 1], [up.get(x) ?? [], it > 15 ? 0.6 : 0]]));
  }

  // Dos pasos seguidos, sin más entradas ni salidas, quedan alineados: un escalón entre ellos no dice nada.
  for (let l = 1; l < count; l++)
    place(layers[l], (x) => {
      const [a, ...more] = up.get(x) ?? [];
      return a && !more.length && down.get(a)?.length === 1 ? { at: a.u, weight: 60 } : { at: x.u, weight: 1 };
    });

  // ---- por dónde sale y entra cada flecha
  const ports = new Map<string, number>();
  const key = (c: number, i: number, end: "out" | "in") => `${c}.${i}.${end}`;
  const spread = (x: Item, list: Array<{ k: string; toward: number }>) => {
    list.sort((a, b) => a.toward - b.toward);
    const step = list.length > 1 ? Math.min(26, (x.w * (x.diamond ? 0.3 : 0.7)) / (list.length - 1)) : 0;
    list.forEach((p, i) => ports.set(p.k, x.u + (i - (list.length - 1) / 2) * step));
  };
  /** Salidas de un rombo por una punta: la primera sale por abajo y las de los lados, derecho hacia donde van. */
  const corner = new Map<string, 1 | -1>();
  for (const x of items.values()) {
    const outs = chains.filter((c) => c.items[0] === x);
    const ins = chains.filter((c) => c.items[c.items.length - 1] === x);
    let below = outs;
    if (x.diamond && outs.length > 1) {
      const l = layers[x.layer];
      const left = l[x.order - 1];
      const right = l[x.order + 1];
      const far = [...outs].sort((a, b) => Math.abs(b.items[1].u - x.u) - Math.abs(a.items[1].u - x.u));
      for (const c of far) {
        if (below.length === 1) break;
        const to = c.items[1].u;
        const side = to > x.u ? 1 : -1;
        if (Math.abs(to - x.u) < x.w / 2 + 8 || [...corner].some(([k, s]) => s === side && outs.some((o) => key(o.index, 0, "out") === k))) continue;
        const wall = side > 0 ? right : left;
        if (wall && (side > 0 ? to > wall.u - wall.w / 2 - 8 : to < wall.u + wall.w / 2 + 8)) continue;
        corner.set(key(c.index, 0, "out"), side);
        ports.set(key(c.index, 0, "out"), to);
        below = below.filter((o) => o !== c);
      }
    }
    spread(x, below.map((c) => ({ k: key(c.index, 0, "out"), toward: c.items[1].u })));
    spread(x, ins.map((c) => ({ k: key(c.index, c.items.length - 2, "in"), toward: c.items[c.items.length - 2].u })));
  }
  type Hop = { chain: Chain; i: number; from: number; to: number; layer: number; track: number };
  const hops: Hop[] = chains.flatMap((chain) =>
    chain.items.slice(1).map((b, i) => {
      const a = chain.items[i];
      let from = a.dummy ? a.u : ports.get(key(chain.index, i, "out"))!;
      let to = b.dummy ? b.u : ports.get(key(chain.index, i, "in"))!;
      // Un escalón de nada se endereza moviendo el punto de entrada o de salida dentro de su nodo.
      if (Math.abs(from - to) < 12) {
        if (!b.dummy && Math.abs(from - b.u) < b.w * (b.diamond ? 0.02 : 0.42)) to = from;
        else if (!a.dummy && !corner.has(key(chain.index, i, "out")) && Math.abs(to - a.u) < a.w * (a.diamond ? 0.02 : 0.42)) from = to;
      }
      return { chain, i, from, to, layer: a.layer, track: -1 };
    }),
  );
  const tracks: number[] = [];
  for (let l = 0; l < count - 1; l++) {
    const here = hops.filter((h) => h.layer === l && Math.abs(h.from - h.to) >= 0.5);
    // Cada tramo a lo ancho va en su propio renglón; el orden evita que unos crucen a otros al bajar.
    here.sort((a, b) => (a.to > a.from ? 0 : 1) - (b.to > b.from ? 0 : 1) || (a.to > a.from ? b.from - a.from : a.from - b.from));
    const placed: Hop[] = [];
    for (const h of here) {
      const [lo, hi] = [Math.min(h.from, h.to) - 8, Math.max(h.from, h.to) + 8];
      h.track = Math.max(-1, ...placed.filter((p) => Math.min(p.from, p.to) < hi && Math.max(p.from, p.to) > lo).map((p) => p.track)) + 1;
      placed.push(h);
    }
    tracks.push(Math.max(0, ...here.map((h) => h.track + 1)));
  }

  // ---- posición en el sentido del flujo
  const backs = edges.filter((e) => back.has(e.index));
  const tops: number[] = [];
  const bottoms: number[] = [];
  const labelRoom = (l: number) => Math.max(0, ...edges.filter((e) => e.label && !back.has(e.index) && items.get(e.from)!.layer === l).map((e) => e.label!.along));
  let v = backs.some((e) => items.get(e.to)!.layer === 0) ? gapV * 0.7 : 0;
  for (let l = 0; l < count; l++) {
    const h = Math.max(...layers[l].map((x) => x.h), 1);
    tops.push(v);
    bottoms.push(v + h);
    for (const x of layers[l]) x.v = v + h / 2;
    v += h + Math.max(gapV, 22 + (tracks[l] ?? 0) * TRACK, labelRoom(l) + 22 + (tracks[l] ?? 0) * TRACK);
  }
  const height = bottoms[count - 1] + (backs.some((e) => items.get(e.from)!.layer === count - 1) ? gapV * 0.7 : 0);

  const laid: LaidEdge[] = chains.map((chain) => {
    const points: Array<[number, number]> = [];
    const own = hops.filter((h) => h.chain === chain).sort((a, b) => a.i - b.i);
    own.forEach((h) => {
      const a = chain.items[h.i];
      const b = chain.items[h.i + 1];
      const side = corner.get(key(chain.index, h.i, "out"));
      if (side) points.push([a.u + (side * a.w) / 2, a.v], [h.from, a.v]);
      else if (!h.i) points.push([h.from, a.v + a.h / 2 - inset(a, h.from)]);
      const channel = bottoms[h.layer] + 11 + Math.max(0, tops[h.layer + 1] - bottoms[h.layer] - 22 - ((tracks[h.layer] ?? 1) - 1) * TRACK) * (edges.some((e) => e.label && items.get(e.from)!.layer === h.layer) ? 0.72 : 0.5) + Math.max(0, h.track) * TRACK;
      if (Math.abs(h.from - h.to) >= 0.5) points.push([h.from, channel], [h.to, channel]);
      if (!b.dummy) points.push([h.to, b.v - b.h / 2 + inset(b, h.to)]);
    });
    return { index: chain.index, points: tidy(points), back: false };
  });

  // ---- las que regresan: por fuera del tramo que recorren, sin cruzar ningún nodo
  const outer: Array<{ l0: number; l1: number; at: number; side: 1 | -1 }> = [];
  const cornerUsed = (x: Item, side: 1 | -1) => [...corner].some(([k, s]) => s === side && chains.some((c) => c.items[0] === x && key(c.index, 0, "out") === k));
  for (const e of [...backs].sort((x, y) => Math.abs(items.get(x.from)!.layer - items.get(x.to)!.layer) - Math.abs(items.get(y.from)!.layer - items.get(y.to)!.layer))) {
    const [a, b] = [items.get(e.from)!, items.get(e.to)!];
    const [l0, l1] = [Math.min(a.layer, b.layer), Math.max(a.layer, b.layer)];
    const open = (x: Item, side: 1 | -1) => !layers[x.layer].some((y) => y !== x && (y.u - x.u) * side > 0) && !cornerUsed(x, side);
    const reachOf = (side: 1 | -1) => Math.max(...layers.slice(l0, l1 + 1).flat().map((x) => x.u * side + x.w / 2), ...laid.flatMap((p) => p.points.filter(([, pv]) => pv >= tops[l0] - 4 && pv <= bottoms[l1] + 4).map(([pu]) => pu * side)));
    // Por el lado donde los dos nodos dan hacia afuera; si da igual, por el más corto.
    const cost = (side: 1 | -1) => (open(a, side) ? 0 : 1000) + (open(b, side) ? 0 : 1000) + (reachOf(side) - a.u * side) + (side < 0 ? 1 : 0);
    const side = cost(-1) < cost(1) ? -1 : 1;
    let at = reachOf(side) + 20;
    for (const o of outer) if (o.side === side && o.l0 <= l1 && o.l1 >= l0 && Math.abs(o.at - at) < 14) at = o.at + 16;
    outer.push({ l0, l1, at, side });
    const x = at * side;
    const points: Array<[number, number]> = [];
    if (open(a, side)) points.push([a.u + (side * a.w) / 2, a.v], [x, a.v]);
    else {
      const below = bottoms[a.layer] + 7;
      const u = a.u + side * a.w * 0.25;
      points.push([u, a.v + a.h / 2 - inset(a, u)], [u, below], [x, below]);
    }
    if (open(b, side)) points.push([x, b.v], [b.u + (side * b.w) / 2, b.v]);
    else {
      const above = tops[b.layer] - 7;
      const u = b.u + side * b.w * 0.25;
      points.push([x, above], [u, above], [u, b.v - b.h / 2 + inset(b, u)]);
    }
    laid.push({ index: e.index, points: tidy(points), back: true });
  }

  // ---- todo desde cero
  const real = [...items.values()];
  const lo = Math.min(free ? Infinity : 0, ...real.map((x) => x.u - x.w / 2), ...laid.flatMap((e) => e.points.map((p) => p[0])));
  const hi = Math.max(...real.map((x) => x.u + x.w / 2), ...laid.flatMap((e) => e.points.map((p) => p[0])), free ? -Infinity : lanes[lanes.length - 1].to);
  for (const x of real) x.u -= lo;
  for (const e of laid) e.points = e.points.map(([a, b]) => [a - lo, b]);
  // Los carriles abarcan también las flechas que pasan por fuera.
  if (!free) {
    for (const l of lanes) (l.from -= lo), (l.to -= lo);
    if (lo < 0) lanes[0].from = -10;
    if (hi - lo > lanes[lanes.length - 1].to) lanes[lanes.length - 1].to = hi - lo + 10;
  }
  laid.sort((a, b) => a.index - b.index);
  return { nodes: new Map(real.map((x) => [x.id, x])), edges: laid, width: Math.max(hi - lo, free ? 0 : lanes[lanes.length - 1].to), height, lanes };
}

/** Cuánto entra la línea en un rombo cuando no llega a su punta. */
const inset = (x: Item, u: number) => (x.diamond ? (Math.min(Math.abs(u - x.u), x.w / 2) / (x.w / 2)) * (x.h / 2) : 0);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function topo(ids: string[], edges: Array<{ from: string; to: string }>): string[] {
  const deg = new Map(ids.map((i) => [i, 0]));
  for (const e of edges) deg.set(e.to, deg.get(e.to)! + 1);
  const ready = ids.filter((i) => !deg.get(i));
  const out: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    out.push(id);
    for (const e of edges) if (e.from === id) if (deg.set(e.to, deg.get(e.to)! - 1).get(e.to) === 0) ready.push(e.to);
  }
  return out;
}

/** Quita puntos repetidos o en línea. */
function tidy(points: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5) continue;
    const prev = out[out.length - 2];
    if (prev && ((Math.abs(prev[0] - last[0]) < 0.5 && Math.abs(last[0] - p[0]) < 0.5) || (Math.abs(prev[1] - last[1]) < 0.5 && Math.abs(last[1] - p[1]) < 0.5))) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}
