/**
 * Cambiar una automatización guardada por partes, como lo pide la persona en el chat («cámbiale la hora a las 4», «quítale el
 * paso de comentar», «que también me avise en Google Chat»): solo lo que cambia, sobre lo que ya tiene. Los pasos se nombran
 * por su número (el de la lista, desde 1) o por su tipo si hay uno solo de ese tipo; los «Si», por su número en el flujo.
 * Agregar o quitar un paso mantiene el lienzo (lo que venía después queda en su lugar) y lo vuelve a ordenar.
 *
 * Lo que sale no está validado: lo valida el mismo esquema que el editor (`automationSchema`) y las mismas reglas de rol.
 * `changesBetween` dice el antes → después en palabras, para la tarjeta de permiso.
 */
import { conditionsWords, ifWords, rulesText, stepWords } from "../../shared/flowWords.js";
import { EMPTY_AI_RULES, START, STEP_KINDS, branchesOf, graphOf, hasBranches, layoutGraph, walk, type AutomationInput, type FlowGraph } from "../../shared/work.js";
import { expected } from "../errors.js";
import { whenText } from "./when.js";

type Loose = Record<string, unknown>;
/** Lo que se cambia. Los números de paso y de «Si» son los de antes del cambio. */
export type FlowPatch = {
  nombre?: string;
  cuando?: Loose;
  si?: Loose;
  siNodo?: Array<{ si: number; con: Loose }>;
  agregar?: Array<{ paso: Loose; despuesDe?: number; despuesDeSi?: number; rama?: "si" | "no" }>;
  quitar?: Array<number | string>;
  cambiar?: Array<{ paso: number | string; con: Loose }>;
  reglas?: Loose;
  activa?: boolean;
  sinPreguntar?: boolean;
  desde?: string | null;
  hasta?: string | null;
};

const isObj = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (m: string) => expected(m, 400);
const KINDS = new Set(Object.keys(STEP_KINDS));

/** Lo que trae el modelo, ya con su forma (lo demás se descarta). */
export function patchOf(input: Loose): FlowPatch {
  const p: FlowPatch = {};
  if (typeof input.nombre === "string" && input.nombre.trim()) p.nombre = input.nombre;
  if (isObj(input.cuando) && Object.keys(input.cuando).length) p.cuando = input.cuando;
  if (isObj(input.si) && Object.keys(input.si).length) p.si = input.si;
  if (Array.isArray(input.siNodo)) p.siNodo = input.siNodo.filter(isObj).map((x) => ({ si: Number(x.si), con: isObj(x.con) ? x.con : {} }));
  if (Array.isArray(input.agregar))
    p.agregar = input.agregar.filter(isObj).map((x) => ({
      paso: isObj(x.paso) ? x.paso : {},
      ...(x.despuesDe !== undefined && x.despuesDe !== null && x.despuesDe !== "" ? { despuesDe: Number(x.despuesDe) } : {}),
      ...(x.despuesDeSi !== undefined && x.despuesDeSi !== null && x.despuesDeSi !== "" ? { despuesDeSi: Number(x.despuesDeSi) } : {}),
      ...(x.rama === "no" || x.rama === "si" ? { rama: x.rama } : {}),
    }));
  if (Array.isArray(input.quitar)) p.quitar = input.quitar.filter((x): x is number | string => typeof x === "number" || typeof x === "string");
  if (Array.isArray(input.cambiar)) p.cambiar = input.cambiar.filter(isObj).map((x) => ({ paso: typeof x.paso === "string" || typeof x.paso === "number" ? x.paso : NaN, con: isObj(x.con) ? x.con : {} }));
  if (isObj(input.reglas) && Object.keys(input.reglas).length) p.reglas = input.reglas;
  if (typeof input.activa === "boolean") p.activa = input.activa;
  if (typeof input.sinPreguntar === "boolean") p.sinPreguntar = input.sinPreguntar;
  // Vacío no cambia nada (hay modelos que mandan todos los campos); null o «ninguna» la quita.
  for (const k of ["desde", "hasta"] as const) {
    const v = input[k];
    if (v === null || (typeof v === "string" && /^(null|ninguna|ninguno|sin)$/i.test(v.trim()))) p[k] = null;
    else if (typeof v === "string" && v.trim()) p[k] = v.trim();
  }
  return p;
}

/** ¿No cambia nada? */
export const emptyPatch = (p: FlowPatch) => !Object.keys(p).some((k) => (Array.isArray(p[k as keyof FlowPatch]) ? (p[k as keyof FlowPatch] as unknown[]).length : true));

