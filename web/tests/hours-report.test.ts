/**
 * Informe de horas del sprint por HTTP, en SQLite y en PostgreSQL real, con una fuente en memoria (nada llama al CLI,
 * a Azure ni a Ripor): cada persona ve solo el suyo, el área solo la ve admin, lo guardado se reutiliza hasta pedir
 * leer de nuevo, un error de una persona no tumba el informe de las demás, y el CSV sale con el formato de Excel en
 * español y sin fórmulas. Los datos son de ejemplo. El informe con el CLI real está en hours-e2e.test.ts.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { buildHoursReport } from "../../agent/lib/report/hours.js";
import type { HoursPerson, TeamHours } from "../shared/hours.js";
import { createHoursReports } from "../server/linky/hoursReport.js";
import type { CliResult, Workspace } from "../server/linky/workspace.js";
import { Browser, FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const SPRINT = { nombre: "Sprint 12", proyecto: "Proyecto Datos", inicio: "2026-11-30", fin: "2026-12-04" };

/** Lo que imprime `report hours` para una persona de ejemplo: lunes ok, martes sin Ripor, miércoles descuadrado. */
function cliJson(who: { azure: Record<string, number>; ripor: Record<string, number> }) {
  const core = buildHoursReport({ start: SPRINT.inicio, finish: SPRINT.fin, todayYmd: "2026-12-04", azureByDay: who.azure, riporByDay: who.ripor });
  return {
    persona: "Nombre en Azure",
    organizacion: "https://dev.azure.com/EjemploOrg",
    sprint: SPRINT,
    hoy: "2026-12-04",
    jornada: { lunesAJueves: 8.5, viernes: 8 },
    ...core,
    tasks: [{ id: 101, title: "Construir consulta", project: SPRINT.proyecto, state: "En Curso", horas: 17, url: "https://dev.azure.com/EjemploOrg/Proyecto%20Datos/_workitems/edit/101" }],
    sprintsDisponibles: [{ nombre: "Sprint 12", proyecto: SPRINT.proyecto, inicio: SPRINT.inicio, fin: SPRINT.fin, actual: true }],
    fuentes: { azure: true, ripor: true },
    avisos: [],
  };
}

const ANA = cliJson({ azure: { "2026-11-30": 8.5, "2026-12-01": 8.5, "2026-12-02": 8.5 }, ripor: { "2026-11-30": 8.5, "2026-12-02": 6 } });
const LUIS = cliJson({ azure: { "2026-11-30": 8.5 }, ripor: { "2026-11-30": 8.5 } });

/** Fuente en memoria: qué personas tienen Azure conectado, qué responde el CLI de cada una y qué se le pidió. */
function source(opts: { connected: Set<string>; answers: Map<string, () => CliResult> }) {
  const calls: Array<{ userId: string; args: string[] }> = [];
  return {
    calls,
    hours: createHoursReports({
      connected: async (ws: Workspace) => opts.connected.has(ws.userId),
      run: async (ws: Workspace, args: string[]) => {
        calls.push({ userId: ws.userId, args });
        return opts.answers.get(ws.userId)!();
      },
    }),
  };
}
const ok = (json: unknown): CliResult => ({ ok: true, text: JSON.stringify(json), json, timedOut: false });

