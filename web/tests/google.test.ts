/**
 * «Continuar con Google» en el servidor del área: la persona va a Google, acepta y vuelve a Linky ya conectada, con
 * Calendar y Gmail en solo lectura. Servidor y CLI reales; Google es simulado. Se verifica que nadie termina el intento
 * de otra persona, que el permiso queda cifrado y no vuelve a salir, y que quitarlo o perderlo se dice en la pantalla.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import { cli } from "../server/linky/workspace.js";
import { cleanup, runCleanup, walk } from "./e2e/day.js";
import { startFakeGoogle, type FakeGoogle } from "./e2e/fakes.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const DAY = "2026-11-25";
const MAIL = "persona@empresa.co";

let ui: Ui | null = null;
beforeAll(async () => {
  ui = await openUi();
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(() => ui?.close(), 120_000);

async function setup(opts: { staticDir?: string; port?: number; domain?: string } = {}) {
  const secret = randomBytes(16).toString("hex");
  const google = await startFakeGoogle({
    clientId: "app-linky",
    secret,
    email: MAIL,
    events: [
      { id: "a", status: "confirmed", summary: "Comité de datos", start: { dateTime: `${DAY}T09:00:00-05:00` }, end: { dateTime: `${DAY}T10:00:00-05:00` }, hangoutLink: "https://meet.google.com/abc", attendees: [{ email: MAIL, self: true, responseStatus: "accepted" }] },
      { id: "b", status: "confirmed", summary: "Rechazada", start: { dateTime: `${DAY}T11:00:00-05:00` }, end: { dateTime: `${DAY}T12:00:00-05:00` }, attendees: [{ email: MAIL, self: true, responseStatus: "declined" }] },
    ],
    messages: [
      { id: "m1", threadId: "t1", subject: "Avance del tablero", to: '"Líder, Persona" <lider@empresa.co>, otra@empresa.co', at: `${DAY}T15:00:00-05:00` },
      { id: "m0", threadId: "t1", subject: "Avance del tablero", to: "lider@empresa.co", at: `${DAY}T14:00:00-05:00` },
    ],
  });
  cleanup.push(() => google.close());
  const logs = await mkdtemp(path.join(tmpdir(), "linky-google-"));
  cleanup.push(() => rm(logs, { recursive: true, force: true }));
  const netLog = path.join(logs, "red.jsonl");
  const net = { LINKY_TEST_NET_MAP: JSON.stringify(google.map), LINKY_TEST_NET_LOG: netLog, NODE_OPTIONS: `--import=${GUARD}` };
  const origin = opts.port ? `http://127.0.0.1:${opts.port}` : ORIGIN;
  const a = await makeApp("sqlite", "multi", { google: { id: "app-linky", secret, domain: opts.domain ?? "empresa.co", redirectUri: `${origin}/` }, ...(opts.port ? { origins: new Set([ORIGIN, origin]), port: opts.port } : {}) }, undefined, Boolean(opts.staticDir), {
    staticDir: opts.staticDir,
    workspaces: (base) => ({
      ...base,
      forUser(u) {
        const ws = base.forUser(u);
        Object.assign(ws.env, net);
        return ws;
      },
    }),
  });
  const admin = await bootstrapAdmin(a);
  const { browser: person, user } = await addMember(a, admin, MAIL, "Persona Prueba");
  const blocked = () => (existsSync(netLog) ? readFileSync(netLog, "utf8").trim().split("\n").filter(Boolean) : []).map((l) => JSON.parse(l) as { kind: string }).filter((b) => b.kind !== "browser");
  return { a, admin, person, user, google, origin, blocked };
}
const start = async (p: Awaited<ReturnType<typeof setup>>["person"]) => new URL(String((await p.req("POST", "/api/connectors/google/oauth/start")).body.url));
const finish = (p: Awaited<ReturnType<typeof setup>>["person"], state: string, code = "codigo-de-google") => p.req("POST", "/api/connectors/google/oauth/finish", { code, state });

describe("Continuar con Google", () => {
  it("conecta con un intento propio y de un solo uso, lee Calendar y Gmail, y al desconectar quita el permiso", async () => {
    const { a, admin, person, user, google, blocked } = await setup();
    expect((await person.session()).body.googleSignIn).toBe(true);
    const url = await start(person);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ response_type: "code", access_type: "offline", code_challenge_method: "S256", hd: "empresa.co", login_hint: MAIL, redirect_uri: `${ORIGIN}/` });
    expect(url.searchParams.get("scope")).not.toMatch(/send|modify|compose|calendar(\s|$)/); // solo lectura
    const state = url.searchParams.get("state")!;

    // Ni con el estado de otra persona ni con uno inventado.
    const other = (await addMember(a, admin, "otra@empresa.co", "Otra Persona")).browser;
    expect((await finish(other, state)).body.error).toBe(MSG.googleExpired);
    expect((await finish(person, "x".repeat(43))).status).toBe(409);
    expect((await finish(person, state)).status).toBe(409); // el intento fallido lo gastó
    expect(google.hits).toEqual([]);

    const good = (await start(person)).searchParams.get("state")!;
    const ok = await finish(person, good);
    expect(ok.body, JSON.stringify(ok.body)).toEqual({ ok: true, account: MAIL });
    expect((await person.req("GET", "/api/connectors/google?force=1")).body).toMatchObject({ state: "connected", account: MAIL, googleAccount: true, parts: [{ name: "Calendar", state: "connected" }, { name: "Gmail", state: "connected" }] });

    const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
    const day = (await cli(ws, ["calendar", "day", "--date", DAY])).json as { fuente: string; events: Array<{ title: string; start: string; minutes: number; meetUrl?: string }> };
    expect(day.fuente).toBe("google");
    expect(JSON.stringify(day)).toContain("Comité de datos");
    expect(JSON.stringify(day)).not.toContain("Rechazada");
    const mail = (await cli(ws, ["mail", "day", "--date", DAY])).json as { correos: Array<{ subject: string; people: string[]; snippet: string; url: string }> };
    expect(mail.correos).toEqual([expect.objectContaining({ subject: "Avance del tablero", people: ['"Líder, Persona" <lider@empresa.co>', "otra@empresa.co"], snippet: "Adjunto el avance & los pendientes", url: "https://mail.google.com/mail/u/0/#all/t1" })]);

    // El permiso vive cifrado en su bóveda: en ningún archivo en claro.
    for (const f of walk(a.t.dir)) expect(readFileSync(f).includes("permiso-app-linky"), f).toBe(false);

    google.down = "caido";
    expect((await person.req("GET", "/api/connectors/google?force=1")).body).toMatchObject({ state: "attention", label: "Sin respuesta", account: MAIL });
    google.down = "revocado";
    expect((await person.req("GET", "/api/connectors/google?force=1")).body).toMatchObject({ state: "attention", label: "Permiso vencido", error: expect.stringMatching(/vuelve a conectar/) });
    google.down = undefined;
    expect((await person.req("POST", "/api/connectors/google/oauth/disconnect")).status).toBe(200);
    expect(google.hits.at(-1)?.path).toBe("/revoke");
    expect((await person.req("GET", "/api/connectors/google?force=1")).body).toMatchObject({ state: "disconnected" });
    expect(blocked()).toEqual([]);
  }, 120_000);

  it("rechaza cuentas de otro dominio y permisos a medias, sin guardar nada", async () => {
    const { person, google } = await setup();
    google.email = "persona@gmail.com";
    expect((await finish(person, (await start(person)).searchParams.get("state")!)).body.error).toMatch(/Entra con tu cuenta de empresa\.co/);
    google.email = MAIL;
    google.grant = "openid email https://www.googleapis.com/auth/gmail.readonly";
    expect((await finish(person, (await start(person)).searchParams.get("state")!)).body.error).toMatch(/Falta el permiso para leer Calendar/);
    expect((await person.req("GET", "/api/connectors/google?force=1")).body).toMatchObject({ state: "disconnected" });
  }, 120_000);

  it("en el navegador: va a Google, vuelve conectada y el código no queda en la dirección", async (ctx) => {
    if (!ui) ctx.skip();
    const port = await freePort();
    const { a, origin } = await setup({ staticDir: ui!.dist, port });
    await a.store.updateUser((await a.store.userByEmail(MAIL))!.id, { onboarded: true });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    const context = await ui!.browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 860 } });
    cleanup.push(() => context.close());
    // La página de Google: la persona acepta (o no) y Google la devuelve a Linky.
    let accept = false;
    await context.route("https://accounts.google.com/**", (route) => {
      const u = new URL(route.request().url());
      const back = `${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}&${accept ? "code=codigo-de-google&scope=email" : "error=access_denied"}`;
      return route.fulfill({ contentType: "text/html", body: `<a id="seguir" href="${back}">Seguir</a>` });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(120_000);
    await page.goto(origin);
    await page.getByLabel("Correo").fill(MAIL);
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("button", { name: "Conectores" }).first().click();
    await page.getByRole("button", { name: "Continuar con Google" }).click();
    await page.locator("#seguir").click();
    await page.getByText(MSG.googleDenied).waitFor();

    accept = true;
    await page.getByRole("button", { name: "Conectores" }).first().click();
    await page.getByRole("button", { name: "Continuar con Google" }).click();
    await page.locator("#seguir").click();
    await page.getByText(`Google conectado como ${MAIL}.`).waitFor();
    expect(page.url()).toBe(`${origin}/`);
    const card = page.locator(".conn", { has: page.locator(".conn__name", { hasText: /^Google$/ }) });
    await card.locator(".pill", { hasText: "Conectado" }).waitFor();
    await card.locator(".conn__head").click();
    await card.getByText("Con tu cuenta de Google").first().waitFor();
    await shot(page, "google-conectado");
  }, 180_000);
});
