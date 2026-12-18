/**
 * Reglas del área al escribir (validación preventiva en los previews) y su informe de cumplimiento por regla.
 * Todo contra el doble HTTP de Azure: sin red ni PAT reales.
 */
import { describe, expect, it } from "vitest";
import { previewDayChanges } from "../agent/lib/apply/preview.js";
import { createMockAzureClient } from "../agent/lib/azure/client.js";
import { createFakeAzure, DEMO_ITERATIONS, DEMO_ORG, type FakeAzure } from "../agent/lib/azure/fakeHttp.js";
import { AREA_RULES, checkSprintRules, evaluateSprintRules, type SprintFinding } from "../agent/lib/azure/sprintRules.js";
import type { SprintTask } from "../agent/lib/azure/sprint.js";
import { applyTargetPreview, previewTargetFix } from "../agent/lib/azure/targetBatch.js";
import { applyTaskPreview, previewTaskCreate, previewTaskUpdate, type TaskContext, type TaskPreview } from "../agent/lib/azure/tasks.js";
import { buildRulesReport } from "../agent/lib/report/rules.js";
import { createEmptyProfile, defaultEvidence } from "../agent/lib/profile/store.js";
import type { DayActivity, ProcessMeta } from "../agent/lib/types.js";
import { tempDir } from "./support/tempDir.js";

const TARGET = "Microsoft.VSTS.Scheduling.TargetDate";
const START = "Microsoft.VSTS.Scheduling.StartDate";
const DELIVERY = "Custom.FechadeEntregaReal";
const STYLE = { title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo", approvedAt: "x" };
const auth = { pat: "doble" };
const create = { parentId: 4100, title: "Publicar indicadores por canal - Datos", description: "Se publicaron los indicadores de solicitudes por canal.", estimate: 2 };

async function setup(az: FakeAzure = createFakeAzure()) {
  const dir = await tempDir("linky-reglas-");
  const ctx: TaskContext = { organizationUrl: DEMO_ORG, auth, fetchImpl: az.fetch, style: STYLE, profile: null, evidencePolicy: defaultEvidence(), dateYmd: "2026-11-24", todayYmd: "2026-11-27" };
  const apply = (p: TaskPreview) => applyTaskPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir });
  return { az, dir, ctx, apply };
}

const patchPaths = (az: FakeAzure, id: number) =>
  az
    .writes()
    .filter((w) => w.method === "PATCH" && w.path.endsWith(`/workitems/${id}`))
    .map((w) => (w.body as Array<{ path: string }>).map((x) => x.path));

describe("crear una Task: reglas del área antes de aplicar", () => {
  it("MISMO_DIA bloquea inicio y entrega planeada en días distintos, con el arreglo exacto, y no escribe", async () => {
    const { ctx, az } = await setup();
    const p = await previewTaskCreate({ ...create, startDate: "2026-11-25", targetDate: "2026-11-30" }, ctx);
    expect(p.blockers).toEqual([
      "Regla del área MISMO_DIA: el inicio (2026-11-25) y la entrega planeada (2026-11-30) quedarían en días distintos. Arreglo: el mismo día en los dos: --start-date 2026-11-30 --target 2026-11-30, o --start-date 2026-11-25 sin --target.",
    ]);
    await expect(applyTaskPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch })).rejects.toThrow(/bloqueos/);
    expect(az.writes()).toEqual([]);
    const same = await previewTaskCreate({ ...create, startDate: "2026-11-30", targetDate: "2026-11-30" }, ctx);
    expect(same.blockers).toEqual([]);
  });

  it("TARGET_SPRINT bloquea una entrega planeada fuera del sprint de la HU y propone el sprint de ese día", async () => {
    const az = createFakeAzure({ iterations: [...DEMO_ITERATIONS, { name: "Sprint 13", start: "2026-12-07", finish: "2026-12-18" }] });
    const { ctx } = await setup(az);
    const p = await previewTaskCreate({ ...create, targetDate: "2026-12-09" }, ctx);
    const text = p.blockers.join("\n");
    expect(text).toMatch(/^Regla del área TARGET_SPRINT: La Task: la entrega planeada \(2026-12-09\) queda fuera de su sprint Sprint 12 \(2026-11-16 a 2026-12-04\)/);
    expect(text).toContain("elige un día hábil entre 2026-11-16 y 2026-12-04 (--target <YYYY-MM-DD>)");
    expect(text).toContain('o deja 2026-12-09 y pon la Task en Sprint 13 (--field "System.IterationPath=Proyecto Demo\\Sprint 13"');
    // Con la iteración de ese día, cumple.
    const ok = await previewTaskCreate({ ...create, targetDate: "2026-12-09", fields: { "System.IterationPath": "Proyecto Demo\\Sprint 13" } }, ctx);
    expect(ok.blockers).toEqual([]);
    expect(ok.fields).toMatchObject({ [START]: "2026-12-09T12:00:00.000Z", [TARGET]: "2026-12-09T22:00:00.000Z" });
  });

  it("CECO: una HU padre con dos códigos seguidos avisa con el título corregido, sin bloquear la Task", async () => {
    const { ctx, az } = await setup();
    az.items.get(4100)!.fields["System.Title"] = "HU_080_ID_242_242_TABLERO SOLICITUDES";
    const p = await previewTaskCreate(create, ctx);
    expect(p.blockers).toEqual([]);
    const aviso = p.avisos.find((a) => a.startsWith("Regla del área CECO"));
    expect(aviso).toMatch(/HU padre #4100 «HU_080_ID_242_242_TABLERO SOLICITUDES» tiene el código mal formado \(Dos códigos seguidos \(242 y 242\)/);
    expect(aviso).toContain("título corregido «HU_080_ID_242_TABLERO SOLICITUDES»");
    // Una HU bien formada o de un equipo que no usa el formato HU_ no genera aviso.
    az.items.get(4100)!.fields["System.Title"] = "HU_080_ID_242_TABLERO SOLICITUDES";
    expect((await previewTaskCreate(create, ctx)).avisos.join()).not.toMatch(/CECO/);
  });
});

