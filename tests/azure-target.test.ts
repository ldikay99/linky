import { describe, expect, it } from "vitest";
import { createFakeAzure, DEMO_ORG, type FakeAzure } from "../agent/lib/azure/fakeHttp.js";
import { checkSprintRules, evaluateSprintRules } from "../agent/lib/azure/sprintRules.js";
import { applyTargetPreview, hashTargetPreview, parseTargetSet, previewTargetFix } from "../agent/lib/azure/targetBatch.js";
import { applyTaskPreview, previewTaskCreate, previewTaskUpdate, type TaskContext, type TaskPreview } from "../agent/lib/azure/tasks.js";
import { buildAlerts } from "../agent/lib/alerts/alerts.js";
import { defaultEvidence } from "../agent/lib/profile/store.js";
import { tempDir } from "./support/tempDir.js";

const STYLE = { title: "<Verbo> <objeto> - <frente>", description: "Qué se hizo.", mention: "Responsable Demo", approvedAt: "x" };
const TARGET = "Microsoft.VSTS.Scheduling.TargetDate";
const START = "Microsoft.VSTS.Scheduling.StartDate";
const auth = { pat: "doble" };

async function setup(az: FakeAzure = createFakeAzure(), over: Partial<TaskContext> = {}) {
  const dir = await tempDir("linky-target-");
  const ctx: TaskContext = {
    organizationUrl: DEMO_ORG,
    auth,
    fetchImpl: az.fetch,
    style: STYLE,
    profile: null,
    evidencePolicy: defaultEvidence(),
    dateYmd: "2026-11-24",
    todayYmd: "2026-11-27",
    ...over,
  };
  const apply = (p: TaskPreview) => applyTaskPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir });
  return { az, dir, ctx, apply };
}

const patchValue = (body: unknown, ref: string) => (body as Array<{ path: string; value: unknown }>).find((p) => p.path === `/fields/${ref}`)?.value;
const create = { parentId: 4100, title: "Publicar indicadores por canal - Datos", description: "Se publicaron los indicadores de solicitudes por canal." };

describe("crear Task: Target Date siempre", () => {
  it("por defecto, el día de inicio a las 17:00 de Colombia (22:00Z), y la vista previa la muestra", async () => {
    const { ctx, az, apply } = await setup();
    const p = await previewTaskCreate({ ...create, estimate: 2 }, ctx);
    expect(p.blockers).toEqual([]);
    expect(p.fields[TARGET]).toBe("2026-11-24T22:00:00.000Z");
    expect(p.campos.find((c) => c.referencia === TARGET)).toMatchObject({ campo: "Target Date", valor: "2026-11-24" });
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/Target Date: 2026-11-24/);
    expect(p.avisos.join("\n")).not.toMatch(/Target Date|fin de semana|festivo/);
    await apply(p);
    const body = az.writes().find((w) => /workitems\/\$Task$/.test(w.path))!.body;
    expect(patchValue(body, TARGET)).toBe("2026-11-24T22:00:00.000Z");
  });

  it("sigue la Start Date indicada o la fecha --target de la persona", async () => {
    const { ctx } = await setup();
    const a = await previewTaskCreate({ ...create, estimate: 2, startDate: "2026-11-25" }, ctx);
    expect(a.fields[TARGET]).toBe("2026-11-25T22:00:00.000Z");
    // Solo --target: la Task empieza ese mismo día (regla del área).
    const b = await previewTaskCreate({ ...create, estimate: 2, targetDate: "2026-11-30" }, ctx);
    expect(b.blockers).toEqual([]);
    expect(b.fields[TARGET]).toBe("2026-11-30T22:00:00.000Z");
    expect(b.fields[START]).toBe("2026-11-30T12:00:00.000Z");
    expect(b.campos.find((c) => c.referencia === TARGET)?.origen).toBe("indicado");
    expect(b.campos.find((c) => c.referencia === START)?.origen).toBe("mismo día de la entrega planeada");
    const bad = await previewTaskCreate({ ...create, estimate: 2, targetDate: "30-11" }, ctx);
    expect(bad.blockers.join()).toMatch(/YYYY-MM-DD/);
  });

  it("avisa si el inicio o la entrega caen en fin de semana o festivo", async () => {
    const { ctx } = await setup();
    const sat = await previewTaskCreate({ ...create, estimate: 2, startDate: "2026-11-21" }, ctx);
    expect(sat.avisos.join("\n")).toMatch(/fecha de inicio \(2026-11-21\) cae en fin de semana/i);
    expect(sat.avisos.join("\n")).toMatch(/entrega planeada \(2026-11-21\) cae en fin de semana/i);
    const hol = await previewTaskCreate({ ...create, estimate: 2, targetDate: "2026-11-16" }, ctx);
    expect(hol.blockers).toEqual([]);
    expect(hol.avisos.join("\n")).toMatch(/entrega planeada \(2026-11-16\) es festivo en Colombia/);
  });
});

