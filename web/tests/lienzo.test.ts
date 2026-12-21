/**
 * Automatizaciones en el lienzo: el grafo (nodos y aristas, con ramas Sí/No) en el esquema, sus reglas y su orden; editar
 * el lienzo (agregar, quitar, conectar, ordenar); las ramas al correr y en «Ver qué haría ahora», con lo que hizo cada nodo;
 * el permiso a mitad de una rama; la frase y la tarjeta con sus ramas; y lo guardado antes del lienzo, que se lee y se
 * reescribe con su grafo una sola vez, en los dos almacenes. Azure es el doble del CLI (LINKY_AZURE_MODE=mock) y ningún
 * modelo se llama.
 */
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { addIf, addStep, connect, disconnect, ensureGraph, graphFor, layout, removeNode } from "../shared/flowGraph.js";
import { flowSentence } from "../shared/flowWords.js";
import { GRID, START, STEP_KINDS, automationSchema, branchesOf, upgradeStored, walk, type Automation, type AutomationDraft, type AutomationPreview, type AutomationRun, type StepKind } from "../shared/work.js";
import { PALETTE } from "../client/src/features/automations/catalog.js";
import { stepLock, triggerLock } from "../client/src/features/automations/access.js";
import type { registerRoutes } from "../server/routes.js";
import { SQLITE_FILE } from "../server/store/sqlite.js";
import { describe as cardLines } from "../server/work/when.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, rawPool, type Backend } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

type Work = ReturnType<typeof registerRoutes>["work"];
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const week = { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "17:30" } as const;
const day = (s: string) => s;
/** Un Si (en curso) con un recordatorio por cada salida. */
const branched = (extra: object = {}) => ({
  nombre: "Ramas",
  cuando: week,
  si: { tipo: "task", persona: "yo" },
  pasos: [
    { tipo: "recordar", texto: "Sí {numero}" },
    { tipo: "recordar", texto: "No {numero}" },
  ],
  grafo: {
    nodos: [
      { id: "si1", clase: "si", si: { estados: ["en_curso"] } },
      { id: "a", clase: "paso", paso: 0 },
      { id: "b", clase: "paso", paso: 1 },
    ],
    aristas: [
      { de: "inicio", a: "si1" },
      { de: "si1", a: "a", salida: "si" },
      { de: "si1", a: "b", salida: "no" },
    ],
  },
  ...extra,
});