describe("avanzar o planear una Task: reglas del área antes de aplicar", () => {
  it("--target mueve el inicio al mismo día y lo escribe junto", async () => {
    const { ctx, az, apply } = await setup();
    const p = await previewTaskUpdate({ id: 4103, targetDate: "2026-11-30" }, ctx);
    expect(p.blockers).toEqual([]);
    expect(p.campos.find((c) => c.referencia === START)).toMatchObject({ valor: "2026-11-21 → 2026-11-30", origen: "mismo día de la entrega planeada (regla del área)" });
    await apply(p);
    expect(patchPaths(az, 4103)).toEqual([["/rev", `/fields/${TARGET}`, `/fields/${START}`]]);
    expect(az.items.get(4103)?.fields).toMatchObject({ [TARGET]: "2026-11-30T22:00:00.000Z", [START]: "2026-11-30T12:00:00.000Z" });
  });

  it("TARGET_SPRINT bloquea una entrega planeada fuera del sprint, indicada o completada por Linky", async () => {
    const { ctx, az } = await setup();
    const p = await previewTaskUpdate({ id: 4103, targetDate: "2026-12-10" }, ctx);
    expect(p.blockers.join()).toMatch(/^Regla del área TARGET_SPRINT: #4103: la entrega planeada \(2026-12-10\) queda fuera de su sprint Sprint 12.*Arreglo: elige un día hábil entre 2026-11-16 y 2026-12-04 \(--target <YYYY-MM-DD>\)\.$/);
    // Empezó antes del sprint y no tiene entrega planeada: al avanzarla, la que se completaría queda fuera.
    az.items.get(4102)!.fields[START] = "2026-11-10T12:00:00Z";
    const q = await previewTaskUpdate({ id: 4102, state: "entregado", completed: 6 }, ctx);
    expect(q.blockers.join()).toMatch(/TARGET_SPRINT: #4102: la entrega planeada \(2026-11-10\) queda fuera de su sprint/);
    const fixed = await previewTaskUpdate({ id: 4102, state: "entregado", completed: 6, targetDate: "2026-11-24" }, ctx);
    expect(fixed.blockers).toEqual([]);
    expect(fixed.fields).toMatchObject({ [TARGET]: "2026-11-24T22:00:00.000Z", [START]: "2026-11-24T12:00:00.000Z", [DELIVERY]: "2026-11-24T22:00:00.000Z" });
  });

  it("avisa lo que la Task ya rompe y el cambio no toca: días distintos y entrega sin fecha real", async () => {
    const { ctx, az } = await setup();
    az.items.get(4102)!.fields[TARGET] = "2026-11-25T22:00:00Z";
    const p = await previewTaskUpdate({ id: 4102, addHours: 1 }, ctx);
    expect(p.blockers).toEqual([]);
    expect(p.avisos.join("\n")).toMatch(/Regla del área MISMO_DIA: #4102 tiene el inicio \(2026-11-19\) y la entrega planeada \(2026-11-25\) en días distintos\. Arreglo: --target 2026-11-25 en este preview/);
    // El arreglo propuesto: la entrega no cambia y el inicio pasa a ese día.
    const fix = await previewTaskUpdate({ id: 4102, targetDate: "2026-11-25" }, ctx);
    expect(fix.campos.map((c) => [c.referencia, c.valor])).toEqual([[START, "2026-11-19 → 2026-11-25"]]);
    expect(fix.avisos.join()).not.toMatch(/MISMO_DIA/);

    delete az.items.get(4101)!.fields[DELIVERY];
    const q = await previewTaskUpdate({ id: 4101, addHours: 1 }, ctx);
    expect(q.avisos.join("\n")).toMatch(/Regla del área E2: #4101 está Entregado sin Fecha de Entrega Real: el área no la deja cerrar y no cuenta esa entrega \(E8\)\. Arreglo: --delivery-date <YYYY-MM-DD>/);
    const r = await previewTaskUpdate({ id: 4101, addHours: 1, deliveryDate: "2026-11-18" }, ctx);
    expect(r.avisos.join()).not.toMatch(/Regla del área E2/);
    expect(r.fields[DELIVERY]).toBe("2026-11-18T22:00:00.000Z");
  });
});

describe("azure task target --sprint: inicio y entrega planeada el mismo día", () => {
  it("alinea el inicio de una Task que ya tiene entrega planeada y omite con aviso un día por defecto fuera del sprint", async () => {
    const { az, dir } = await setup();
    az.items.get(4102)!.fields[TARGET] = "2026-11-25T22:00:00Z"; // inicio 19, entrega 25
    az.items.get(4103)!.fields[START] = "2026-11-10T12:00:00Z"; // empezó antes del sprint, sin entrega planeada
    const p = await previewTargetFix({ organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch });
    expect(p.blockers).toEqual([]);
    const c4102 = p.changes.find((c) => c.id === 4102)!;
    expect(c4102).toMatchObject({ antes: "2026-11-25", despues: "2026-11-25", origen: "ya planeada", inicioAntes: "2026-11-19", inicioDespues: "2026-11-25" });
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/#4102 «.*» \(En Curso\): entrega 2026-11-25 sin cambio; inicio 2026-11-19 → 2026-11-25/);
    expect(p.changes.map((c) => c.id)).not.toContain(4103);
    expect(p.avisos.join("\n")).toMatch(/Regla del área TARGET_SPRINT: #4103 empezó el 2026-11-10, fuera del sprint Sprint 12.*Arreglo: indica el día con --set 4103=<YYYY-MM-DD entre 2026-11-16 y 2026-12-04>/);

    const r = await applyTargetPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir });
    expect(r.ok).toBe(true);
    expect(r.resultados.find((x) => x.id === 4102)?.detalle).toBe("Start Date 2026-11-19 → 2026-11-25");
    expect(patchPaths(az, 4102)).toEqual([["/rev", `/fields/${START}`]]);
    expect(az.items.get(4102)?.fields[TARGET]).toBe("2026-11-25T22:00:00Z");
  });
});

describe("reglas del área sobre el sprint: MISMO_DIA, TARGET_SPRINT y E2", () => {
  const sprint = { project: "P", name: "S", path: "P\\S", start: "2026-11-16", finish: "2026-11-27" };
  const task = (id: number, over: Partial<SprintTask>): SprintTask => ({ id, rev: 1, title: "t", state: "En Curso", category: "InProgress", project: "P", iteration: "P\\S", url: "", ...over });

  it("detecta cada una con su arreglo; las cerradas no cuentan y sin el campo de entrega real no se exige", () => {
    const tasks = [
      task(1, { start: "2026-11-18", target: "2026-11-20" }),
      task(2, { start: "2026-11-21", target: "2026-11-21" }), // sábado
      task(3, { start: "2026-11-30", target: "2026-11-30" }), // fuera del sprint
      task(4, { state: "Entregado", category: "Resolved", start: "2026-11-17", target: "2026-11-17", completedWork: 2 }), // sin entrega real
      task(5, { state: "Cerrado", category: "Completed", start: "2026-11-16", target: "2026-11-30" }),
    ];
    const by = (f: SprintFinding[]) => Object.fromEntries(f.map((x) => [x.codigo, x]));
    const all = by(evaluateSprintRules({ todayYmd: "2026-11-19", snapshot: { sprint, tasks } }));
    expect(all.MISMO_DIA).toMatchObject({ tasks: [1], mensaje: "MISMO_DIA: inicio y entrega planeada en días distintos (1 tarea): #1 (inicio 18-11, entrega 20-11)." });
    expect(all.MISMO_DIA.arreglo).toMatch(/azure task target --sprint/);
    expect(all.TARGET_SPRINT).toMatchObject({ tasks: [2, 3] });
    expect(all.TARGET_SPRINT.mensaje).toBe("TARGET_SPRINT: entrega planeada fuera del sprint (16-11 a 27-11) o en día no hábil (2 tareas): #2 (21-11, día no hábil), #3 (30-11, fuera del sprint).");
    expect(all.TARGET_SPRINT.arreglo).toMatch(/--set <id>=<YYYY-MM-DD>/);
    expect(all.E2).toMatchObject({ tasks: [4], mensaje: "Tareas entregadas que no se pueden cerrar — E2: falta entrega real u horas reales (1 tarea): #4 (falta entrega real)." });
    expect(all.E2.arreglo).toMatch(/--delivery-date <YYYY-MM-DD>/);
    expect(by(evaluateSprintRules({ todayYmd: "2026-11-19", snapshot: { sprint, tasks, deliveryField: false } })).E2).toBeUndefined();
  });
});

describe("informe de cumplimiento por regla", () => {
  it("cada regla del área con su estado, lo afectado y el arreglo, desde el sprint de ejemplo", async () => {
    const az = createFakeAzure();
    const sr = await checkSprintRules({ organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch });
    const r = buildRulesReport({ hallazgos: sr.hallazgos, sprints: sr.sprints, ceco: [], sinEvaluar: sr.sinEvaluar });
    expect(r.reglas.map((x) => x.codigo)).toEqual(AREA_RULES.map((x) => x.codigo));
    expect(Object.fromEntries(r.reglas.map((x) => [x.codigo, x.estado]))).toEqual({
      E1: "no cumple",
      E2: "cumple",
      E5: "no cumple",
      E7: "no aplica",
      E8: "no cumple",
      E10: "cumple",
      A1: "cumple",
      A3: "no cumple",
      A4: "no cumple",
      A5: "cumple",
      A7: "no cumple",
      A8: "cumple",
      MISMO_DIA: "cumple",
      TARGET_SPRINT: "cumple",
      CECO: "cumple",
    });
    expect(r.resumen).toEqual({ cumple: 8, "no cumple": 6, "no aplica": 1, "sin leer": 0 });
    expect(r.reglas.find((x) => x.codigo === "E7")?.nota).toMatch(/--leader-tags/);
    expect(r.cumpleTodo).toBe(false);
    const e5 = r.reglas.find((x) => x.codigo === "E5")!;
    expect(e5).toMatchObject({ nivel: "alta", hallazgos: [{ sprint: "Sprint 12 (Proyecto Demo)", tasks: [4101] }] });
    expect(e5.arreglo).toMatch(/azure task target --sprint/);
    expect(r.reglas.find((x) => x.codigo === "A7")!.hallazgos[0].dias).toEqual(["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  });

  it("sin el campo de entrega real, A5 no aplica; una fuente que no carga queda «sin leer» y no cuenta como cumplida", () => {
    const ceco = [{ codigo: "CECO" as const, nivel: "media" as const, mensaje: "HU con código mal formado…", hus: [{ id: 7, titulo: "HU_1_ID_242_242_X", problemas: ["Dos códigos"], tituloCorregido: "HU_1_ID_242_X" }], arreglo: "azure ceco" }];
    const a = buildRulesReport({ hallazgos: [], sprints: [{ entregaReal: false }], ceco });
    expect(a.reglas.find((x) => x.codigo === "A5")).toMatchObject({ estado: "no aplica" });
    expect(a.reglas.find((x) => x.codigo === "E2")?.nota).toMatch(/solo se revisan las horas reales/);
    expect(a.reglas.find((x) => x.codigo === "CECO")).toMatchObject({ estado: "no cumple", hallazgos: [{ hus: [{ id: 7, tituloCorregido: "HU_1_ID_242_X" }] }], arreglo: "azure ceco" });
    expect(a.reglas.find((x) => x.codigo === "E5")?.estado).toBe("cumple");

    const b = buildRulesReport({ hallazgos: [], sprints: null, ceco: null, errores: { sprint: "401", ceco: "sin red" } });
    // A8 (Tasks sin sprint) se lee aparte del sprint.
    expect(b.reglas.filter((x) => x.codigo !== "A8").every((x) => x.estado === "sin leer")).toBe(true);
    expect(b.reglas.find((x) => x.codigo === "E5")?.nota).toBe("401");
    expect(b.cumpleTodo).toBe(false);
  });
});

describe("plan del día: reglas del área al crear y entregar", () => {
  function processWithDates(): Record<string, ProcessMeta> {
    const types = structuredClone(createMockAzureClient().state.types);
    for (const ref of [START, TARGET]) types.Task.fields.push({ referenceName: ref, name: ref.split(".").pop()!, type: "dateTime", required: false, readOnly: false });
    return types;
  }
  const profileFor = (types: Record<string, ProcessMeta>) =>
    createEmptyProfile({
      azure: { organizationUrl: "https://dev.azure.com/EjemploOrg", project: "Proyecto Demo", defaultTags: [] },
      workContext: { occupation: "Analista de datos", projectContext: "Tableros" },
      responsibility: { assignedDisplayName: "Jonathan Contreras" },
      processCache: types,
    });
  const act = (over: Partial<DayActivity>): DayActivity => ({
    id: "a1",
    kind: "done",
    title: "Publicar tablero - Datos",
    shortDescription: "Se publicó el tablero.",
    workItemType: "Task",
    evidenceLinks: [],
    evidenceImages: [],
    meetingOrCallLinks: [],
    ...over,
  });

  it("no crea una Task con inicio y entrega planeada en días distintos; con solo uno, el otro va ese día; avisa del CECO de la HU", async () => {
    const types = processWithDates();
    const { client } = createMockAzureClient({ types });
    const hu = await client.createWorkItem("User Story", [
      { op: "add", path: "/fields/System.Title", value: "HU_080_ID_242_242_TABLERO" },
      { op: "add", path: "/fields/System.TeamProject", value: "Proyecto Demo" },
    ]);
    const plan = (fields: Record<string, unknown>) => ({ date: "2026-11-24", missingQuestions: [], warnings: [], activities: [act({ parentHuId: hu.id, fields })] });
    const split = await previewDayChanges(profileFor(types), plan({ [START]: "2026-11-24T12:00:00Z", [TARGET]: "2026-11-30T22:00:00Z" }), client);
    expect(split.changes).toEqual([]);
    expect(split.humanSummary.join("\n")).toMatch(/No se crea Task "Publicar tablero - Datos": Regla del área MISMO_DIA: el inicio \(2026-11-24\) y la entrega planeada \(2026-11-30\)/);

    const one = await previewDayChanges(profileFor(types), plan({ [TARGET]: "2026-11-26T22:00:00.000Z" }), client);
    const created = one.changes.find((c) => c.op === "create");
    expect(created && "fields" in created ? created.fields : {}).toMatchObject({ [START]: "2026-11-26T12:00:00.000Z", [TARGET]: "2026-11-26T22:00:00.000Z" });
    expect(one.humanSummary.join("\n")).toMatch(/Aviso "Publicar tablero - Datos": Regla del área CECO: la HU padre #\d+ «HU_080_ID_242_242_TABLERO»/);
  });

  it("al entregar una Task registra su fecha de entrega real y completa la entrega planeada con el inicio", async () => {
    const types = processWithDates();
    const { client } = createMockAzureClient({ types });
    const task = await client.createWorkItem("Task", [
      { op: "add", path: "/fields/System.Title", value: "Construir consulta - Datos" },
      { op: "add", path: "/fields/System.State", value: "In Progress" },
    ]);
    const plan = { date: "2026-11-24", missingQuestions: [], warnings: [], activities: [act({ workItemId: task.id, stateOnly: true })] };
    const p = await previewDayChanges(profileFor(types), plan, client, { intents: { a1: "entregado" } });
    const update = p.changes.find((c) => c.op === "update");
    expect(update && "fields" in update ? update.fields : {}).toEqual({
      [TARGET]: "2026-11-24T22:00:00.000Z",
      [START]: "2026-11-24T12:00:00.000Z",
      [DELIVERY]: "2026-11-24T22:00:00.000Z",
    });
    expect(p.changes.map((c) => c.op)).toEqual(["update", "transition"]);
    expect(p.humanSummary.join("\n")).toMatch(/al entregarla se registra Fecha de Entrega Real 2026-11-24/);

    // Con la política de entrega del líder, la fecha de entrega real no se escribe.
    const byLeader = { ...profileFor(types), taskDelivery: "leader_or_third_party" as const };
    const q = await previewDayChanges(byLeader, plan, client, { intents: { a1: "entregado" } });
    const u = q.changes.find((c) => c.op === "update");
    expect(u && "fields" in u ? Object.keys(u.fields) : []).not.toContain(DELIVERY);
  });
});
