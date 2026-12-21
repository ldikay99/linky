/**
 * Ninguna espera sin límite en la configuración inicial (y en el resto de llamadas al CLI): guardar el perfil no depende de
 * Azure lento, de Google por el navegador que no contesta, de otra tarea colgada de la misma persona ni de que el servidor
 * esté lleno; cada llamada al CLI cuenta dentro de su tiempo lo que espera a Google y a un puesto libre; y la interfaz deja
 * de esperar y lo dice. Servidor real en modo multi con bóveda (sin llavero), CLI real y Azure simulado detrás de un proxy
 * que tarda lo que se le pida. Con LINKY_TEST_DATABASE_URL corre también contra PostgreSQL.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// Un solo proceso del CLI a la vez en todo el servidor: así se prueba un servidor lleno.
vi.hoisted(() => void (process.env.LINKY_WEB_MAX_PROCESOS = "1"));

import { loadProfile } from "../../agent/lib/profile/store.js";
import { ApiError, ONBOARDING_WAIT_MS, api } from "../client/src/api.js";
import { MSG } from "../shared/messages.js";
import { PROFILE_TIMEOUT_MS } from "../server/linky/connectors.js";
import { NoSlot, createSlots } from "../server/linky/slots.js";
import { cli, serializedFor, type Workspace } from "../server/linky/workspace.js";
import { createPuente } from "../server/puente/puente.js";
import { isExpected } from "../server/errors.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { ME, ORG, PROJECT, startFakeAzure } from "./e2e/fakes.js";
import { addMember, bootstrapAdmin, makeApp } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const ymd = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

afterEach(async () => {
  vi.restoreAllMocks();
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

/** Delante del Azure simulado: cada petición tarda `delay()` ms. */
async function slowProxy(target: string, delay: () => number) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      setTimeout(() => {
        const p = http.request(new URL(req.url!, target), { method: req.method, headers: req.headers }, (r) => {
          res.writeHead(r.statusCode!, r.headers);
          r.pipe(res);
        });
        p.on("error", () => res.destroy());
        p.end(Buffer.concat(chunks));
      }, delay());
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits: () => hits };
}

const until = async (ok: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; !ok(); ) {
    if (Date.now() > end) throw new Error("No llegó a tiempo");
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("colas con límite", () => {
  it("quien no consigue un puesto a tiempo sale de la fila sin empezar, y la fila sigue", async () => {
    const slots = createSlots(1);
    let release!: () => void;
    const long = slots.run("ana", () => new Promise<void>((r) => (release = r)));
    const ran: string[] = [];
    const t = Date.now();
    await expect(slots.run("luis", async () => void ran.push("luis"), { maxWaitMs: 100 })).rejects.toBeInstanceOf(NoSlot);
    expect(Date.now() - t).toBeLessThan(1_000);
    expect([ran, slots.waiting()]).toEqual([[], 0]);
    const later = slots.run("eva", async () => void ran.push("eva"), { maxWaitMs: 5_000 });
    release();
    await Promise.all([long, later]);
    expect(ran).toEqual(["eva"]);
  });

  it("una tarea colgada de la persona no deja esperando a las siguientes para siempre", async () => {
    let release!: () => void;
    const hung = serializedFor("persona-colgada", () => new Promise<string>((r) => (release = () => r("terminó"))));
    const t = Date.now();
    const busy = await serializedFor("persona-colgada", async () => "no debía correr", 100).catch((e: unknown) => e);
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(isExpected(busy) && busy.message).toBe(MSG.personBusy);
    // La fila sigue esperando a la colgada: lo siguiente corre cuando ella termina, nunca a la vez.
    const next = serializedFor("persona-colgada", async () => "después", 5_000);
    release();
    expect(await Promise.all([hung, next])).toEqual(["terminó", "después"]);
  });

  it("lo que se espera a Google cuenta dentro del tiempo de la llamada", async () => {
    const t = await openTestStore("sqlite");
    const dir = path.join(t.dir, "persona");
    const limits: Array<number | undefined> = [];
    const ws: Workspace = { userId: "persona-google", linkyDir: dir, scratchDir: path.join(dir, "scratch"), env: { LINKY_DATA_DIR: dir, LINKY_SECRET_BACKEND: "session" }, google: (_args, limitMs) => (limits.push(limitMs), new Promise(() => undefined)) };
    const started = Date.now();
    const r = await cli(ws, ["welcome"], { timeoutMs: 8_000 });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(limits).toEqual([4_000]);
    expect(r.text).not.toBe("");
  }, 30_000);

  it("el puente por el navegador que no contesta espera solo lo que le dan", async () => {
    const t = await openTestStore("sqlite");
    const user = await t.store.createUser("Ana Pérez", "ana.perez@empresa.co", "usuario");
    await t.store.saveBridge(user.id, "huella", { cuenta: user.email!, version: 5, problemas: [], modo: "navegador" });
    const puente = createPuente({ store: t.store, origin: "https://linky.empresa.co" });
    const ws = { userId: user.id, linkyDir: t.dir, scratchDir: path.join(t.dir, "scratch"), env: {} } as Workspace;
    const started = Date.now();
    const r = await puente.forCli(ws, ["calendar", "meetings", "--weeks", "3"], 1_500);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(r?.env).toBeTruthy();
    await r?.done();
  });
});

describe("la interfaz no se queda esperando", () => {
  it("cada paso tiene un tiempo máximo mayor que el del servidor, y al pasarlo lo dice sin perder nada", async () => {
    expect(ONBOARDING_WAIT_MS.profile).toBeGreaterThan(PROFILE_TIMEOUT_MS);
    const asked: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      asked.push(ms);
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("tiempo", "TimeoutError")), 30);
      return c.signal;
    });
    // Un proxy o un túnel que nunca contesta.
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_, fail) => init.signal!.addEventListener("abort", () => fail(init.signal!.reason))));
    const form = { organizationUrl: ORG, project: PROJECT } as Parameters<typeof api.saveProfile>[0];
    const e = await api.saveProfile(form).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect([(e as ApiError).message, (e as ApiError).code]).toEqual([MSG.slowAnswer, "timeout"]);
    expect(asked).toEqual([ONBOARDING_WAIT_MS.profile]);
    // Un 504 del proxy sin cuerpo de Linky.
    vi.stubGlobal("fetch", async () => new Response("<html>Gateway Timeout</html>", { status: 504, headers: { "Content-Type": "text/html" } }));
    await expect(api.onboardingDeduced()).rejects.toMatchObject({ message: MSG.unavailable, status: 504 });
    vi.unstubAllGlobals();
  });
});

