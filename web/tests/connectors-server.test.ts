/**
 * Conectores sin ventana en el servidor del área (modo multi): la sesión de Ripor pegada y la dirección secreta iCal
 * de Google Calendar. Rutas reales y CLI real de la persona; Google Calendar es un servidor simulado al que el CLI
 * llega por tests/e2e/net-guard.mjs (que además bloquea el navegador y cualquier otro destino).
 * Se verifica la validación (sin llamar al CLI ni salir a la red con una dirección ajena), que la credencial queda
 * cifrada en la bóveda de la persona y nunca vuelve al cliente ni queda en claro, la auditoría, que las reuniones se
 * leen por iCal, y que desconectar funciona.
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
import { cli } from "../server/linky/workspace.js";
import { attachSecretAccessLog, startSecretAccessLog, stopSecretAccessLog } from "../server/security/secretAccess.js";
import { cleanup, runCleanup, walk } from "./e2e/day.js";
import { ME, RIPOR_AUTH_COOKIE, riporCookieValue, startFakeCalendar, startFakeRipor } from "./e2e/fakes.js";
import { SESSION_COOKIE } from "../server/security/auth.js";
import { HOST, ORIGIN, addMember, bootstrapAdmin, makeApp, type App } from "./harness.js";
import { BACKENDS, closeTestStores, dropTestSchemas } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const DAY = "2026-11-25";
const MAIL = "persona.calendar@empresa.co";
const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:rev-1",
  "SUMMARY:Revisión de avance",
  "DTSTART;TZID=America/Bogota:20261125T090000",
  "DTEND;TZID=America/Bogota:20261125T100000",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:pausa-1",
  "SUMMARY:Pausa activa",
  "DTSTART;TZID=America/Bogota:20261125T150000",
  "DTEND;TZID=America/Bogota:20261125T151500",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

/** Servidor multi cuyo CLI solo llega a los simulados indicados (`map`: origen real → simulado). */
async function serverWith(backend: (typeof BACKENDS)[number], map: Record<string, string>) {
  const logDir = await mkdtemp(path.join(tmpdir(), "linky-conectores-red-"));
  cleanup.push(() => rm(logDir, { recursive: true, force: true }));
  const netLog = path.join(logDir, "red.jsonl");
  const net = { LINKY_TEST_NET_MAP: JSON.stringify(map), LINKY_TEST_NET_LOG: netLog, NODE_OPTIONS: `--import=${GUARD}` };
  const a = await makeApp(backend, "multi", {}, undefined, false, {
    workspaces: (base) => ({
      ...base,
      forUser(u) {
        const ws = base.forUser(u);
        Object.assign(ws.env, net);
        return ws;
      },
    }),
  });
  const outside = () =>
    (existsSync(netLog) ? readFileSync(netLog, "utf8").trim().split("\n").filter(Boolean) : []).map((l) => JSON.parse(l) as { kind: string }).filter((b) => b.kind !== "browser");
  return { a, outside };
}

/** Ninguna respuesta, archivo (base, bóveda, temporales) ni auditoría tiene el valor en claro. */
function expectNowhere(a: App, value: string, replies: unknown[]) {
  for (const r of replies) expect(JSON.stringify(r)).not.toContain(value);
  for (const f of walk(a.t.dir)) expect(readFileSync(f).includes(value), f).toBe(false);
}

