/**
 * Varias cuentas de Google en la web: Conectores muestra cada una con su estado, conecta y desconecta una adicional sin tocar la
 * principal, y en el servidor del área cada persona ve solo las suyas. Rutas y CLI reales; Google y Calendar son simulados.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import type { SecretAccessEntry } from "../shared/protocol.js";
import { mapConnector } from "../server/linky/connectors.js";
import { askReason } from "../server/linky/permissions.js";
import { buildToolSet, cardFor, pairsOf, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import { cli } from "../server/linky/workspace.js";
import { toolsFrom } from "../server/incorporacion.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "../server/security/secretAccess.js";
import { cleanup, runCleanup, walk } from "./e2e/day.js";
import { startFakeCalendar, startFakeGoogle } from "./e2e/fakes.js";
import { ORIGIN, addMember, bootstrapAdmin, makeApp, type Browser } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const DAY = "2026-11-25";
const MAIL = "persona@example.com";
const OTRA = "persona@otra.example.com";

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const evento = (uid: string, titulo: string, h: string) => ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${titulo}`, `DTSTART;TZID=America/Bogota:20261125T${h}0000`, `DTEND;TZID=America/Bogota:20261125T${h}3000`, "END:VEVENT"];

/** Servidor del área con «Continuar con Google»; la otra cuenta tiene la misma reunión y una propia. */
async function setup(backend: (typeof BACKENDS)[number]) {
  const secret = randomBytes(16).toString("hex"), key = randomBytes(16).toString("hex");
  const google = await startFakeGoogle({
    clientId: "app-linky",
    secret,
    email: MAIL,
    events: [{ id: "comun", iCalUID: "comun@google.com", status: "confirmed", summary: "Comité de datos", start: { dateTime: `${DAY}T09:00:00-05:00` }, end: { dateTime: `${DAY}T09:30:00-05:00` } }],
    messages: [],
  });
  const cal = await startFakeCalendar({ key, calendarId: OTRA, ics: ["BEGIN:VCALENDAR", ...evento("comun@google.com", "Comité de datos", "09"), ...evento("propia@google.com", "Demo del cliente", "11"), "END:VCALENDAR"].join("\r\n") });
  cleanup.push(() => google.close(), () => cal.close());
  const logs = await mkdtemp(path.join(tmpdir(), "linky-cuentas-"));
  cleanup.push(() => rm(logs, { recursive: true, force: true }));
  const netLog = path.join(logs, "red.jsonl");
  const net = { LINKY_TEST_NET_MAP: JSON.stringify({ ...google.map, "https://calendar.google.com": cal.url }), LINKY_TEST_NET_LOG: netLog, NODE_OPTIONS: `--import=${GUARD}` };
  const a = await makeApp(backend, "multi", { google: { id: "app-linky", secret, domain: "example.com", redirectUri: `${ORIGIN}/` } }, undefined, false, {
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
  const wsOf = async (id: string) => a.workspaces.forUser((await a.store.userById(id))!);
  return { a, admin, person, user, google, cal, key, blocked, wsOf };
}
const oauth = async (p: Browser, extra?: boolean) => {
  const url = new URL(String((await p.req("POST", "/api/connectors/google/oauth/start", extra ? { extra } : {})).body.url));
  return { url, reply: await p.req("POST", "/api/connectors/google/oauth/finish", { code: "codigo-de-google", state: url.searchParams.get("state") }) };
};
const estado = async (p: Browser) => (await p.req("GET", "/api/connectors/google?force=1")).body as { state: string; account?: string; error?: string; googleExtras?: unknown };

describe("el estado de cada cuenta", () => {
  const principal = { area: "google", ok: true, cuenta: MAIL };

  it("sin cuentas adicionales el conector es el de siempre", () => {
    expect(mapConnector("google", [principal])).not.toHaveProperty("googleExtras");
    expect(mapConnector("google", [])).toMatchObject({ state: "disconnected" });
  });

  it("una adicional que falla no cambia el estado, la cuenta ni los botones de la principal", () => {
    const solo = mapConnector("google", [principal]);
    const c = mapConnector("google", [
      { area: `google adicional ${OTRA}`, ok: false, fallo: "vencida", cuenta: OTRA, forma: "navegador" },
      principal,
      { area: "google adicional c@example.com", ok: false, fallo: "sin_respuesta", cuenta: "c@example.com", forma: "ical" },
    ]);
    expect(c).toMatchObject({ state: solo.state, account: MAIL, googleSession: true, parts: solo.parts });
    expect(c.error).toBeUndefined();
    expect(c.googleExtras).toEqual([
      { email: OTRA, via: "navegador", state: "expired" },
      { email: "c@example.com", via: "ical", state: "unanswered" },
    ]);
    expect(c.details.join(" ")).toContain(`${OTRA}: no se puede leer`);
    // En el avance del equipo, Google sigue contando como conectado.
    expect(toolsFrom({ checkedAt: 0, problems: [], connectors: [c] })?.google).toBe("connected");
  });

  it("una adicional que funciona no hace pasar por conectada a la principal", () => {
    expect(mapConnector("google", [{ area: `google adicional ${OTRA}`, ok: true, cuenta: OTRA, forma: "google" }])).toMatchObject({ state: "disconnected", googleSession: false });
  });
});

describe.each(BACKENDS)("servidor del área (%s)", (backend) => {
  it("agrega otra cuenta, une sus reuniones sin repetir, avisa si se cae y la desconecta; otra persona no ve nada de eso", async () => {
    const { a, admin, person, user, cal, key, blocked, wsOf } = await setup(backend);
    startSecretAccessLog();
    cleanup.push(() => stopSecretAccessLog());
    await attachSecretAccessLog(a.store);
    expect((await oauth(person)).reply.body).toEqual({ ok: true, account: MAIL });
    expect(await estado(person)).not.toHaveProperty("googleExtras");

    // Aquí no se abre ninguna ventana, y una dirección que no es de Google Calendar no pasa.
    expect((await person.req("POST", "/api/connectors/google/extra/login", { email: OTRA })).body.error).toBe(MSG.noInteractiveLogin);
    expect((await person.req("POST", "/api/connectors/google/extra/calendar", { address: "https://example.com/basic.ics" })).status).toBe(400);
    expect((await person.req("POST", "/api/connectors/google/extra/disconnect", { email: "--all" })).status).toBe(400);

    const ok = await person.req("POST", "/api/connectors/google/extra/calendar", { address: cal.address });
    expect(ok.body, JSON.stringify(ok.body)).toEqual({ ok: true, account: OTRA });
    expect(await estado(person)).toMatchObject({ state: "connected", account: MAIL, googleExtras: [{ email: OTRA, via: "ical", state: "connected" }] });

    const list = (await person.req("GET", `/api/connectors/google/meetings?date=${DAY}`)).body as { items: Array<{ title: string }>; notice?: string };
    expect(list.items.map((x) => x.title)).toEqual(["Comité de datos", "Demo del cliente"]); // la común, una sola vez
    expect(list.notice).toBeUndefined();

    // Otra persona del mismo servidor: sin cuentas adicionales, y no puede desconectar la ajena.
    const { browser: other, user: otherUser } = await addMember(a, admin, "otra.persona@example.com", "Otra Persona");
    expect(await estado(other)).toMatchObject({ state: "disconnected" });
    expect(await estado(other)).not.toHaveProperty("googleExtras");
    expect((await other.req("POST", "/api/connectors/google/extra/disconnect", { email: OTRA })).status).toBe(422);
    const [mine, theirs] = await Promise.all([wsOf(user.id), wsOf(otherUser.id)]);
    expect(existsSync(path.join(mine.linkyDir, "google-cuentas.json"))).toBe(true);
    expect(existsSync(path.join(theirs.linkyDir, "google-cuentas.json"))).toBe(false);

    // Google Calendar deja de aceptar la dirección: lo de la principal sigue y se dice cuál falta.
    await cal.close();
    const missing = (await person.req("GET", `/api/connectors/google/meetings?date=${DAY}`)).body as { items: Array<{ title: string }>; notice?: string };
    expect(missing.items.map((x) => x.title)).toEqual(["Comité de datos"]);
    expect(missing.notice).toContain(`Faltan las reuniones de ${OTRA}`);
    expect(await estado(person)).toMatchObject({ state: "connected", googleExtras: [{ email: OTRA, state: "unanswered" }] });

    expect((await person.req("POST", "/api/connectors/google/extra/disconnect", { email: OTRA })).body).toEqual({ ok: true });
    const after = await estado(person);
    expect(after).toMatchObject({ state: "connected", account: MAIL });
    expect(after).not.toHaveProperty("googleExtras");

    const audit = ((await admin.req("GET", "/api/admin/audit")).body as unknown as Array<{ action: string; detail?: string }>).filter((e) => e.action.startsWith("connector.google-extra"));
    expect(audit.map((e) => `${e.action} ${e.detail}`).reverse()).toEqual(["connector.google-extra.connect ok", "connector.google-extra.disconnect error", "connector.google-extra.disconnect ok"]);
    // La auditoría de secretos guarda el nombre lógico, sin el correo de la cuenta; la dirección no queda en claro en ningún archivo.
    const secrets = ((await admin.req("GET", "/api/admin/secret-access")).body as unknown as SecretAccessEntry[]).filter((e) => e.userId === user.id && e.secret.startsWith("google"));
    expect(secrets.map((e) => `${e.secret} ${e.action} ${e.result}`)).toEqual(expect.arrayContaining(["google.calendar-ical write ok", "google.calendar-ical delete ok"]));
    expect(JSON.stringify(secrets)).not.toContain(OTRA);
    for (const f of walk(a.t.dir)) expect(readFileSync(f).includes(key), f).toBe(false);
    expect(blocked()).toEqual([]);
  }, 180_000);
});

describe("el asistente con varias cuentas", () => {
  it("sabe cuál es la principal y cuál la adicional, y desconecta solo la que se pide, con su tarjeta", async () => {
    const { a, person, user, cal } = await setup("sqlite");
    await oauth(person);
    await person.req("POST", "/api/connectors/google/extra/calendar", { address: cal.address });
    const cambios: string[] = [];
    const row = (await a.store.userById(user.id))!;
    const ctx: ToolContext = { user: row, store: a.store, conversationId: "c", ws: a.workspaces.forUser(row), files: {} as never, memory: {} as never, history: { messages: [], previews: {} }, connectorChanged: (id) => void cambios.push(id) };

    const status = await runTool("google_status", {}, ctx);
    expect(status.ok, status.text).toBe(true);
    expect(JSON.parse(status.text)).toMatchObject({ principal: { cuenta: MAIL, estado: "conectada" }, cuentasAdicionales: [{ cuenta: OTRA, lee: "solo Calendar", estado: "conectada" }] });
    // La reunión que está en las dos, una vez y con sus dos cuentas.
    const day = JSON.parse((await runTool("calendar_day", { date: DAY }, ctx)).text) as { cuentas: unknown[] };
    expect(day.cuentas).toEqual([{ cuenta: MAIL, principal: true, ok: true }, { cuenta: OTRA, ok: true }]);
    expect(JSON.stringify(day).split("Comité de datos")).toHaveLength(2);

    // Desconectar no se ejecuta solo: corta el turno y espera a la persona, también en Acceso total. «approved» no se le ofrece.
    const def = buildToolSet(ctx).google_disconnect as { execute?: unknown; inputSchema: { jsonSchema: unknown } };
    expect(def.execute).toBeUndefined();
    expect(JSON.stringify(def.inputSchema.jsonSchema)).not.toContain("approved");
    expect(pairsOf("google_status")).toContain("google_disconnect");
    expect((await runTool("google_disconnect", { account: OTRA, approved: true }, ctx)).ok).toBe(false);
    for (const mode of ["normal", "total"] as const) expect(await askReason(mode, "google_disconnect", ctx.history, (await cardFor("google_disconnect", ctx, { account: OTRA })).backing)).toMatch(/Borra la conexión/);
    // La principal u otro correo: la tarjeta dice por qué no y cuáles hay.
    expect((await cardFor("google_disconnect", ctx, { account: MAIL })).blocked).toContain(OTRA);
    expect((await runApproved("google_disconnect", { account: MAIL }, ctx)).text).toMatch(/es tu cuenta principal.*Conectores/);
    expect(await estado(person)).toMatchObject({ account: MAIL, googleExtras: [{ email: OTRA }] });

    expect((await cardFor("google_disconnect", ctx, { account: OTRA.toUpperCase() })).summary.join(" ")).toContain(`deja de leer ${OTRA} (solo Calendar)`);
    const done = await runApproved("google_disconnect", { account: OTRA }, ctx);
    expect(done.ok, done.text).toBe(true);
    expect(cambios).toContain("google");
    expect(JSON.parse((await runTool("google_status", {}, ctx)).text)).toMatchObject({ principal: { cuenta: MAIL, estado: "conectada" }, cuentasAdicionales: [] });
  }, 180_000);
});

describe("«Continuar con Google» para otra cuenta", () => {
  it("se guarda aparte, respeta el dominio de la empresa y no reemplaza la principal", async () => {
    const { person, user, google, wsOf } = await setup("sqlite");
    await oauth(person);
    // El mismo permiso de la principal no se agrega como otra.
    expect((await oauth(person, true)).reply.body.error).toContain("ya es tu cuenta principal");
    google.email = "persona@fuera.example.org";
    expect((await oauth(person, true)).reply.body.error).toMatch(/Entra con tu cuenta de example\.com/);
    expect(await estado(person)).not.toHaveProperty("googleExtras");

    google.email = "segunda@example.com";
    const { url, reply } = await oauth(person, true);
    expect(url.searchParams.has("login_hint")).toBe(false); // la persona elige la otra
    expect(url.searchParams.get("scope")).not.toMatch(/send|modify|compose|calendar(\s|$)/); // solo lectura
    expect(reply.body).toEqual({ ok: true, account: "segunda@example.com", extra: true });
    expect(await estado(person)).toMatchObject({ account: MAIL, googleAccount: true, googleExtras: [{ email: "segunda@example.com", via: "google", state: "connected" }] });
    const day = (await cli(await wsOf(user.id), ["calendar", "day", "--date", DAY])).json as { cuentas: unknown[] };
    expect(day.cuentas).toEqual([{ cuenta: MAIL, principal: true, ok: true }, { cuenta: "segunda@example.com", ok: true }]);
  }, 180_000);
});