describe("el grafo en el esquema", () => {
  it("valida las ramas y deja los pasos en el orden en que corren, con los mismos nodos", () => {
    // Los pasos llegan en otro orden: el No primero en la lista, pero corre después del Sí y de lo que cuelga de él.
    const f = automationSchema.parse({
      nombre: "n",
      cuando: week,
      si: { tipo: "task", persona: "yo" },
      pasos: [{ tipo: "recordar", texto: "no" }, { tipo: "recordar", texto: "sí" }, { tipo: "recordar", texto: "después del sí" }],
      grafo: {
        nodos: [
          { id: "si1", clase: "si", si: { fecha: "vencidas" } },
          { id: "x", clase: "paso", paso: 0 },
          { id: "y", clase: "paso", paso: 1 },
          { id: "z", clase: "paso", paso: 2 },
        ],
        aristas: [
          { de: "inicio", a: "si1" },
          { de: "si1", a: "x", salida: "no" },
          { de: "si1", a: "y", salida: "si" },
          { de: "y", a: "z" },
        ],
      },
    });
    expect(f.pasos.map((p) => (p as { texto: string }).texto)).toEqual(["sí", "después del sí", "no"]);
    expect(f.grafo.nodos.filter((n) => n.clase === "paso").map((n) => [n.id, (n as { paso: number }).paso])).toEqual([["x", 2], ["y", 0], ["z", 1]]);
    expect(branchesOf(f).map((b) => b.map((c) => c.salida))).toEqual([["si"], ["si"], ["no"]]);
    // Llegó sin lugar en el lienzo (así lo manda el asistente): queda ordenado, una rama por fila.
    const at = Object.fromEntries(f.grafo.nodos.map((n) => [n.id, [n.x, n.y]]));
    expect(at).toEqual({ si1: [GRID.x, 0], y: [2 * GRID.x, 0], z: [3 * GRID.x, 0], x: [2 * GRID.x, GRID.y] });
  });

  it("sin grafo, los pasos van en fila; y no deja pasar un lienzo roto", () => {
    expect(automationSchema.parse({ nombre: "n", cuando: week, pasos: [{ tipo: "recordar", texto: "a" }, { tipo: "recordar", texto: "b" }] }).grafo.aristas).toEqual([
      { de: START, a: "p0" },
      { de: "p0", a: "p1" },
    ]);
    const bad = (grafo: object, extra: object = {}) => {
      const p = automationSchema.safeParse({ ...branched(), grafo, ...extra });
      // Sin el «Si» que lo precede, un texto con datos de cada HU o Task no tiene a cuáles: es otro aviso, no el del lienzo.
      return p.success ? [] : p.error.issues.map((i) => i.message).filter((m) => !/^Di a cuáles HU o Tasks/.test(m));
    };
    const base = branched().grafo;
    // Un paso suelto, sin nada que llegue a él.
    expect(bad({ ...base, aristas: base.aristas.filter((e) => e.a !== "b") })).toEqual([expect.stringMatching(/^Conéctalo a un nodo anterior/)]);
    // Una vuelta (b vuelve a a) y la misma conexión dos veces.
    expect(bad({ ...base, aristas: [...base.aristas, { de: "a", a: "b" }, { de: "b", a: "a" }] })).toEqual(expect.arrayContaining([expect.stringMatching(/^Así el flujo daría una vuelta/)]));
    expect(bad({ ...base, aristas: [...base.aristas, { de: "si1", a: "a", salida: "si" }] })).toEqual([expect.stringMatching(/^Esa conexión está dos veces/)]);
    // Desde un Si, por su salida; desde un paso, sin ella.
    expect(bad({ ...base, aristas: base.aristas.map((e) => (e.a === "a" ? { de: "si1", a: "a" } : e)) })).toEqual([expect.stringMatching(/salida Sí o No/)]);
    expect(bad({ ...base, nodos: [...base.nodos, { id: "c", clase: "paso", paso: 2 }], aristas: [...base.aristas, { de: "a", a: "c", salida: "si" }] }, { pasos: [...branched().pasos, { tipo: "recordar", texto: "c" }] })).toEqual([expect.stringMatching(/^Solo un «Si» tiene salidas/)]);
    // Un Si que no mira nada, y uno sin salidas.
    expect(bad({ ...base, nodos: base.nodos.map((n) => (n.clase === "si" ? { ...n, si: {} } : n)) })).toEqual([expect.stringMatching(/^Di qué mira este «Si»/)]);
    expect(bad({ nodos: [...base.nodos, { id: "si2", clase: "si", si: { fecha: "vencidas" } }], aristas: [...base.aristas, { de: "a", a: "si2" }] })).toEqual([expect.stringMatching(/^Conecta algo a su salida/)]);
    // Un paso que no está en el lienzo, o dos veces.
    expect(bad({ ...base, nodos: base.nodos.filter((n) => n.id !== "b"), aristas: base.aristas.filter((e) => e.a !== "b") })).toEqual([expect.stringMatching(/^Ese paso no está en el lienzo/)]);
    // Atender la solicitud va sola, sin ramas.
    expect(automationSchema.safeParse({ ...branched(), cuando: { tipo: "solicitud" }, pasos: [{ tipo: "solicitud", criterios: "c" }], grafo: { nodos: [{ id: "si1", clase: "si", si: { fecha: "vencidas" } }, { id: "a", clase: "paso", paso: 0 }], aristas: [{ de: "inicio", a: "si1" }, { de: "si1", a: "a", salida: "si" }] } }).success).toBe(false);
  });

  it("con hora, lo que va después de un Si ya dice a cuáles; sin Si, hay que decirlo arriba", () => {
    const comment = { tipo: "comentar", texto: "x" };
    const withIf = { nombre: "n", cuando: week, pasos: [comment], grafo: { nodos: [{ id: "s", clase: "si", si: { fecha: "vencidas" } }, { id: "c", clase: "paso", paso: 0 }], aristas: [{ de: "inicio", a: "s" }, { de: "s", a: "c", salida: "si" }] } };
    expect(automationSchema.safeParse(withIf).success).toBe(true);
    expect(automationSchema.safeParse({ nombre: "n", cuando: week, pasos: [comment] }).success).toBe(false);
  });

  it("lo guardado antes del lienzo se lee con su grafo en fila, y lo que ya lo tiene no cambia", () => {
    const old = { nombre: "v", cuando: week, si: { items: [4102] }, pasos: [{ tipo: "entregar", evidencia: "" }, { tipo: "recordar", texto: "r" }], activa: true, sinPreguntar: false, desde: null, hasta: null, seen: [] };
    const up = upgradeStored(old) as typeof old & { grafo: { aristas: unknown[] } };
    expect(up.grafo.aristas).toEqual([{ de: START, a: "p0" }, { de: "p0", a: "p1" }]);
    expect(up.seen).toEqual([]);
    expect(upgradeStored(up)).toBe(up);
  });

  it("la frase de arriba y la tarjeta de permiso dicen cada rama", () => {
    const f = automationSchema.parse(branched());
    expect(flowSentence(f, day)).toBe("De lunes a viernes a las 17:30, menos festivos, tus Tasks → Si están en curso: recordarte: Sí su número; si no: recordarte: No su número.");
    expect(cardLines(f)).toEqual(expect.arrayContaining(["1. si están en curso → Recordarte: Sí su número", "2. si no están en curso → Recordarte: No su número"]));
  });
});

