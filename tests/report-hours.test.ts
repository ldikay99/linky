/**
 * Informe de horas del sprint: el cálculo por día (Azure contra Ripor contra la jornada) y la lectura de las horas de
 * Azure por día con un Azure simulado en memoria. Sin red; datos de ejemplo.
 */
import { describe, expect, it } from "vitest";
import { readSprintHours } from "../agent/lib/azure/sprintHours.js";
import { buildHoursReport } from "../agent/lib/report/hours.js";

const ORG = "https://dev.azure.com/EjemploOrg";
const PROJECT = "Proyecto Datos";

// Sprint de ejemplo: lunes 30 de noviembre a viernes 11 de diciembre de 2026. El 8 de diciembre es festivo.
const SPRINT = { start: "2026-11-30", finish: "2026-12-11" };

describe("buildHoursReport: horas del sprint por día", () => {
  const report = buildHoursReport({
    ...SPRINT,
    todayYmd: "2026-12-10",
    azureByDay: { "2026-11-30": 8.5, "2026-12-01": 8.5, "2026-12-02": 8.5, "2026-12-04": 8, "2026-12-09": 7, "2026-12-10": 8.5 },
    riporByDay: { "2026-11-30": 8.5, "2026-12-02": 6, "2026-12-03": 8.5, "2026-12-04": 8, "2026-12-09": 7, "2026-12-10": 8.5 },
  });
  const day = (fecha: string) => report.dias.find((d) => d.fecha === fecha)!;

  it("cubre cada día del sprint, del primero al último", () => {
    expect(report.dias).toHaveLength(12);
    expect(report.dias[0]).toMatchObject({ fecha: "2026-11-30", dia: "lun" });
    expect(report.dias.at(-1)).toMatchObject({ fecha: "2026-12-11", dia: "vie" });
  });

  it("día completo e igual en las dos fuentes: ok", () => {
    expect(day("2026-11-30")).toMatchObject({ estado: "ok", esperado: 8.5, azure: 8.5, ripor: 8.5, diferencia: 0 });
  });

  it("día con horas en Azure y sin Ripor: sin_ripor, con la diferencia", () => {
    expect(day("2026-12-01")).toMatchObject({ estado: "sin_ripor", azure: 8.5, ripor: 0, diferencia: 8.5 });
  });

  it("día con Azure distinto de Ripor: descuadre", () => {
    expect(day("2026-12-02")).toMatchObject({ estado: "descuadre", azure: 8.5, ripor: 6, diferencia: 2.5 });
  });

  it("día con horas en Ripor y sin Azure: sin_azure", () => {
    expect(day("2026-12-03")).toMatchObject({ estado: "sin_azure", azure: 0, ripor: 8.5, diferencia: -8.5 });
  });

  it("viernes: la jornada es de 8 h, no de 8,5 h", () => {
    expect(day("2026-12-04")).toMatchObject({ estado: "ok", esperado: 8 });
  });

  it("sin horas en ninguna fuente en un día laborable pasado: falta", () => {
    expect(day("2026-12-07")).toMatchObject({ estado: "falta", esperado: 8.5, azure: 0, ripor: 0 });
  });

  it("festivo de Colombia: no se exige nada", () => {
    expect(day("2026-12-08")).toMatchObject({ estado: "festivo", esperado: 0, festivo: "Inmaculada Concepción" });
  });

  it("fin de semana: no se exige nada", () => {
    expect(day("2026-12-05")).toMatchObject({ estado: "fin de semana", esperado: 0 });
    expect(day("2026-12-06")).toMatchObject({ estado: "fin de semana", esperado: 0 });
  });

  it("Azure y Ripor iguales pero menos que la jornada: incompleto", () => {
    expect(day("2026-12-09")).toMatchObject({ estado: "incompleto", esperado: 8.5, azure: 7, ripor: 7 });
  });

  it("hoy cuenta; lo que viene después es futuro", () => {
    expect(day("2026-12-10").estado).toBe("ok");
    expect(day("2026-12-11")).toMatchObject({ estado: "futuro", esperado: 8 });
  });

  it("totales hasta hoy y días por revisar", () => {
    expect(report.totales).toEqual({ esperado: 67.5, esperadoSprint: 75.5, azure: 49, ripor: 46.5, diferencia: 2.5, faltanteAzure: 18.5, faltanteRipor: 21 });
    expect(report.diasConDiferencias).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-07", "2026-12-09"]);
  });
});