describe("avanzar o entregar una Task sin Target Date", () => {
  it("lo dice en la vista previa y la entrega la completa con su Start Date", async () => {
    const { ctx, az, apply } = await setup();
    const p = await previewTaskUpdate({ id: 4101, state: "En Curso" }, ctx);
    expect(p.avisos.join("\n")).toMatch(/#4101 no tiene Target Date.*Se completa con 2026-11-17/);
    // 4101 ya está entregada: llevarla a entregado de nuevo no cambia el estado, pero otra Task sí:
    const q = await previewTaskUpdate({ id: 4102, state: "entregado", completed: 6 }, ctx);
    expect(q.blockers).toEqual([]);
    expect(q.campos.find((c) => c.referencia === TARGET)).toMatchObject({ valor: "(vacío) → 2026-11-19", origen: "día de inicio, 17:00" });
    expect(q.avisos.join("\n")).toMatch(/sin ella el área no puede cerrarla/);
    await apply(q);
    expect(az.items.get(4102)?.fields[TARGET]).toBe("2026-11-19T22:00:00.000Z");
    expect(az.items.get(4102)?.fields["System.State"]).toBe("Entregado");
  });

  it("usa --target si la persona lo indica y no toca una que ya existe", async () => {
    const { ctx, az, apply } = await setup();
    const a = await previewTaskUpdate({ id: 4103, state: "en_curso", targetDate: "2026-11-30" }, ctx);
    expect(a.fields[TARGET]).toBe("2026-11-30T22:00:00.000Z");
    await apply(a);
    const b = await previewTaskUpdate({ id: 4103, state: "Entregado", completed: 3 }, ctx);
    expect(b.fields[TARGET]).toBeUndefined();
    expect(az.items.get(4103)?.fields[TARGET]).toBe("2026-11-30T22:00:00.000Z");
  });
});

describe("reglas del área sobre el sprint (E5, A4, E8, A7)", () => {
  it("con el sprint de ejemplo y festivos: mismos códigos y textos, con su arreglo", async () => {
    const { az } = await setup();
    const r = await checkSprintRules({ organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch });
    expect(r.sprints).toEqual([{ proyecto: "Proyecto Demo", sprint: "Sprint 12", inicio: "2026-11-16", fin: "2026-12-04", tasks: 3, entregaReal: true }]);
    const by = Object.fromEntries(r.hallazgos.map((h) => [h.codigo, h]));
    expect(Object.keys(by).sort()).toEqual(["A3", "A4", "A7", "E1", "E5", "E8"]);
    expect(by.E5.mensaje).toBe("Tareas entregadas que no se pueden cerrar — E5: sin entrega planeada (1 tarea): #4101.");
    expect(by.E5.tasks).toEqual([4101]);
    expect(by.A4.mensaje).toBe("Alertas en tareas en Planeación o En Curso — A4: falta entrega planeada o inicio planeado (2 tareas): #4102 (falta entrega planeada), #4103 (falta entrega planeada).");
    expect(by.A3.mensaje).toBe("Alertas en tareas en Planeación o En Curso — A3: inicio planeado ya pasado y siguen en planeación (1 tarea): #4103 (inicio planeado 2026-11-21 ya pasó y sigue en planeación).");
    expect(by.E1.mensaje).toBe("Tareas entregadas que no se pueden cerrar — E1: sin evidencia (1 tarea): #4101 (sin comentarios con enlace, imagen ni línea Artefactos).");
    // El 16-11 es festivo (Independencia de Cartagena trasladada): no cuenta. Solo hubo entrega el 18-11.
    expect(by.E8.mensaje).toBe("E8: días hábiles sin ninguna entrega: 17-11, 19-11, 20-11, 23-11, 24-11, 25-11, 26-11");
    expect(by.A7.mensaje).toBe("A7: días hábiles que faltan del sprint sin ninguna tarea planeada (Target Date): 27-11, 30-11, 01-12, 02-12, 03-12, 04-12");
    for (const h of r.hallazgos) expect(h.arreglo.length).toBeGreaterThan(20);
    expect(by.E5.arreglo).toMatch(/azure task target --sprint/);
    expect(by.A7.arreglo).toMatch(/--target <YYYY-MM-DD>/);
  });

  it("los festivos no cuentan como días hábiles que faltan (8 de diciembre) ni un día con Target Date", async () => {
    const az = createFakeAzure({ iterations: [{ name: "Sprint 13", start: "2026-12-01", finish: "2026-12-11" }] });
    az.items.set(5001, {
      id: 5001,
      rev: 1,
      fields: {
        "System.WorkItemType": "Task",
        "System.TeamProject": "Proyecto Demo",
        "System.IterationPath": "Proyecto Demo\\Sprint 13",
        "System.Title": "Planeada",
        "System.AssignedTo": "persona.demo@ejemplo.com",
        "System.State": "En Planeación",
        [START]: "2026-12-02T12:00:00Z",
        [TARGET]: "2026-12-02T22:00:00Z",
      },
    });
    const r = await checkSprintRules({ organizationUrl: DEMO_ORG, auth, todayYmd: "2026-12-01", fetchImpl: az.fetch });
    expect(r.hallazgos.map((h) => h.codigo)).toEqual(["A7"]);
    expect(r.hallazgos[0].dias).toEqual(["2026-12-01", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(r.hallazgos[0].dias).not.toContain("2026-12-08");
  });

  it("un sprint al día no reporta nada y un sprint ya pasado no pide planear", () => {
    const sprint = { project: "P", name: "S", path: "P\\S", start: "2026-11-17", finish: "2026-11-19" };
    const task = (id: number, delivered: string, target: string) => ({ id, rev: 1, title: "t", state: "Entregado", category: "Resolved", project: "P", iteration: "P\\S", start: delivered, target, delivered, completedWork: 2, url: "" });
    const snapshot = { sprint, tasks: [task(1, "2026-11-17", "2026-11-17"), task(2, "2026-11-18", "2026-11-18"), task(3, "2026-11-19", "2026-11-19")] };
    expect(evaluateSprintRules({ todayYmd: "2026-11-19", snapshot })).toEqual([]);
    // Un día de más sin entrega real: el 19 todavía no pasó el día, así que no es E8; el 18 sí.
    expect(evaluateSprintRules({ todayYmd: "2026-11-19", snapshot: { sprint, tasks: [task(1, "2026-11-17", "2026-11-17"), { ...task(3, "2026-11-19", "2026-11-19") }] } }).map((f) => f.dias)).toEqual([["2026-11-18"]]);
  });

  it("alerts: cada hallazgo sale como aviso con su arreglo", async () => {
    const { az } = await setup();
    const r = await checkSprintRules({ organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch });
    const alerts = buildAlerts({ todayYmd: "2026-11-27", nowHHmm: "10:00", laborableHoy: true, pats: [], tareasEnCurso: [], reglasSprint: r.hallazgos });
    expect(alerts.filter((a) => a.area === "azure").map((a) => a.mensaje.match(/\b[EA]\d+\b/)?.[0]).sort()).toEqual(["A3", "A4", "A7", "E1", "E5", "E8"]);
    expect(alerts.find((a) => /E5:/.test(a.mensaje))).toMatchObject({ nivel: "alta", accion: expect.stringMatching(/azure task target --sprint/) });
  });
});

describe("azure task target --sprint: arreglo en lote con aprobación", () => {
  it("preview con el día de inicio por defecto y --set; apply con huella; no repite", async () => {
    const { az, dir } = await setup();
    const base = { organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch };
    const p = await previewTargetFix({ ...base, set: { 4103: "2026-11-30" } });
    expect(p.blockers).toEqual([]);
    expect(p.changes.map((c) => [c.id, c.antes, c.despues, c.origen])).toEqual([
      [4101, null, "2026-11-17", "día de inicio, 17:00"],
      [4102, null, "2026-11-19", "día de inicio, 17:00"],
      [4103, null, "2026-11-30", "indicado"],
    ]);
    expect(p.mostrarAlUsuario.join("\n")).toMatch(/#4102 «Construir consulta.*\(vacía\) → 2026-11-19/);
    expect(az.writes()).toHaveLength(0); // el preview no escribe

    // Sin aprobación, con otra huella o con el preview alterado: no escribe nada.
    await expect(applyTargetPreview(p, { approved: false, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir })).rejects.toThrow(/sin aprobación/);
    await expect(applyTargetPreview(p, { approved: true, snapshot: "otra" }, { auth, fetchImpl: az.fetch, dataDir: dir })).rejects.toThrow(/huella/);
    const tampered = { ...p, changes: p.changes.map((c) => ({ ...c, despues: "2026-12-04" })) };
    await expect(applyTargetPreview(tampered, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir })).rejects.toThrow(/cambió después/);
    expect(az.writes()).toHaveLength(0);

    const r = await applyTargetPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir });
    expect(r.ok).toBe(true);
    // La entrega de #4103 se movió al 30: su inicio va con ella (regla del área: el mismo día).
    expect(az.writes().map((w) => (w.body as Array<{ path: string; value: unknown }>).map((x) => x.path))).toEqual([
      ["/rev", `/fields/${TARGET}`],
      ["/rev", `/fields/${TARGET}`],
      ["/rev", `/fields/${TARGET}`, `/fields/${START}`],
    ]);
    expect(az.items.get(4103)?.fields[START]).toBe("2026-11-30T12:00:00.000Z");
    expect(az.items.get(4101)?.fields[TARGET]).toBe("2026-11-17T22:00:00.000Z");
    expect(az.items.get(4103)?.fields[TARGET]).toBe("2026-11-30T22:00:00.000Z");

    // Repetir el mismo apply no duplica escrituras; un preview nuevo ya no tiene nada que arreglar.
    const again = await applyTargetPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir });
    expect(again.resultados.every((x) => /ya aplicado|cambió desde el preview/.test(x.detalle))).toBe(true);
    expect(az.writes()).toHaveLength(3);
    const after = await previewTargetFix(base);
    expect(after.changes).toEqual([]);
    expect(after.avisos.join()).toMatch(/Nada que arreglar/);
    expect(hashTargetPreview(after)).toBe(after.snapshotHash);

    // Y con el lote hecho las reglas E5 y A4 desaparecen; la #4102 (entrega el 19, sigue en curso) queda vencida (A1).
    const rules = await checkSprintRules({ ...base });
    expect(rules.hallazgos.map((h) => h.codigo)).toEqual(["E1", "A1", "E8", "A7"]);
    expect(rules.hallazgos.find((h) => h.codigo === "A7")!.dias).toEqual(["2026-11-27", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  });

  it("si una Task cambió desde el preview no la pisa; --set inválido o ajeno al sprint bloquea", async () => {
    const { az, dir } = await setup();
    const base = { organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch };
    const p = await previewTargetFix(base);
    az.items.get(4102)!.rev += 1; // alguien la editó
    const r = await applyTargetPreview(p, { approved: true, snapshot: p.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir });
    expect(r.ok).toBe(false);
    expect(r.resultados.find((x) => x.id === 4102)?.detalle).toMatch(/cambió desde el preview/);
    expect(az.items.get(4102)?.fields[TARGET]).toBeUndefined();
    expect(az.items.get(4101)?.fields[TARGET]).toBe("2026-11-17T22:00:00.000Z");

    const { set, errors } = parseTargetSet("4102=2026-02-30,abc,4103=2026-12-01");
    expect(set).toEqual({ 4103: "2026-12-01" });
    expect(errors).toHaveLength(2);
    const bad = await previewTargetFix({ ...base, set: { 9999: "2026-11-30" }, setErrors: errors });
    expect(bad.blockers.join("\n")).toMatch(/Task #9999 no está en el sprint actual/);
    expect(bad.blockers.join("\n")).toMatch(/--set inválido/);
    await expect(applyTargetPreview(bad, { approved: true, snapshot: bad.snapshotHash }, { auth, fetchImpl: az.fetch, dataDir: dir })).rejects.toThrow(/bloqueos/);
  });

  it("avisa de fin de semana y de Tasks sin fecha de inicio; una fecha indicada fuera del sprint bloquea", async () => {
    const { az } = await setup();
    az.items.get(4102)!.fields[START] = undefined;
    const base = { organizationUrl: DEMO_ORG, auth, todayYmd: "2026-11-27", fetchImpl: az.fetch };
    const p = await previewTargetFix({ ...base, set: { 4103: "2026-11-28" } });
    expect(p.blockers).toEqual([]);
    const avisos = p.avisos.join("\n");
    expect(avisos).toMatch(/#4102 no tiene fecha de inicio ni de entrega: indica su fecha con --set 4102=/);
    expect(avisos).toMatch(/entrega de #4103 \(2026-11-28\) cae en fin de semana/);
    const out = await previewTargetFix({ ...base, set: { 4103: "2026-12-12" } });
    expect(out.blockers.join("\n")).toMatch(/^Regla del área TARGET_SPRINT: --set 4103=2026-12-12 queda fuera del sprint Sprint 12 \(2026-11-16 a 2026-12-04\).*Arreglo: un día hábil entre 2026-11-16 y 2026-12-04/);
    expect(out.changes.map((c) => c.id)).not.toContain(4103);
  });
});
