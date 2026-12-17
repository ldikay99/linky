/**
 * GitHub en la web, de punta a punta sobre el CLI real y el GitHub simulado (LINKY_GITHUB_MODE=mock): la tarjeta del conector,
 * «Conectar con GitHub» con código, el token como alterna, los correos y desconectar. Nada llama a GitHub.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { Connector, GitHubDeviceStart } from "../shared/protocol.js";
import { mapConnector } from "../server/linky/connectors.js";
import { addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const saved = { mode: process.env.LINKY_GITHUB_MODE, id: process.env.LINKY_GITHUB_CLIENT_ID };
beforeAll(() => {
  process.env.LINKY_GITHUB_MODE = "mock";
});
afterEach(() => {
  closeTestStores();
  if (saved.id === undefined) delete process.env.LINKY_GITHUB_CLIENT_ID;
  else process.env.LINKY_GITHUB_CLIENT_ID = saved.id;
});
afterAll(() => {
  if (saved.mode === undefined) delete process.env.LINKY_GITHUB_MODE;
  else process.env.LINKY_GITHUB_MODE = saved.mode;
});

describe("la tarjeta de GitHub a partir del diagnóstico", () => {
  const check = (login: string, over: Record<string, unknown> = {}) => ({ area: `github github.com/${login}`, ok: true, detail: "2 correos · solo repos públicos", cuenta: login, ...over });
  it("opcional sin cuentas; con varias, cada una con su estado, y lo que falla dicho claro", () => {
    expect(mapConnector("github", [])).toMatchObject({ state: "optional", githubAccounts: [] });
    const two = mapConnector("github", [check("persona-demo"), check("persona-casa", { vence: "2099-01-01" })]);
    expect(two).toMatchObject({ state: "connected", account: "persona-demo, persona-casa", details: ["Conectado como persona-demo y persona-casa"] });
    expect(two.githubAccounts).toEqual([
      { host: "github.com", login: "persona-demo", state: "connected", detail: "2 correos · solo repos públicos" },
      { host: "github.com", login: "persona-casa", state: "connected", detail: "2 correos · solo repos públicos", expiresOn: "2099-01-01" },
    ]);
    const broken: Connector = mapConnector("github", [check("persona-demo"), check("persona-casa", { ok: false, fallo: "vencida", detail: "GitHub no aceptó el token" })]);
    expect(broken).toMatchObject({ state: "attention", label: "Acceso vencido", error: "El acceso de persona-casa no funciona: conéctala de nuevo" });
    expect(mapConnector("github", [check("persona-demo", { ok: false, fallo: "sin_respuesta" })])).toMatchObject({ label: "Sin respuesta" });
    expect(mapConnector("github", [{ area: "github github.empresa-demo.com/persona-demo", ok: false, fallo: "revisar", detail: "El acceso vence el 2026-12-01: conéctala de nuevo" }])).toMatchObject({ label: "Por vencer", state: "attention" });
  });
});

describe("GitHub desde la web", () => {
  async function person() {
    const a = await makeApp("sqlite", "multi", {}, undefined, true);
    const admin = await bootstrapAdmin(a);
    const { browser } = await addMember(a, admin, "persona@example.com");
    return { a, b: browser };
  }

  it("con el código apagado (client_id vacío) el botón no falla: la tarjeta ofrece el token, y conectar con token funciona", async () => {
    process.env.LINKY_GITHUB_CLIENT_ID = "";
    const { b } = await person();
    expect((await b.req("GET", "/api/connectors/github")).body).toMatchObject({ id: "github", state: "optional", githubDevice: false });
    expect(await b.req("POST", "/api/connectors/github/device", { private: false })).toMatchObject({ status: 409, body: { error: MSG.githubNoDevice } });
    expect((await b.req("POST", "/api/connectors/github", { token: "corto" })).body).toEqual({ error: MSG.githubToken });
    expect((await b.req("POST", "/api/connectors/github", { token: "ghp_tokensinteticodeprueba" })).body).toEqual({ ok: true, account: "persona-demo" });
    expect((await b.req("GET", "/api/connectors/github?force=1")).body).toMatchObject({ state: "connected", account: "persona-demo" });
  }, 120_000);

  it("«Conectar → código → listo», varias veces sin repetir la cuenta; correos agregados y desconectar", async () => {
    process.env.LINKY_GITHUB_CLIENT_ID = "id-sintetico-de-prueba";
    const { a, b } = await person();
    expect((await b.req("GET", "/api/connectors/github")).body).toMatchObject({ githubDevice: true });
    const start = (await b.req("POST", "/api/connectors/github/device", { private: true })).body as unknown as GitHubDeviceStart;
    expect(start).toEqual({ code: "ABCD-1234", url: "https://github.com/login/device", interval: 5, expiresIn: 900 });
    // El código de sondeo es secreto: no sale del servidor.
    expect(JSON.stringify(start)).not.toMatch(/sondeo/);
    expect((await b.req("POST", "/api/connectors/github/device/check", { private: true })).body).toEqual({ state: "connected", account: "persona-demo" });
    // Sin conexión en curso, lo dice.
    expect((await b.req("POST", "/api/connectors/github/device/check", { private: false })).body.error).toMatch(/No hay una conexión con GitHub en curso/);
    expect((await b.req("GET", "/api/connectors/github?force=1")).body).toMatchObject({ state: "connected", githubAccounts: [{ login: "persona-demo", host: "github.com", state: "connected" }] });

    expect((await b.req("POST", "/api/connectors/github/emails", { login: "persona-demo", host: "github.com", add: "commits-viejos@example.org" })).status).toBe(200);
    expect((await b.req("GET", "/api/connectors/github/emails")).body).toEqual({ accounts: [{ login: "persona-demo", host: "github.com", emails: ["persona.demo@example.com"], extra: ["commits-viejos@example.org"] }] });
    expect((await b.req("POST", "/api/connectors/github/emails", { login: "persona-demo", host: "github.com", add: "no es un correo" })).body).toEqual({ error: MSG.emailInvalid });

    // El token quedó en la bóveda de la persona, no en sus archivos.
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const path = await import("node:path");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(path.join(d, n)).isDirectory() ? walk(path.join(d, n)) : [path.join(d, n)]));
    for (const f of walk(a.t.dir)) expect(readFileSync(f).includes("gho_tokensintetico"), f).toBe(false);

    expect((await b.req("POST", "/api/connectors/github/disconnect", { login: "persona-demo", host: "github.com" })).status).toBe(200);
    expect((await b.req("GET", "/api/connectors/github?force=1")).body).toMatchObject({ state: "optional", githubAccounts: [] });
  }, 180_000);

  it("el día de la persona trae lo de GitHub, con su fuente, si es privado y la Task que nombra", async () => {
    process.env.LINKY_GITHUB_CLIENT_ID = "id-sintetico-de-prueba";
    const { a, b } = await person();
    await b.req("POST", "/api/connectors/github/device", { private: false });
    await b.req("POST", "/api/connectors/github/device/check", { private: false });
    const { cli } = await import("../server/linky/workspace.js");
    const me = (await a.store.listUsers()).find((u) => u.email === "persona@example.com")!;
    const r = await cli(a.workspaces.forUser(me), ["dev", "day"], { timeoutMs: 120_000 });
    const day = r.json as { commits: Array<{ fuente: string; tasks: number[]; privado?: boolean; repo: string }>; prs: Array<{ evento: string; tasks: number[] }> };
    expect(day.commits).toEqual(expect.arrayContaining([expect.objectContaining({ fuente: "github", repo: "equipo-demo/tablero", tasks: [4102] }), expect.objectContaining({ fuente: "github", privado: true, tasks: [] })]));
    expect(day.prs).toEqual([expect.objectContaining({ evento: "creado", tasks: [4102] })]);
  }, 180_000);
});