describe.each(BACKENDS)("informe de horas del sprint (%s)", (backend) => {
  async function setup() {
    const connected = new Set<string>();
    const answers = new Map<string, () => CliResult>();
    const src = source({ connected, answers });
    const a = await makeApp(backend, "multi", {}, FAST, true, { hours: src.hours });
    const admin = await bootstrapAdmin(a);
    const adminId = (await a.store.userByEmail("admin@empresa.co"))!.id;
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana Pérez");
    const luis = await addMember(a, admin, "luis@empresa.co", "Luis Gómez");
    const sin = await addMember(a, admin, "sin@empresa.co", "Sara Sin Conectar");
    connected.add(ana.user.id).add(luis.user.id).add(adminId);
    answers.set(ana.user.id, () => ok(ANA));
    answers.set(luis.user.id, () => ok(LUIS));
    answers.set(adminId, () => ok(LUIS));
    return { a, admin, adminId, ana, luis, sin, answers, connected, src };
  }

  it("cada persona ve solo su informe, con sus Tasks, y se lee con su propio espacio", async () => {
    const t = await setup();
    const r = await t.ana.browser.req("GET", "/api/reports/hours");
    expect(r.status).toBe(200);
    const mine = r.body as unknown as HoursPerson;
    expect(mine).toMatchObject({ id: t.ana.user.id, email: "ana@empresa.co", status: "ok" });
    expect(mine.report!.totales).toMatchObject({ esperado: 42, azure: 25.5, ripor: 14.5 });
    expect(mine.report!.dias.find((d) => d.fecha === "2026-12-01")).toMatchObject({ estado: "sin_ripor" });
    expect(mine.report!.dias.find((d) => d.fecha === "2026-12-02")).toMatchObject({ estado: "descuadre", diferencia: 2.5 });
    expect(mine.report!.tasks).toEqual([expect.objectContaining({ id: 101, horas: 17 })]);
    // Solo se lanzó el informe de Ana, con su espacio, y no se mandó nada que ella no pidió.
    expect(t.src.calls).toEqual([{ userId: t.ana.user.id, args: ["report", "hours"] }]);
    // Nada de Luis en lo que ve Ana.
    expect(JSON.stringify(r.body)).not.toContain("luis@empresa.co");
    // Ni un parámetro de la URL le da el informe de otra persona.
    const other = await t.ana.browser.req("GET", `/api/reports/hours?user=${t.luis.user.id}&id=${t.luis.user.id}`);
    expect((other.body as unknown as HoursPerson).id).toBe(t.ana.user.id);
    expect(t.src.calls.every((c) => c.userId === t.ana.user.id)).toBe(true);
  });

  it("la persona sin Azure conectado no lanza el CLI: sin_conectar", async () => {
    const t = await setup();
    const r = await t.sin.browser.req("GET", "/api/reports/hours");
    expect(r.body).toMatchObject({ id: t.sin.user.id, status: "sin_conectar" });
    expect(t.src.calls).toEqual([]);
  });

  it("el área: solo admin; una fila por persona activa, con su propio informe y sin las Tasks", async () => {
    const t = await setup();
    for (const path of ["/api/admin/reports/hours", "/api/admin/reports/hours.csv"]) {
      const denied = await t.ana.browser.req("GET", path);
      expect(denied.status, path).toBe(403);
      expect(denied.body).toMatchObject({ code: "forbidden" });
    }
    expect(t.src.calls).toEqual([]); // el 403 llega antes de leer a nadie

    const r = await t.admin.req("GET", "/api/admin/reports/hours");
    expect(r.status).toBe(200);
    const team = r.body as unknown as TeamHours;
    expect(team.people.map((p) => [p.email, p.status])).toEqual([
      ["admin@empresa.co", "ok"],
      ["ana@empresa.co", "ok"],
      ["luis@empresa.co", "ok"],
      ["sin@empresa.co", "sin_conectar"],
    ]);
    expect(team.people.find((p) => p.email === "ana@empresa.co")!.report!.totales.azure).toBe(25.5);
    expect(team.people.find((p) => p.email === "luis@empresa.co")!.report!.totales.azure).toBe(8.5);
    expect(team.people.every((p) => !p.report?.tasks)).toBe(true);
    expect(team.fechas).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
    expect(team.sprintLabel).toBe("Sprint 12");
    expect(team.sprintsDisponibles.map((s) => s.nombre)).toEqual(["Sprint 12"]);
    // Cada persona se leyó una vez y con su espacio; quien no conectó Azure no lanzó nada.
    expect(t.src.calls.map((c) => c.userId).sort()).toEqual([t.adminId, t.ana.user.id, t.luis.user.id].sort());
    // Queda en la auditoría quién consultó el área.
    expect((await t.a.store.auditEntries(50)).find((e) => e.action === "admin.report.hours.view")).toMatchObject({ userId: t.adminId, detail: "4 personas" });
  });

  it("una persona desactivada no aparece en el área", async () => {
    const t = await setup();
    expect((await t.admin.req("PATCH", `/api/admin/users/${t.luis.user.id}`, { disabled: true })).status).toBe(200);
    const team = (await t.admin.req("GET", "/api/admin/reports/hours")).body as unknown as TeamHours;
    expect(team.people.map((p) => p.email)).not.toContain("luis@empresa.co");
  });

  it("el sprint pedido llega al CLI de cada persona; lo leído se reutiliza hasta pedir leer de nuevo", async () => {
    const t = await setup();
    await t.admin.req("GET", "/api/admin/reports/hours?sprint=Sprint%2011");
    expect(t.src.calls.map((c) => c.args)).toEqual(Array(3).fill(["report", "hours", "--sprint=Sprint 11"]));
    const n = t.src.calls.length;
    await t.admin.req("GET", "/api/admin/reports/hours?sprint=Sprint%2011");
    expect(t.src.calls).toHaveLength(n); // guardado
    await t.admin.req("GET", "/api/admin/reports/hours?sprint=Sprint%2011&force=1");
    expect(t.src.calls).toHaveLength(n * 2); // leído de nuevo
    await t.admin.req("GET", "/api/admin/reports/hours"); // otro sprint (el actual): no usa lo del anterior
    expect(t.src.calls).toHaveLength(n * 3);
    // El informe propio del admin no reutiliza el del área: lleva sus Tasks.
    const mine = (await t.admin.req("GET", "/api/reports/hours")).body as unknown as HoursPerson;
    expect(mine.report!.tasks).toHaveLength(1);
  });

  it("lecturas simultáneas de la misma persona comparten una sola", async () => {
    const t = await setup();
    await Promise.all([t.ana.browser.req("GET", "/api/reports/hours"), t.ana.browser.req("GET", "/api/reports/hours")]);
    expect(t.src.calls).toHaveLength(1);
  });

  it("el error de una persona no tumba el informe de las demás, sale sin comandos y no se guarda", async () => {
    const t = await setup();
    let fail = true;
    t.answers.set(t.luis.user.id, () =>
      fail ? { ok: false, text: JSON.stringify({ ok: false, error: "Sesión de Ripor vencida: npm run linky -- ripor login" }), json: { ok: false, error: "x" }, timedOut: false } : ok(LUIS),
    );
    const team = (await t.admin.req("GET", "/api/admin/reports/hours")).body as unknown as TeamHours;
    const luis = team.people.find((p) => p.email === "luis@empresa.co")!;
    expect(luis.status).toBe("error");
    expect(luis.error).toBe("Sesión de Ripor vencida");
    expect(luis.error).not.toMatch(/npm run|linky --/);
    expect(team.people.find((p) => p.email === "ana@empresa.co")!.status).toBe("ok");
    fail = false;
    const again = (await t.admin.req("GET", "/api/admin/reports/hours")).body as unknown as TeamHours;
    expect(again.people.find((p) => p.email === "luis@empresa.co")!.status).toBe("ok");
  });

  it("si Ripor no cargó, el informe sale con Azure y el motivo en palabras para la persona", async () => {
    const t = await setup();
    const partial = { ...cliJson({ azure: { "2026-11-30": 8.5 }, ripor: {} }), fuentes: { azure: true, ripor: false }, errores: { ripor: "Falta el proyecto de área de Ripor: npm run linky -- ripor login" }, avisos: ["Sin Ripor no se puede comparar con Azure: Falta ripor setup."] };
    partial.dias = buildHoursReport({ start: SPRINT.inicio, finish: SPRINT.fin, todayYmd: "2026-12-04", azureByDay: { "2026-11-30": 8.5 }, riporByDay: null }).dias;
    t.answers.set(t.ana.user.id, () => ok(partial));
    const mine = (await t.ana.browser.req("GET", "/api/reports/hours")).body as unknown as HoursPerson;
    expect(mine.report!.fuentes).toEqual({ azure: true, ripor: false });
    expect(mine.report!.errores!.ripor).toBe("Falta el proyecto de área de Ripor");
    expect(mine.report!.dias[0]).toMatchObject({ azure: 8.5, ripor: null, diferencia: null, estado: "sin_lectura" });
  });

  it("parámetros inválidos: 400 sin leer a nadie", async () => {
    const t = await setup();
    expect((await t.ana.browser.req("GET", `/api/reports/hours?sprint=${"x".repeat(200)}`)).status).toBe(400);
    expect((await t.admin.req("GET", "/api/admin/reports/hours?force=si")).status).toBe(400);
    expect(t.src.calls).toEqual([]);
  });

  it("CSV: solo admin, para Excel en español (; y coma decimal, UTF-8), una fila por persona y día, sin fórmulas", async () => {
    const t = await setup();
    // Un nombre que una hoja de cálculo ejecutaría como fórmula.
    await t.a.store.updateUser(t.luis.user.id, { name: "=HYPERLINK(\"http://ejemplo.invalid\";\"clic\")" });
    const r = await t.admin.req("GET", "/api/admin/reports/hours.csv?sprint=Sprint%2012");
    expect(r.status).toBe(200);
    expect(String(r.headers["content-type"])).toMatch(/^text\/csv; charset=utf-8/);
    expect(String(r.headers["content-disposition"])).toBe('attachment; filename="horas-Sprint-12.csv"');
    expect(String(r.headers["cache-control"])).toMatch(/no-store/);
    const text = r.raw;
    expect(text.startsWith("﻿")).toBe(true);
    const lines = text.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe("Persona;Correo;Sprint;Fecha;Día;Estado;Esperado;Azure;Ripor;Diferencia");
    // Ana: 5 días del sprint + su total.
    const ana = lines.filter((l) => l.startsWith("Ana Pérez;"));
    expect(ana).toHaveLength(6);
    expect(ana[0]).toBe("Ana Pérez;ana@empresa.co;Sprint 12;2026-11-30;lun;Completo;8,5;8,5;8,5;0");
    expect(ana[2]).toBe("Ana Pérez;ana@empresa.co;Sprint 12;2026-12-02;mié;Descuadre;8,5;8,5;6;2,5");
    expect(ana[5]).toBe("Ana Pérez;ana@empresa.co;Sprint 12;Total hasta hoy;;;42;25,5;14,5;11");
    // La persona sin Azure sale con su motivo; el nombre con fórmula, neutralizado.
    expect(lines).toContain("Sara Sin Conectar;sin@empresa.co;;;;Sin conectar Azure DevOps;;;;");
    expect(lines.some((l) => l.startsWith("\"'=HYPERLINK(\"\"http://ejemplo.invalid\"\";\"\"clic\"\")\";luis@empresa.co;"))).toBe(true);
    expect(lines.some((l) => /^[=+@-]/.test(l))).toBe(false);
    expect((await t.a.store.auditEntries(50)).some((e) => e.action === "admin.report.hours.export")).toBe(true);
    expect((await t.ana.browser.req("GET", "/api/admin/reports/hours.csv")).status).toBe(403);
  });

  it("borrar mis datos olvida lo guardado de la persona", async () => {
    const t = await setup();
    await t.ana.browser.req("GET", "/api/reports/hours");
    expect(t.src.calls).toHaveLength(1);
    expect((await t.ana.browser.req("DELETE", "/api/me/data")).status).toBe(200);
    await t.ana.browser.req("GET", "/api/reports/hours");
    expect(t.src.calls).toHaveLength(2);
  });
});

