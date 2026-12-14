/**
 * Roles de área (usuario, scrum, líder): solo el admin los asigna; el servidor los hace cumplir en las rutas, en las
 * herramientas del chat y en el alcance que recibe el CLI. Un líder ve las horas de su equipo y nada más: ni las de
 * otras personas ni el contenido (chats, archivos, memoria) de su propio equipo.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { AdminUser } from "../shared/protocol.js";
import type { TeamHours } from "../shared/hours.js";
import { accessEnv } from "../server/linky/access.js";
import { createHoursReports } from "../server/linky/hoursReport.js";
import { buildToolSet, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import type { Workspace } from "../server/linky/workspace.js";
import { Browser, FAST, INITIAL, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

/** Informe de horas sin CLI: nadie tiene Azure conectado, así cada persona sale como fila sin leer nada. */
const offline = () => createHoursReports({ connected: async () => false, run: async () => ({ ok: false, text: "", json: null, timedOut: false }) });

describe.each(BACKENDS)("roles de área en %s", (backend) => {
  async function area() {
    const a = await makeApp(backend, "multi", {}, FAST, false, { hours: offline() });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "davis@empresa.co", "Davis Díaz", "203.0.113.31", { areaRole: "lider", teamTag: "DAVIS DIAZ" });
    const ana = await addMember(a, admin, "ana@empresa.co", "Ana Pérez", "203.0.113.32", { leaderId: lider.user.id });
    const luis = await addMember(a, admin, "luis@empresa.co", "Luis Gómez", "203.0.113.33");
    return { a, admin, lider, ana, luis };
  }

  it("solo el admin asigna rol de área, persona a cargo y etiqueta; con reglas: la persona a cargo es scrum o líder activo", async () => {
    const { a, admin, lider, ana, luis } = await area();
    expect(lider.user).toMatchObject({ areaRole: "lider", teamTag: "DAVIS DIAZ", leaderId: null });
    expect(ana.user).toMatchObject({ areaRole: "usuario", leaderId: lider.user.id, teamTag: null });
    // La persona a cargo: ni un usuario, ni ella misma, ni una cuenta que no existe.
    for (const leaderId of [luis.user.id, ana.user.id, "00000000-0000-4000-8000-000000000000"]) {
      expect((await admin.req("PATCH", `/api/admin/users/${ana.user.id}`, { leaderId })).body.error).toBe(MSG.leaderInvalid);
    }
    expect((await admin.req("PATCH", `/api/admin/users/${lider.user.id}`, { teamTag: "DAVIS; DIAZ" })).body.error).toBe(MSG.teamTag);
    expect((await admin.req("PATCH", `/api/admin/users/${luis.user.id}`, { areaRole: "jefe" })).status).toBe(400);
    // Un usuario no lleva etiqueta de equipo aunque se envíe.
    expect((await admin.req("PATCH", `/api/admin/users/${luis.user.id}`, { teamTag: "LUIS" })).body).toMatchObject({ teamTag: null });
    // El admin sí cambia el rol de área de su propia cuenta (no su rol de plataforma).
    const adminId = (await a.store.userByEmail("admin@empresa.co"))!.id;
    expect((await admin.req("PATCH", `/api/admin/users/${adminId}`, { areaRole: "scrum", teamTag: "ADMIN AREA" })).body).toMatchObject({ areaRole: "scrum", teamTag: "ADMIN AREA" });
    // Nadie se asigna rol ni equipo a sí mismo sin ser admin.
    for (const b of [ana.browser, lider.browser]) {
      const r = await b.req("PATCH", `/api/admin/users/${ana.user.id}`, { areaRole: "lider", leaderId: null });
      expect(r.status).toBe(403);
    }
    expect(await a.store.userById(ana.user.id)).toMatchObject({ areaRole: "usuario", leaderId: lider.user.id });
    // La sesión dice el rol que rige.
    expect((await ana.browser.session()).body.user).toMatchObject({ areaRole: "usuario", mustChangePassword: false });
    expect((await lider.browser.session()).body.user).toMatchObject({ areaRole: "lider" });
    // Bajar a usuario quita la etiqueta.
    expect(((await admin.req("PATCH", `/api/admin/users/${lider.user.id}`, { areaRole: "usuario" })).body as unknown as AdminUser).teamTag).toBeNull();
  });

  it("horas del equipo: el líder ve solo a quienes tiene a cargo; un usuario recibe 403; nadie ve el contenido de otra persona", async () => {
    const { a, admin, lider, ana, luis } = await area();
    const team = await lider.browser.req("GET", "/api/team/reports/hours");
    expect(team.status).toBe(200);
    expect((team.body as unknown as TeamHours).people.map((p) => p.email)).toEqual(["ana@empresa.co"]);
    for (const b of [ana.browser, luis.browser]) {
      const r = await b.req("GET", "/api/team/reports/hours");
      expect(r.status).toBe(403);
      expect(r.raw).not.toContain("ana@empresa.co");
    }
    // Desactivar o cambiar de líder saca a la persona del equipo.
    await admin.req("PATCH", `/api/admin/users/${ana.user.id}`, { leaderId: null });
    expect(((await lider.browser.req("GET", "/api/team/reports/hours")).body as unknown as TeamHours).people).toEqual([]);
    // Ni el líder lee por id el chat, la memoria o los archivos de su equipo, ni las rutas de admin.
    const conv = await a.store.createConversation(ana.user.id, "Chat de Ana");
    expect((await lider.browser.req("GET", `/api/conversations/${conv}`)).status).toBe(404);
    expect((await lider.browser.req("POST", "/api/chat", { kind: "message", conversationId: conv, text: "hola" })).status).toBe(404);
    expect((await lider.browser.req("GET", "/api/admin/users")).status).toBe(403);
    expect((await lider.browser.req("GET", "/api/admin/reports/hours")).status).toBe(403);
    expect((await a.store.auditEntries(100)).filter((e) => e.action === "auth.forbidden").length).toBeGreaterThanOrEqual(4);
  });

  it("el CLI recibe el alcance del rol en cada llamada: usuario solo lo suyo; líder su etiqueta y los correos de su equipo", async () => {
    const { a, admin, lider, ana, luis } = await area();
    expect(JSON.parse(await accessEnv(a.store, "multi", ana.user.id))).toEqual({ role: "usuario" });
    expect(JSON.parse(await accessEnv(a.store, "multi", lider.user.id))).toEqual({ role: "lider", teamTag: "DAVIS DIAZ", team: ["ana@empresa.co"] });
    await admin.req("PATCH", `/api/admin/users/${ana.user.id}`, { disabled: true });
    expect(JSON.parse(await accessEnv(a.store, "multi", lider.user.id))).toEqual({ role: "lider", teamTag: "DAVIS DIAZ", team: [] });
    // Una cuenta desactivada o que no existe: el alcance más estrecho. En modo single no hay rol de área.
    expect(JSON.parse(await accessEnv(a.store, "multi", ana.user.id))).toEqual({ role: "usuario" });
    expect(JSON.parse(await accessEnv(a.store, "multi", "00000000-0000-4000-8000-000000000000"))).toEqual({ role: "usuario" });
    expect(await accessEnv(a.store, "single", luis.user.id)).toBe("");
    // El espacio de Linky lo lee al llamar al CLI: si el admin cambia el rol, rige ya.
    const ws = a.workspaces.forUser((await a.store.userById(luis.user.id))!);
    expect(JSON.parse(await ws.access!())).toEqual({ role: "usuario" });
    await admin.req("PATCH", `/api/admin/users/${luis.user.id}`, { areaRole: "scrum", teamTag: "LUIS G" });
    expect(JSON.parse(await ws.access!())).toEqual({ role: "scrum", teamTag: "LUIS G", team: [] });
  });

  it("una cuenta nueva entra con usuario y contraseña inicial, no hay enlaces, y la persona la cambia", async () => {
    const { a, admin } = await area();
    const r = await admin.req("POST", "/api/admin/users", { name: "Eva Ríos", email: "eva@empresa.co", role: "member", password: INITIAL, areaRole: "scrum", teamTag: "EVA RIOS" });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/link|invitacion|https?:\/\//);
    expect(r.body).toMatchObject({ areaRole: "scrum", teamTag: "EVA RIOS", mustChangePassword: true });
    const eva = new Browser(a, "203.0.113.40");
    expect((await eva.login("eva@empresa.co", INITIAL)).status).toBe(200);
    expect((await eva.req("GET", "/api/team/reports/hours")).body).toMatchObject({ code: "password-change" });
  });
});