describe("editar el lienzo", () => {
  const empty = (): AutomationDraft => ({ nombre: "n", cuando: week, pasos: [], grafo: { nodos: [], aristas: [] } });
  const recordar = (texto: string) => ({ tipo: "recordar" as const, texto });

  it("agrega después de un nodo (y entre dos), agrega un Si con sus salidas, conecta sin vueltas y ordena", () => {
    let d = empty();
    const a = addStep(d, recordar("a"), { de: START });
    d = a.draft;
    const c = addStep(d, recordar("c"), { de: a.id });
    d = c.draft;
    // Entre a y c: c pasa a colgar del nuevo y se corre a la derecha.
    const b = addStep(d, recordar("b"), { de: a.id });
    d = b.draft;
    expect(graphFor(d).aristas).toEqual([{ de: START, a: a.id }, { de: b.id, a: c.id }, { de: a.id, a: b.id }]);
    expect(walk(graphFor(d)).map((x) => x.node.id)).toEqual([a.id, b.id, c.id]);
    // Un Si después de b: c cuelga de su Sí; por su No, otro paso.
    const s = addIf(d, { de: b.id });
    d = s.draft;
    expect(graphFor(d).aristas).toContainEqual({ de: s.id, a: c.id, salida: "si" });
    const n = addStep(d, recordar("no"), { de: s.id, salida: "no" });
    d = n.draft;
    expect(graphFor(d).aristas).toContainEqual({ de: s.id, a: n.id, salida: "no" });
    expect(automationSchema.safeParse(d).success).toBe(true);
    // Conectar hacia atrás haría una vuelta; al disparador no llega nada.
    expect(connect(d, c.id, a.id)).toMatch(/vuelta/);
    expect(connect(d, a.id, START)).toMatch(/disparador/);
    // Conectar agrega otra entrada (dos ramas se juntan); con «replace», esa es la única. La misma dos veces, no.
    const joined = connect(d, a.id, n.id) as AutomationDraft;
    expect(graphFor(joined).aristas.filter((e) => e.a === n.id)).toEqual([{ de: s.id, a: n.id, salida: "no" }, { de: a.id, a: n.id }]);
    expect(connect(joined, a.id, n.id)).toMatch(/Ya están conectados/);
    const moved = connect(d, a.id, n.id, undefined, true) as AutomationDraft;
    expect(graphFor(moved).aristas.filter((e) => e.a === n.id)).toEqual([{ de: a.id, a: n.id }]);
    // Desconectar una entrada deja la otra.
    expect(graphFor(disconnect(joined, n.id, a.id)).aristas.filter((e) => e.a === n.id)).toEqual([{ de: s.id, a: n.id, salida: "no" }]);
    // Ordenar: cada nivel en su columna, el No debajo del Sí.
    const g = graphFor(layout(d));
    const at = (id: string) => g.nodos.find((x) => x.id === id)!;
    expect([at(a.id).x, at(b.id).x, at(s.id).x, at(c.id).x]).toEqual([GRID.x, 2 * GRID.x, 3 * GRID.x, 4 * GRID.x]);
    expect(at(n.id).y).toBeGreaterThan(at(c.id).y);
  });

  it("quitar un nodo pasa lo suyo a su anterior y los pasos quedan con su número nuevo; desconectar lo deja suelto", () => {
    let d = empty();
    const a = addStep(d, recordar("a"), { de: START });
    const b = addStep(a.draft, recordar("b"), { de: a.id });
    const c = addStep(b.draft, recordar("c"), { de: b.id });
    d = removeNode(c.draft, a.id);
    expect(d.pasos.map((p) => (p as { texto: string }).texto)).toEqual(["b", "c"]);
    expect(graphFor(d).aristas).toEqual(expect.arrayContaining([{ de: START, a: b.id }, { de: b.id, a: c.id }]));
    expect(graphFor(d).aristas).toHaveLength(2);
    expect(graphFor(d).nodos.map((n) => [n.id, (n as { paso: number }).paso])).toEqual([[b.id, 0], [c.id, 1]]);
    const loose = disconnect(d, c.id);
    expect(automationSchema.safeParse(loose).success).toBe(false);
    // Lo de antes del lienzo, en fila y ordenado.
    expect(graphFor(ensureGraph({ ...empty(), pasos: [recordar("x"), recordar("y")], grafo: undefined })).nodos.map((n) => [n.x, n.y])).toEqual([[GRID.x, 0], [2 * GRID.x, 0]]);
  });

  it("la paleta tiene cada paso una sola vez, y lo que el rol no permite sale con su motivo", () => {
    const all = PALETTE.flatMap((g) => g.kinds);
    expect([...all].sort()).toEqual((Object.keys(STEP_KINDS) as StepKind[]).sort());
    expect(new Set(all).size).toBe(all.length);
    const ctx = { role: "usuario" as const, multi: true, ai: true, when: { ...week }, steps: 0 };
    for (const k of ["crear_hu", "clonar_hu", "cerrar", "cerrar_listas", "crear_sprint", "pestanas", "revision"] as StepKind[]) expect(stepLock(k, ctx)?.etiqueta).toBe("Solo líder");
    expect(stepLock("comentar", ctx)).toBeNull();
    expect(stepLock("comentar", { ...ctx, role: "lider" })).toBeNull();
    expect(stepLock("crear_hu", { ...ctx, role: "lider" })).toBeNull();
    // Con «Puedo crear HU», crear y clonar HU quedan libres; lo demás del líder, no.
    expect(stepLock("crear_hu", ctx)?.motivo).toMatch(/actívalo/);
    for (const k of ["crear_hu", "clonar_hu"] as StepKind[]) expect(stepLock(k, { ...ctx, hu: true })).toBeNull();
    expect(stepLock("cerrar", { ...ctx, hu: true })?.etiqueta).toBe("Solo líder");
    expect(stepLock("pedido", { ...ctx, ai: false })?.motivo).toMatch(/proveedor de IA/);
    expect(stepLock("revisar_persona", ctx)?.motivo).toMatch(/Google Chat/);
    expect(triggerLock("solicitud", ctx)?.etiqueta).toBe("Solo líder");
    expect(triggerLock("solicitud", { ...ctx, role: "admin" })).toBeNull();
  });
});

