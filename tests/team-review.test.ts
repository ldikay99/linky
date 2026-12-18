/**
 * «Revisión Azure» del equipo: cada regla del área por Task (E1, E2, E5, E7, A1, A3, A4, A5, A8), las de los días del
 * sprint (E8, E10, A7), el texto exacto de cada mensaje para Chat y la lectura en lote contra el doble HTTP de Azure.
 * Personas, Tasks y etiquetas son ficticias.
 */
import { describe, expect, it } from "vitest";
import { createFakeAzure, DEMO_ORG } from "../agent/lib/azure/fakeHttp.js";
import type { SprintInfo, SprintTask } from "../agent/lib/azure/sprint.js";
import { deliveryDays, issuesLine, taskIssues } from "../agent/lib/azure/sprintRules.js";
import { isEvidence } from "../agent/lib/azure/taskEvidence.js";
import { buildTeamReview, cachedTeamReview, isLeaderName, readTeamReview, reviewMessages, type TeamReview } from "../agent/lib/azure/teamReview.js";
import { tempDir } from "./support/tempDir.js";

const LIDERES = ["ANA LIDER", "BETO JEFE"];
const SPRINT: SprintInfo = { project: "900 - Proyecto Ficticio", name: "Sprint_9", path: "900 - Proyecto Ficticio\\2026\\Sprint_9", start: "2026-12-07", finish: "2026-12-18" };
const PERSONA = { nombre: "Persona Uno", correo: "persona.uno@ejemplo.com" };
let next = 1000;
const task = (over: Partial<SprintTask>): SprintTask => ({
  id: next++,
  rev: 1,
  title: "Tarea ficticia",
  state: "2. En Curso",
  category: "InProgress",
  project: SPRINT.project,
  iteration: SPRINT.path,
  url: "",
  tags: ["ANA LIDER"],
  assignee: PERSONA,
  ...over,
});
const entregada = (over: Partial<SprintTask>) => task({ state: "3. Entregado", category: "Resolved", start: "2026-12-09", target: "2026-12-09", delivered: "2026-12-09", resolved: "2026-12-09", completedWork: 2, evidence: { ok: true, comentarios: 1 }, ...over });
const ctx = { todayYmd: "2026-12-17", leaderTags: LIDERES };

describe("reglas del área por Task", () => {
  it("entregadas: E1 sin evidencia, E2 sin entrega real u horas reales, E5 sin entrega planeada, E7 sin etiqueta de líder", () => {
    expect(taskIssues(entregada({}), ctx)).toEqual([]);
    expect(issuesLine(taskIssues(entregada({ evidence: { ok: false, comentarios: 1 }, delivered: undefined }), ctx))).toBe(
      "E1: sin evidencia (1 comentario(s) sin enlace, imagen ni línea Artefactos); E2: falta entrega real",
    );
    expect(issuesLine(taskIssues(entregada({ evidence: { ok: false, comentarios: 0 }, completedWork: undefined }), ctx))).toBe("E1: sin evidencia (sin comentarios con enlace, imagen ni línea Artefactos); E2: faltan horas reales");
    expect(issuesLine(taskIssues(entregada({ delivered: undefined, completedWork: 0, target: undefined, tags: ["005-OTRA"] }), ctx))).toBe(
      "E2: falta entrega real y horas reales; E5: falta entrega planeada; E7: sin etiqueta de líder válida (ANA LIDER, BETO JEFE)",
    );
    // Sin el campo de entrega real en el proceso solo se exigen las horas; sin leer la evidencia, E1 no se evalúa.
    expect(taskIssues(entregada({ delivered: undefined, evidence: undefined }), { ...ctx, deliveryField: false })).toEqual([]);
    // La etiqueta se compara sin mayúsculas ni tildes; sin lista de líderes, E7 no se evalúa.
    expect(taskIssues(entregada({ tags: ["ána líder"] }), ctx)).toEqual([]);
    expect(taskIssues(entregada({ tags: [] }), { todayYmd: "2026-12-17" })).toEqual([]);
  });

  it("abiertas: A1 vencida, A3 inicio pasado en planeación, A4 sin fechas planeadas, A5 entrega real sin entregar, E7", () => {
    const planeada = { state: "1. En Planeacion", category: "Proposed" };
    expect(issuesLine(taskIssues(task({ ...planeada, start: "2026-12-11", target: "2026-12-11" }), ctx))).toBe(
      "A1: vencida: entrega planeada 2026-12-11, sigue en 1. En Planeacion; A3: inicio planeado 2026-12-11 ya pasó y sigue en planeación",
    );
    expect(issuesLine(taskIssues(task({ ...planeada }), ctx))).toBe("A4: falta entrega planeada, inicio planeado");
    expect(issuesLine(taskIssues(task({ start: "2026-12-17", target: "2026-12-17", delivered: "2026-12-17" }), ctx))).toBe("A5: tiene entrega real 2026-12-17 sin estar entregada");
    expect(issuesLine(taskIssues(task({ start: "2026-12-17", target: "2026-12-17", tags: [] }), ctx))).toBe("E7: sin etiqueta de líder válida (ANA LIDER, BETO JEFE)");
    // En curso con el inicio pasado no es A3; la entrega planeada de hoy aún no vence.
    expect(taskIssues(task({ start: "2026-12-10", target: "2026-12-17" }), ctx)).toEqual([]);
    // Las cerradas no se revisan.
    expect(taskIssues(task({ state: "4. Cerrado", category: "Completed", tags: [] }), ctx)).toEqual([]);
  });

  it("evidencia: enlace, imagen o línea «Artefactos»; una mención a una persona no es un enlace", () => {
    expect(isEvidence('<div>Listo, revisado</div><div><a href="#" data-vss-mention="version:2.0,abc">@Ana Lider</a> validar para cerrar</div>')).toBe(false);
    expect(isEvidence("Tablero publicado en https://ejemplo.com/tablero")).toBe(true);
    expect(isEvidence('<p><img src="https://dev.azure.com/x/_apis/wit/attachments/1" /></p>')).toBe(true);
    expect(isEvidence("<div>Resumen</div><div>Artefactos: consulta.sql y tablero</div>")).toBe(true);
    expect(isEvidence("<div>Se revisaron los artefactos del cliente</div>")).toBe(false);
    expect(isEvidence(undefined)).toBe(false);
  });
});