describe("informe de horas en el equipo de la persona (single)", () => {
  it("la dueña ve su informe y el del área, que es solo ella", async () => {
    const answers = new Map<string, () => CliResult>();
    const connected = new Set<string>();
    const src = source({ connected, answers });
    const a = await makeApp("sqlite", "single", {}, FAST, true, { hours: src.hours });
    const owner = await a.store.createUser("Jonathan Contreras", "jonathan@ejemplo.com", "owner");
    const b = new Browser(a, "127.0.0.1");
    expect((await b.session()).status).toBe(200);
    // Sin Azure conectado: no se lanza el CLI.
    expect((await b.req("GET", "/api/reports/hours")).body).toMatchObject({ id: owner.id, status: "sin_conectar" });
    // Con Azure conectado: su informe y el del área, que es solo ella.
    connected.add(owner.id);
    answers.set(owner.id, () => ok(LUIS));
    expect((await b.req("GET", "/api/reports/hours")).body).toMatchObject({ id: owner.id, status: "ok" });
    const area = (await b.req("GET", "/api/admin/reports/hours")).body as unknown as TeamHours;
    expect(area.people.map((p) => p.id)).toEqual([owner.id]);
    expect(src.calls.every((c) => c.userId === owner.id)).toBe(true);
  });
});