/** El Sí y el No se juntan en un paso común. */
const joined = (extra: object = {}) => {
  const b = branched();
  return {
    ...b,
    pasos: [...b.pasos, { tipo: "recordar", texto: "Juntos {numero}" }],
    grafo: { nodos: [...b.grafo.nodos, { id: "c", clase: "paso", paso: 2 }], aristas: [...b.grafo.aristas, { de: "a", a: "c" }, { de: "b", a: "c" }] },
    ...extra,
  };
};

describe("ramas que se juntan", () => {
  it("un nodo con varias entradas corre después de todas, con cada camino; la frase y la tarjeta lo dicen una vez", () => {
    const f = automationSchema.parse(joined());
    expect(walk(f.grafo).map((x) => x.node.id)).toEqual(["si1", "a", "b", "c"]);
    expect(f.pasos.map((p) => (p as { texto: string }).texto)).toEqual(["Sí {numero}", "No {numero}", "Juntos {numero}"]);
    const c = walk(f.grafo).find((x) => x.node.id === "c")!;
    expect(c.paths.map((p) => p.map((x) => x.salida))).toEqual([["si"], ["no"]]);
    expect(c.depth).toBe(3);
    expect(flowSentence(f, day)).toBe("De lunes a viernes a las 17:30, menos festivos, tus Tasks → Si están en curso: recordarte: Sí su número; si no: recordarte: No su número; luego, en los dos casos: recordarte: Juntos su número.");
    // El Sí y el No que se juntan son «siempre»: el paso común no dice rama.
    expect(cardLines(f)).toEqual(expect.arrayContaining(["3. Recordarte: Juntos su número"]));
    // Ordenar: el paso común a la derecha de las dos ramas.
    const g = layout(f as AutomationDraft).grafo!;
    const at = (id: string) => g.nodos.find((x) => x.id === id)!;
    expect(at("c").x).toBe(3 * GRID.x);
    expect(at("c").x).toBeGreaterThan(Math.max(at("a").x, at("b").x));
  });

  it("quitar una rama que se junta pasa lo suyo a lo de antes, y quitar el Si junta sus dos caminos sin repetir conexiones", () => {
    const d = automationSchema.parse(joined()) as AutomationDraft;
    const noA = graphFor(removeNode(d, "a"));
    expect(noA.aristas.filter((e) => e.a === "c")).toEqual([{ de: "b", a: "c" }, { de: "si1", a: "c", salida: "si" }]);
    expect(automationSchema.safeParse(removeNode(d, "a")).success).toBe(true);
    const noIf = graphFor(removeNode(d, "si1"));
    expect(noIf.aristas.filter((e) => e.de === START).map((e) => e.a)).toEqual(["a", "b"]);
  });
});

