/**
 * La cuenta del área por la Google Chat API (OAuth de usuario), como en el servidor del área: el admin pone el cliente OAuth,
 * un líder conecta la cuenta (PKCE, estado de un solo uso, permisos completos), el permiso queda cifrado con la clave maestra,
 * se elige el espacio de su lista, y las automatizaciones leen el espacio y responden en el hilo con menciones de verdad. Si
 * Google deja de aceptar el permiso, avisa una vez; desconectar lo quita en Google. Google (OAuth y Chat API) es un doble:
 * nada sale de la máquina. Azure, el doble del CLI.
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { AreaChatView } from "../shared/areaChat.js";
import type { NoticesView } from "../shared/work.js";
import { CHAT_SCOPES, spaceName } from "../server/work/chatApi.js";
import { FAST, addMember, bootstrapAdmin, makeApp, type Workspaces } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

afterEach(closeTestStores);
afterAll(dropTestSchemas);

const mock = (base: Workspaces): Workspaces => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, LINKY_AZURE_MODE: "mock" } }) });
const CLIENT = { id: "123456789012-prueba.apps.googleusercontent.com", secreto: "GOCSPX-secreto-de-prueba" };
const SPACE = "spaces/AAAAprueba";

type ApiMsg = { name: string; text: string; thread: { name: string }; threadReply: boolean; sender: { name: string; displayName?: string; type: string }; annotations?: unknown[] };

/** Google simulado: OAuth (token, userinfo, revoke) y la Chat API de un espacio en memoria. */
function fakeGoogle() {
  const members: Record<string, string> = { "lider@ejemplo.com": "users/101", "responsable.demo@ejemplo.com": "users/102" };
  const st = { revoked: new Set<string>(), refreshes: 0, posts: [] as Array<{ query: Record<string, string>; body: { text: string; thread?: { name: string } } }>, grantScopes: CHAT_SCOPES.join(" "), tokenCalls: [] as Array<Record<string, string>> };
  const messages: ApiMsg[] = [];
  let n = 0;
  const add = (who: string, text: string, thread?: string, mentions: string[] = []) => {
    const name = `${SPACE}/messages/m${++n}`;
    const m: ApiMsg = { name, text, thread: { name: thread ?? `${SPACE}/threads/t${n}` }, threadReply: Boolean(thread), sender: { name: who, type: "HUMAN" }, annotations: mentions.map((u) => ({ type: "USER_MENTION", userMention: { user: { name: u } } })) };
    messages.push(m);
    return m;
  };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    if (url.href === "https://oauth2.googleapis.com/token") {
      st.tokenCalls.push(form);
      if (form.grant_type === "authorization_code") return form.code === "codigo-bueno" && form.code_verifier ? json(200, { access_token: "acceso-1", refresh_token: "permiso-1", expires_in: 3600, scope: st.grantScopes }) : json(400, { error: "invalid_grant" });
      if (st.revoked.has(form.refresh_token)) return json(400, { error: "invalid_grant" });
      st.refreshes++;
      return json(200, { access_token: `acceso-r${st.refreshes}`, expires_in: 3600 });
    }
    if (url.href === "https://oauth2.googleapis.com/revoke") return st.revoked.add(form.token), json(200, {});
    if (url.href === "https://openidconnect.googleapis.com/v1/userinfo") return json(200, { email: "Datos.Area@ejemplo.com" });
    if (!String((init?.headers as Record<string, string>)?.authorization ?? "").startsWith("Bearer acceso-")) return json(401, {});
    const path = url.pathname.replace(/^\/v1\//, "");
    if (path === "spaces") return json(200, { spaces: [{ name: SPACE, displayName: "Equipo Datos", spaceType: "SPACE" }, { name: "spaces/BBBBotro", displayName: "Anuncios", spaceType: "SPACE" }] });
    const member = /^spaces\/[\w-]+\/members\/users\/(.+)$/.exec(path);
    if (member) {
      const id = members[decodeURIComponent(member[1])];
      return id ? json(200, { name: `${SPACE}/members/x`, member: { name: id, type: "HUMAN" } }) : json(404, {});
    }
    if (path === `${SPACE}/messages` && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { text: string; thread?: { name: string } };
      st.posts.push({ query: Object.fromEntries(url.searchParams), body });
      const m = add("users/900", body.text, body.thread?.name);
      return json(200, { name: m.name });
    }
    if (path === `${SPACE}/messages`) {
      const filter = url.searchParams.get("filter");
      if (filter) return json(200, { messages: messages.filter((m) => `thread.name = ${m.thread.name}` === filter).slice(0, 1) });
      const size = Number(url.searchParams.get("pageSize") ?? 25);
      return json(200, { messages: [...messages].reverse().slice(0, size) });
    }
    return json(404, {});
  }) as typeof globalThis.fetch;
  return { fetch, st, add, messages };
}