describe("días del sprint: E8, E10 y A7", () => {
  // Los casos del reporte real del área, con Tasks ficticias y las mismas fechas y horas.
  const done = (id: number, real: string | undefined, resolved: string, over: Partial<SprintTask> = {}) =>
    entregada({ id, title: `Tarea ${id}`, delivered: real?.slice(0, 10), deliveredAt: real, resolved: resolved.slice(0, 10), resolvedAt: resolved, ...over });

  it("un día está al día si algo pasó a Entregado ese día; si no, cuenta por su entrega real pero sale «tarde», una vez, con la primera", () => {
    const cerrada = { state: "4. Cerrado", category: "Completed" };
    const tasks = [
      // 07-12: nada pasó a Entregado ese día; dos con entrega real del 07 registradas el 09 → tarde, solo la primera.
      done(1, "2026-12-07T22:00:00Z", "2026-12-09T21:51:59Z", cerrada),
      done(2, "2026-12-07T22:00:00Z", "2026-12-09T21:51:56Z", cerrada),
      // 09-12: la del 09 se registró el 10, pero el 09 ya pasaron a Entregado las del 07 → al día. El 10, al día por ella.
      done(3, "2026-12-09T22:00:00Z", "2026-12-10T15:20:03Z", cerrada),
      // 11-12: nada → E8 sin entrega.
      // 14-12: registrada el 15 y nada más pasó a Entregado el 14 → tarde.
      done(4, "2026-12-14T15:54:00Z", "2026-12-15T15:55:11Z", cerrada),
      // 15-12: una sin entrega real pasada a Entregado el 15 → al día; otra del 15 registrada el 16 sigue en Entregado → E10.
      done(5, undefined, "2026-12-15T15:59:00Z", cerrada),
      done(6, "2026-12-15T05:00:00Z", "2026-12-16T21:40:29Z"),
      // 16-12: al día por la #6; la del 16 registrada el 17 ya está cerrada → ni tarde ni E10.
      done(7, "2026-12-16T23:06:00Z", "2026-12-17T13:31:52Z", cerrada),
      task({ id: 8, start: "2026-12-17", target: "2026-12-17" }),
    ];
    const d = deliveryDays({ todayYmd: "2026-12-17", snapshot: { sprint: SPRINT, tasks } });
    // 08-12 es festivo en Colombia.
    expect(d.sinEntrega).toEqual(["2026-12-11"]);
    expect(d.tarde).toEqual([
      { dia: "2026-12-07", tasks: [{ id: 2, titulo: "Tarea 2", pasadaEl: "2026-12-09" }] },
      { dia: "2026-12-14", tasks: [{ id: 4, titulo: "Tarea 4", pasadaEl: "2026-12-15" }] },
    ]);
    expect(d.distinta).toEqual([{ id: 6, titulo: "Tarea 6", puso: "2026-12-15", pasadaEl: "2026-12-16" }]);
    expect(d.sinPlan).toEqual(["2026-12-18"]);
  });

  it("la que sale «tarde» y sigue en Entregado no se repite en E10", () => {
    const d = deliveryDays({ todayYmd: "2026-12-17", snapshot: { sprint: { ...SPRINT, start: "2026-12-15" }, tasks: [done(1, "2026-12-15T23:10:00Z", "2026-12-16T13:18:17Z")] } });
    expect(d.tarde).toEqual([{ dia: "2026-12-15", tasks: [{ id: 1, titulo: "Tarea 1", pasadaEl: "2026-12-16" }] }]);
    expect(d.distinta).toEqual([]);
  });
});