describe("un Si que mira el correo o el mensaje", () => {
  const onMail = (si: object, cuando: object = { tipo: "correo", etiqueta: "Clientes" }) => ({
    nombre: "Correos",
    cuando,
    pasos: [{ tipo: "recordar", texto: "Cliente" }, { tipo: "recordar", texto: "Otro" }],
    grafo: {
      nodos: [{ id: "s", clase: "si", si }, { id: "a", clase: "paso", paso: 0 }, { id: "b", clase: "paso", paso: 1 }],
      aristas: [{ de: "inicio", a: "s" }, { de: "s", a: "a", salida: "si" }, { de: "s", a: "b", salida: "no" }],
    },
  });
  const errors = (v: object) => {
    const p = automationSchema.safeParse(v);
    return p.success ? [] : p.error.issues.map((i) => i.message);
  };
  it("va con su disparador, sin mezclarse con las HU o Tasks, y se dice en palabras", () => {
    expect(errors(onMail({ remitente: "cliente@otra.co", asunto: "revisar" }))).toEqual([]);
    expect(errors(onMail({ remitente: "cliente@otra.co" }, week))).toEqual([expect.stringMatching(/^El remitente y el asunto son del correo/)]);
    expect(errors(onMail({ mensaje: "urgente" }))).toEqual([expect.stringMatching(/^Quién escribió y el mensaje son de Google Chat/)]);
    expect(errors(onMail({ mensaje: "urgente" }, { tipo: "chat", evento: "mensaje", hilo: "cualquiera" }))).toEqual([]);
    expect(errors(onMail({ asunto: "revisar", estados: ["en_curso"] }))).toEqual([expect.stringMatching(/^Un «Si» mira el correo \(o el mensaje\) o las HU y Tasks/)]);
    expect(errors({ ...onMail({ asunto: "revisar" }), si: { asunto: "revisar" } })).toEqual([expect.stringMatching(/^El correo o el mensaje se miran en un «Si»/)]);
    expect(flowSentence(automationSchema.parse(onMail({ remitente: "cliente@otra.co", asunto: "revisar" })), day)).toMatch(/Si el correo es de «cliente@otra\.co» y el asunto dice «revisar»: recordarte: Cliente; si no: recordarte: Otro\.$/);
  });
});