describe("espacio", () => {
  it("de lo que se pegue sale el nombre que usa la API", () => {
    expect(spaceName("spaces/AAAAprueba")).toBe("spaces/AAAAprueba");
    expect(spaceName("https://chat.google.com/room/AAAAprueba?cls=7")).toBe("spaces/AAAAprueba");
    expect(spaceName("https://mail.google.com/chat/u/0/#chat/space/AAAAprueba")).toBe("spaces/AAAAprueba");
    expect(spaceName("https://otra.com/room/AAAA")).toBeNull();
  });
});

describe.each(BACKENDS)("cuenta del área por la Google Chat API en %s", (backend) => {
  async function area() {
    const g = fakeGoogle();
    const clock = { t: Date.now() };
    let work!: Parameters<NonNullable<Parameters<typeof makeApp>[5]["onRoutes"]>>[0]["work"];
    const a = await makeApp(backend, "multi", {}, FAST, false, { workspaces: mock, workOptions: { areaDriver: null, googleFetch: g.fetch, now: () => clock.t }, onRoutes: (r) => (work = r.work) });
    const admin = await bootstrapAdmin(a);
    const lider = await addMember(a, admin, "lider@ejemplo.com", "Laura Ríos", "203.0.113.111", { role: "lider", teamTag: "LAURA RIOS" });
    const ana = await addMember(a, admin, "responsable.demo@ejemplo.com", "Ana Pérez", "203.0.113.112", { leaderId: lider.user.id });
    await admin.req("PUT", "/api/admin/review/settings", { etiquetasLider: ["Equipo Datos"], excluir: [], proyecto: "Proyecto Demo" });
    const view = async (who = lider) => (await who.browser.req("GET", "/api/connectors/chat/area")).body as unknown as AreaChatView;
    /** Conecta la cuenta como lo hace la interfaz: empezar, «volver» de Google con el código, elegir el espacio. */
    const connect = async () => {
      await admin.req("PUT", "/api/connectors/chat/area/cliente", CLIENT);
      const { url } = (await lider.browser.req("POST", "/api/connectors/chat/area/oauth/start")).body as { url: string };
      const state = new URL(url).searchParams.get("state")!;
      expect((await lider.browser.req("POST", "/api/connectors/chat/area/oauth/finish", { code: "codigo-bueno", state })).body).toEqual({ correo: "datos.area@ejemplo.com" });
      await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: SPACE, nombre: "Equipo Datos" });
    };
    const pass = async () => {
      clock.t += 4 * 60_000;
      await work.automations.tick();
      await work.automations.idle();
    };
    return { a, g, clock, view, connect, pass, admin, lider, ana };
  }

  it("el admin pone el cliente; un líder conecta la cuenta una vez con PKCE y queda cifrada; elige el espacio de su lista", async () => {
    const { a, g, view, admin, lider, ana } = await area();
    expect(await view()).toMatchObject({ modo: null, cliente: { listo: false, redireccion: expect.stringMatching(/^http:\/\/.+\/cuenta-area$/) }, admin: false, puede: true });
    expect((await lider.browser.req("PUT", "/api/connectors/chat/area/cliente", CLIENT)).status).toBe(403);
    expect((await admin.req("PUT", "/api/connectors/chat/area/cliente", { ...CLIENT, id: "otra-cosa" })).status).toBe(400);
    expect((await admin.req("PUT", "/api/connectors/chat/area/cliente", CLIENT)).status).toBe(200);
    expect(await a.store.platformSetting("secreto:cuenta-area.cliente")).not.toContain("GOCSPX");
    expect(await view()).toMatchObject({ modo: "api", cliente: { listo: true, desde: "panel" }, autorizada: null, ventana: false });

    expect((await ana.browser.req("POST", "/api/connectors/chat/area/oauth/start")).status).toBe(403);
    const { url } = (await lider.browser.req("POST", "/api/connectors/chat/area/oauth/start")).body as { url: string };
    const q = new URL(url).searchParams;
    expect(url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?")).toBe(true);
    expect({ client: q.get("client_id"), redirect: q.get("redirect_uri"), offline: q.get("access_type"), method: q.get("code_challenge_method") }).toEqual({ client: CLIENT.id, redirect: "http://127.0.0.1:4780/cuenta-area", offline: "offline", method: "S256" });
    expect(q.get("scope")!.split(" ")).toEqual(CHAT_SCOPES);
    expect((await lider.browser.req("POST", "/api/connectors/chat/area/oauth/finish", { code: "codigo-bueno", state: "x".repeat(43) })).status).toBe(409);
    // El estado no sirve dos veces: el intento fallido lo gastó.
    expect((await lider.browser.req("POST", "/api/connectors/chat/area/oauth/finish", { code: "codigo-bueno", state: q.get("state")! })).status).toBe(409);

    const again = new URL(((await lider.browser.req("POST", "/api/connectors/chat/area/oauth/start")).body as { url: string }).url).searchParams;
    g.st.grantScopes = CHAT_SCOPES.filter((s) => !s.endsWith("chat.messages.create")).join(" ");
    const partial = await lider.browser.req("POST", "/api/connectors/chat/area/oauth/finish", { code: "codigo-bueno", state: again.get("state")! });
    expect(partial.status).toBe(422);
    expect(String(partial.body.message ?? partial.body.error)).toMatch(/chat\.messages\.create/);
    g.st.grantScopes = CHAT_SCOPES.join(" ");

    const third = new URL(((await lider.browser.req("POST", "/api/connectors/chat/area/oauth/start")).body as { url: string }).url).searchParams;
    expect((await lider.browser.req("POST", "/api/connectors/chat/area/oauth/finish", { code: "codigo-bueno", state: third.get("state")! })).body).toEqual({ correo: "datos.area@ejemplo.com" });
    const exchange = g.st.tokenCalls.find((c) => c.grant_type === "authorization_code" && c.code === "codigo-bueno")!;
    expect(exchange).toMatchObject({ client_id: CLIENT.id, client_secret: CLIENT.secreto, redirect_uri: "http://127.0.0.1:4780/cuenta-area" });
    expect(await a.store.platformSetting("secreto:cuenta-area.permiso")).not.toContain("permiso-1");
    expect(await view()).toMatchObject({ autorizada: { correo: "datos.area@ejemplo.com" }, cuenta: null });

    expect((await lider.browser.req("GET", "/api/connectors/chat/area/espacios")).body).toEqual({ espacios: [{ name: "spaces/BBBBotro", nombre: "Anuncios" }, { name: SPACE, nombre: "Equipo Datos" }] });
    expect((await lider.browser.req("PUT", "/api/connectors/chat/area", { enlace: "https://chat.google.com/room/AAAAprueba", nombre: "Equipo Datos" })).status).toBe(200);
    expect((await view()).cuenta).toMatchObject({ enlace: SPACE, espacio: "Equipo Datos", correo: "datos.area@ejemplo.com" });
    g.add("users/102", "Un mensaje privado del equipo");
    const t = await lider.browser.req("POST", "/api/connectors/chat/area/test");
    expect(t.body).toEqual({ ok: true, correo: "datos.area@ejemplo.com", mensajes: 1, problema: null });
    expect(t.raw).not.toContain("privado");
    expect((await a.store.auditEntries(80)).map((e) => e.action)).toEqual(expect.arrayContaining(["connector.chat.area.client", "connector.chat.area.oauth", "connector.chat.area.save", "connector.chat.area.test"]));
  }, 120_000);

  it("por la API: alguien del equipo responde en su hilo de la revisión y Linky contesta en ese hilo mencionándole", async () => {
    const { g, connect, pass, lider } = await area();
    await connect();
    const root = g.add("users/900", "*Laura Ríos*\n@Ana Pérez  Revisión Azure (27-11)\nNo tienes ninguna tarea registrada en este sprint.", undefined, ["users/102"]);
    await lider.browser.req("POST", "/api/automation-templates/fabrica:responder-revision/use", {});
    await pass(); // primera lectura: solo toma nota
    g.add("users/102", "@Laura Ríos ya corregí", root.thread.name, ["users/101"]);
    await pass();
    expect(g.st.posts).toHaveLength(1);
    expect(g.st.posts[0].query).toEqual({ messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" });
    expect(g.st.posts[0].body.thread).toEqual({ name: root.thread.name });
    expect(g.st.posts[0].body.text).toMatch(/^\*Laura Ríos\*\n<users\/102> Aún falta:\n/);
    await pass();
    expect(g.st.posts).toHaveLength(1);
  }, 180_000);

  it("si Google deja de aceptar el permiso avisa una vez; desconectar lo quita en Google y deja el cliente", async () => {
    const { a, g, clock, view, connect, lider, admin, ana } = await area();
    await connect();
    g.st.revoked.add("permiso-1");
    clock.t += 2 * 3600_000; // el acceso en memoria venció: hay que renovarlo y Google ya no acepta el permiso
    for (let i = 0; i < 2; i++) expect((await lider.browser.req("POST", "/api/connectors/chat/area/test")).body).toMatchObject({ ok: false, problema: expect.stringMatching(/ya no acepta el permiso/) });
    const lost = "La cuenta del área para Google Chat perdió su permiso";
    const titles = async (who: typeof ana) => ((await who.browser.req("GET", "/api/notices")).body as unknown as NoticesView).avisos.map((n) => n.titulo);
    expect((await titles(lider)).filter((t) => t === lost)).toHaveLength(1);
    expect(((await admin.req("GET", "/api/notices")).body as unknown as NoticesView).avisos.filter((n) => n.titulo === lost)).toEqual([expect.objectContaining({ enlace: { tipo: "conectores" } })]);
    expect(await titles(ana)).not.toContain(lost);
    expect((await view()).cuenta?.problema).toMatch(/conéctala otra vez/);

    const before = g.st.revoked.size;
    g.st.revoked.clear();
    expect(before).toBe(1);
    expect((await view(lider)).autorizada).not.toBeNull();
    await lider.browser.req("DELETE", "/api/connectors/chat/area");
    expect(g.st.revoked.has("permiso-1")).toBe(true);
    expect(await view()).toMatchObject({ modo: "api", cliente: { listo: true }, autorizada: null, cuenta: null });
    expect(await a.store.platformSetting("secreto:cuenta-area.permiso")).toBeNull();
    // Sin la cuenta, lo que lee el espacio no se guarda.
    expect((await lider.browser.req("POST", "/api/automation-templates/fabrica:responder-revision/use", {})).status).toBe(404);
  }, 180_000);
});