/** Una persona como en el ejemplo del área, con Tasks en el sprint y otras sin sprint en otro proyecto. */
function exampleReview(): TeamReview {
  next = 2000;
  const tasks = [
    entregada({ id: 501, title: "Dashboard de control ficticio", delivered: undefined, resolved: "2026-12-16", evidence: { ok: false, comentarios: 1 } }),
    task({ id: 502, title: "Esquema para mapa ficticio", start: "2026-12-17", target: "2026-12-17", tags: [] }),
    entregada({ id: 503, title: "Tablero de capacitación ficticio", delivered: "2026-12-14", deliveredAt: "2026-12-14T15:54:00Z", resolved: "2026-12-15", resolvedAt: "2026-12-15T15:55:11Z", start: "2026-12-14", target: "2026-12-14" }),
    entregada({ id: 504, title: "Ajustes de tablero ficticio", delivered: "2026-12-15", deliveredAt: "2026-12-15T05:00:00Z", resolved: "2026-12-16", resolvedAt: "2026-12-16T21:40:29Z", start: "2026-12-15", target: "2026-12-15" }),
    entregada({ id: 505, title: "Validación ficticia", delivered: undefined, resolved: "2026-12-15", start: "2026-12-15", target: "2026-12-15", state: "4. Cerrado", category: "Completed" }),
    entregada({ id: 506, title: "Carga ficticia", delivered: "2026-12-09", resolved: "2026-12-09", start: "2026-12-09", target: "2026-12-09" }),
    entregada({ id: 507, title: "Consulta ficticia", delivered: "2026-12-10", resolved: "2026-12-10", start: "2026-12-10", target: "2026-12-10", state: "4. Cerrado", category: "Completed" }),
    entregada({ id: 508, title: "Informe ficticio", delivered: "2026-12-11", resolved: "2026-12-11", start: "2026-12-11", target: "2026-12-11", state: "4. Cerrado", category: "Completed" }),
    // Cerradas: una el día de la revisión (sigue en «Listas para cerrar») y otra el día anterior (ya no).
    entregada({ id: 509, title: "Cierre de hoy ficticio", delivered: "2026-12-16", resolved: "2026-12-16", start: "2026-12-16", target: "2026-12-16", state: "4. Cerrado", category: "Completed", closed: "2026-12-17" }),
    entregada({ id: 510, title: "Cierre de ayer ficticio", delivered: "2026-12-16", resolved: "2026-12-16", start: "2026-12-16", target: "2026-12-16", state: "4. Cerrado", category: "Completed", closed: "2026-12-16" }),
    // De otra persona, lista para cerrar.
    entregada({ id: 601, title: "Modelo ficticio", tags: ["BETO JEFE"], assignee: { nombre: "Persona Dos", correo: "persona.dos@ejemplo.com" }, delivered: "2026-12-16", resolved: "2026-12-16", start: "2026-12-16", target: "2026-12-16" }),
  ];
  const otro = "453 - Otro Proyecto Ficticio";
  const unsprinted = [701, 702, 703].map((id) => task({ id, title: `Monitoreo ${id}`, project: otro, iteration: otro, tags: [], start: "2026-12-20", target: "2026-12-20", state: "1. En Planeacion", category: "Proposed" }));
  return buildTeamReview({
    todayYmd: "2026-12-17",
    leaderTags: LIDERES,
    sprints: [SPRINT],
    areaSprint: SPRINT,
    tasks,
    unsprinted,
    roster: [PERSONA, { nombre: "Persona Tres", correo: "persona.tres@ejemplo.com" }, { nombre: "Ana Lider Perez", correo: "ana.lider@ejemplo.com" }],
  });
}

