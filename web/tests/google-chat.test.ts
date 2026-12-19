/**
 * Publicar en Google Chat desde las automatizaciones: por el enlace del espacio (webhook), cada mensaje en su hilo y firmado,
 * con vista previa y permiso, sin repetir lo ya publicado ni reenviar lo incierto. Google Chat es un doble (fetch simulado) y
 * Azure el del CLI (LINKY_AZURE_MODE=mock): nada sale de la máquina.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { postToSpace } from "../../agent/lib/chat/webhook.js";
import type { Automation, AutomationRun } from "../shared/work.js";
import { reviewOut } from "../server/work/googleChat.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const SPACE = "https://chat.googleapis.com/v1/spaces/AAAAprueba/messages?key=llave-de-prueba&token=token-de-prueba";

/** Google Chat simulado: guarda cada envío y responde lo que diga `answer` (por defecto, 200). */
function fakeChat() {
  const posts: Array<{ url: string; body: { text: string; thread?: { threadKey: string } } }> = [];
  const state = { answer: (_n: number) => 200 };
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)) as never });
    const status = state.answer(posts.length);
    return new Response("{}", { status });
  }) as typeof globalThis.fetch;
  return { posts, state, fetch };
}

describe("enlace del espacio", () => {
  it("con clave de hilo responde en ese hilo (o lo abre); sin clave, un mensaje suelto", async () => {
    const chat = fakeChat();
    expect(await postToSpace(SPACE, "Hola", chat.fetch, { threadKey: "revision-2026-12-18-ana" })).toEqual({ estado: "enviado" });
    expect(chat.posts[0].url).toBe(`${SPACE}&messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`);
    expect(chat.posts[0].body).toEqual({ text: "Hola", thread: { threadKey: "revision-2026-12-18-ana" } });
    await postToSpace(SPACE, "Suelto", chat.fetch, { threadKey: "no vale" });
    expect(chat.posts[1]).toEqual({ url: SPACE, body: { text: "Suelto" } });
    chat.state.answer = () => 503;
    expect((await postToSpace(SPACE, "x", chat.fetch)).estado).toBe("incierto");
    chat.state.answer = () => 404;
    expect((await postToSpace(SPACE, "x", chat.fetch)).estado).toBe("no_enviado");
  });

  it("la revisión: el mensaje de cada persona y de cada líder en su propio hilo del día; el general en el suyo", () => {
    const out = reviewOut(
      [
        { tipo: "persona", destinatario: { nombre: "Ana Pérez", correo: "ana@ejemplo.com" }, texto: "@Ana Pérez  Revisión Azure" },
        { tipo: "lider", destinatario: { nombre: "Laura Ríos", etiqueta: "LAURA RIOS" }, texto: "Listas para cerrar" },
        { tipo: "general", texto: "Favor no olvidar crear sus tareas !" },
      ],
      "2026-12-18",
    );
    expect(out.map((m) => [m.para, m.hilo])).toEqual([
      ["Ana Pérez", "revision-2026-12-18-ana-ejemplo-com"],
      ["Laura Ríos", "revision-2026-12-18-lider-laura-rios"],
      ["Todo el equipo", "revision-2026-12-18-general"],
    ]);
  });
});

