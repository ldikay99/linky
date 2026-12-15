/**
 * Incorporación de las personas del área: la lógica del siguiente paso, el estado de las herramientas a partir del
 * diagnóstico y la ruta /api/admin/incorporacion (solo admin, solo estados: nunca tokens, sesiones ni registros).
 * Las herramientas de cada persona son simuladas: no se toca ningún servicio real.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { ConnectorsResponse, IncorporationReport } from "../shared/protocol.js";
import { createIncorporation, nextStep, toolsFrom, type Tools, type ToolsSource } from "../server/incorporacion.js";
import { Browser, FAST, INITIAL, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const ALL: Tools = { azure: "connected", google: "connected", ripor: "connected", chat: "missing" };
const progress = (over: Partial<{ activated: boolean; tools: Partial<Tools>; firstRegistration: boolean; reminders: boolean }> = {}) => ({
  activated: true,
  firstRegistration: true,
  reminders: true,
  ...over,
  tools: { ...ALL, ...over.tools },
});

describe("siguiente paso de la incorporación", () => {
  it("sigue el orden: cuenta, Azure, Google, Ripor, primer registro y recordatorios", () => {
    expect(nextStep(progress({ activated: false }))).toBe("Entrar con la contraseña inicial y cambiarla por la suya.");
    expect(nextStep(progress({ tools: { azure: "missing", google: "missing", ripor: "missing" } }))).toBe("Conectar Azure DevOps y completar su configuración inicial.");
    expect(nextStep(progress({ tools: { google: "missing", ripor: "missing" } }))).toBe("Conectar su cuenta de Google.");
    expect(nextStep(progress({ tools: { ripor: "missing" } }))).toBe("Conectar Ripor y elegir su proyecto de área.");
    expect(nextStep(progress({ firstRegistration: false, reminders: false }))).toBe("Registrar su primer día.");
    expect(nextStep(progress({ reminders: false }))).toBe("Activar los recordatorios del registro diario.");
  });

  it("completa cuando todo está hecho; el chat es opcional y no cuenta", () => {
    expect(nextStep(progress())).toBeNull();
    expect(nextStep(progress({ tools: { chat: "unknown" } }))).toBeNull();
  });

  it("si no se pudieron leer las herramientas lo dice, en vez de afirmar que faltan", () => {
    expect(nextStep(progress({ tools: { azure: "unknown", google: "unknown", ripor: "unknown", chat: "unknown" } }))).toMatch(/No se pudo leer/);
  });
});

describe("herramientas a partir del diagnóstico de conectores", () => {
  const conn = (id: string, state: string, extra = {}) => ({ id, name: id, description: "", optional: false, state, details: [], issues: [], ...extra });
  const response = (connectors: unknown[], extra = {}) => ({ connectors, checkedAt: 1, problems: [], ...extra }) as unknown as ConnectorsResponse;

  it("conectado es conectado; lo demás falta; Azure sin su configuración inicial cuenta como falta", () => {
    expect(toolsFrom(response([conn("azure", "connected", { profileDone: true }), conn("google", "connected"), conn("ripor", "attention"), conn("chat", "optional")]))).toEqual({ azure: "connected", google: "connected", ripor: "missing", chat: "missing" });
    expect(toolsFrom(response([conn("azure", "connected", { profileDone: false }), conn("google", "disconnected"), conn("ripor", "disconnected"), conn("chat", "connected")]))).toEqual({ azure: "missing", google: "missing", ripor: "missing", chat: "connected" });
  });

  it("un diagnóstico sin datos no es 'falta': es ilegible", () => {
    expect(toolsFrom(response([conn("azure", "disconnected")], { unreadable: true }))).toBeNull();
  });
});

describe.each(BACKENDS)("incorporación del área (%s)", (backend) => {
  /** Admin y tres personas; las herramientas de cada una salen de `tools` (por correo), no de ningún servicio. */
  async function web(tools: Record<string, Tools | null | "falla">) {
    const calls: string[] = [];
    const emailOf = new Map<string, string>();
    const source: ToolsSource = async (u) => {
      calls.push(u.id);
      const t = tools[emailOf.get(u.id) ?? ""];
      if (t === "falla") throw new Error("diagnóstico caído");
      return t ?? null;
    };
    const a = await makeApp(backend, "multi", {}, FAST, true, { incorporation: createIncorporation(source) });
    const admin = await bootstrapAdmin(a);
    const ana = await addMember(a, admin, "ana@ejemplo.com", "Ana Pérez");
    const luis = await addMember(a, admin, "luis@ejemplo.com", "Luis Gómez");
    const eva = await addMember(a, admin, "eva@ejemplo.com", "Eva Ruiz");
    for (const p of [ana, luis, eva]) emailOf.set(p.user.id, p.user.email!);
    return { a, admin, ana, luis, eva, calls };
  }
  const report = (r: { body: Record<string, unknown> }) => r.body as unknown as IncorporationReport;

  it("solo admin: la persona recibe 403 y sin sesión 401", async () => {
    const { a, ana, calls } = await web({});
    const denied = await ana.browser.req("GET", "/api/admin/incorporacion");
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: "forbidden" });
    expect(denied.raw).not.toContain("ana@ejemplo.com");
    expect(calls).toEqual([]); // ni siquiera se leyeron las herramientas de nadie
    expect((await new Browser(a).req("GET", "/api/admin/incorporacion")).status).toBe(401);
  });

  it("estado por persona: herramientas, primer registro, recordatorios y siguiente paso; resumen arriba", async () => {
    const { a, admin, ana, luis, eva } = await web({
      "ana@ejemplo.com": { azure: "connected", google: "connected", ripor: "connected", chat: "connected" },
      "luis@ejemplo.com": { azure: "connected", google: "missing", ripor: "missing", chat: "missing" },
      "eva@ejemplo.com": { azure: "connected", google: "connected", ripor: "connected", chat: "missing" },
    });
    // Ana registró (aprobó una escritura); Eva solo tiene historial de recordatorios y los apagó.
    await a.store.audit(ana.user.id, "approval.approved", "azure_task_apply");
    await a.store.syncReminders(eva.user.id, { pending: [{ day: "2026-11-04", reasons: ["ripor"] }], resolve: true, runDay: "2026-11-04", checkedAt: 1 });
    await a.store.setReminderPrefs(eva.user.id, { enabled: false });

    const r = await admin.req("GET", "/api/admin/incorporacion");
    expect(r.status).toBe(200);
    const rep = report(r);
    expect(rep.summary).toEqual({ total: 4, complete: 1, inProgress: 3 });
    const by = (id: string) => rep.people.find((p) => p.userId === id)!;
    expect(by(ana.user.id)).toMatchObject({ name: "Ana Pérez", activated: true, firstRegistration: true, reminders: true, complete: true, nextStep: null, tools: { chat: "connected" } });
    expect(by(luis.user.id)).toMatchObject({ firstRegistration: false, reminders: true, complete: false, nextStep: "Conectar su cuenta de Google." });
    expect(by(eva.user.id)).toMatchObject({ firstRegistration: true, reminders: false, complete: false, nextStep: "Activar los recordatorios del registro diario." });
    // La administración (sin herramientas leídas) queda como no incorporada; las que van al día, al final.
    expect(rep.people.find((p) => p.email === "admin@empresa.co")).toMatchObject({ complete: false });
    expect(rep.people.at(-1)!.userId).toBe(ana.user.id);
    expect((await a.store.auditEntries(50)).some((e) => e.action === "admin.incorporacion.view" && e.detail === "4 personas")).toBe(true);
  });

  it("una cuenta sin activar no lee herramientas; una lectura caída o ilegible dice que no se pudo leer; las desactivadas no cuentan", async () => {
    const { admin, ana, luis, eva, calls } = await web({ "ana@ejemplo.com": "falla", "luis@ejemplo.com": null });
    const pending = await admin.req("POST", "/api/admin/users", { name: "Pía Soto", email: "pia@ejemplo.com", role: "usuario", password: INITIAL });
    expect(pending.status).toBe(200);
    expect((await admin.req("PATCH", `/api/admin/users/${eva.user.id}`, { disabled: true })).status).toBe(200);

    const rep = report(await admin.req("GET", "/api/admin/incorporacion"));
    const by = (email: string) => rep.people.find((p) => p.email === email)!;
    expect(rep.people.map((p) => p.email)).not.toContain("eva@ejemplo.com");
    expect(by("pia@ejemplo.com")).toMatchObject({ activated: false, nextStep: "Entrar con la contraseña inicial y cambiarla por la suya.", tools: { azure: "unknown" } });
    expect(calls).not.toContain((pending.body as unknown as { id: string }).id);
    for (const p of [ana, luis]) expect(by(p.user.email!)).toMatchObject({ tools: { azure: "unknown", google: "unknown", ripor: "unknown" }, complete: false, nextStep: expect.stringMatching(/No se pudo leer/) });
  });

  it("no expone secretos ni contenido: solo los campos del contrato", async () => {
    const leaky = { azure: "connected", google: "connected", ripor: "connected", chat: "missing", pat: "PAT-SECRETO-123", session: "COOKIE-SECRETA", token: "TOKEN-SECRETO" } as unknown as Tools;
    const { a, admin, ana } = await web({ "ana@ejemplo.com": leaky });
    await a.store.audit(ana.user.id, "approval.approved", "DETALLE-DEL-REGISTRO");
    await a.store.syncReminders(ana.user.id, { pending: [{ day: "2026-11-03", reasons: ["azure", "ripor"] }], resolve: true, runDay: null, checkedAt: 1 });

    const r = await admin.req("GET", "/api/admin/incorporacion");
    expect(r.status).toBe(200);
    expect(r.raw).not.toMatch(/SECRET|PAT-|COOKIE|TOKEN|DETALLE|2026-11-03|azure_task|prompt/i);
    expect(Object.keys(r.body).sort()).toEqual(["generatedAt", "people", "summary"]);
    for (const p of report(r).people) {
      expect(Object.keys(p).sort()).toEqual(["activated", "complete", "email", "firstRegistration", "name", "nextStep", "reminders", "tools", "userId"]);
      expect(Object.keys(p.tools).sort()).toEqual(["azure", "chat", "google", "ripor"]);
    }
  });
});