describe("mensajes de la revisión", () => {
  it("el de cada persona, con el formato que publica el área", () => {
    const r = exampleReview();
    const uno = r.personas.find((p) => p.persona.correo === PERSONA.correo)!;
    expect(uno.mensaje).toBe(
      [
        "@Persona Uno  Revisión Azure (17-12)",
        "900 - Proyecto Ficticio · Sprint_9 (07-12 al 18-12)",
        "Tareas entregadas que no se pueden cerrar:",
        "• #501 Dashboard de control ficticio — E1: sin evidencia (1 comentario(s) sin enlace, imagen ni línea Artefactos); E2: falta entrega real",
        "Alertas en tareas en Planeación o En Curso:",
        "• #502 Esquema para mapa ficticio — E7: sin etiqueta de líder válida (ANA LIDER, BETO JEFE)",
        "E10 Fecha de entrega real distinta del día en que la pasaste a Entregado (informativo; para medir cuenta el día en que la pasaste a Entregado):",
        "• #504 Ajustes de tablero ficticio — pusiste 15-12, la pasaste a Entregado el 16-12",
        "E8 Días hábiles sin ninguna entrega: 07-12",
        "E8 Entregas registradas tarde (el día cuenta como entregado, pero la pasaste a Entregado en Azure después):",
        "• 14-12: #503 Tablero de capacitación ficticio — la pasaste a Entregado el 15-12",
        "A7 Días hábiles que faltan del sprint sin ninguna tarea planeada (Target Date): 18-12",
        "453 - Otro Proyecto Ficticio · tareas sin sprint asignado — ubícalas en el sprint que corresponda.",
        "• 3 tareas — A8: tarea sin sprint asignado en el proyecto; E7: sin etiqueta de líder válida (ANA LIDER, BETO JEFE): #701, #702, #703",
        "Cuando lo corrijas en Azure, responde en este hilo mencionando a tu líder.",
      ].join("\n"),
    );
    expect(uno.pendientes).toBe(8);
  });

  it("a quien no tiene Tasks se le pide registrarlas; a un líder sin Tasks no; quien cumple todo no recibe mensaje", () => {
    const r = exampleReview();
    const tres = r.personas.find((p) => p.persona.nombre === "Persona Tres")!;
    expect(tres.mensaje).toBe(
      [
        "@Persona Tres  Revisión Azure (17-12)",
        "900 - Proyecto Ficticio · Sprint_9 (07-12 al 18-12)",
        "No tienes ninguna tarea registrada en este sprint. Se te notifica porque todo el equipo debe tener al menos una entrega cada día hábil (regla E8). Días hábiles sin entrega: 07-12, 09-12, 10-12, 11-12, 14-12, 15-12, 16-12.",
        "Registra tus tareas, en el proyecto donde trabajas, con su historia de usuario, Start Date, Target Date, estimación y la etiqueta de tu líder.",
        "Cuando lo corrijas en Azure, responde en este hilo mencionando a tu líder.",
      ].join("\n"),
    );
    expect(isLeaderName("Ana Lider Perez", LIDERES)).toBe(true);
    expect(isLeaderName("Ana Perez", LIDERES)).toBe(false);
    const lider = r.personas.find((p) => p.persona.nombre === "Ana Lider Perez")!;
    expect(lider.sinTareas).toBeUndefined();
    expect(lider.mensaje).toBeNull();
    // Persona Dos solo tiene una entregada que cumple, pero le faltan días del sprint (E8 y A7): sí recibe mensaje.
    expect(r.personas.find((p) => p.persona.nombre === "Persona Dos")!.mensaje).toMatch(/^@Persona Dos {2}Revisión Azure \(17-12\)\n.*\nE8 Días hábiles sin ninguna entrega: 07-12, 09-12/);
  });

  it("«Listas para cerrar» por líder: entregadas con su etiqueta que cumplen todo; y el general", () => {
    const r = exampleReview();
    expect(r.lideres.map((l) => [l.etiqueta, l.tareas.map((t) => t.id)])).toEqual([
      ["ANA LIDER", [503, 504, 506, 509]],
      ["BETO JEFE", [601]],
    ]);
    expect(r.lideres[1].mensaje).toBe(
      ["Listas para cerrar (17-12) — Esta tarea con tu etiqueta está en Entregado y cumple todas las reglas:", "900 - Proyecto Ficticio · Sprint_9", "• #601 Modelo ficticio — Persona Dos"].join("\n"),
    );
    const msgs = reviewMessages(r);
    expect(msgs.map((m) => m.tipo)).toEqual(["persona", "persona", "persona", "lider", "lider", "general"]);
    expect(msgs.at(-1)).toEqual({ tipo: "general", texto: "Favor no olvidar crear sus tareas !" });
    expect(r.resumen).toMatchObject({ personas: 4, sinTareas: 1, listasParaCerrar: 5 });
    // La que tiene la entrega real en otro día va con su nota E10.
    expect(r.lideres[0].mensaje).toContain("• #504 Ajustes de tablero ficticio — Persona Uno (E10: puso 15-12, pasó a Entregado el 16-12)");
  });
});