describe.each(BACKENDS)("publicar en Google Chat en %s", (backend) => {
  async function area() {
    const chat = fakeChat();
    const a = await makeApp(backend, "multi", {}, FAST, false, { workspaces: mock, workOptions: { chatFetch: chat.fetch } });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "lider@ejemplo.com", "Laura Ríos", "203.0.113.61", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.62", { leaderId: lider.user.id });
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
    return { a, chat, admin, lider, ana };
  }

  it("la revisión al espacio: vista previa, permiso, cada persona en su hilo y firmada; el mismo día no se repite", async () => {
    const { chat, lider, ana } = await area();
    const draft = { nombre: "Revisión al espacio", cuando: { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "08:00" }, pasos: [{ tipo: "revision", publicar: true }] };
    // Sin espacio conectado no se guarda; un usuario no publica la revisión del equipo.
    const none = await lider.browser.req("POST", "/api/automations", draft);
    expect(none.status).toBe(409);
    expect(String(none.body.message ?? none.body.error)).toMatch(/Conectores › Google Chat/);
    expect((await lider.browser.req("PUT", "/api/connectors/chat/space", { enlace: SPACE, nombre: "Equipo Datos", equipo: true })).status).toBe(200);
    expect((await ana.browser.req("POST", "/api/automations", draft)).status).toBe(409);

    const made = (await lider.browser.req("POST", "/api/automations", draft)).body as unknown as Automation;
    expect(made.pasos).toEqual([{ tipo: "revision", publicar: true }]);
    const wait = (await lider.browser.req("POST", `/api/automations/${made.id}/run`)).body as unknown as AutomationRun;
    expect(wait.estado).toBe("espera");
    expect(wait.porque).toMatch(/lee todo el equipo/);
    expect(wait.detalle).toEqual(expect.arrayContaining([expect.stringMatching(/^En «Equipo Datos», por su enlace; cada mensaje en su hilo:/)]));
    expect(chat.posts).toHaveLength(0);

    const done = (await lider.browser.req("POST", `/api/automations/runs/${wait.id}`, { decision: "aplicar" })).body as unknown as AutomationRun;
    expect(done.estado).toBe("hecha");
    expect(done.detalle[0]).toBe(`${chat.posts.length} de ${chat.posts.length} mensajes publicados en «Equipo Datos», por su enlace.`);
    expect(chat.posts.length).toBe(wait.mensajes!.length);
    for (const p of chat.posts) {
      expect(p.url).toMatch(/messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD$/);
      expect(p.body.text.startsWith("*Laura Ríos*\n")).toBe(true);
      expect(p.body.thread?.threadKey).toMatch(/^revision-2026-11-27-/);
    }
    expect(new Set(chat.posts.map((p) => p.body.thread?.threadKey)).size).toBe(chat.posts.length);
    expect(chat.posts.at(-1)?.body.text).toBe("*Laura Ríos*\nFavor no olvidar crear sus tareas !");

    const again = (await lider.browser.req("POST", `/api/automations/${made.id}/run`)).body as unknown as AutomationRun;
    expect(again.estado).toBe("nada");
    expect(again.detalle).toContain("Ya estaba publicado hoy: no se repitió.");
    expect(chat.posts.length).toBe(wait.mensajes!.length);
  }, 180_000);

  it("una persona publica en el espacio que su líder compartió; lo incierto se detiene y no se reenvía", async () => {
    const { chat, lider, ana } = await area();
    const draft = { nombre: "Aviso al espacio", cuando: { tipo: "semanal", dias: [1, 2, 3, 4, 5], hora: "16:00" }, pasos: [{ tipo: "google_chat", texto: "Hoy cierro con todo entregado." }, { tipo: "google_chat", texto: "Mañana sigo con la HU de tableros." }], sinPreguntar: true };
    expect((await ana.browser.req("POST", "/api/automations", draft)).status).toBe(409);
    await lider.browser.req("PUT", "/api/connectors/chat/space", { enlace: SPACE, nombre: "Equipo Datos", equipo: true });
    const made = (await ana.browser.req("POST", "/api/automations", draft)).body as unknown as Automation;

    // Ver qué haría: no envía nada.
    const preview = (await ana.browser.req("POST", "/api/automations/preview", draft)).body as { pasos: Array<{ lineas: string[] }> };
    expect(preview.pasos[0].lineas).toEqual(["Publicaría 1 mensaje.", "En «Equipo Datos», por su enlace:", "«Hoy cierro con todo entregado.»"]);
    expect(chat.posts).toHaveLength(0);

    chat.state.answer = (n) => (n === 1 ? 503 : 200);
    const first = (await ana.browser.req("POST", `/api/automations/${made.id}/run`)).body as unknown as AutomationRun;
    expect(first.estado).toBe("fallida");
    expect(first.detalle).toEqual(expect.arrayContaining([expect.stringMatching(/no se sabe si llegó .*Míralo en el espacio antes de repetirlo/)]));
    expect(chat.posts).toHaveLength(1);
    expect(chat.posts[0].body).toEqual({ text: "*Ana Pérez*\nHoy cierro con todo entregado." });

    // Otra vez: lo incierto no se reenvía; sigue con lo que faltaba.
    const second = (await ana.browser.req("POST", `/api/automations/${made.id}/run`)).body as unknown as AutomationRun;
    expect(second.detalle).toContain("Ya estaba publicado hoy: no se repitió.");
    expect(chat.posts.map((p) => p.body.text)).toEqual(["*Ana Pérez*\nHoy cierro con todo entregado.", "*Ana Pérez*\nMañana sigo con la HU de tableros."]);
  }, 180_000);
});