describe("buildHoursReport: otros casos", () => {
  it("persona sin datos: todos los días laborables pasados faltan y el faltante es toda la jornada", () => {
    const r = buildHoursReport({ ...SPRINT, todayYmd: "2026-12-04", azureByDay: {}, riporByDay: {} });
    const laborables = r.dias.filter((d) => d.fecha <= "2026-12-04");
    expect(laborables.map((d) => d.estado)).toEqual(["falta", "falta", "falta", "falta", "falta"]);
    expect(r.totales).toEqual({ esperado: 42, esperadoSprint: 75.5, azure: 0, ripor: 0, diferencia: 0, faltanteAzure: 42, faltanteRipor: 42 });
    expect(r.diasConDiferencias).toHaveLength(5);
  });

  it("una fuente que no cargó: el día no se compara (sin_lectura) y no se inventa la diferencia", () => {
    const r = buildHoursReport({ ...SPRINT, todayYmd: "2026-12-02", azureByDay: { "2026-11-30": 8.5 }, riporByDay: null });
    expect(r.dias[0]).toMatchObject({ estado: "sin_lectura", azure: 8.5, ripor: null, diferencia: null });
    expect(r.dias.filter((d) => d.fecha <= "2026-12-02").every((d) => d.estado === "sin_lectura")).toBe(true);
  });

  it("horas en un festivo o en un fin de semana quedan como extra, sin exigirlas", () => {
    const r = buildHoursReport({ ...SPRINT, todayYmd: "2026-12-10", azureByDay: { "2026-12-05": 3, "2026-12-08": 2 }, riporByDay: { "2026-12-05": 3 } });
    expect(r.dias.find((d) => d.fecha === "2026-12-05")).toMatchObject({ estado: "extra", esperado: 0, azure: 3, ripor: 3 });
    expect(r.dias.find((d) => d.fecha === "2026-12-08")).toMatchObject({ estado: "extra", esperado: 0, azure: 2, ripor: 0 });
  });

  it("más horas que la jornada, iguales en las dos fuentes: exceso", () => {
    const r = buildHoursReport({ ...SPRINT, todayYmd: "2026-12-04", azureByDay: { "2026-12-04": 9 }, riporByDay: { "2026-12-04": 9 } });
    expect(r.dias.find((d) => d.fecha === "2026-12-04")).toMatchObject({ estado: "exceso", esperado: 8 });
  });

  it("usa la jornada y los festivos propios de la persona", () => {
    const r = buildHoursReport({
      ...SPRINT,
      todayYmd: "2026-12-04",
      azureByDay: { "2026-12-01": 8 },
      riporByDay: { "2026-12-01": 8 },
      schedule: { monThuStart: "08:00", monThuEnd: "17:00", friStart: "08:00", friEnd: "16:00", lunchBreakLabel: "almuerzo", expectedHoursMonThu: 8, expectedHoursFriday: 7 },
      extraHolidays: ["2026-12-03"],
    });
    expect(r.dias.find((d) => d.fecha === "2026-12-01")).toMatchObject({ estado: "ok", esperado: 8 });
    expect(r.dias.find((d) => d.fecha === "2026-12-03")).toMatchObject({ estado: "festivo", esperado: 0 });
    expect(r.dias.find((d) => d.fecha === "2026-12-04")!.esperado).toBe(7);
  });

  it("redondea a dos decimales y tolera diferencias de punto flotante", () => {
    const r = buildHoursReport({ ...SPRINT, todayYmd: "2026-12-01", azureByDay: { "2026-12-01": 0.1 + 0.2 + 8.2 }, riporByDay: { "2026-12-01": 8.5 } });
    expect(r.dias.find((d) => d.fecha === "2026-12-01")).toMatchObject({ estado: "ok", azure: 8.5, diferencia: 0 });
  });
});