describe("lectura en Azure (doble HTTP)", () => {
  /** Dos personas con Tasks etiquetadas en el sprint de ejemplo, una entregada con evidencia y otra sin sprint. */
  function world() {
    const az = createFakeAzure({ iterations: [{ name: "Sprint 12", start: "2026-11-16", finish: "2026-12-04" }] });
    const base = az.items.get(4101)!;
    const add = (id: number, fields: Record<string, unknown>) => az.items.set(id, { id, rev: 1, fields: { ...base.fields, ...fields }, relations: [] });
    add(4201, {
      "System.Title": "Entrega con evidencia - Datos",
      "System.State": "Entregado",
      "System.AssignedTo": { displayName: "Otra Persona", uniqueName: "otra.persona@ejemplo.com" },
      "Microsoft.VSTS.Scheduling.StartDate": "2026-11-24T12:00:00Z",
      "Microsoft.VSTS.Scheduling.TargetDate": "2026-11-24T22:00:00Z",
      "Custom.FechadeEntregaReal": "2026-11-24T22:00:00Z",
      "Microsoft.VSTS.Common.ResolvedDate": "2026-11-24T21:00:00Z",
      "Microsoft.VSTS.Scheduling.CompletedWork": 3,
    });
    add(4202, { "System.Title": "Sin sprint - Datos", "System.State": "En Planeación", "System.IterationPath": "Proyecto Demo", "System.Tags": "", "Microsoft.VSTS.Scheduling.StartDate": undefined, "Custom.FechadeEntregaReal": undefined });
    az.comments.set(4201, ["<div>Artefactos: consulta y tablero</div>"]);
    az.comments.set(4101, ['<div><a href="#" data-vss-mention="version:2.0,x">@Responsable Demo</a> revisar</div>']);
    return az;
  }

  it("arma la revisión con pocas consultas en lote y sin escribir nada", async () => {
    const az = world();
    const r = await readTeamReview({ organizationUrl: DEMO_ORG, auth: { pat: "doble" }, fetchImpl: az.fetch, todayYmd: "2026-11-27", leaderTags: ["Equipo Datos"] });
    expect(az.writes()).toEqual([]);
    expect(r.proyectoArea).toBe("Proyecto Demo");
    expect(r.personas.map((p) => p.persona.nombre)).toEqual(["Otra Persona", "Persona Demo", "Responsable Demo"]);
    const demo = r.personas.find((p) => p.persona.nombre === "Persona Demo")!;
    expect(demo.sprints[0].entregadas).toEqual([{ id: 4101, titulo: "Diseñar modelo de datos del tablero - Datos", estado: "Entregado", problemas: [{ codigo: "E1", texto: "sin evidencia (1 comentario(s) sin enlace, imagen ni línea Artefactos)" }, { codigo: "E5", texto: "falta entrega planeada" }] }]);
    expect(demo.sinSprint).toEqual([{ proyecto: "Proyecto Demo", grupos: [{ problemas: [{ codigo: "A8", texto: "tarea sin sprint asignado en el proyecto" }, { codigo: "A4", texto: "falta entrega planeada, inicio planeado" }, { codigo: "E7", texto: "sin etiqueta de líder válida (Equipo Datos)" }], tasks: [{ id: 4202, titulo: "Sin sprint - Datos" }] }] }]);
    expect(r.personas.find((p) => p.persona.nombre === "Responsable Demo")?.sinTareas).toMatchObject({ sprint: "Sprint 12" });
    expect(r.lideres).toEqual([expect.objectContaining({ etiqueta: "Equipo Datos", tareas: [{ proyecto: "Proyecto Demo", sprint: "Sprint 12", id: 4201, titulo: "Entrega con evidencia - Datos", persona: "Otra Persona" }] })]);
    // Lecturas en lote: WIQL de etiquetas, de proyectos, del sprint y sin sprint; comentarios solo de las entregadas.
    expect(az.requests.filter((q) => q.path.endsWith("/wiql")).length).toBe(4);
    expect(az.requests.filter((q) => /\/comments$/.test(q.path)).map((q) => q.path.split("/").at(-2))).toEqual(["4101", "4201"]);

    // Un líder: solo su etiqueta y su lista; sin el equipo de Azure.
    const solo = await readTeamReview({ organizationUrl: DEMO_ORG, auth: { pat: "doble" }, fetchImpl: az.fetch, todayYmd: "2026-11-27", leaderTags: ["Equipo Datos", "Otro Líder"], onlyTag: "Equipo Datos", exclude: ["otra.persona@ejemplo.com"] });
    expect(solo.personas.map((p) => p.persona.nombre)).toEqual(["Persona Demo"]);
    expect(solo.lideres.map((l) => l.etiqueta)).toEqual(["Equipo Datos"]);
  });

  it("una revisión pasada consulta Azure como estaba (ASOF), sin comentarios posteriores; sin sprint solo lo cambiado en el sprint", async () => {
    const az = world();
    const base = az.items.get(4202)!;
    // Una Task vieja olvidada en la raíz de otro proyecto no es trabajo del sprint: no sale.
    az.items.set(4203, { id: 4203, rev: 1, fields: { ...base.fields, "System.Title": "Vieja sin sprint", "System.ChangedDate": "2026-09-24T15:30:30Z" }, relations: [] });
    az.comments.set(4101, [{ text: "Artefactos: tablero publicado", createdDate: "2026-11-28T15:00:00Z" }]);
    const asOf = "2026-11-28T04:59:59.000Z";
    const r = await readTeamReview({ organizationUrl: DEMO_ORG, auth: { pat: "doble" }, fetchImpl: az.fetch, todayYmd: "2026-11-27", leaderTags: ["Equipo Datos"], asOf });
    const wiql = az.requests.filter((q) => q.path.endsWith("/wiql")).map((q) => String((q.body as { query: string }).query));
    expect(wiql.every((q) => q.endsWith(`ASOF '${asOf}'`))).toBe(true);
    expect(az.requests.filter((q) => q.path.endsWith("/workitemsbatch")).every((q) => (q.body as { asOf?: string }).asOf === asOf)).toBe(true);
    const demo = r.personas.find((p) => p.persona.nombre === "Persona Demo")!;
    // El comentario con la evidencia se escribió después del corte: E1 sigue.
    expect(demo.sprints[0].entregadas[0].problemas.map((x) => x.codigo)).toEqual(["E1", "E5"]);
    expect(demo.sinSprint.flatMap((p) => p.grupos.flatMap((g) => g.tasks.map((t) => t.id)))).toEqual([4202]);
  });

  it("caché corta: la segunda lectura en minutos no vuelve a Azure; --fresh sí", async () => {
    const dataDir = await tempDir("linky-revision-");
    let reads = 0;
    const read = async () => {
      reads++;
      return exampleReview();
    };
    const input = { organizationUrl: DEMO_ORG, auth: { pat: "doble" }, todayYmd: "2026-12-17", leaderTags: LIDERES, dataDir, now: 1_000_000 };
    await cachedTeamReview(input, read);
    const again = await cachedTeamReview({ ...input, now: 1_000_000 + 60_000 }, read);
    expect(reads).toBe(1);
    expect(again.cache).toBeTruthy();
    await cachedTeamReview({ ...input, now: 1_000_000 + 60_000, force: true }, read);
    await cachedTeamReview({ ...input, now: 1_000_000 + 10 * 60_000 }, read);
    expect(reads).toBe(3);
  });
});
