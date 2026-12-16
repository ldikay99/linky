/**
 * Recordatorios del registro diario, en SQLite y en PostgreSQL real: persistencia (un recordatorio por persona y día,
 * aislamiento y borrado), planificador con reloj y revisor simulados (sin esperas ni servicios reales) y rutas por rol.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { RemindersResult } from "../../agent/lib/reminders/collect.js";
import { MSG } from "../shared/messages.js";
import type { AdminReminder, ReminderView } from "../shared/protocol.js";
import { REFRESH_MS, RETRY_MS, STALE_VIEW_MS, createReminders, isRequiredDay, localClock, type RunCheck } from "../server/reminders/reminders.js";
import { FAST, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore, rawPool } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

/** Hora de Colombia (UTC-5) como instante: 2026-11-04 es miércoles. */
const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00-05:00`);

const result = (pending: Array<[string, Array<"ripor" | "azure">]>, fuentes: RemindersResult["fuentes"] = { ripor: "ok", azure: "ok" }): RemindersResult => ({
  fecha: "2026-11-04",
  incluyeHoy: true,
  fuentes,
  errores: {},
  diasPendientes: pending.map(([fecha, motivos]) => ({ fecha, dia: "mié", esperado: 8.5, motivos })),
  texto: "x",
});

/** Reloj falso y revisor en memoria: cuenta las llamadas y responde lo que la prueba le pone. */
function fake(start: number) {
  const clock = { t: start };
  const calls: Array<{ date: string; includeToday: boolean }> = [];
  const box: { next: RemindersResult | null } = { next: result([]) };
  const runCheck: RunCheck = async (_u, input) => {
    calls.push(input);
    return box.next;
  };
  return { clock, calls, box, runCheck, now: () => clock.t };
}

describe("reloj de la jornada", () => {
  it("la fecha y la hora son las de Colombia aunque el servidor esté en UTC", () => {
    expect(localClock(Date.parse("2026-11-05T01:30:00Z"))).toEqual({ day: "2026-11-04", hhmm: "20:30" });
    expect([isRequiredDay("2026-11-04"), isRequiredDay("2026-11-02"), isRequiredDay("2026-11-07"), isRequiredDay("2026-11-06")]).toEqual([true, false, false, true]);
  });
});

describe.each(BACKENDS)("persistencia de recordatorios (%s)", (backend) => {
  it("preferencias por defecto, cambios parciales y un recordatorio por persona y día", async () => {
    const { store } = await openTestStore(backend);
    const ana = await store.createUser("Ana", null, "usuario");
    expect(await store.reminderPrefs(ana.id)).toEqual({ enabled: true, hour: "18:00", lastRunDay: null, lastCheckedAt: null });
    expect(await store.setReminderPrefs(ana.id, { hour: "17:15" })).toMatchObject({ enabled: true, hour: "17:15" });
    expect(await store.setReminderPrefs(ana.id, { enabled: false })).toMatchObject({ enabled: false, hour: "17:15" });

    const sync = (pending: Array<[string, Array<"ripor" | "azure">]>, resolve = true, runDay: string | null = null, t = 1000) =>
      store.syncReminders(ana.id, { pending: pending.map(([day, reasons]) => ({ day, reasons })), resolve, runDay, checkedAt: t });
    expect(await sync([["2026-11-04", ["ripor"]], ["2026-11-05", ["azure", "ripor"]]], true, "2026-11-05")).toEqual({ created: 2, resolved: 0 });
    // Repetir la revisión no duplica; los motivos se actualizan y siguen el orden Ripor, Azure.
    expect(await sync([["2026-11-04", ["ripor", "azure"]], ["2026-11-05", ["ripor", "azure"]]])).toEqual({ created: 0, resolved: 0 });
    expect((await store.reminders(ana.id)).map((r) => [r.day, r.reasons])).toEqual([["2026-11-04", ["ripor", "azure"]], ["2026-11-05", ["ripor", "azure"]]]);
    // Sin `resolve` (una fuente falló) no se borra nada; con `resolve` desaparece lo que ya no está pendiente.
    expect(await sync([["2026-11-05", ["azure"]]], false)).toEqual({ created: 0, resolved: 0 });
    expect(await sync([["2026-11-05", ["azure"]]], true)).toEqual({ created: 0, resolved: 1 });
    expect((await store.reminders(ana.id)).map((r) => r.day)).toEqual(["2026-11-05"]);
    // La revisión anota cuándo corrió; el día de la última corrida se conserva si la siguiente no trae uno.
    expect(await store.reminderPrefs(ana.id)).toMatchObject({ lastRunDay: "2026-11-05", lastCheckedAt: 1000 });
    expect(await store.clearReminders(ana.id)).toBe(1);
    expect(await store.reminders(ana.id)).toEqual([]);
  });

  it("cada persona solo lo suyo y 'Borrar mis datos' se lleva recordatorios y preferencias", async () => {
    const t = await openTestStore(backend);
    const ana = await t.store.createUser("Ana", null, "usuario");
    const luis = await t.store.createUser("Luis", null, "usuario");
    await t.store.setReminderPrefs(ana.id, { hour: "16:00" });
    await t.store.syncReminders(ana.id, { pending: [{ day: "2026-11-04", reasons: ["ripor"] }], resolve: true, runDay: null, checkedAt: 1 });
    expect(await t.store.reminders(luis.id)).toEqual([]);
    expect((await t.store.reminderPrefs(luis.id)).hour).toBe("18:00");

    if (backend === "postgres") {
      // Sin persona fijada, Row Level Security no deja ver ninguna fila (ni con la base abierta a mano).
      const pool = rawPool(t.schema);
      try {
        expect((await pool.query("SELECT count(*)::int AS n FROM reminders")).rows[0].n).toBe(0);
        expect((await pool.query("SELECT count(*)::int AS n FROM reminder_prefs")).rows[0].n).toBe(0);
      } finally {
        await pool.end();
      }
    }
    await t.store.deleteUserData(ana.id);
    expect(await t.store.reminders(ana.id)).toEqual([]);
    expect((await t.store.reminderPrefs(ana.id)).hour).toBe("18:00");
  });

  it("los datos no admiten días ni motivos mal formados", async () => {
    const { store } = await openTestStore(backend);
    const ana = await store.createUser("Ana", null, "usuario");
    await expect(store.syncReminders(ana.id, { pending: [{ day: "mañana", reasons: ["ripor"] }], resolve: true, runDay: null, checkedAt: 1 })).rejects.toThrow();
    await expect(store.setReminderPrefs(ana.id, { hour: "6pm" })).rejects.toThrow();
  });
});

describe.each(BACKENDS)("planificador de recordatorios (%s)", (backend) => {
  async function setup(start: string) {
    const t = await openTestStore(backend);
    const ana = await t.store.createUser("Ana", "ana@ejemplo.com", "usuario");
    const f = fake(at(...(start.split(" ") as [string, string])));
    const reminders = createReminders({ store: t.store, runCheck: f.runCheck, now: f.now });
    return { ...t, ana, f, reminders };
  }

  it("revisa una sola vez al día, a la hora de la persona, y deja un recordatorio por día pendiente", async () => {
    const { store, ana, f, reminders } = await setup("2026-11-04 17:00");
    f.box.next = result([["2026-11-03", ["ripor"]], ["2026-11-04", ["ripor", "azure"]]]);
    expect(await reminders.tick()).toBe(0); // 17:00: todavía no es la hora (18:00)
    f.clock.t = at("2026-11-04", "18:00");
    expect(await reminders.tick()).toBe(1);
    expect(f.calls).toEqual([{ date: "2026-11-04", includeToday: true }]);
    expect((await store.reminders(ana.id)).map((r) => r.day)).toEqual(["2026-11-03", "2026-11-04"]);
    // Minutos después: ya corrió hoy y no hay nada que refrescar todavía.
    f.clock.t = at("2026-11-04", "18:10");
    expect(await reminders.tick()).toBe(0);
    expect(f.calls).toHaveLength(1);
    // Sin duplicados aunque se revise a mano.
    expect(await reminders.check({ ...ana })).toBe(true);
    expect((await store.reminders(ana.id)).length).toBe(2);
    const view = await reminders.view(ana);
    expect(view).toMatchObject({ enabled: true, hour: "18:00", timezone: "America/Bogota" });
    expect(view.reminders[1]).toMatchObject({ day: "2026-11-04", label: "miércoles 4 de noviembre", reasons: ["ripor", "azure"] });
    expect(view.reminders[1].prompt).toContain("miércoles 4 de noviembre (2026-11-04) en Ripor y Azure");
    expect(view.reminders[1].text).not.toMatch(/\bIA\b|inteligencia|Claude/i);
  });

  it("avisa una vez al día a la hora elegida, sin esperar por una revisión anterior; con otra hora vuelve a avisar", async () => {
    const { store, ana, f } = await setup("2026-11-04 17:50");
    const said: string[] = [];
    const reminders = createReminders({ store, runCheck: f.runCheck, now: f.now, onPending: async (_u, text) => void said.push(text) });
    f.box.next = result([["2026-11-04", ["ripor"]]]);
    await store.syncReminders(ana.id, { pending: [], resolve: true, runDay: null, checkedAt: f.clock.t }); // revisada a las 17:50
    f.clock.t = at("2026-11-04", "18:00");
    expect(await reminders.tick()).toBe(1);
    expect(said).toEqual([expect.stringContaining("miércoles 4 de noviembre")]);
    f.clock.t = at("2026-11-04", "18:20");
    await reminders.tick();
    expect(said).toHaveLength(1);
    await store.setReminderPrefs(ana.id, { hour: "18:21" });
    f.clock.t = at("2026-11-04", "18:21");
    expect(await reminders.tick()).toBe(1);
    expect(said).toHaveLength(2);
    // Con todo registrado no hay aviso.
    f.box.next = result([]);
    await store.setReminderPrefs(ana.id, { hour: "18:30" });
    f.clock.t = at("2026-11-04", "18:30");
    await reminders.tick();
    expect(said).toHaveLength(2);
  });

  it("desaparece solo cuando el día queda completo, en la siguiente revisión", async () => {
    const { store, ana, f, reminders } = await setup("2026-11-04 18:00");
    f.box.next = result([["2026-11-04", ["ripor"]]]);
    await reminders.tick();
    expect(await store.reminders(ana.id)).toHaveLength(1);
    f.box.next = result([]); // la persona registró su día
    f.clock.t += REFRESH_MS - 1;
    expect(await reminders.tick()).toBe(0); // todavía no toca refrescar
    f.clock.t += 1;
    expect(await reminders.tick()).toBe(1);
    expect(await store.reminders(ana.id)).toEqual([]);
    expect((await reminders.view(ana)).summary).toBe("Tu registro del mes está al día.");
    f.clock.t += REFRESH_MS * 3;
    expect(await reminders.tick()).toBe(0); // sin recordatorios abiertos no hay nada que refrescar
  });

  it("al mirar un aviso viejo se revisa en segundo plano y la siguiente consulta ya lo ve resuelto", async () => {
    const { store, ana, f, reminders } = await setup("2026-11-04 18:00");
    f.box.next = result([["2026-11-04", ["ripor"]]]);
    await reminders.tick();
    f.box.next = result([]); // la persona registró su día
    f.clock.t += STALE_VIEW_MS - 1;
    expect((await reminders.view(ana)).reminders).toHaveLength(1); // revisión reciente: no se repite
    await new Promise((r) => setTimeout(r, 0));
    expect(await store.reminders(ana.id)).toHaveLength(1);
    f.clock.t += 1;
    expect((await reminders.view(ana)).reminders).toHaveLength(1); // se muestra lo guardado y se revisa por detrás
    await vi.waitFor(async () => expect(await store.reminders(ana.id)).toEqual([]), 5_000);
    expect((await reminders.view(ana)).summary).toBe("Tu registro del mes está al día.");
  });

  it("no revisa fines de semana ni festivos, ni a quien los apagó o tiene la cuenta desactivada", async () => {
    const { store, ana, f, reminders } = await setup("2026-11-07 19:00"); // sábado
    f.box.next = result([["2026-11-06", ["ripor"]]]);
    expect(await reminders.tick()).toBe(0);
    f.clock.t = at("2026-11-02", "19:00"); // lunes festivo
    expect(await reminders.tick()).toBe(0);
    f.clock.t = at("2026-11-06", "19:00"); // viernes
    await store.setReminderPrefs(ana.id, { enabled: false });
    expect(await reminders.tick()).toBe(0);
    expect(await reminders.view(ana)).toMatchObject({ enabled: false, reminders: [] });
    await store.setReminderPrefs(ana.id, { enabled: true });
    await store.updateUser(ana.id, { disabledAt: 1 });
    expect(await reminders.tick()).toBe(0);
    expect(f.calls).toEqual([]);
    await store.updateUser(ana.id, { disabledAt: null });
    expect(await reminders.tick()).toBe(1);
  });

  it("una fuente caída no borra ni inventa: reintenta pasados 30 minutos; sin conectar no se insiste", async () => {
    const { store, ana, f, reminders } = await setup("2026-11-04 18:00");
    f.box.next = result([["2026-11-03", ["ripor"]]]);
    await reminders.tick();
    // Azure falla en la siguiente revisión: se conserva lo que había.
    f.box.next = result([], { ripor: "ok", azure: "error" });
    f.clock.t = at("2026-11-04", "19:05");
    await reminders.check(ana);
    expect((await store.reminders(ana.id)).map((r) => r.day)).toEqual(["2026-11-03"]);
    // Revisor que no responde (null): tampoco cambia nada.
    f.box.next = null;
    await reminders.check(ana);
    expect((await store.reminders(ana.id)).map((r) => r.day)).toEqual(["2026-11-03"]);

    const b = await setup("2026-11-04 18:00");
    b.f.box.next = result([], { ripor: "error", azure: "sin_conectar" });
    expect(await b.reminders.tick()).toBe(1);
    expect(await b.reminders.tick()).toBe(0);
    b.f.clock.t += RETRY_MS;
    expect(await b.reminders.tick()).toBe(1); // reintento: el día no quedó cerrado
    b.f.box.next = result([], { ripor: "sin_conectar", azure: "sin_conectar" });
    b.f.clock.t += RETRY_MS;
    expect(await b.reminders.tick()).toBe(1);
    b.f.clock.t += RETRY_MS;
    expect(await b.reminders.tick()).toBe(0); // nada que revisar: el día queda cerrado
  });

  it("la revisión de la misma persona no corre dos veces a la vez", async () => {
    const t = await openTestStore(backend);
    const ana = await t.store.createUser("Ana", null, "usuario");
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;
    const reminders = createReminders({
      store: t.store,
      now: () => at("2026-11-04", "18:30"),
      runCheck: async () => {
        runs++;
        await gate;
        return result([["2026-11-04", ["ripor"]]]);
      },
    });
    const first = reminders.check(ana);
    await vi.waitFor(() => expect(runs).toBe(1));
    expect(await reminders.check(ana)).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(runs).toBe(1);
    expect(await t.store.reminders(ana.id)).toHaveLength(1);
  });

  it("el planificador se detiene con el servidor: después de stop() no queda temporizador ni revisión", async () => {
    const t = await openTestStore(backend);
    await t.store.createUser("Ana", null, "usuario");
    const f = fake(at("2026-11-04", "18:30"));
    const r = createReminders({ store: t.store, runCheck: f.runCheck, now: f.now, tickMs: 10 });
    r.start();
    await vi.waitFor(() => expect(f.calls).toHaveLength(1));
    r.stop();
    // Otro día a la hora: si quedara un temporizador vivo, revisaría de nuevo.
    f.clock.t = at("2026-11-05", "18:30");
    await new Promise((res) => setTimeout(res, 120));
    expect(f.calls).toHaveLength(1);
    expect(await r.tick()).toBe(0);
    r.start(); // detenido es definitivo: no se reanuda
    await new Promise((res) => setTimeout(res, 60));
    expect(f.calls).toHaveLength(1);
  });
});

describe.each(BACKENDS)("rutas de recordatorios (%s)", (backend) => {
  async function web() {
    const f = fake(at("2026-11-04", "18:30"));
    const a = await makeApp(backend, "multi", {}, FAST, true, { reminders: ({ store }) => createReminders({ store, runCheck: f.runCheck, now: f.now }) });
    const admin = await bootstrapAdmin(a);
    const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez");
    const luis = await addMember(a, admin, "luis@ejemplo.com", "Luis Gómez");
    return { a, f, admin, ana, luis };
  }
  const view = (r: { body: Record<string, unknown> }) => r.body as unknown as ReminderView;

  it("cada persona ve y cambia lo suyo; revisar ahora crea el recordatorio y lo quita al completar el día", async () => {
    const { f, ana, luis } = await web();
    expect(view(await ana.browser.req("GET", "/api/reminders"))).toMatchObject({ enabled: true, hour: "18:00", reminders: [], summary: "Tu registro del mes está al día." });
    f.box.next = result([["2026-11-04", ["ripor"]]]);
    const checked = view(await ana.browser.req("POST", "/api/reminders/check"));
    expect(checked.reminders.map((r) => [r.day, r.reasons])).toEqual([["2026-11-04", ["ripor"]]]);
    expect(checked.reminders[0].prompt).toMatch(/^Registra mi jornada del miércoles 4 de noviembre/);
    // Luis no ve nada de Ana.
    expect(view(await luis.browser.req("GET", "/api/reminders")).reminders).toEqual([]);
    // Ana registra su día: la siguiente revisión lo quita.
    f.box.next = result([]);
    expect(view(await ana.browser.req("POST", "/api/reminders/check")).reminders).toEqual([]);
  });

  it("activar, apagar y elegir la hora; apagar quita lo pendiente; los valores inválidos se rechazan", async () => {
    const { f, a, ana } = await web();
    f.box.next = result([["2026-11-04", ["azure"]]]);
    await ana.browser.req("POST", "/api/reminders/check");
    const off = await ana.browser.req("PATCH", "/api/reminders/settings", { enabled: false, hour: "17:30" });
    expect(off.status).toBe(200);
    expect(view(off)).toMatchObject({ enabled: false, hour: "17:30", reminders: [] });
    expect(await a.store.reminders(ana.user.id)).toEqual([]);
    const calls = f.calls.length;
    expect(view(await ana.browser.req("POST", "/api/reminders/check")).enabled).toBe(false);
    expect(f.calls).toHaveLength(calls); // apagados, revisar ahora no lee nada
    expect(view(await ana.browser.req("PATCH", "/api/reminders/settings", { enabled: true })).enabled).toBe(true);
    for (const bad of [{}, { hour: "25:00" }, { hour: "6pm" }, { enabled: "si" }]) {
      const r = await ana.browser.req("PATCH", "/api/reminders/settings", bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await a.store.auditEntries(50)).filter((e) => e.action === "reminders.settings").map((e) => e.detail)).toEqual(["activados", "apagados, hora 17:30"]);
  });

  it("quien administra ve conteo y días de cada persona, sin contenido; la persona no entra a esa ruta", async () => {
    const { f, admin, ana, luis } = await web();
    f.box.next = result([["2026-11-03", ["ripor"]], ["2026-11-04", ["ripor", "azure"]]]);
    await ana.browser.req("POST", "/api/reminders/check");
    await luis.browser.req("PATCH", "/api/reminders/settings", { enabled: false });
    const r = await admin.req("GET", "/api/admin/reminders");
    expect(r.status).toBe(200);
    const list = r.body as unknown as AdminReminder[];
    expect(list.find((x) => x.userId === ana.user.id)).toMatchObject({ name: "Ana Pérez", enabled: true, count: 2, days: ["2026-11-03", "2026-11-04"] });
    expect(list.find((x) => x.userId === luis.user.id)).toMatchObject({ enabled: false, count: 0, days: [] });
    expect(list[0].userId).toBe(ana.user.id); // quien más debe, primero
    expect(JSON.stringify(list)).not.toMatch(/ripor|azure|prompt|text/);
    const denied = await ana.browser.req("GET", "/api/admin/reminders");
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: "forbidden" });
  });

  it("una revisión en curso responde 409 en vez de lanzar otra", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let runs = 0;
    const a = await makeApp(backend, "multi", {}, FAST, true, {
      reminders: ({ store }) =>
        createReminders({
          store,
          now: () => at("2026-11-04", "18:30"),
          runCheck: async () => {
            runs++;
            await gate;
            return result([]);
          },
        }),
    });
    const admin = await bootstrapAdmin(a);
    const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez");
    const first = ana.browser.req("POST", "/api/reminders/check");
    await vi.waitFor(() => expect(runs).toBe(1));
    const second = await ana.browser.req("POST", "/api/reminders/check");
    expect(second.status).toBe(409);
    expect(second.body.error).toBe(MSG.reminderBusy);
    release();
    expect((await first).status).toBe(200);
  });
});
