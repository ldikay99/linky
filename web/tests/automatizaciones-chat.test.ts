/**
 * Las automatizaciones desde el chat, como las maneja el asistente: listarlas (y el líder, las de su equipo que le tocan),
 * cambiar una por su nombre solo en lo que se pide (la tarjeta dice antes → después y se aplica exactamente eso), pausarla,
 * duplicarla, borrarla, ver por qué falló una corrida y cómo arreglarla, y lo que le impide correr dicho al guardar. El CLI
 * corre contra el doble de Azure; ninguna prueba llama a una IA.
 */
import { afterEach, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { automationSchema, type AutomationInput } from "../shared/work.js";
import { askReason } from "../server/linky/permissions.js";
import { buildToolSet, cardFor, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import type { registerRoutes } from "../server/routes.js";
import { changesBetween, patchFlow } from "../server/work/patch.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { revisor } from "./revisor.js";
import { closeTestStores } from "./stores.js";

afterEach(closeTestStores);

type Work = ReturnType<typeof registerRoutes>["work"];
const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const flow = (x: object) => automationSchema.parse(x) as AutomationInput;

describe("cambiar por partes (sin servidor)", () => {
  const base = flow({ nombre: "Cierre del viernes", cuando: { tipo: "semanal", dias: [5], hora: "17:00" }, si: { tipo: "task", estados: ["en_curso"] }, pasos: [{ tipo: "comentar", texto: "Revisado" }, { tipo: "recordar", texto: "Cierra la semana" }] });

  it("la hora, un paso más, quitar uno por su tipo y cambiar el texto de otro: antes → después en palabras", () => {
    const next = flow(patchFlow(base, { cuando: { hora: "16:00" }, agregar: [{ paso: { tipo: "google_chat", texto: "Listo {numero}" } }], quitar: ["comentar"], cambiar: [{ paso: 2, con: { texto: "Cierra la semana ya" } }] }));
    expect(next.cuando).toMatchObject({ tipo: "semanal", dias: [5], hora: "16:00" });
    expect(next.pasos.map((p) => p.tipo)).toEqual(["recordar", "google_chat"]);
    expect(next.grafo.aristas).toEqual([expect.objectContaining({ de: "inicio" }), expect.objectContaining({ a: expect.stringMatching(/^n/) })]);
    expect(changesBetween(base, next)).toEqual([
      "Cuándo: Cada viernes a las 17:00, menos festivos → Cada viernes a las 16:00, menos festivos",
      "Se quita: Comentar «Revisado»",
      "Se quita: Recordarte: Cierra la semana",
      expect.stringMatching(/^Se agrega: Recordarte: Cierra la semana ya/),
      expect.stringMatching(/^Se agrega: Publicar en Google Chat/),
    ]);
  });

  it("con ramas: agregar por la salida No de un Si y quitar un paso del Sí deja lo que seguía en su lugar", () => {
    const branched = flow({
      ...base,
      pasos: [{ tipo: "entregar", evidencia: "Artefactos" }, { tipo: "comentar", texto: "Entregada" }, { tipo: "recordar", texto: "Sigue en curso" }],
      grafo: { nodos: [{ id: "s1", clase: "si", si: { fecha: "entrega_hoy" } }, { id: "a", clase: "paso", paso: 0 }, { id: "b", clase: "paso", paso: 1 }, { id: "c", clase: "paso", paso: 2 }], aristas: [{ de: "inicio", a: "s1" }, { de: "s1", a: "a", salida: "si" }, { de: "a", a: "b" }, { de: "s1", a: "c", salida: "no" }] },
    });
    const next = flow(patchFlow(branched, { quitar: [1], agregar: [{ paso: { tipo: "mensaje", para: "lider", texto: "Sigue {numero}" }, despuesDeSi: 1, rama: "no" }] }));
    const words = changesBetween(branched, next);
    expect(words).toContain("Se quita: si entregan ese día → Entregarlas con la evidencia «Artefactos»");
    expect(next.pasos.map((p) => p.tipo)).toEqual(["comentar", "mensaje", "recordar"]);
    // El comentario sigue por Sí, justo después del Si; el mensaje va primero por No y el recordatorio después de él.
    const via = (tipo: string) => next.grafo.aristas.find((e) => e.a === next.grafo.nodos.find((n) => n.clase === "paso" && next.pasos[n.paso].tipo === tipo)!.id)!;
    expect(via("comentar")).toMatchObject({ de: "s1", salida: "si" });
    expect(via("mensaje")).toMatchObject({ de: "s1", salida: "no" });
    expect(via("recordar").de).toBe(via("mensaje").a);
    // Sin decir dónde, con ramas no se adivina.
    expect(() => patchFlow(branched, { agregar: [{ paso: { tipo: "recordar", texto: "x" } }] })).toThrow(/despuesDe/);
    expect(() => patchFlow(branched, { quitar: [7] })).toThrow(/del 1 al 3/);
    expect(() => patchFlow(base, { quitar: [1, 2] })).toThrow(/sin pasos/);
  });

  it("con ramas que se juntan: quitar el paso común deja lo que seguía después de las dos ramas", () => {
    const joined = flow({
      ...base,
      pasos: [{ tipo: "comentar", texto: "Sí" }, { tipo: "recordar", texto: "No" }, { tipo: "recordar", texto: "Común" }, { tipo: "recordar", texto: "Al final" }],
      grafo: {
        nodos: [{ id: "s1", clase: "si", si: { fecha: "entrega_hoy" } }, { id: "a", clase: "paso", paso: 0 }, { id: "b", clase: "paso", paso: 1 }, { id: "c", clase: "paso", paso: 2 }, { id: "d", clase: "paso", paso: 3 }],
        aristas: [{ de: "inicio", a: "s1" }, { de: "s1", a: "a", salida: "si" }, { de: "s1", a: "b", salida: "no" }, { de: "a", a: "c" }, { de: "b", a: "c" }, { de: "c", a: "d" }],
      },
    });
    const next = flow(patchFlow(joined, { quitar: [3] }));
    const idOf = (texto: string) => next.grafo.nodos.find((n) => n.clase === "paso" && (next.pasos[n.paso] as { texto: string }).texto === texto)!.id;
    expect(next.grafo.aristas.filter((e) => e.a === idOf("Al final")).map((e) => e.de).sort()).toEqual([idOf("Sí"), idOf("No")].sort());
  });
});

describe("desde el chat", () => {
  async function area(sinAzure: string[] = []) {
    let work!: Work;
    const a = await makeApp("sqlite", "multi", {}, FAST, false, {
      workspaces: (base) => {
        const m = mock(base);
        return { ...m, forUser: (u) => (u.email && sinAzure.includes(u.email) ? base.forUser(u) : m.forUser(u)) };
      },
      ai: { status: { configured: true, provider: "anthropic", model: "mock" }, model: new MockLanguageModelV4({ doGenerate: revisor() }), transcriber: null, embedder: null, problem: null },
      onRoutes: (r) => (work = r.work),
    });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "persona.demo@ejemplo.com", "Laura Ríos", "203.0.113.41", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.42", { leaderId: lider.user.id });
    const luis = await addMember(a, admin, "luis.sin.azure@ejemplo.com", "Luis Gómez", "203.0.113.43", { leaderId: lider.user.id });
    const ctxOf = async (id: string): Promise<ToolContext> => {
      const user = (await a.store.userById(id))!;
      return { user, requests: work.people.requests, work, conversationId: "c", ws: a.workspaces.forUser(user), files: {} as never, memory: {} as never, history: { messages: [], previews: {} } };
    };
    return { a, work, lider, ana, luis, ctxOf };
  }
  const read = async (name: string, input: Record<string, unknown>, ctx: ToolContext) => {
    const r = await runTool(name, input, ctx);
    expect(r.ok, r.text).toBe(true);
    return JSON.parse(r.text);
  };
  /** Lo que hace el chat: la tarjeta y, con el «sí» de la persona, aplicarla con la huella que mostró. */
  const approve = async (name: string, input: Record<string, unknown>, ctx: ToolContext) => {
    const card = await cardFor(name, ctx, input);
    expect(card.blocked, card.blocked).toBeUndefined();
    return { card, done: await runApproved(name, { ...input, ...(card.shown ? { shownPreview: card.shown } : {}) }, ctx) };
  };
  const weekly = { nombre: "Cierre del viernes", cuando: { tipo: "semanal", dias: [5], hora: "17:00" }, si: { tipo: "task", estados: ["en_curso"] }, pasos: [{ tipo: "comentar", texto: "Revisado {titulo}" }, { tipo: "recordar", texto: "Cierra la semana" }] };

  it("persona: crear, ver numerada, cambiarle la hora y quitarle un paso por su nombre; pausar, duplicar y borrar", async () => {
    const { work, ana, ctxOf } = await area();
    const ctx = await ctxOf(ana.user.id);
    const made = await approve("automatizacion_guardar", weekly, ctx);
    expect(made.done.ok).toBe(true);
    const list = await read("automatizaciones", {}, ctx);
    expect(list.automatizaciones[0]).toMatchObject({ nombre: "Cierre del viernes", activa: true, pasos: ["1. Comentar «Revisado su título»", "2. Recordarte: Cierra la semana"] });

    // «Cámbiale la hora a las 4 y quítale el paso de comentar»: la tarjeta dice antes → después y pregunta en modo Normal.
    const change = { automatizacion: "cierre del viernes", cuando: { hora: "16:00" }, quitar: ["comentar"] };
    const { card, done } = await approve("automatizacion_cambiar", change, ctx);
    expect(card.title).toBe("Cambiar «Cierre del viernes»");
    expect(card.summary).toEqual(["Cuándo: Cada viernes a las 17:00, menos festivos → Cada viernes a las 16:00, menos festivos", "Se quita: Comentar «Revisado su título»"]);
    expect(await askReason("normal", "automatizacion_cambiar", ctx.history, card.backing)).toMatch(/Cambia/);
    expect(done).toMatchObject({ ok: true, outcome: ["Cambiada", expect.stringContaining("Cuándo"), expect.stringContaining("Se quita"), expect.stringMatching(/^Próxima vez: viernes/)] });
    const [saved] = (await work.automations.list(ctx.user)).automatizaciones;
    expect(saved).toMatchObject({ cuando: { hora: "16:00" }, pasos: [{ tipo: "recordar" }] });
    expect(JSON.parse(done.text).id).toBe(saved.id);

    // Lo mismo otra vez ya no cambia nada; y lo que el rol no permite se dice en la tarjeta, no al guardar.
    expect((await cardFor("automatizacion_cambiar", { ...ctx }, { automatizacion: saved.id, cuando: { hora: "16:00" } })).blocked).toMatch(/queda igual/);
    expect((await cardFor("automatizacion_cambiar", ctx, { automatizacion: saved.id, agregar: [{ paso: { tipo: "crear_hu", titulo: "HU nueva" } }] })).blocked).toMatch(/le corresponde a tu líder/);
    expect((await cardFor("automatizacion_cambiar", ctx, { automatizacion: saved.id, cambiar: [{ paso: "1", con: { texto: "" } }] })).blocked).toMatch(/^Paso 1 \(texto\)/);
    expect((await cardFor("automatizacion_cambiar", ctx, { automatizacion: "no existe" })).blocked).toMatch(/No tienes una automatización «no existe»\. Las tuyas: «Cierre del viernes»/);

    // Si cambió entre la tarjeta y el «sí», no se aplica lo que no se mostró.
    const stale = await cardFor("automatizacion_cambiar", ctx, { automatizacion: saved.id, nombre: "Otro nombre" });
    await work.automations.toggle(ctx.user, saved.id, false);
    expect((await runApproved("automatizacion_cambiar", { automatizacion: saved.id, nombre: "Otro nombre", shownPreview: stale.shown }, ctx)).text).toMatch(/cambió desde la tarjeta/);
    await work.automations.toggle(ctx.user, saved.id, true);

    const paused = await approve("automatizacion_activar", { automatizacion: "Cierre", activa: false }, ctx);
    expect(paused.card.summary[0]).toBe("Activa → en pausa");
    expect(paused.done.outcome).toEqual(["En pausa", "En pausa"]);
    expect((await cardFor("automatizacion_activar", ctx, { automatizacion: "Cierre", activa: false })).blocked).toMatch(/ya está en pausa/);

    const copy = await approve("automatizacion_duplicar", { automatizacion: "Cierre del viernes" }, ctx);
    expect(copy.done.outcome?.[0]).toBe("Copia «Cierre del viernes (copia)» creada, en pausa");
    // Dos que se parecen: se pregunta cuál.
    expect((await cardFor("automatizacion_activar", ctx, { automatizacion: "cierre", activa: true })).blocked).toMatch(/Hay 2 que se llaman así/);

    const gone = await approve("automatizacion_borrar", { automatizacion: "Cierre del viernes (copia)" }, ctx);
    expect(gone.card.title).toBe("Borrar «Cierre del viernes (copia)»");
    expect(await askReason("total", "automatizacion_borrar", ctx.history, gone.card.backing)).toBe("Es un borrado.");
    expect((await work.automations.list(ctx.user)).automatizaciones.map((x) => x.nombre)).toEqual(["Cierre del viernes"]);
    await work.automations.idle();
  }, 120_000);

  it("«¿por qué falló?»: el paso que falló, el porqué y el arreglo; y lo que le impide correr sale al guardar con su arreglo", async () => {
    const { a, work, ana, luis, ctxOf } = await area(["luis.sin.azure@ejemplo.com"]);
    const ctx = await ctxOf(ana.user.id);
    const made = JSON.parse((await approve("automatizacion_guardar", weekly, ctx)).done.text) as { id: string };
    await a.store.addRun(ana.user.id, made.id, "fallida", { detail: ["No se pudo completar."], nodos: { p1: { estado: "fallida", lineas: ["No se hizo la subida: «Informes» no es un enlace de Drive ni una hoja vinculada."] } } });
    await a.store.addRun(ana.user.id, made.id, "hecha", { detail: ["Comentario en #4102."] });
    const r = await read("automatizacion_corridas", { automatizacion: "Cierre del viernes", solo: "fallidas" }, ctx);
    expect(r.corridas).toHaveLength(1);
    expect(r.corridas[0]).toMatchObject({ estado: "No se pudo", porQue: expect.stringMatching(/no es un enlace de Drive/), comoArreglarla: expect.stringMatching(/enlace de Drive/), pasos: [{ paso: 2, que: "Recordarte: Cierra la semana" }] });

    // Sin decir cuál: lo último que falló, en cualquiera de las suyas.
    expect((await read("automatizacion_corridas", {}, ctx)).corridas).toEqual([expect.objectContaining({ automatizacion: "Cierre del viernes", estado: "No se pudo", comoArreglarla: expect.stringMatching(/enlace de Drive/) })]);

    // Sin Azure conectado: se guarda, y tanto la tarjeta como el resultado dicen qué falta y dónde se arregla.
    const lctx = await ctxOf(luis.user.id);
    const azure = { ...weekly, nombre: "Pasar a en curso", pasos: [{ tipo: "estado", a: "en_curso" }] };
    const { card, done } = await approve("automatizacion_guardar", azure, lctx);
    expect(card.warnings).toEqual([expect.stringMatching(/^No podrá correr todavía: No has conectado Azure/)]);
    expect(done.outcome).toContainEqual(expect.stringMatching(/^No puede correr todavía\. No has conectado Azure/));
    const [seen] = (await work.automations.list(lctx.user)).automatizaciones;
    expect(seen.problemas).toEqual([{ texto: expect.stringMatching(/Azure/), arreglo: "azure" }]);
    expect((await read("automatizaciones", {}, lctx)).automatizaciones[0].noPuedeCorrer).toEqual([expect.stringMatching(/Azure/)]);
    await work.automations.idle();
  }, 120_000);

  it("líder: ve las de su equipo que le tocan (le escriben a él), solo lectura; la persona no ve las de nadie más", async () => {
    const { work, lider, ana, ctxOf } = await area();
    const actx = await ctxOf(ana.user.id);
    await approve("automatizacion_guardar", { ...weekly, nombre: "Avisarle a mi líder", pasos: [{ tipo: "mensaje", para: "lider", texto: "Entregué {numero}" }] }, actx);
    await approve("automatizacion_guardar", { ...weekly, nombre: "Solo mía", pasos: [{ tipo: "recordar", texto: "x" }] }, actx);
    const team = await read("automatizaciones", { equipo: true }, await ctxOf(lider.user.id));
    expect(team.equipo).toEqual([expect.objectContaining({ persona: "Ana Pérez", nombre: "Avisarle a mi líder", porQue: "Te escribe a ti", activa: true })]);
    expect((await read("automatizaciones", { equipo: true }, actx)).equipo).toEqual([]);
    // Las de escribir están a la vista con la lista; en un turno lanzado por una automatización, no.
    const tools = Object.keys(buildToolSet(actx));
    for (const t of ["automatizacion_cambiar", "automatizacion_activar", "automatizacion_duplicar", "automatizacion_corridas"]) expect(tools).toContain(t);
    expect(Object.keys(buildToolSet({ ...actx, work: { ...work, scheduled: true } })).filter((t) => t.startsWith("automatizacion_"))).toEqual([]);
    await work.automations.idle();
  }, 120_000);
});