describe("herramientas del chat según el rol de área", () => {
  const ctxFor = async (areaRole: ToolContext["areaRole"], teamHours?: ToolContext["teamHours"]): Promise<ToolContext> => {
    const dir = await mkdtemp(path.join(tmpdir(), "linky-roles-"));
    const ws: Workspace = { userId: "u1", linkyDir: dir, scratchDir: dir, env: {} };
    const user = { id: "u1", name: "Persona", email: "p@empresa.co", role: "member", areaRole: areaRole ?? "usuario", leaderId: null, teamTag: null, mustChangePassword: false, onboarded: true, createdAt: 0, disabledAt: null } as const;
    return { user: { ...user }, areaRole, teamHours, conversationId: "c1", ws, files: {} as never, memory: {} as never, history: { messages: [], previews: {} } };
  };
  const daySchema = (set: Record<string, unknown>) => JSON.stringify((set.azure_day_preview as { inputSchema: { jsonSchema: unknown } }).inputSchema.jsonSchema);

  it("usuario: sin herramientas de equipo, sin crear HU ni cerrar; scrum y líder sí; sin rol de área, como el CLI", async () => {
    const usuario = buildToolSet(await ctxFor("usuario"));
    expect(usuario.equipo_horas).toBeUndefined();
    expect(daySchema(usuario)).not.toContain("allow_hu_create");
    expect(daySchema(usuario)).not.toContain("cerrado");
    for (const role of ["scrum", "lider"] as const) {
      const set = buildToolSet(await ctxFor(role, async () => ({})));
      expect(set.equipo_horas).toBeDefined();
      expect(daySchema(set)).toContain("cerrado");
      expect(daySchema(set)).not.toContain("allow_hu_create"); // lo decide el rol, no el modelo
    }
    const single = buildToolSet(await ctxFor(null));
    expect(single.equipo_horas).toBeUndefined();
    expect(daySchema(single)).toContain("allow_hu_create");
    expect(daySchema(single)).not.toContain("cerrado");
  });

  it("el servidor lo revisa otra vez: la herramienta de equipo y el cierre se niegan a un usuario aunque el modelo los pida", async () => {
    const ctx = await ctxFor("usuario");
    expect((await runTool("equipo_horas", {}, ctx)).text).toMatch(/no está disponible/);
    const closing = await runTool("azure_day_preview", { day: { date: "2026-12-14", activities: [] }, intents: { a1: "cerrado" } }, ctx);
    expect(closing.ok).toBe(false);
    expect(closing.text).toMatch(/no cierra/);
    const lider = await ctxFor("lider", async (sprint) => ({ equipo: ["ana@empresa.co"], sprint: sprint ?? null }));
    expect(JSON.parse((await runTool("equipo_horas", { sprint: "Sprint 21" }, lider)).text)).toEqual({ equipo: ["ana@empresa.co"], sprint: "Sprint 21" });
  });

  it("runApproved: una HU nueva o un cierre en el preview aprobado no se escriben con rol usuario", async () => {
    const ctx = await ctxFor("usuario");
    const file = path.join(ctx.ws.scratchDir, "preview.json");
    ctx.history.dayPreviewFile = file;
    ctx.history.previews.azure_day_preview = JSON.stringify({ snapshotHash: "h1", humanSummary: ["x"] });
    await writeFile(file, JSON.stringify({ changes: [{ op: "create", workItemType: "User Story", clientKey: "k" }] }));
    expect((await runApproved("azure_day_apply", { snapshot: "h1" }, ctx)).text).toMatch(/No se escribió nada: las HU las crea/);
    await writeFile(file, JSON.stringify({ changes: [{ op: "transition", workItemId: 7, toState: "Closed", intent: "cerrado", clientKey: "k" }] }));
    expect((await runApproved("azure_day_apply", { snapshot: "h1" }, ctx)).text).toMatch(/No se escribió nada: cerrar/);
    ctx.history.previews.azure_task_preview = JSON.stringify({ snapshotHash: "h2", campos: [{ campo: "State", referencia: "System.State", valor: "4. Cerrado" }] });
    expect((await runApproved("azure_task_apply", { snapshot: "h2" }, ctx)).text).toMatch(/No se escribió nada: cerrar/);
  });
});