/** Junta lo que cambia sobre lo que había; `null` quita ese campo. */
function merge(base: Loose, change: Loose): Loose {
  const out: Loose = { ...base };
  for (const [k, v] of Object.entries(change)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** Los «Si», en el orden en que corren (el «Si 1» es el primero). */
const ifNodes = (g: FlowGraph) => walk(g).flatMap((x) => (x.node.clase === "si" ? [x.node] : []));

/** La automatización con los cambios aplicados (sin validar) y lo que pasó con cada paso, para decirlo en palabras. */
export function patchFlow(cur: AutomationInput, p: FlowPatch): Loose {
  const n = cur.pasos.length;
  // Cada paso con su clave: los números son los de antes del cambio aunque se quiten o agreguen otros.
  const steps: Array<{ key: string; step: Loose; gone?: boolean }> = cur.pasos.map((s, i) => ({ key: `k${i}`, step: { ...s } }));
  const g: FlowGraph = structuredClone(graphOf(cur));
  const keyOfNode = new Map<string, string>(g.nodos.flatMap((x) => (x.clase === "paso" ? [[x.id, `k${x.paso}`] as const] : [])));
  const nodeOfKey = (key: string) => [...keyOfNode].find(([, k]) => k === key)?.[0];

  /** Un paso por su número (desde 1) o por su tipo, si hay uno solo de ese tipo. */
  const stepAt = (ref: number | string, what: string): number => {
    if (typeof ref === "number" || /^\d+$/.test(String(ref).trim())) {
      const i = Number(ref) - 1;
      if (!Number.isInteger(i) || i < 0 || i >= n) throw bad(`${what}: no hay un paso ${ref}. Tiene ${n} paso${n === 1 ? "" : "s"}, del 1 al ${n}.`);
      return i;
    }
    const t = String(ref).trim().toLowerCase();
    const hits = cur.pasos.map((s, i) => ({ s, i })).filter(({ s }) => s.tipo === t || STEP_KINDS[s.tipo].titulo.toLowerCase() === t);
    if (hits.length === 1) return hits[0].i;
    throw bad(hits.length ? `${what}: hay ${hits.length} pasos «${t}»; di su número.` : `${what}: no tiene un paso «${t}». Di su número (del 1 al ${n}).`);
  };

  // ---- cambiar pasos
  for (const c of p.cambiar ?? []) {
    const i = stepAt(c.paso, "Cambiar");
    const s = steps[i].step;
    steps[i].step = typeof c.con.tipo === "string" && c.con.tipo !== s.tipo ? { ...c.con } : merge(s, c.con);
  }
  // ---- reglas para la IA (de su paso que usa IA)
  if (p.reglas) {
    const ai = steps.filter((x) => x.step.tipo === "pedido" || x.step.tipo === "solicitud");
    if (!ai.length) throw bad("Esta automatización no tiene un paso con IA («Pedirle algo a Linky» o «Atender la solicitud»): no lleva «Reglas para la IA».");
    for (const x of ai) {
      const base = isObj(x.step.reglas) ? (x.step.reglas as Loose) : (EMPTY_AI_RULES as unknown as Loose);
      x.step.reglas = {
        contexto: typeof p.reglas.contexto === "string" ? p.reglas.contexto : base.contexto,
        puede: { ...(base.puede as Loose), ...(isObj(p.reglas.puede) ? p.reglas.puede : {}) },
        formato: { ...(base.formato as Loose), ...(isObj(p.reglas.formato) ? p.reglas.formato : {}) },
      };
    }
  }
  // ---- condiciones de un «Si»
  const ifs = ifNodes(g);
  for (const c of p.siNodo ?? []) {
    const node = ifs[c.si - 1];
    if (!node || node.clase !== "si") throw bad(ifs.length ? `No hay un «Si» ${c.si}: tiene ${ifs.length}.` : "Esta automatización no tiene ningún «Si».");
    node.si = merge(node.si as Loose, c.con) as typeof node.si;
  }

  let moved = false;
  // ---- quitar pasos: lo que venía después queda donde estaba el que se quita
  for (const ref of p.quitar ?? []) {
    const i = stepAt(ref, "Quitar");
    if (steps[i].gone) continue;
    steps[i].gone = true;
    const id = nodeOfKey(steps[i].key);
    if (!id) continue;
    // Lo que seguía pasa a cada nodo que le llegaba (si dos ramas se juntaban en él, a las dos), sin repetir conexiones.
    const ins = g.aristas.filter((e) => e.a === id);
    const kids = g.aristas.filter((e) => e.de === id);
    g.aristas = g.aristas.filter((e) => e.a !== id && e.de !== id);
    for (const into of ins)
      for (const k of kids)
        if (!g.aristas.some((e) => e.de === into.de && e.a === k.a && e.salida === into.salida)) g.aristas.push({ de: into.de, a: k.a, ...(into.salida ? { salida: into.salida } : {}) });
    g.nodos = g.nodos.filter((x) => x.id !== id);
    keyOfNode.delete(id);
    moved = true;
  }
  if (steps.every((x) => x.gone) && !(p.agregar ?? []).length) throw bad("Quedaría sin pasos: deja al menos uno, o bórrala.");

  // ---- agregar pasos: justo después del que se diga (o al final)
  let fresh = 0;
  const newId = () => {
    let id: string;
    do id = `n${++fresh}`;
    while (g.nodos.some((x) => x.id === id));
    return id;
  };
  for (const a of p.agregar ?? []) {
    if (typeof a.paso.tipo !== "string" || !KINDS.has(a.paso.tipo)) throw bad(`Agregar: «${String(a.paso.tipo ?? "")}» no es un paso. Usa uno de: ${[...KINDS].join(", ")}.`);
    let parent: string;
    let salida: "si" | "no" | undefined;
    if (a.despuesDeSi !== undefined) {
      const node = ifs[a.despuesDeSi - 1];
      if (!node) throw bad(ifs.length ? `No hay un «Si» ${a.despuesDeSi}: tiene ${ifs.length}.` : "Esta automatización no tiene ningún «Si».");
      parent = node.id;
      salida = a.rama ?? "si";
    } else if (a.despuesDe === 0) parent = START;
    else if (a.despuesDe !== undefined) {
      const i = stepAt(a.despuesDe, "Agregar");
      if (steps[i].gone) throw bad(`Agregar: el paso ${a.despuesDe} se quita en este mismo cambio; di otro.`);
      parent = nodeOfKey(steps[i].key) ?? START;
    } else {
      if (hasBranches({ grafo: g })) throw bad("Tiene «Si»: di después de qué paso va (despuesDe) o en qué salida de qué «Si» (despuesDeSi y rama).");
      // Al final de la fila.
      const order = walk(g).filter((x) => x.node.clase === "paso");
      parent = order.at(-1)?.node.id ?? START;
    }
    const id = newId();
    const key = `a${fresh}`;
    // Lo que seguía después de ese punto (por esa salida) ahora va después del paso nuevo.
    const fromSi = salida !== undefined;
    for (const e of g.aristas) if (e.de === parent && (!fromSi || (e.salida ?? "si") === salida)) {
      e.de = id;
      delete e.salida;
    }
    g.aristas.push({ de: parent, a: id, ...(fromSi ? { salida } : {}) });
    g.nodos.push({ id, clase: "paso", paso: 0, x: 0, y: 0 });
    keyOfNode.set(id, key);
    steps.push({ key, step: { ...a.paso } });
    moved = true;
  }

  // Los números de paso del lienzo, otra vez seguidos.
  const kept = steps.filter((x) => !x.gone);
  const at = new Map(kept.map((x, i) => [x.key, i]));
  g.nodos = g.nodos.map((x) => (x.clase === "paso" ? { ...x, paso: at.get(keyOfNode.get(x.id) ?? "") ?? 0 } : x));
  const grafo = moved ? layoutGraph(g) : g;

  const out: Loose = { ...stripView(cur), pasos: kept.map((x) => x.step), grafo };
  if (p.nombre) out.nombre = p.nombre;
  if (p.cuando) out.cuando = typeof p.cuando.tipo === "string" && p.cuando.tipo !== cur.cuando.tipo ? { ...p.cuando } : merge(cur.cuando as unknown as Loose, p.cuando);
  if (p.si) out.si = merge(cur.si as unknown as Loose, p.si);
  for (const k of ["activa", "sinPreguntar", "desde", "hasta"] as const) if (p[k] !== undefined) out[k] = p[k];
  return out;
}

/** Solo el flujo (lo que guarda el editor), sin lo que el servidor agrega al mostrarla. */
export function stripView(a: AutomationInput): Loose {
  const { nombre, cuando, si, pasos, grafo, activa, sinPreguntar, desde, hasta } = a;
  return { nombre, cuando, si, pasos, ...(grafo ? { grafo } : {}), activa, sinPreguntar, desde, hasta };
}

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const day = (ymd: string) => `${Number(ymd.slice(8))} de ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;

/** Cada paso en palabras, con su rama: «2. si están vencidas → recordarte …». */
export function stepLines(a: AutomationInput, nameOf: (id: string) => string | undefined = () => undefined): string[] {
  const branches = branchesOf(a);
  return a.pasos.map((p, i) => {
    const via = (branches[i] ?? []).map((b) => `${b.salida === "si" ? "si" : "si no"} ${ifWords(b.si)}`).join(", ");
    return `${i + 1}. ${via ? `${via} → ` : ""}${stepWords(p, day, nameOf)}`;
  });
}
/** Los «Si» del flujo: «Si 1: están vencidas». */
export const ifLines = (a: AutomationInput) => ifNodes(graphOf(a)).map((x, i) => `Si ${i + 1}: ${x.clase === "si" ? ifWords(x.si) : ""}`);

const quote = (s: string) => `«${s}»`;
const noNumber = (l: string) => l.replace(/^\d+\.\s*/, "");
const aiRules = (a: AutomationInput) => a.pasos.flatMap((p) => (p.tipo === "solicitud" ? rulesText(p.reglas) : p.tipo === "pedido" && p.reglas ? rulesText(p.reglas) : []));

/** Lo que cambia, en palabras: una línea por cosa, «antes → después». Vacío: queda igual. */
export function changesBetween(before: AutomationInput, after: AutomationInput, nameOf: (id: string) => string | undefined = () => undefined): string[] {
  const out: string[] = [];
  if (before.nombre !== after.nombre) out.push(`Nombre: ${quote(before.nombre)} → ${quote(after.nombre)}`);
  const [w0, w1] = [whenText(before.cuando), whenText(after.cuando)];
  if (w0 !== w1) out.push(`Cuándo: ${w0} → ${w1}`);
  const needs = (a: AutomationInput) => a.pasos.some((s) => STEP_KINDS[s.tipo].items);
  const [c0, c1] = [conditionsWords(before.si, before.cuando, needs(before)), conditionsWords(after.si, after.cuando, needs(after))];
  if (c0 !== c1) out.push(`Con cuáles: ${c0 || "las del disparador"} → ${c1 || "las del disparador"}`);
  const [i0, i1] = [ifLines(before), ifLines(after)];
  i1.forEach((l, k) => i0[k] !== undefined && i0[k] !== l && out.push(`${l.split(":")[0]}: ${noNumber(i0[k].slice(i0[k].indexOf(":") + 2))} → ${l.slice(l.indexOf(":") + 2)}`));
  // Los pasos: los que siguen en su lugar con otro texto, «antes → después»; los demás, se quitan o se agregan.
  const [s0, s1] = [stepLines(before, nameOf).map(noNumber), stepLines(after, nameOf).map(noNumber)];
  const kind0 = before.pasos.map((p) => p.tipo), kind1 = after.pasos.map((p) => p.tipo);
  if (s0.length === s1.length && kind0.every((k, i) => k === kind1[i])) s1.forEach((l, i) => l !== s0[i] && out.push(`Paso ${i + 1}: ${s0[i]} → ${l}`));
  else {
    const left = [...s1];
    for (const l of s0) {
      const k = left.indexOf(l);
      if (k >= 0) left.splice(k, 1);
      else out.push(`Se quita: ${l}`);
    }
    for (const l of left) out.push(`Se agrega: ${l}`);
  }
  const [r0, r1] = [aiRules(before), aiRules(after)];
  if (r0.join("\n") !== r1.join("\n")) {
    for (const l of r0) if (!r1.includes(l)) out.push(`Reglas para la IA, antes: ${l}`);
    for (const l of r1) if (!r0.includes(l)) out.push(`Reglas para la IA, ahora: ${l}`);
  }
  if (before.sinPreguntar !== after.sinPreguntar) out.push(after.sinPreguntar ? "Aplicar sin preguntarme: no → sí" : "Aplicar sin preguntarme: sí → no (cada cambio espera tu permiso)");
  const vig = (a: AutomationInput) => (a.desde || a.hasta ? `${a.desde ? `desde el ${day(a.desde)}` : ""}${a.desde && a.hasta ? " " : ""}${a.hasta ? `hasta el ${day(a.hasta)}` : ""}` : "siempre");
  if (vig(before) !== vig(after)) out.push(`Vigencia: ${vig(before)} → ${vig(after)}`);
  if (before.activa !== after.activa) out.push(after.activa ? "Pausada → activa" : "Activa → en pausa");
  return out;
}