describe.each(BACKENDS)("conectores sin ventana en el servidor del área (%s)", (backend) => {
  it("Calendar con la dirección iCal: valida, guarda cifrado, lee las reuniones, no la devuelve y se desconecta", async () => {
    const key = randomBytes(16).toString("hex");
    const cal = await startFakeCalendar({ key, calendarId: MAIL, ics: ICS });
    cleanup.push(() => cal.close());
    const { a, outside } = await serverWith(backend, { "https://calendar.google.com": cal.url });
    startSecretAccessLog();
    cleanup.push(() => stopSecretAccessLog());
    await attachSecretAccessLog(a.store);
    const admin = await bootstrapAdmin(a);
    const { browser: person, user } = await addMember(a, admin, MAIL, "Persona Calendar");
    const replies: unknown[] = [];

    expect((await person.req("POST", "/api/connectors/google/login")).body.error).toBe(MSG.noInteractiveLogin);
    for (const address of [
      `https://evil.example.com/calendar/ical/x/private-${key}/basic.ics`,
      `https://169.254.169.254/calendar/ical/x/private-${key}/basic.ics`,
      "https://calendar.google.com/calendar/ical/x/public/basic.ics",
      `${cal.address}?redirect=https://evil.example.com`,
      "",
    ]) {
      const r = await person.req("POST", "/api/connectors/calendar", { address });
      replies.push(r.body);
      expect(r.status, address).toBe(400);
      expect(r.body.error).toBe(MSG.icalUrl);
    }
    expect(cal.hits).toEqual([]);

    const noCsrf = await a.app.inject({ method: "POST", url: "/api/connectors/calendar", headers: { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${person.sid}`, "content-type": "application/json" }, payload: JSON.stringify({ address: cal.address }) });
    expect(noCsrf.statusCode).toBe(403);

    const revoked = await person.req("POST", "/api/connectors/calendar", { address: cal.address.replace(key, "f".repeat(32)) });
    replies.push(revoked.body);
    expect(revoked.status).toBe(422);
    expect(revoked.body.error).toMatch(/ya no funciona/);

    const ok = await person.req("POST", "/api/connectors/calendar", { address: cal.address });
    replies.push(ok.body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ ok: true });

    const meetings = await person.req("GET", `/api/connectors/google/meetings?date=${DAY}`);
    replies.push(meetings.body);
    expect(meetings.body).toEqual({ items: [{ title: "Revisión de avance", status: "pending" }, { title: "Pausa activa", status: "pending" }] });
    const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
    const day = await cli(ws, ["calendar", "day", "--date", DAY]);
    replies.push(day.text);
    expect(day.ok, day.text).toBe(true);
    expect(day.json).toMatchObject({ fuente: "ical", account: MAIL });

    const off = await person.req("POST", "/api/connectors/calendar/disconnect", {});
    expect(off.status).toBe(200);
    const hitsBefore = cal.hits.length;
    const after = await person.req("GET", `/api/connectors/google/meetings?date=${DAY}`);
    expect((after.body as { error?: string }).error).toBeTruthy();
    expect(cal.hits).toHaveLength(hitsBefore);

    const audit = (await admin.req("GET", "/api/admin/audit")).body as unknown as Array<{ action: string; detail?: string }>;
    expect(audit.filter((e) => e.action.startsWith("connector.calendar")).map((e) => `${e.action} ${e.detail}`).reverse()).toEqual([
      "connector.calendar.connect error",
      "connector.calendar.connect ok",
      "connector.calendar.disconnect ok",
    ]);
    const secrets = ((await admin.req("GET", "/api/admin/secret-access")).body as unknown as SecretAccessEntry[]).filter((e) => e.userId === user.id && e.secret === "google.calendar-ical");
    expect(secrets.map((e) => `${e.action} ${e.result} ${e.backend}`)).toContain("write ok vault");
    expect(secrets.map((e) => `${e.action} ${e.result}`)).toContain("delete ok");
    replies.push(audit, secrets);
    expectNowhere(a, key, replies);
    expect(outside()).toEqual([]);
  }, 180_000);

  it("Ripor con la sesión pegada (cURL): guarda solo las cookies de sesión, cifradas; se cierra con el botón de siempre", async () => {
    const value = riporCookieValue(randomBytes(16).toString("hex"));
    const ripor = await startFakeRipor({ cookie: value });
    cleanup.push(() => ripor.close());
    const { a, outside } = await serverWith(backend, { "https://ripor.co": ripor.url });
    const admin = await bootstrapAdmin(a);
    const { browser: person, user } = await addMember(a, admin, "persona.ripor@empresa.co");
    const curl = `curl 'https://ripor.co/u/horas/__data.json' -H 'accept: */*' -b '_ga=GA1.1.1; ${RIPOR_AUTH_COOKIE}=${value}' -H 'user-agent: Mozilla/5.0'`;
    const replies: unknown[] = [];

    expect((await person.req("POST", "/api/connectors/ripor/login")).body.error).toBe(MSG.noInteractiveLogin);
    const short = await person.req("POST", "/api/connectors/ripor/session", { session: "abc" });
    expect(short.status).toBe(400);
    expect(short.body.error).toBe(MSG.riporSession);
    const noAuth = await person.req("POST", "/api/connectors/ripor/session", { session: "cookie: _ga=GA1.1.1; otra=valor-que-no-es-de-sesion" });
    expect(noAuth.status).toBe(422);
    expect(noAuth.body.error).toMatch(/no trae la sesión de Ripor/);

    // Ripor no la acepta: no queda guardada ni cuenta como conectada.
    const rejected = await person.req("POST", "/api/connectors/ripor/session", { session: curl.replace(value, `${value}x`).replace(RIPOR_AUTH_COOKIE, `${RIPOR_AUTH_COOKIE.replace("pruebae2e", "otra")}`) });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error).toMatch(/Ripor no aceptó esa sesión/);
    expect((await person.req("GET", "/api/connectors/ripor?force=1")).body).toMatchObject({ riporSession: false });

    const ok = await person.req("POST", "/api/connectors/ripor/session", { session: curl });
    replies.push(ok.body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ ok: true });
    const ws = a.workspaces.forUser((await a.store.userById(user.id))!);
    const session = await cli(ws, ["ripor", "session"]);
    replies.push(session.text);
    expect(session.json).toMatchObject({ present: true, source: "paste" });

    // El estado se lee de Ripor: con la sesión viva, conectada; vencida, dice que venció; caído Ripor, no la da por perdida.
    const state = async () => (await person.req("GET", "/api/connectors/ripor?force=1")).body;
    expect(await state()).toMatchObject({ riporSession: true, account: ME.mail });
    ripor.down = "login";
    expect(await state()).toMatchObject({ state: "attention", label: "Sesión vencida", riporSession: false });
    ripor.down = "caido";
    expect(await state()).toMatchObject({ state: "attention", label: "Sin respuesta", error: expect.stringMatching(/sigue guardada/) });
    ripor.down = undefined;

    const off = await person.req("POST", "/api/connectors/ripor/logout", {});
    expect(off.status).toBe(200);
    expect((await cli(ws, ["ripor", "session"])).json).toMatchObject({ present: false });

    const audit = (await admin.req("GET", "/api/admin/audit")).body as unknown as Array<{ action: string; detail?: string }>;
    expect(audit.filter((e) => e.action.startsWith("connector.ripor")).map((e) => `${e.action} ${e.detail}`).reverse()).toEqual([
      "connector.ripor.connect error",
      "connector.ripor.connect error",
      "connector.ripor.connect ok",
      "connector.ripor.logout ok",
    ]);
    expectNowhere(a, value, [...replies, audit]);
    expect(outside()).toEqual([]);
  }, 180_000);
});
