/**
 * «Revisión Azure» del equipo en la web: quién la ve, los ajustes del admin, que las etiquetas de líder lleguen a cada
 * persona y la automatización que la arma a su hora sin publicar. El CLI corre de verdad contra el doble de Azure
 * (LINKY_AZURE_MODE=mock): nunca se toca Azure ni Chat.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { TeamReviewView } from "../shared/review.js";
import type { Automation, AutomationRun } from "../shared/work.js";
import { accessEnv } from "../server/linky/access.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });

describe.each(BACKENDS)("Revisión Azure del equipo en %s", (backend) => {
  async function area() {
    const a = await makeApp(backend, "multi", {}, FAST, false, { workspaces: mock });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "lider@ejemplo.com", "Laura Ríos", "203.0.113.51", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.52", { leaderId: lider.user.id });
    return { a, admin, lider, ana };
  }

  it("solo líder y admin la ven; los ajustes son del admin y las etiquetas llegan a cada persona", async () => {
    const { a, admin, lider, ana } = await area();
    expect((await ana.browser.req("GET", "/api/team/review")).status).toBe(403);
    const settings = { etiquetasLider: ["Equipo Datos", "Equipo Datos"], excluir: ["cuenta.servicio@ejemplo.com"], proyecto: "Proyecto Demo" };
    for (const who of [ana, lider]) expect((await who.browser.req("PUT", "/api/admin/review/settings", settings)).status).toBe(403);
    expect((await admin.req("PUT", "/api/admin/review/settings", { ...settings, etiquetasLider: ["A;B"] })).status).toBe(400);
    const saved = await admin.req("PUT", "/api/admin/review/settings", settings);
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ ajustes: { etiquetasLider: ["Equipo Datos"], excluir: ["cuenta.servicio@ejemplo.com"], proyecto: "Proyecto Demo" }, etiquetas: ["Equipo Datos", "LAURA RIOS"] });

    // Cada persona recibe las etiquetas válidas (E7); líder y admin, además, a quién no revisar y el proyecto del área.
    expect(JSON.parse(await accessEnv(a.store, ana.user.id))).toEqual({ role: "usuario", leaderTags: ["Equipo Datos", "LAURA RIOS"] });
    expect(JSON.parse(await accessEnv(a.store, lider.user.id))).toMatchObject({ role: "lider", leaderTags: ["Equipo Datos", "LAURA RIOS"], review: { exclude: ["cuenta.servicio@ejemplo.com"], project: "Proyecto Demo" } });

    // Admin: el área. La persona del ejemplo tiene una entregada sin evidencia ni entrega planeada y dos abiertas con alertas.
    const r = await admin.req("GET", "/api/team/review");
    expect(r.status).toBe(200);
    const view = r.body as unknown as TeamReviewView;
    expect(view.hoy).toBe("2026-11-27");
    const demo = view.mensajes.find((m) => m.destinatario?.nombre === "Persona Demo")!;
    expect(demo.texto.split("\n").slice(0, 4)).toEqual([
      "@Persona Demo  Revisión Azure (27-11)",
      "Proyecto Demo · Sprint 12 (16-11 al 04-12)",
      "Tareas entregadas que no se pueden cerrar:",
      "• #4101 Diseñar modelo de datos del tablero - Datos — E1: sin evidencia (sin comentarios con enlace, imagen ni línea Artefactos); E5: falta entrega planeada",
    ]);
    expect(view.mensajes.at(-1)).toEqual({ tipo: "general", texto: "Favor no olvidar crear sus tareas !" });
    expect(view.publicacion).toMatch(/no la publica/);

    // Líder: su equipo (su etiqueta y las personas a su cargo), no el área.
    const mine = (await lider.browser.req("GET", "/api/team/review")).body as unknown as TeamReviewView;
    expect(mine.personas.map((p) => p.persona.correo)).toEqual(["responsable.demo@ejemplo.com"]);
    expect(mine.lideres.map((l) => l.etiqueta)).toEqual(["LAURA RIOS"]);
    expect((await a.store.auditEntries(50)).map((e) => e.action)).toEqual(expect.arrayContaining(["admin.review.settings", "team.review.view"]));
  }, 180_000);

  it("la automatización arma la revisión y deja cada mensaje en su registro, sin publicar; un usuario no la crea", async () => {
    const { admin, lider, ana } = await area();
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
    const draft = { nombre: "Revisión Azure del equipo", cuando: { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "08:00" }, hacer: { tipo: "revision" } };
    expect((await ana.browser.req("POST", "/api/automations", draft)).status).toBe(409);
    const made = (await lider.browser.req("POST", "/api/automations", draft)).body as unknown as Automation;
    expect(made.pasos).toEqual([{ tipo: "revision", publicar: false }]);
    const run = (await lider.browser.req("POST", `/api/automations/${made.id}/run`)).body as unknown as AutomationRun;
    expect(run.estado).toBe("hecha");
    expect(run.detalle[0]).toMatch(/^\d+ mensajes: \d+ de \d+ personas con algo por corregir/);
    expect(run.detalle).toContain("Vista previa: no se publica en Google Chat.");
    expect(run.mensajes?.at(-1)).toEqual({ para: "Todo el equipo", texto: "Favor no olvidar crear sus tareas !" });
    // Ana, a cargo de la líder: su nombre en Azure, sin Tasks en el sprint del área.
    expect(run.mensajes?.find((m) => m.para === "Responsable Demo")?.texto).toMatch(/^@Responsable Demo {2}Revisión Azure \(27-11\)\nProyecto Demo · Sprint 12 \(16-11 al 04-12\)\nNo tienes ninguna tarea registrada en este sprint\./);
  }, 180_000);
});