describe.each(BACKENDS)("las ramas al correr en %s", (backend) => {
  async function area() {
    let work!: Work;
    const model = new MockLanguageModelV4({ doGenerate: revisor() });
    const a = await makeApp(backend, "multi", {}, FAST, false, {
      workspaces: mock,
      ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model, transcriber: null, embedder: null, problem: null },
      onRoutes: (r) => (work = r.work),
    });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "persona.demo@ejemplo.com", "Laura Ríos", "203.0.113.41", { role: "lider", teamTag: "LAURA RIOS" });
    return { a, work, lider };
  }
  type Person = Awaited<ReturnType<typeof area>>["lider"];
  const create = async (p: Person, body: object) => (await p.browser.req("POST", "/api/automations", body)).body as unknown as Automation;
  const runNow = async (p: Person, id: string) => (await p.browser.req("POST", `/api/automations/${id}/run`)).body as unknown as AutomationRun;

  it("cada rama corre con las suyas y queda lo que hizo cada nodo; una rama sin ninguna no corre", async () => {
    const { work, lider } = await area();
    const made = await create(lider, branched());
    expect(made.grafo?.nodos.map((n) => n.id)).toEqual(["si1", "a", "b"]);
    const run = await runNow(lider, made.id);
    expect(run.estado).toBe("hecha");
    expect(run.detalle).toEqual(expect.arrayContaining(["Sí 4102", "No 4101", "No 4103"]));
    expect(run.detalle.join(" ")).not.toMatch(/Sí 4103|No 4102/);
    expect(run.nodos).toMatchObject({
      [START]: { estado: "hecha", lineas: [expect.stringMatching(/#4101, #4102, #4103/)] },
      si1: { estado: "hecha", lineas: ["Sí (1): #4102", "No (2): #4101, #4103", "Si están en curso."] },
      a: { estado: "hecha", lineas: ["Sí 4102"] },
      b: { estado: "hecha", lineas: ["No 4101", "No 4103"] },
    });
    // Si nada pasa el Si, su rama Sí no corre y lo dice su nodo.
    const none = await create(lider, branched({ nombre: "Sin ninguna", grafo: { ...branched().grafo, nodos: branched().grafo.nodos.map((n) => (n.clase === "si" ? { ...n, si: { etiqueta: "No existe" } } : n)) } }));
    const r = await runNow(lider, none.id);
    expect(r.nodos?.a).toEqual({ estado: "omitida", lineas: [expect.stringMatching(/^No le llegó ninguna HU o Task por esta rama/)] });
    expect(r.nodos?.b.estado).toBe("hecha");
    await work.automations.idle();
  }, 120_000);

  it("dos ramas que se juntan: el paso común corre una vez, con cada HU o Task que le llega por cualquiera, sin repetir", async () => {
    const { work, lider } = await area();
    const made = await create(lider, joined());
    const run = await runNow(lider, made.id);
    expect(run.estado).toBe("hecha");
    expect(run.nodos?.c).toEqual({ estado: "hecha", lineas: ["Juntos 4101", "Juntos 4102", "Juntos 4103"] });
    expect(run.detalle.filter((l) => l.startsWith("Juntos"))).toEqual(["Juntos 4101", "Juntos 4102", "Juntos 4103"]);
    // Dos caminos que traen las mismas (el Sí de un Si y, detrás, el Sí de otro que las deja pasar): cada una una sola vez.
    const overlap = joined({
      nombre: "Encimadas",
      grafo: {
        nodos: [...joined().grafo.nodos, { id: "si2", clase: "si", si: { tipo: "task" } }],
        aristas: [{ de: "inicio", a: "si1" }, { de: "si1", a: "si2", salida: "si" }, { de: "si2", a: "a", salida: "si" }, { de: "si1", a: "b", salida: "no" }, { de: "si1", a: "c", salida: "si" }, { de: "si2", a: "c", salida: "si" }],
      },
    });
    const made2 = await create(lider, overlap);
    expect(made2.id, JSON.stringify(made2)).toBeTruthy();
    const r = await runNow(lider, made2.id);
    expect(r.nodos?.c).toEqual({ estado: "hecha", lineas: ["Juntos 4102"] });
    // Si a ninguna rama le llega nada, el paso común tampoco corre.
    const none = joined({ nombre: "Nada", si: { tipo: "task", persona: "yo", etiqueta: "No existe" } });
    const n = await runNow(lider, (await create(lider, none)).id);
    expect(n.nodos?.c).toEqual({ estado: "omitida", lineas: [expect.stringMatching(/^No le llegó ninguna HU o Task por esta rama/)] });
    await work.automations.idle();
  }, 120_000);

  it("«Ver qué haría ahora» marca cada nodo; un paso de Azure en una rama espera permiso y, al permitirlo, sigue la rama", async () => {
    const { work, lider } = await area();
    const flow = branched({ pasos: [{ tipo: "entregar", evidencia: "Artefactos: {titulo}", horas: 2 }, { tipo: "recordar", texto: "No {numero}" }, { tipo: "recordar", texto: "Después de entregar {numero}" }], grafo: { nodos: [...branched().grafo.nodos, { id: "c", clase: "paso", paso: 2 }], aristas: [...branched().grafo.aristas, { de: "a", a: "c" }] } });
    const p = (await lider.browser.req("POST", "/api/automations/preview", flow)).body as unknown as AutomationPreview;
    expect(Object.keys(p.nodos).sort()).toEqual([START, "a", "b", "c", "si1"].sort());
    expect(p.nodos.a.lineas.join(" ")).toMatch(/#4102/);
    expect(p.nodos.a.lineas.join(" ")).not.toMatch(/#4103/);
    expect(p.nodos.b).toEqual({ estado: "hecha", lineas: ["No 4101", "No 4103"] });
    const made = await create(lider, flow);
    const waiting = await runNow(lider, made.id);
    expect(waiting.estado).toBe("espera");
    expect(waiting.nodos?.a.estado).toBe("espera");
    expect(waiting.nodos?.c).toBeUndefined();
    const done = (await lider.browser.req("POST", `/api/automations/runs/${waiting.id}`, { decision: "aplicar" })).body as unknown as AutomationRun;
    expect(done.estado).toBe("hecha");
    expect(done.nodos).toMatchObject({ a: { estado: "hecha" }, c: { estado: "hecha", lineas: ["Después de entregar 4102"] }, b: { estado: "hecha", lineas: ["No 4101", "No 4103"] } });
    await work.automations.idle();
  }, 120_000);

  it("migración: lo guardado en pasos sin grafo se lee con él y Linky lo reescribe así una sola vez", async () => {
    const t = await openTestStore(backend as Backend);
    const u = await t.store.createUser("Persona", "persona@ejemplo.com", "usuario");
    const steps = { nombre: "En pasos", cuando: week, si: { items: [4102], estados: [], fecha: "cualquiera" }, pasos: [{ tipo: "estado", a: "entregado" }, { tipo: "recordar", texto: "Listo" }], activa: true, sinPreguntar: false, desde: null, hasta: null, seen: [{ id: 4102, titulo: "t", estado: "En Curso", fase: "en_curso" }] };
    const id = await t.store.addAutomation(u.id, steps as never, null);
    const tid = await t.store.addTemplate(u.id, { titulo: "Plantilla en pasos", texto: "", icono: "bell", draft: { nombre: "R", cuando: week, si: { items: [], estados: [], fecha: "cualquiera" }, pasos: [{ tipo: "recordar", texto: "Hola" }] } as never, compartida: false });
    // Como si vinieran de antes de la 0024 (en pasos, sin grafo).
    const sql = ["UPDATE automations SET modelo = 2", "UPDATE automation_templates SET modelo = 2"];
    if (backend === "sqlite") {
      const db = new DatabaseSync(path.join(t.dir, SQLITE_FILE));
      for (const q of sql) db.exec(q);
      db.close();
    } else {
      const pool = rawPool(t.schema);
      const c = await pool.connect();
      await c.query("BEGIN");
      await c.query("SELECT set_config('linky.user_id', $1, true)", [u.id]);
      for (const q of sql) await c.query(q);
      await c.query("COMMIT");
      c.release();
      await pool.end();
    }
    const linear = { aristas: [{ de: START, a: "p0" }, { de: "p0", a: "p1" }] };
    expect((await t.store.automation(u.id, id))!.body).toMatchObject({ pasos: [{ tipo: "estado" }, { tipo: "recordar" }], grafo: linear, seen: [{ id: 4102 }] });
    expect((await t.store.template(u.id, tid))!.body.draft).toMatchObject({ grafo: { aristas: [{ de: START, a: "p0" }] } });
    expect(await t.store.upgradeWork(u.id)).toBe(2);
    expect(await t.store.upgradeWork(u.id)).toBe(0);
    expect((await t.store.automation(u.id, id))!.body).toMatchObject({ grafo: linear, seen: [{ id: 4102 }] });
  }, 120_000);
});