// ------------------------------------------------------------------------------------ Azure simulado en memoria

type Upd = { id: number; rev: number; revisedBy: { id: string }; fields: Record<string, { oldValue?: unknown; newValue?: unknown }> };

const ME = "11111111-0000-4000-8000-000000000001";
const OTHER = "11111111-0000-4000-8000-000000000002";
const upd = (n: number, who: string, changed: string, completed: [number, number] | null, extra: Upd["fields"] = {}): Upd => ({
  id: n,
  rev: n + 1,
  revisedBy: { id: who },
  fields: { "System.ChangedDate": { newValue: changed }, ...(completed ? { "Microsoft.VSTS.Scheduling.CompletedWork": { oldValue: completed[0], newValue: completed[1] } } : {}), ...extra },
});

/** Azure con un proyecto, dos sprints y tres Tasks de la persona. */
function fakeAzure() {
  const tasks: Record<number, { title: string; state: string; updates: Upd[] }> = {
    101: {
      title: "Construir consulta de solicitudes",
      state: "En Curso",
      updates: [
        upd(1, ME, "2026-12-01T15:00:00Z", [0, 5]),
        upd(2, ME, "2026-12-02T15:00:00Z", [5, 8.5]),
        // Otra persona también registra horas en la Task: no son de quien se consulta.
        upd(3, OTHER, "2026-12-02T16:00:00Z", [8.5, 10.5]),
      ],
    },
    102: {
      title: "Documentar el diccionario de datos",
      state: "Entregado",
      updates: [
        upd(1, ME, "2026-12-01T20:00:00Z", [0, 3.5]),
        // Registrada el viernes pero con la fecha de inicio del jueves: cuenta para el jueves.
        upd(2, ME, "2026-12-04T14:00:00Z", [3.5, 6], { "Microsoft.VSTS.Scheduling.StartDate": { newValue: "2026-12-03T05:00:00Z" } }),
        // Corrección a la baja.
        upd(3, ME, "2026-12-04T15:00:00Z", [6, 5.5]),
      ],
    },
    103: {
      title: "Revisar el tablero del sprint anterior",
      state: "En Curso",
      // Antes del inicio del sprint: no cuenta en ningún día.
      updates: [upd(1, ME, "2026-11-27T15:00:00Z", [0, 2])],
    },
  };
  const iterations = {
    name: PROJECT,
    children: [
      { name: "Sprint 11", attributes: { startDate: "2026-11-16T00:00:00Z", finishDate: "2026-11-27T00:00:00Z" } },
      { name: "Sprint 12", attributes: { startDate: "2026-11-30T00:00:00Z", finishDate: "2026-12-11T00:00:00Z" } },
    ],
  };
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(`${init?.method ?? "GET"} ${u.pathname}`);
    const body = init?.body ? (JSON.parse(String(init.body)) as { query?: string; ids?: number[] }) : {};
    if (u.pathname.endsWith("/_apis/connectionData")) return json({ authenticatedUser: { id: ME, providerDisplayName: "Jonathan Contreras", descriptor: "aad.ejemplo" } });
    if (u.pathname.endsWith("/_apis/wit/wiql")) return json({ workItems: (body.query ?? "").includes("IterationPath") ? [101, 102, 103].map((id) => ({ id })) : [{ id: 101 }] });
    if (u.pathname.endsWith("/_apis/wit/workitemsbatch")) {
      const rows = (body.ids ?? []).map((id) => ({ id, rev: 3, fields: { "System.Title": tasks[id].title, "System.State": tasks[id].state, "System.TeamProject": PROJECT } }));
      return json({ value: rows });
    }
    if (u.pathname.endsWith("/classificationnodes/iterations")) return json(iterations);
    if (u.pathname.endsWith("/workitemtypes/Task/states")) return json({ value: [{ name: "En Curso", category: "InProgress" }, { name: "Entregado", category: "Resolved" }] });
    const m = /\/_apis\/wit\/workItems\/(\d+)\/updates$/i.exec(u.pathname);
    if (m) return json({ value: tasks[Number(m[1])].updates });
    return new Response("no encontrado", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("readSprintHours: horas de Azure por día", () => {
  const auth = { pat: "token-de-ejemplo" };

  it("suma por día los cambios de CompletedWork de la persona en las Tasks del sprint actual", async () => {
    const { fetchImpl, calls } = fakeAzure();
    const r = await readSprintHours({ organizationUrl: ORG, auth, todayYmd: "2026-12-10", fetchImpl });
    expect(r.user).toBe("Jonathan Contreras");
    expect(r.sprint).toMatchObject({ name: "Sprint 12", project: PROJECT, start: "2026-11-30", finish: "2026-12-11" });
    // 01: 5 + 3,5; 02: 3,5; 03 (fecha de inicio): 2,5; 04: -0,5 (corrección). Nada de la otra persona ni del sprint anterior.
    expect(r.azureByDay).toEqual({ "2026-12-01": 8.5, "2026-12-02": 3.5, "2026-12-03": 2.5, "2026-12-04": -0.5 });
    expect(r.tasks.map((t) => [t.id, t.horas])).toEqual([
      [101, 8.5],
      [102, 5.5],
    ]);
    expect(calls.every((c) => c.startsWith("GET") || /wiql|workitemsbatch/.test(c))).toBe(true); // solo lecturas
  });

  it("un sprint pedido por nombre; la lista trae los sprints ya empezados con el actual marcado", async () => {
    const { fetchImpl } = fakeAzure();
    const r = await readSprintHours({ organizationUrl: ORG, auth, todayYmd: "2026-12-10", sprint: "sprint 11", fetchImpl });
    expect(r.sprint.name).toBe("Sprint 11");
    expect(r.sprintsDisponibles.map((s) => s.nombre)).toEqual(["Sprint 12", "Sprint 11"]);
  });

  it("avisa de las horas fuera de las fechas del sprint", async () => {
    const { fetchImpl } = fakeAzure();
    const r = await readSprintHours({ organizationUrl: ORG, auth, todayYmd: "2026-12-10", fetchImpl });
    expect(r.avisos.join(" ")).toMatch(/2 h de estas Tasks se registraron fuera de las fechas del sprint/);
  });

  it("dice las fechas del sprint apenas las sabe, antes de leer el historial de las Tasks (Ripor se lee a la vez)", async () => {
    const { fetchImpl, calls } = fakeAzure();
    let seen: { start: string; finish: string; updatesBefore: number } | null = null;
    await readSprintHours({ organizationUrl: ORG, auth, todayYmd: "2026-12-10", fetchImpl, onSprint: (s) => (seen = { start: s.start, finish: s.finish, updatesBefore: calls.filter((c) => /\/updates/.test(c)).length }) });
    expect(seen).toEqual({ ...SPRINT, updatesBefore: 0 });
    expect(calls.some((c) => /\/updates/.test(c))).toBe(true);
  });

  it("un sprint que no existe es un error que lo dice", async () => {
    const { fetchImpl } = fakeAzure();
    await expect(readSprintHours({ organizationUrl: ORG, auth, todayYmd: "2026-12-10", sprint: "Sprint 99", fetchImpl })).rejects.toThrow(/no tiene un sprint llamado Sprint 99/);
  });
});