describe.each(BACKENDS)("guardar el perfil con todo en contra (%s)", (backend) => {
  it("se guarda aunque Azure tarde, Google no conteste, otra tarea suya esté colgada y el servidor esté lleno", async () => {
    const pat = `e2e${randomBytes(36).toString("base64url")}`;
    const azure = await startFakeAzure({ day: ymd(1), previousDay: ymd(2), pat });
    cleanup.push(() => azure.close());
    let slow = 0;
    const proxy = await slowProxy(azure.url, () => slow);
    const net = { LINKY_TEST_NET_MAP: JSON.stringify({ "https://dev.azure.com": proxy.url }), NODE_OPTIONS: `--import=${GUARD}` };
    const a = await makeApp(backend, "multi", {}, undefined, false, { workspaces: (base) => ({ ...base, forUser: (u) => Object.assign(base.forUser(u), { env: { ...base.forUser(u).env, ...net } }) }) });
    cleanup.push(() => a.app.close());
    const admin = await bootstrapAdmin(a);
    const { browser: me, user } = await addMember(a, admin, ME.mail, ME.displayName);
    const other = await addMember(a, admin, "luis.gomez@empresa.co", "Luis Gómez", "203.0.113.11");
    for (const b of [me, other.browser]) expect((await b.req("POST", "/api/connectors/azure", { organizationUrl: ORG, pat, primary: true })).status).toBe(200);

    // Google por el navegador: Linky abierta hace un momento, pero la página de Google no contesta.
    await a.store.saveBridge(user.id, "huella", { cuenta: ME.mail, version: 5, problemas: [], modo: "navegador" });
    // Otra tarea de ella sigue colgada en su cola.
    let release!: () => void;
    void serializedFor(user.id, () => new Promise<void>((r) => (release = r)));
    cleanup.push(async () => release());
    // Azure tarda más de lo que se espera al guardar, y otra persona ocupa el único puesto del servidor.
    slow = 40_000;
    const seen = proxy.hits();
    const busy = cli(a.workspaces.forUser((await a.store.userById(other.user.id))!), ["onboarding", "--deduce"], { timeoutMs: 120_000 });
    await until(() => proxy.hits() > seen);

    const mine = a.workspaces.forUser((await a.store.userById(user.id))!);
    const t0 = Date.now();
    const full = await cli(mine, ["welcome"], { timeoutMs: 4_000 });
    expect(Date.now() - t0).toBeLessThan(4_000);
    expect([full.ok, full.text]).toEqual([false, MSG.serverBusy]);

    const span = { start: "08:30", end: "18:00" };
    const profile = { organizationUrl: ORG, project: PROJECT, occupation: "Analista de datos", projectContext: "Tableros del área", assignedDisplayName: ME.displayName, mondayToThursday: span, friday: { start: "08:00", end: "17:00" }, lunchStart: "12:45", lunchEnd: "13:45", responsibleTag: "LIDER DEMO", huCreation: "leader_or_third_party_only", taskClose: "leader_or_third_party", huClose: "leader_or_third_party" };
    const t1 = Date.now();
    const saved = await me.req("POST", "/api/onboarding/profile", profile);
    const took = Date.now() - t1;
    expect(saved.status, saved.raw).toBe(200);
    expect(took).toBeLessThan(PROFILE_TIMEOUT_MS);
    const stored = (await loadProfile(mine.linkyDir))!;
    expect([stored.azure.project, stored.responsibility.responsibleTag]).toEqual([PROJECT, "LIDER DEMO"]);
    expect(stored.lastPermissionProbe?.notes.join(" ")).toMatch(/no respondió a tiempo/);

    // Dejar el perfil para después se guarda en el borrador.
    expect((await me.req("PUT", "/api/onboarding/draft", { skipped: ["profile", "google"] })).status).toBe(200);
    expect((await me.req("GET", "/api/onboarding/draft")).body).toEqual({ skipped: ["profile", "google"] });

    slow = 0;
    await busy;
    expect(existsSync(mine.linkyDir)).toBe(true);
  }, 240_000);
});
