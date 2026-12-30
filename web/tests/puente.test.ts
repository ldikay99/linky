/**
 * Puente de Google de punta a punta: el Puente.gs real (en un Apps Script simulado) contra el servidor y el CLI reales. Sin
 * navegador y sin salir a la red. Se verifica la conexión de un solo uso, que cada quien ve solo lo suyo, los datos mínimos,
 * que nunca parece conectado sin estarlo, la revocación, y las hojas: límites, vista previa, conflictos, deshacer y respuestas
 * que se pierden.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { todayYmd } from "../../agent/lib/planning/dates.js";
import { MSG } from "../shared/messages.js";
import { googleCouldReach, type SheetPreview, type SheetsView } from "../shared/puente.js";
import { askReason } from "../server/linky/permissions.js";
import { buildToolSet, cardFor, runApproved, runTool, type ToolContext } from "../server/linky/tools.js";
import { cli } from "../server/linky/workspace.js";
import type { StoredHistory } from "../server/store/db.js";
import { loadConfig } from "../server/config.js";
import { createHttp } from "../server/http.js";
import { BRIDGE_URL, createPuente } from "../server/puente/puente.js";
import { headerRow, localFormula, normalizeFormula } from "../server/puente/sheets.js";
import type { Google } from "../server/puente/index.js";
import { cleanup, runCleanup, walk } from "./e2e/day.js";
import { startFakeCalendar } from "./e2e/fakes.js";
import { LINKY, joinByBrowser, startGoogleApps, withMinutes, withPage, type SheetSeed } from "./e2e/googleApps.js";
import { bridgeFiles } from "../server/puente/script.js";
import { FAST, HOST, addMember, bootstrapAdmin, makeApp, type App, type Browser } from "./harness.js";
import { randomToken, sha256 } from "../server/security/crypto.js";
import { BACKENDS, closeTestStores, dropTestSchemas, openTestStore } from "./stores.js";

const GUARD = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "e2e", "net-guard.mjs")).href;
const PUBLISHED = "https://script.google.com/a/macros/empresa.co/s/AKfycbx0123456789abcdefghij/exec";
const ANA = "ana@empresa.co", LUIS = "luis@empresa.co", LIDER = "lider@empresa.co";
const HOY = todayYmd(), AYER = new Date(Date.parse(`${HOY}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const at = (ymd: string, hhmm: string) => `${ymd}T${hhmm}:00-05:00`;
const SHEET = "1HojaDelEquipoDePrueba0123456789abcdefghijklm";
const LINK = `https://docs.google.com/spreadsheets/d/${SHEET}/edit#gid=7`;

vi.setConfig({ testTimeout: 180_000 });
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

const EVENTS = [
  { id: "e1", summary: "Revisión de avance", description: "Orden del día: https://docs.example.com/acta y más texto privado", location: "Sala 2", start: { dateTime: at(HOY, "09:00") }, end: { dateTime: at(HOY, "10:30") }, recurringEventId: "serie", organizer: { email: LIDER }, attendees: [{ self: true, responseStatus: "accepted" }, {}, {}], hangoutLink: "https://meet.google.com/abc", attachments: [{ fileUrl: "https://drive.google.com/x", title: "Notas", mimeType: "application/pdf" }] },
  { id: "e2", summary: "Rechazada", start: { dateTime: at(HOY, "11:00") }, end: { dateTime: at(HOY, "12:00") }, attendees: [{ self: true, responseStatus: "declined" }] },
  { id: "e3", summary: "Oficina", eventType: "workingLocation", start: { date: HOY }, end: { date: HOY } },
  { id: "e4", summary: "Comité de ayer", start: { dateTime: at(AYER, "15:00") }, end: { dateTime: at(AYER, "16:00") } },
];
const MAIL = [
  { id: "m1", thread: "h1", box: "sent", at: Date.parse(at(HOY, "00:05")), subject: "Avance del tablero", to: '"Líder, Persona" <lider@empresa.co>, otra@empresa.co', body: "CUERPO-PRIVADO" },
  { id: "m2", box: "inbox", at: Date.parse(at(HOY, "00:06")), subject: "Acta", from: "otra@empresa.co", body: "CUERPO-PRIVADO" },
  { id: "m3", box: "sent", at: Date.parse(at(AYER, "10:00")), subject: "Lo de ayer", to: "otra@empresa.co", body: "CUERPO-PRIVADO" },
];
/** Como las de los equipos: títulos en la segunda fila, estado 0 a 3 con formato condicional, totales y celdas combinadas. */
const TAB: SheetSeed = {
  gid: 7,
  name: "Diciembre",
  data: [
    ["Plan del equipo", null, null, null, null, null],
    ["Proyecto", "Responsable", "Lunes", "Martes", "Total", "Entrega"],
    ["Tablero", "Ana Pérez", 1, 0, "=SUM(C3:D3)", { fecha: "2026-12-18" }],
    [null, null, 2, null, "=SUM(C4:D4)", null],
    ["Reporte", "Luis Gómez", 3, 1, "=SUM(C5:D5)", null],
    ["Modelo", "Ana Pérez", 0, "0,5 h", "=SUM(C6:D6)", null],
  ],
  merges: ["A1:F1", "A3:A4", "B3:B4"],
  formats: { C3: { fondo: "#f4cccc", numero: "0" } },
  conditional: [{ rango: "C3:D99", cuando: 3, fondo: "verde" }],
  reject: { D5: [0, 1, 2, 3] },
  locked: ["F6"],
  maxRows: 40,
};

/** El puente y las hojas del servidor de la prueba. */
const googles = new WeakMap<App, Google>();
function googleOf(a: App): Google {
  const g = googles.get(a);
  if (!g) throw new Error("sin puente");
  return g;
}

/** Un miércoles en horario de trabajo: lo que se prueba no depende de a qué hora corren las pruebas. */
const WORKDAY = Date.parse("2026-12-16T10:00:00-05:00"), NIGHT = Date.parse("2026-12-16T21:00:00-05:00");
async function setup(backend: (typeof BACKENDS)[number], clock = WORKDAY, linky = LINKY, net: Record<string, string> = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "linky-puente-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const netLog = path.join(dir, "red.jsonl");
  let google!: Google;
  const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: linky }, FAST, true, {
    onRoutes: (r) => void (google = r.google),
    puente: { waitMs: 20_000, lapsPerMinute: 100_000, clock: () => clock },
    workspaces: (base) => ({
      ...base,
      forUser(u) {
        const ws = base.forUser(u);
        Object.assign(ws.env, { NODE_OPTIONS: `--import=${GUARD}`, LINKY_TEST_NET_MAP: JSON.stringify(net), LINKY_TEST_NET_LOG: netLog });
        return ws;
      },
    }),
  });
  googles.set(a, google);
  const g = await startGoogleApps(() => a.app, { linky, direct: linky === LINKY });
  cleanup.push(g.close);
  await g.person({ email: ANA, events: EVENTS, mail: MAIL });
  await g.file({ id: SHEET, title: "Cronograma de Datos", sheets: [structuredClone(TAB), { gid: 8, name: "Otra", data: [["x"]] }] });
  const admin = await bootstrapAdmin(a);
  expect((await admin.req("PUT", "/api/admin/google/bridge", { url: "https://evil.example/exec" })).body.error).toBe(MSG.bridgeUrl);
  expect((await admin.req("PUT", "/api/admin/google/bridge", { url: PUBLISHED })).status).toBe(200);
  const browserUse = () => (existsSync(netLog) ? readFileSync(netLog, "utf8") : "");
  return { a, g, admin, google, browserUse };
}
const begin = async (p: Browser) => String((await p.req("POST", "/api/connectors/google/puente/start")).body.url);
async function connect(g: Awaited<ReturnType<typeof startGoogleApps>>, p: Browser, email: string) {
  expect(await g.open(email, await begin(p))).toMatch(/^Listo/);
}
const google = async (p: Browser, force = false) => (await p.req("GET", `/api/connectors/google${force ? "?force=1" : ""}`)).body;
const wsOf = async (a: App, id: string) => a.workspaces.forUser((await a.store.userById(id))!);

/**
 * Las esperas de verdad (75 s de Linky, 120 s de descanso, un activador por minuto) con el reloj simulado. El script de aquí solo
 * lleva el ritmo de Puente.gs: no llama mientras dura la pausa y, si le piden estar atento, sigue dentro del mismo minuto.
 */
describe("a cualquier hora, quien pide una hoja recibe su respuesta", () => {
  afterEach(() => void vi.useRealTimers());

  async function rhythm(at: string) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"], now: new Date(at) });
    const t = await openTestStore("sqlite");
    const user = await t.store.createUser("Ana Pérez", ANA, "usuario");
    await t.store.saveBridge(user.id, "huella", { cuenta: ANA, version: 1, problemas: [] });
    const puente = createPuente({ store: t.store, origin: LINKY });
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const script = { laps: 0, pausa: 0, on: true };
    const vuelta = async () => {
      if (Date.now() < script.pausa) return;
      const began = Date.now();
      for (let entregas: unknown[] = []; ; ) {
        const r = (await puente.lap({ user, body: (await t.store.bridge(user.id))!.body }, { version: 1, entregas }))!;
        script.laps++;
        await sleep(1_500); // lo que tarda Google en ir y volver
        entregas = r.tareas.map((x) => ({ id: x.id, error: { clase: "no_abre", texto: "Google no abre esa hoja." } }));
        if (entregas.length) continue;
        script.pausa = r.pausa ? Date.now() + r.pausa * 1000 : 0;
        const wait = (r.espera ?? 0) * 1000;
        if (!wait || Date.now() - began + wait > 50_000) return;
        await sleep(wait);
      }
    };
    void (async () => {
      while (script.on) {
        await vuelta();
        await sleep(60_000 - (Date.now() % 60_000));
      }
    })();
    const ask = () => puente.ask(user, "hoja_info", { archivo: SHEET }).then(() => "", (e: Error) => e.message);
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    return { ask, pass, script };
  }

  it.each([
    ["un miércoles a las 10:00", "2026-12-16T10:00:00-05:00"],
    ["un miércoles a las 21:00", "2026-12-16T21:00:00-05:00"],
    ["un sábado a las 10:00", "2026-12-19T10:00:00-05:00"],
    ["cuando el descanso termina a mitad de la espera", "2026-12-17T05:58:00-05:00"],
  ])("%s", async (_when, at) => {
    const { ask, pass, script } = await rhythm(at);
    // Lo peor: se pide apenas termina una vuelta.
    await pass(10_000);
    const first = ask();
    await pass(240_000);
    expect(await first).toBe("Google no abre esa hoja.");
    script.on = false;
  });

  it("de noche, lo que sigue se responde enseguida: el puente queda atento desde que vuelve", async () => {
    const { ask, pass, script } = await rhythm("2026-12-16T21:00:00-05:00");
    await pass(10_000);
    const first = ask();
    await pass(180_000);
    const next = ask();
    await pass(75_000);
    expect(await Promise.all([first, next])).toEqual(["Google no abre esa hoja.", "Google no abre esa hoja."]);
    script.on = false;
  });

  it.each([
    ["en horario", "2026-12-16T10:00:00-05:00", 72],
    ["de noche", "2026-12-16T21:00:00-05:00", 30],
    ["en fin de semana", "2026-12-19T10:00:00-05:00", 30],
  ])("sin nadie pidiendo nada, las llamadas por hora a Google no suben (%s)", async (_when, at, perHour) => {
    const { pass, script } = await rhythm(at);
    await pass(10 * 60_000);
    script.laps = 0;
    await pass(3600_000);
    expect(script.laps).toBe(perHour);
    script.on = false;
  });
});

describe.each(BACKENDS)("puente de Google (%s)", (backend) => {
  it("todas las personas llegan desde las mismas direcciones de Google: las vueltas de una no gastan las de otra", async () => {
    const people = async (lapsPerMinute: number) => {
      const a = await makeApp(backend, "multi", { ownMachine: false, interactiveLogin: false, publicUrl: LINKY }, FAST, true, { puente: { lapsPerMinute } });
      const admin = await bootstrapAdmin(a);
      return Promise.all(
        [[ANA, "Ana Pérez", "203.0.113.10"], [LUIS, "Luis Gómez", "203.0.113.11"]].map(async ([email, name, ip]) => {
          const { user } = await addMember(a, admin, email, name, ip);
          const key = `${user.id}.${randomToken()}`;
          await a.store.saveBridge(user.id, sha256(key), { cuenta: email, version: 1, problemas: [] });
          return async () => (await a.app.inject({ method: "POST", url: "/api/puente/vuelta", headers: { host: HOST, authorization: `Bearer ${key}` }, payload: { version: 1, entregas: [] }, remoteAddress: "34.116.22.10" })).statusCode;
        }),
      );
    };
    const [ana, luis] = await people(100_000);
    const all: number[] = [];
    while (all.length < 1_250) all.push(...(await Promise.all(Array.from({ length: 25 }, ana))));
    expect(new Set(all)).toEqual(new Set([200]));
    expect(await luis()).toBe(200);

    // Cada una tiene su tope, y pasarse es cosa suya.
    const [ana2, luis2] = await people(3);
    expect([await ana2(), await ana2(), await ana2(), await ana2()]).toEqual([200, 200, 200, 429]);
    expect(await luis2()).toBe(200);
  }, 120_000);

  it("conecta con un código de un solo uso, lee Calendar y correos sin cuerpo, y al desconectar no queda nada", async () => {
    const { a, g, admin, browserUse } = await setup(backend);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    const { browser: luis, user: otro } = await addMember(a, admin, LUIS, "Luis Gómez", "203.0.113.11");
    expect((await ana.session()).body).toMatchObject({ googleBridge: true, googleSignIn: false });
    expect(await google(ana)).toMatchObject({ state: "disconnected" });

    // Otra cuenta de Google no conecta, ni siquiera con el código bueno; y el código ya no sirve después.
    const url = await begin(ana);
    expect(url.startsWith(`${PUBLISHED}?codigo=`)).toBe(true);
    expect(await g.open("intrusa@empresa.co", url)).toContain("Entraste a Google como intrusa@empresa.co");
    expect(await g.open(ANA, url)).toContain(MSG.bridgeCode);
    expect((await g.state(ANA)).props).toEqual({});

    await connect(g, ana, ANA);
    const st = await g.state(ANA);
    expect(st.triggers).toBe(1);
    expect(st.props.llave).toMatch(new RegExp(`^${user.id}\\.`));
    expect((await ana.req("GET", "/api/connectors/google/puente")).body).toMatchObject({ conectado: true, cuenta: ANA });
    expect(await google(ana, true)).toMatchObject({ state: "connected", account: ANA, googleBridge: true, parts: [{ name: "Calendar", state: "connected" }, { name: "Gmail", state: "connected" }, { name: "Hojas de cálculo", state: "connected" }] });

    const ws = await wsOf(a, user.id);
    const day = (await cli(ws, ["calendar", "day", "--date", HOY])).json as { fuente: string; account: string; events: Array<Record<string, unknown>> };
    expect(day).toMatchObject({ fuente: "puente", account: ANA });
    expect(day.events).toEqual([expect.objectContaining({ title: "Revisión de avance", start: "09:00", end: "10:30", minutes: 90, recurring: true, meetUrl: "https://meet.google.com/abc", attendees: 3, myResponse: "ACCEPTED", organizer: LIDER, location: "Sala 2", links: ["https://docs.example.com/acta"], attachments: [{ url: "https://drive.google.com/x", title: "Notas", mime: "application/pdf" }] })]);
    const meetings = (await cli(ws, ["calendar", "meetings", "--weeks", "3"])).json as { eventos: Array<{ titulo: string }> };
    expect(meetings.eventos.map((e) => e.titulo).sort()).toEqual(["Comité de ayer", "Revisión de avance"]);
    const mail = (await cli(ws, ["mail", "day", "--date", HOY])).json as { correos: unknown[] };
    expect(mail.correos).toEqual([{ subject: "Avance del tablero", people: ['"Líder, Persona" <lider@empresa.co>', "otra@empresa.co"], time: `${HOY} 00:05`, url: "https://mail.google.com/mail/u/0/#all/h1" }]);
    expect(((await cli(ws, ["mail", "day", "--date", HOY, "--all"])).json as { total: number }).total).toBe(2);

    // Datos mínimos: ni el cuerpo del correo ni la descripción del evento salieron de Google.
    const sent = JSON.stringify(await g.log());
    expect(sent).not.toMatch(/CUERPO-PRIVADO|texto privado|Rechazada/);
    // En los archivos no hay nada en claro, ni la llave.
    if (backend === "sqlite") for (const f of walk(a.t.dir)) for (const secret of [st.props.llave.split(".")[1], "Avance del tablero", "Revisión de avance"]) expect(readFileSync(f).includes(secret), f).toBe(false);

    // Luis no ve nada de Ana, ni con su propia llave inventada.
    expect((await luis.req("GET", "/api/connectors/google/puente")).body).toMatchObject({ conectado: false, cuenta: null });
    const other = await cli(await wsOf(a, otro.id), ["calendar", "day", "--date", HOY]);
    expect(other.ok).toBe(false);
    expect(other.text).toContain("no abre navegadores");
    expect(other.text).not.toContain("Revisión");
    const post = (auth?: string) => a.app.inject({ method: "POST", url: "/api/puente/vuelta", headers: { host: HOST, "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, payload: "{}" });
    for (const auth of [undefined, "Bearer x", `Bearer ${otro.id}.${st.props.llave.split(".")[1]}`, `Bearer ${st.props.llave.slice(0, -1)}${st.props.llave.endsWith("A") ? "B" : "A"}`]) expect((await post(auth)).json()).toEqual({ revocada: true });

    // Una vuelta sin nada que hacer es una sola petición.
    await g.log();
    await g.tick(ANA);
    expect(await g.log()).toHaveLength(1);

    // Desconectar: la llave deja de valer, lo leído se borra y el script quita su activador aunque Google falle al principio.
    expect((await ana.req("POST", "/api/connectors/google/puente/disconnect")).status).toBe(200);
    expect(await a.store.googleDaysRead(user.id, "calendario")).toEqual(new Map());
    await g.world({ deleteTriggerFails: 3 });
    await g.tick(ANA, 10 * 60_000);
    expect(await g.state(ANA)).toMatchObject({ props: {}, triggers: 1 });
    await g.tick(ANA);
    expect((await g.state(ANA)).triggers).toBe(0);
    expect(await google(ana, true)).toMatchObject({ state: "disconnected" });
    expect(browserUse()).toBe("");
  });

  it("con la principal por el puente y otra cuenta de otra empresa: sabe cuál es cuál, une sus reuniones y desconecta solo esa", async () => {
    // La misma invitación de Outlook: el puente la trae como id importado y la dirección iCal, con su UID tal cual.
    const OUTLOOK = "040000008200E00074C5B7101A82E008", OTRA = "ana@otra-empresa.example";
    const bits = [...Buffer.from(OUTLOOK)].map((b) => b.toString(2).padStart(8, "0")).join("");
    const importado = `_${(bits.match(/.{1,5}/g) ?? []).map((x) => "0123456789abcdefghijklmnopqrstuv"[parseInt(x.padEnd(5, "0"), 2)]).join("")}`;
    const hora = (h: string) => `${HOY.replaceAll("-", "")}T${h}00`;
    const evento = (uid: string, titulo: string, de: string, a: string) => ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${titulo}`, `DTSTART;TZID=America/Bogota:${hora(de)}`, `DTEND;TZID=America/Bogota:${hora(a)}`, "END:VEVENT"];
    const cal = await startFakeCalendar({ key: "c".repeat(32), calendarId: OTRA, ics: ["BEGIN:VCALENDAR", ...evento(OUTLOOK, "Comité conjunto", "1400", "1430"), ...evento("propia@google.com", "Demo de la otra empresa", "1600", "1630"), "END:VCALENDAR"].join("\r\n") });
    cleanup.push(() => cal.close());
    const { a, g, admin, browserUse } = await setup(backend, WORKDAY, LINKY, { "https://calendar.google.com": cal.url });
    await g.person({ email: ANA, events: [...EVENTS, { id: importado, summary: "Comité conjunto", start: { dateTime: at(HOY, "14:00") }, end: { dateTime: at(HOY, "14:30") } }], mail: MAIL });
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    await connect(g, ana, ANA);
    // La cuenta del puente es la principal: no se agrega como otra.
    const propia = cal.address.replace(encodeURIComponent(OTRA), encodeURIComponent(ANA));
    expect((await ana.req("POST", "/api/connectors/google/extra/calendar", { address: propia })).body.error).toContain("ya es tu cuenta principal");
    expect((await ana.req("POST", "/api/connectors/google/extra/calendar", { address: cal.address })).body).toEqual({ ok: true, account: OTRA });
    expect(await google(ana, true)).toMatchObject({ state: "connected", account: ANA, googleExtras: [{ email: OTRA, via: "ical", state: "connected" }] });

    const row = (await a.store.userById(user.id))!;
    const ctx = { user: row, store: a.store, conversationId: "c", ws: await wsOf(a, user.id), files: {}, memory: {}, history: { messages: [], previews: {} } } as unknown as ToolContext;
    expect(JSON.parse((await runTool("google_status", {}, ctx)).text)).toMatchObject({
      googleSession: true,
      principal: { cuenta: ANA, conexion: "Puente de Linky", estado: "conectada" },
      cuentasAdicionales: [{ cuenta: OTRA, lee: "solo Calendar", estado: "conectada" }],
    });
    // El asistente y el comando ven el mismo día: la reunión común, una vez.
    for (const text of [(await runTool("calendar_day", { date: HOY }, ctx)).text, (await cli(ctx.ws, ["calendar", "day", "--date", HOY])).text]) {
      const day = JSON.parse(text) as { cuentas: unknown[] };
      expect(day.cuentas).toEqual([{ cuenta: ANA, principal: true, ok: true }, { cuenta: OTRA, ok: true }]);
      expect(text.split("Comité conjunto")).toHaveLength(2);
      expect(text).toContain("Demo de la otra empresa");
    }
    // De esa cuenta no hay correos, y se dice: no es lo mismo que no haber enviado ninguno.
    expect(JSON.parse((await runTool("mail_day", { date: HOY }, ctx)).text)).toMatchObject({ total: 1, sinCorreos: [OTRA] });

    expect((await runApproved("google_disconnect", { account: ANA }, ctx)).text).toMatch(/es tu cuenta principal/);
    expect((await runApproved("google_disconnect", { account: OTRA }, ctx)).ok).toBe(true);
    const after = await google(ana, true);
    expect(after).toMatchObject({ state: "connected", account: ANA, googleBridge: true });
    expect(after).not.toHaveProperty("googleExtras");
    expect(browserUse()).toBe("");
  });

  it("dice la verdad: sin señal, permisos que faltan, cuenta cambiada o desactivada, y Linky apagada", async () => {
    const { a, g, admin } = await setup(backend);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    await g.person({ email: ANA, scopes: { Gmail: false } });
    await connect(g, ana, ANA);
    expect(await google(ana, true)).toMatchObject({ state: "attention", label: "Faltan permisos", parts: [{ state: "connected" }, { name: "Gmail", state: "attention", text: "Sin permiso" }, { state: "connected" }] });

    // Sin red el script espera cada vez más y no lanza errores (Google le escribiría a la persona).
    await g.world({ net: "caida" });
    await g.tick(ANA);
    expect(Number((await g.state(ANA)).props.pausa)).toBeGreaterThan(Date.now());
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20 * 60_000);
    expect(await google(ana, true)).toMatchObject({ state: "attention", label: "Sin señal", error: expect.stringMatching(/vuelve a conectarlo/) });
    expect((await ana.req("GET", "/api/connectors/google/puente")).body).toMatchObject({ conectado: false });
    later.mockRestore();

    await g.world({ net: "ok" });
    await g.tick(ANA, 40 * 60_000);
    expect((await ana.req("GET", "/api/connectors/google/puente")).body).toMatchObject({ conectado: true });
    expect((await admin.req("PATCH", `/api/admin/users/${user.id}`, { disabled: true })).status).toBe(200);
    await g.tick(ANA, 60_000);
    expect(await g.state(ANA)).toMatchObject({ props: {}, triggers: 0 });
    expect(await a.store.bridge(user.id)).toBeNull();
  });

  it("de noche el script de verdad descansa dos minutos; lo pedido en ese rato se responde cuando vuelve", async () => {
    const { a, g, admin } = await setup(backend, NIGHT);
    const { browser: ana } = await addMember(a, admin, ANA, "Ana Pérez");
    await connect(g, ana, ANA);
    const linking = ana.req("POST", "/api/sheets", { enlace: LINK });
    await vi.waitFor(async () => expect(await a.store.googleTasks((await a.store.userByEmail(ANA))!.id, { kind: "hoja_info", status: ["pendiente"] })).toHaveLength(1));
    await g.log();
    await g.tick(ANA, 60_000);
    expect(await g.log()).toEqual([]); // sigue en descanso: no gasta una llamada
    await g.tick(ANA, 125_000);
    expect((await linking).body).toMatchObject({ titulo: "Cronograma de Datos" });
    // Y quedó atento: sigue preguntando dentro del mismo minuto en vez de volver a descansar.
    expect((await g.state(ANA)).props.pausa).toBeUndefined();
  });

  it("si el servicio avanzado de Calendar no está, usa CalendarApp; un día viejo se pide y llega", async () => {
    const { a, g, admin } = await setup(backend);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    const old = new Date(Date.parse(`${HOY}T12:00:00Z`) - 40 * 86_400_000).toISOString().slice(0, 10);
    const many = Array.from({ length: 1_300 }, (_, i) => ({ id: `n${i}`, box: "sent", at: Date.parse(at(AYER, "12:00")) - i * 1_800_000, subject: i === 0 ? "nuevo" : `c${i}`, to: "x@empresa.co" }));
    await g.person({ email: ANA, noAdvanced: true, mail: many, events: [...EVENTS, { id: "v", summary: "Vieja", start: { dateTime: at(old, "08:00") }, end: { dateTime: at(old, "09:00") } }] });
    await connect(g, ana, ANA);
    const before = (await g.state(ANA)).mailCalls;
    const day = await withMinutes(g, ANA, cli(await wsOf(a, user.id), ["day", "--date", old, "--mail"]));
    const j = day.json as { reuniones?: unknown; correosEnviados: unknown[] };
    expect(JSON.stringify(day.json)).toContain("Vieja");
    expect(j.correosEnviados).toHaveLength(many.filter((m) => new Date(m.at - 5 * 3600_000).toISOString().slice(0, 10) === old).length);
    // El comienzo del día se busca por mitades: no se leen los mil correos que hay en el medio.
    expect((await g.state(ANA)).mailCalls - before).toBeLessThan(120);
  });

  it("hojas: el líder comparte filas, cada quien cambia solo las suyas, con vista previa, y se puede deshacer", async () => {
    const { a, g, admin } = await setup(backend);
    const { browser: lider, user: jefe } = await addMember(a, admin, LIDER, "Persona Líder", "203.0.113.12", { role: "lider" });
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez", "203.0.113.13", { leaderId: jefe.id });
    const { browser: luis, user: otro } = await addMember(a, admin, LUIS, "Luis Gómez", "203.0.113.14");
    await connect(g, lider, LIDER);
    await connect(g, ana, ANA);
    await connect(g, luis, LUIS);

    expect((await lider.req("POST", "/api/sheets", { enlace: "https://example.com/x" })).body.error).toBe(MSG.sheetLink);
    expect((await withMinutes(g, LIDER, lider.req("POST", "/api/sheets", { enlace: "https://docs.google.com/spreadsheets/d/1ArchivoDeExcelCorto012345678901/edit?rtpof=true&sd=true" }))).body.error).toMatch(/no tiene acceso a este archivo/);
    const linked = await withMinutes(g, LIDER, lider.req("POST", "/api/sheets", { enlace: LINK }));
    expect(linked.body, linked.raw).toMatchObject({ titulo: "Cronograma de Datos", pestanas: [{ gid: 7, nombre: "Diciembre", encabezado: 2, columnas: ["Proyecto", "Responsable", "Lunes", "Martes", "Total", "Entrega"] }, { gid: 8 }] });
    const id = String(linked.body.id);
    const share = (persona: string, valor: string) => ({ personas: [{ persona, gid: 7, encabezado: 2, limite: { tipo: "filas", columna: "Responsable", valor } }] });
    expect((await lider.req("PUT", `/api/sheets/${id}/shares`, share(otro.id, "Luis Gómez"))).status).toBe(403); // no es de su equipo
    expect((await ana.req("PUT", `/api/sheets/${id}/shares`, share(user.id, "Ana Pérez"))).status).toBe(404); // no es su hoja
    expect((await lider.req("PUT", `/api/sheets/${id}/shares`, share(user.id, "ana perez"))).status).toBe(200);
    expect((await luis.req("GET", "/api/sheets")).body).toMatchObject({ hojas: [] });
    expect((await ana.req("GET", "/api/sheets")).body).toMatchObject({ hojas: [{ id, de: "Persona Líder", pestanas: [{ nombre: "Diciembre" }] }] });

    const { sheets } = googleOf(a);
    const me = (await a.store.userById(user.id))!;
    const minutes = <T>(w: Promise<T>) => withMinutes(g, ANA, w);
    const read = await minutes(sheets.read(me, { hoja: "cronograma" }));
    // Sus filas, también la que hereda el nombre de una celda combinada; nada de Luis.
    expect(read.filas).toEqual([
      { fila: 3, A: "Tablero", B: "Ana Pérez", C: 1, D: 0, E: 1, F: "18/12/2026", conFormula: ["E"] },
      { fila: 4, C: 2, E: 2, conFormula: ["E"] },
      { fila: 6, A: "Modelo", B: "Ana Pérez", C: 0, D: "0,5 h", E: 0, conFormula: ["E"] },
    ]);
    expect(JSON.stringify(read)).not.toContain("Reporte");

    const before = await g.read(SHEET, 7);
    const bad = async (cambios: Array<{ celda: string; valor?: unknown; formula?: string }>, why: RegExp) => expect(minutes(sheets.prepare(me, { hoja: id, cambios }))).rejects.toThrow(why);
    await bad([{ celda: "C5", valor: 1 }], /no es tuya/);
    await bad([{ celda: "C2", valor: "Lunes" }], /títulos/);
    await bad([{ celda: "B4", valor: "x" }], /combinada \(B3:B4\)/);
    await bad([{ celda: "E3", valor: 9 }], /fórmula \(=SUM/);
    await bad([{ celda: "C3", valor: "=1+1" }], /fórmula/);
    await bad([{ celda: "C7", valor: 1 }], /vacía.*Responsable/);
    await bad([{ celda: "C3", valor: 1 }], /ya tiene esos valores/);
    await bad([{ celda: "Z99", valor: 1 }], /no existe/);

    // Una fila nueva también es solo suya: ni con otro nombre, ni con una fórmula en esa columna.
    const add = (B?: string) => minutes(sheets.prepareShaped(me, { hoja: id, cambios: [], formulas: true, insertar: [{ despues: 3, filas: [{ valores: { A: "Otra", ...(B ? { B } : {}) } }] }] }));
    await expect(add("Luis Gómez")).rejects.toThrow(/Solo puedes agregar filas de/);
    await expect(add("=A1")).rejects.toThrow(/Solo puedes agregar filas de/);
    expect((await add()).resumen.join(" ")).toMatch(/Responsable: ana perez/i);
    expect(await g.read(SHEET, 7)).toEqual(before);

    const p = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C3", valor: 3 }, { celda: "D4", valor: "1/2" }, { celda: "F4", valor: "2026-12-20" }, { celda: "A7", valor: "Nuevo" }, { celda: "B7", valor: "Ana Pérez" }, { celda: "D6", valor: null }] }));
    expect(p.resumen).toEqual(["Hoja «Cronograma de Datos», pestaña «Diciembre»", "C3 · Lunes · Tablero: 1 → 3", "D4 · Martes: vacía → 1/2", "F4 · Entrega: vacía → 2026-12-20", "D6 · Martes · Modelo: 0,5 h → vacía", "A7 · Proyecto: vacía → Nuevo", "B7 · Responsable: vacía → Ana Pérez"]);
    expect(await g.read(SHEET, 7)).toEqual(before); // la vista previa no escribe
    expect(await sheets.apply(me, p.id, "0".repeat(64))).toMatchObject({ ok: false });
    expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: true });
    expect(await sheets.apply(me, p.id, p.snapshotHash)).toMatchObject({ ok: false }); // dos veces no escribe dos veces
    const after = await g.read(SHEET, 7);
    expect(after.cells).toMatchObject({ C3: 3, D4: "1/2", F4: { fecha: "2026-12-20" }, A7: "Nuevo", B7: "Ana Pérez", E3: "=SUM(C3:D3)", C5: 3, B5: "Luis Gómez" });
    expect(after.cells.D6).toBeUndefined();
    expect({ ...after, cells: 0 }).toEqual({ ...before, cells: 0 }); // formatos, reglas, combinadas y pestañas, iguales

    // Deshacer desde la interfaz: vista previa, aplicar y la hoja queda como estaba.
    const view = (await ana.req("GET", "/api/sheets")).body as unknown as SheetsView;
    expect(view.cambios[0]).toMatchObject({ id: p.id, estado: "Aplicado", deshacer: true });
    expect((await luis.req("POST", `/api/sheets/changes/${p.id}/undo`)).status).toBe(404);
    const undo = (await minutes(ana.req("POST", `/api/sheets/changes/${p.id}/undo`))).body as unknown as SheetPreview;
    expect((await minutes(ana.req("POST", `/api/sheets/changes/${undo.id}/apply`, { snapshot: undo.snapshotHash }))).status).toBe(200);
    expect((await g.read(SHEET, 7)).cells).toEqual(before.cells);

    // Por el asistente: la vista previa no escribe, en modo Normal se pregunta y solo se aplica lo que mostró la tarjeta.
    const ctx = { user: me, history: { messages: [], previews: {} } as StoredHistory, sheets } as unknown as ToolContext;
    expect(Object.keys(buildToolSet(ctx))).toEqual(expect.arrayContaining(["hojas", "hoja_leer", "hoja_preparar", "hoja_aplicar"]));
    expect((await runTool("hoja_leer", { hoja: "otra cosa" }, ctx)).text).toMatch(/No hay una hoja vinculada/);
    expect((await runTool("hoja_aplicar", { snapshot: "x" }, ctx)).ok).toBe(false);
    const prev = await minutes(runTool("hoja_preparar", { hoja: "cronograma", cambios: [{ celda: "C6", valor: 2 }] }, ctx));
    const card = await cardFor("hoja_aplicar", ctx, {});
    expect(card).toMatchObject({ title: "Escribir en la hoja de cálculo", summary: ["Hoja «Cronograma de Datos», pestaña «Diciembre»", "C6 · Lunes · Modelo: 0 → 2"], shown: (JSON.parse(prev.text) as { snapshotHash: string }).snapshotHash });
    expect(await askReason("normal", "hoja_aplicar", ctx.history, card.backing)).toMatch(/hoja de cálculo/);
    expect(await askReason("total", "hoja_aplicar", ctx.history, card.backing)).toBeNull();
    expect((await runApproved("hoja_aplicar", { shownPreview: "otra" }, ctx)).text).toMatch(/cambió desde que se mostró/);
    expect(await minutes(runApproved("hoja_aplicar", { shownPreview: card.shown }, ctx))).toMatchObject({ ok: true, outcome: ["1 celda en «Cronograma de Datos»"] });
    expect((await g.read(SHEET, 7)).cells.C6).toBe(2);
    expect((await runApproved("hoja_aplicar", { shownPreview: card.shown }, ctx)).ok).toBe(false); // consumida
    await g.put(SHEET, 7, "C6", 0);

    // Si el líder deja de compartirla, ni lo ya propuesto se aplica.
    const p2 = await minutes(sheets.prepare(me, { hoja: id, cambios: [{ celda: "C3", valor: 2 }] }));
    expect((await lider.req("PUT", `/api/sheets/${id}/shares`, { personas: [] })).status).toBe(200);
    expect(await sheets.apply(me, p2.id, p2.snapshotHash)).toMatchObject({ ok: false, text: expect.stringMatching(/permiso/) });
    expect((await g.read(SHEET, 7)).cells).toEqual(before.cells);
  });

  it("hojas: se detiene si alguien la cambió, si Google rechaza un valor o si la respuesta se pierde", async () => {
    const { a, g, admin } = await setup(backend);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    await connect(g, ana, ANA);
    const me = (await a.store.userById(user.id))!;
    const { sheets } = googleOf(a);
    const minutes = <T>(w: Promise<T>) => withMinutes(g, ANA, w);
    const id = String((await minutes(ana.req("POST", "/api/sheets", { enlace: LINK }))).body.id);
    const prepare = (cambios: Array<{ celda: string; valor?: unknown; formula?: string }>, formulas = false) => minutes(sheets.prepare(me, { hoja: id, pestana: "diciembre", cambios, formulas }));

    // Alguien cambia esa celda; alguien inserta una fila encima (la celda sigue vacía, pero es de otra fila).
    let p = await prepare([{ celda: "C3", valor: 2 }]);
    await g.put(SHEET, 7, "C3", 3);
    expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/Alguien cambió la hoja/) });
    p = await prepare([{ celda: "F4", valor: "ok" }]);
    await g.insertRow(SHEET, 7, 4);
    expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/Alguien cambió/) });
    expect((await g.read(SHEET, 7)).cells.F4).toBeUndefined();

    // Regla de validación y celda protegida: todo vuelve como estaba.
    const before = await g.read(SHEET, 7);
    for (const cell of ["D5", "F6"]) {
      p = await prepare([{ celda: "C3", valor: 1 }, { celda: cell, valor: 9 }]);
      expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/No se escribió nada.*(validación|protegidos)/) });
      expect(await g.read(SHEET, 7)).toEqual(before);
    }

    // Fórmulas solo si se piden, escritas en español; una que Google no entiende se devuelve.
    p = await prepare([{ celda: "E3", formula: "=SUMA(C3:D4)" }], true);
    expect(p.avisos).toEqual(["E3: se reemplaza una fórmula."]);
    expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: true });
    expect((await g.read(SHEET, 7)).cells.E3).toBe("=SUM(C3:D4)");
    p = await prepare([{ celda: "E3", formula: "=NOEXISTE(C3)" }], true);
    expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: false });
    expect((await g.read(SHEET, 7)).cells.E3).toBe("=SUM(C3:D4)");

    // Escribió, pero la respuesta se perdió (y el reintento también): no se repite; se revisa sin escribir y se confirma.
    p = await prepare([{ celda: "C3", valor: 1 }]);
    const waiting = sheets.apply(me, p.id, p.snapshotHash);
    await vi.waitFor(async () => expect((await a.store.googleTask(user.id, p.id))!.status).toBe("pendiente"));
    const who = (await googleOf(a).puente.personOf(`Bearer ${(await g.state(ANA)).props.llave}`))!;
    const task = (await googleOf(a).puente.lap(who, { version: 1, entregas: [] }))!.tareas.find((t) => t.id === p.id)!;
    expect(task.tipo).toBe("hoja_aplicar"); // el script la recibió, escribió y murió antes de responder
    await g.put(SHEET, 7, "C3", 1);
    const later = vi.spyOn(Date, "now").mockImplementation(() => Math.trunc(performance.timeOrigin + performance.now()) + 8 * 60_000);
    try {
      const check = (await googleOf(a).puente.lap(who, { version: 1, entregas: [] }))!.tareas.find((t) => t.id === p.id)!;
      expect(check.tipo).toBe("hoja_revisar");
      await googleOf(a).puente.lap(who, { version: 1, entregas: [{ id: p.id, datos: { estado: "hecha" } }] });
    } finally {
      later.mockRestore();
    }
    expect(await waiting).toMatchObject({ ok: true });

    // Sin acceso al archivo, Excel y Google ocupado: nada se escribe y se dice por qué.
    await g.file({ id: "1SinPermisoParaAna0123456789abcdefghijklmnop", title: "Ajena", people: [LUIS], sheets: [{ gid: 1, name: "A", data: [["a", "b"], [1, 2]] }] });
    expect((await minutes(ana.req("POST", "/api/sheets", { enlace: "https://docs.google.com/spreadsheets/d/1SinPermisoParaAna0123456789abcdefghijklmnop/edit" }))).body.error).toMatch(/no tiene acceso/);
    p = await prepare([{ celda: "C3", valor: 2 }]);
    await g.world({ scriptLocked: true });
    expect(await minutes(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/Otra persona está escribiendo/) });
    await g.world({ scriptLocked: false });

    // Google no recoge el cambio: se vence sin escribirse. Desde entonces, tampoco se aplica tarde.
    p = await prepare([{ celda: "C3", valor: 2 }]);
    const late = sheets.apply(me, p.id, p.snapshotHash);
    await vi.waitFor(async () => expect((await a.store.googleTask(user.id, p.id))!.status).toBe("pendiente"));
    const much = vi.spyOn(Date, "now").mockImplementation(() => Math.trunc(performance.timeOrigin + performance.now()) + 16 * 60_000);
    expect((await googleOf(a).puente.lap(who, { version: 1, entregas: [] }))!.tareas.some((t) => t.id === p.id)).toBe(false);
    much.mockRestore();
    expect((await a.store.googleTask(user.id, p.id))!.status).toBe("vencida");
    expect(await late).toMatchObject({ ok: false, text: expect.stringMatching(/No se escribió nada/) });
    expect((await g.read(SHEET, 7)).cells.C3).toBe(1);
  });

  it("40 personas a la vez: cada vuelta responde lo suyo y nadie se queda por fuera", async () => {
    const { a, google } = await setup(backend);
    const people = await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        const u = await a.store.createUser(`Persona ${i}`, `p${i}@empresa.co`, "usuario");
        const { url } = await google.puente.begin(u);
        const r = await google.puente.exchange({ codigo: new URL(url).searchParams.get("codigo")!, correo: u.email!, version: 1 });
        return { u, key: (r as { llave: string }).llave };
      }),
    );
    const lap = (key: string, entregas: unknown[] = []) => a.app.inject({ method: "POST", url: "/api/puente/vuelta", headers: { host: HOST, "content-type": "application/json", authorization: `Bearer ${key}` }, payload: JSON.stringify({ version: 1, entregas }), remoteAddress: "34.116.22.10" });
    for (let n = 0; n < 3; n++) {
      const rs = await Promise.all(people.map(async ({ key }, i) => {
        const tasks = ((await lap(key)).json() as { tareas: Array<{ id: string; tipo: string }> }).tareas;
        return lap(key, tasks.map((t) => ({ id: t.id, datos: t.tipo === "calendario" ? { eventos: [{ id: "e", titulo: `Reunión de ${i}`, todo: false, inicio: Date.parse(at(HOY, "09:00")), fin: Date.parse(at(HOY, "10:00")) }] } : { correos: [] } })));
      }));
      expect(rs.every((r) => r.statusCode === 200)).toBe(true);
    }
    for (const [i, { u }] of people.entries()) expect((await a.store.googleDays(u.id, "calendario", [HOY]))[0].items.map((e) => e.titulo)).toEqual([`Reunión de ${i}`]);
  });
});

/** Como queda Linky por un túnel: un nombre de este equipo, al que Google no llega. */
const TUNEL = "https://linky.localhost:8443";

describe.each(BACKENDS)("puente por el navegador de la persona (%s)", (backend) => {
  it("sin que Google llame a Linky: conecta con su cuenta, trae lo mismo y se detiene al cerrar Linky", async () => {
    const { a, g, admin, browserUse } = await setup(backend, NIGHT, TUNEL);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    const { browser: luis, user: otro } = await addMember(a, admin, LUIS, "Luis Gómez", "203.0.113.11");
    const base = "/api/connectors/google/puente";
    expect((await admin.req("GET", "/api/admin/google/bridge")).body).toMatchObject({ modo: "navegador", cambio: false });
    expect((await ana.req("GET", base)).body).toMatchObject({ configurado: true, enlazado: false, modo: "navegador" });
    expect((await ana.req("POST", `${base}/lap`, { correo: ANA, version: 2, entregas: [] })).status).toBe(409); // sin conectar no hay vueltas

    // Otra cuenta de Google, el código de otra persona y un código usado: nada.
    const wrong = await joinByBrowser(g, ana, "intrusa@empresa.co");
    expect(wrong.joined.body.error).toMatch(/Entraste a Google como intrusa@empresa\.co/);
    const mine = String((await ana.req("POST", `${base}/start`)).body.url);
    const codigo = new URL(mine).searchParams.get("codigo")!;
    expect((await luis.req("POST", `${base}/join`, { codigo, correo: LUIS, version: 2 })).status).toBe(409);
    expect((await ana.req("POST", `${base}/join`, { codigo, correo: ANA, version: 2 })).status).toBe(200);
    expect((await ana.req("POST", `${base}/join`, { codigo, correo: ANA, version: 2 })).status).toBe(409);

    const { frame, data, joined } = await joinByBrowser(g, ana, ANA);
    expect(joined.body).toEqual({ cuenta: ANA });
    expect({ frame, linky: data.linky }).toEqual({ frame: "ALLOWALL", linky: TUNEL });
    const ws = await wsOf(a, user.id);
    const day = await withPage(g, ana, ANA, cli(ws, ["calendar", "day", "--date", HOY]));
    expect(day.json).toMatchObject({ fuente: "puente", account: ANA, events: [{ title: "Revisión de avance", attendees: 3 }] });
    expect(((await withPage(g, ana, ANA, cli(ws, ["mail", "day", "--date", HOY, "--all"]))).json as { total: number }).total).toBe(2);
    expect(await google(ana, true)).toMatchObject({ state: "connected", account: ANA, googleByBrowser: true, details: [expect.stringMatching(/mientras la tienes abierta/)] });
    expect(await g.log()).toEqual([]); // Google no hizo ni una petición
    expect((await g.state(ANA)).triggers).toBe(0);

    // Con la página de Google de Ana no entra Luis, ni por la ruta del script con lo que hay en la base.
    expect((await luis.req("POST", `${base}/lap`, { correo: ANA, version: 2, entregas: [] })).status).toBe(409);
    expect((await ana.req("POST", `${base}/lap`, { correo: LUIS, version: 2, entregas: [] })).status).toBe(409);
    for (const key of ["navegador", "x".repeat(43)]) expect((await a.app.inject({ method: "POST", url: "/api/puente/vuelta", headers: { host: HOST, authorization: `Bearer ${user.id}.${key}` }, payload: {} })).json()).toEqual({ revocada: true });
    expect(await a.store.bridge(otro.id)).toBeNull();

    // Linky cerrada un rato: se dice, con su arreglo, y nunca parece al día. Abrirla con la misma cuenta sigue donde iba.
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20 * 60_000);
    expect(await google(ana, true)).toMatchObject({ state: "attention", label: "Por actualizar", googleByBrowser: true, error: expect.stringMatching(/Actualizar Google/) });
    const old = await cli(ws, ["calendar", "day", "--date", HOY]);
    expect((old.json as { aviso: string }).aviso).toMatch(/se actualiza mientras Linky está abierta/);
    later.mockRestore();
    expect((await joinByBrowser(g, ana, ANA)).joined.status).toBe(200);
    expect((await a.store.googleDaysRead(user.id, "calendario")).size).toBeGreaterThan(20);

    expect((await ana.req("POST", `${base}/disconnect`)).status).toBe(200);
    expect((await ana.req("POST", `${base}/lap`, { correo: ANA, version: 2, entregas: [] })).status).toBe(409);
    expect((await a.store.googleDaysRead(user.id, "calendario")).size).toBe(0);
    expect(browserUse()).toBe("");
  });

  it("hojas con las mismas garantías: vista previa, aprobación, conflicto, respuesta perdida y sin página no se escribe", async () => {
    const { a, g, admin } = await setup(backend, NIGHT, TUNEL);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    expect((await joinByBrowser(g, ana, ANA)).joined.status).toBe(200);
    const me = (await a.store.userById(user.id))!;
    const { sheets } = googleOf(a);
    const open = <T>(w: Promise<T>) => withPage(g, ana, ANA, w);
    const id = String((await open(ana.req("POST", "/api/sheets", { enlace: LINK }))).body.id);
    const prepare = (celda: string, valor: unknown) => open(sheets.prepare(me, { hoja: id, pestana: "diciembre", cambios: [{ celda, valor }] }));

    let p = await prepare("C3", 2);
    expect((await g.read(SHEET, 7)).cells.C3).toBe(1);
    expect(await open(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: true });
    expect((await g.read(SHEET, 7)).cells.C3).toBe(2);
    const undo = await open(sheets.prepareUndo(me, p.id));
    expect(await open(sheets.apply(me, undo.id, undo.snapshotHash))).toMatchObject({ ok: true });
    expect((await g.read(SHEET, 7)).cells.C3).toBe(1);

    p = await prepare("C3", 2);
    await g.put(SHEET, 7, "C3", 3);
    expect(await open(sheets.apply(me, p.id, p.snapshotHash))).toMatchObject({ ok: false, text: expect.stringMatching(/Alguien cambió la hoja/) });

    // Google escribió y la pestaña se cerró antes de entregar: no se repite; la siguiente vez se revisa sin escribir.
    p = await prepare("C3", 2);
    const waiting = sheets.apply(me, p.id, p.snapshotHash);
    const lap = async (entregas: unknown[] = []) => (await ana.req("POST", "/api/connectors/google/puente/lap", { correo: ANA, version: 2, entregas })).body.tareas as Array<{ id: string; tipo: string }>;
    let order: { id: string; tipo: string } | undefined;
    await vi.waitFor(async () => expect((order = (await lap()).find((t) => t.id === p.id))?.tipo).toBe("hoja_aplicar"));
    await g.run(ANA, "atender", JSON.stringify([order])); // escribió; la respuesta se perdió
    expect((await lap()).some((t) => t.id === p.id)).toBe(false);
    const later = vi.spyOn(Date, "now").mockImplementation(() => Math.trunc(performance.timeOrigin + performance.now()) + 8 * 60_000);
    try {
      const check = (await lap()).find((t) => t.id === p.id)!;
      expect(check.tipo).toBe("hoja_revisar");
      await lap((JSON.parse(await g.run(ANA, "atender", JSON.stringify([check]))) as { entregas: unknown[] }).entregas);
      expect(await waiting).toMatchObject({ ok: true });
    } finally {
      later.mockRestore();
    }

    // Lo que inventa el navegador es dato de esa persona: no aprueba ni resuelve lo que no se le entregó.
    p = await prepare("C3", 1);
    await lap([{ id: p.id, datos: { estado: "hecha" } }]);
    expect((await a.store.googleTask(user.id, p.id))!.status).toBe("propuesta");

    // Sin la página abierta no se escribe ni se deja en cola para más tarde.
    const gone = vi.spyOn(Date, "now").mockImplementation(() => Math.trunc(performance.timeOrigin + performance.now()) + 4 * 60_000);
    expect(await sheets.apply(me, p.id, p.snapshotHash)).toMatchObject({ ok: false, text: expect.stringMatching(/Actualizar Google.*No se escribió nada/) });
    gone.mockRestore();
    expect((await a.store.googleTask(user.id, p.id))!.status).toBe("propuesta");
    expect((await g.read(SHEET, 7)).cells.C3).toBe(2);
  });

  it("no hay horas de descanso: de noche y en fin de semana se actualiza igual, porque la persona está usando Linky", async () => {
    const { a, g, admin } = await setup(backend, NIGHT, TUNEL);
    const { browser: ana } = await addMember(a, admin, ANA, "Ana Pérez");
    // La hora de Linky es la de la prueba (las 21:00, y luego la medianoche), no la del equipo que la corre.
    let at = NIGHT;
    const real = Date.now.bind(Date);
    const from = real();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => at + real() - from);
    try {
      expect((await joinByBrowser(g, ana, ANA)).joined.status).toBe(200);
      const lap = async (entregas: unknown[] = []) => (await ana.req("POST", "/api/connectors/google/puente/lap", { correo: ANA, version: 2, entregas })).body as { tareas: Array<{ id: string; tipo: string }>; espera: number; pausa?: number };
      const answer = async (tareas: unknown[]) => (JSON.parse(await g.run(ANA, "atender", JSON.stringify(tareas))) as { entregas: unknown[] }).entregas;
      expect(await lap(await answer((await lap()).tareas))).toEqual({ tareas: [], espera: 30 });
      at += 11 * 60_000;
      const later = (await lap()).tareas;
      expect(later.map((t) => t.tipo)).toEqual(["calendario", "correo"]);
      expect(await lap(await answer(later))).toEqual({ tareas: [], espera: 30 });
      // Pasada la medianoche, el correo de ayer se completa una vez, desde lo último que se trajo: lo que llegó después de esa lectura.
      at = Date.parse("2026-12-17T00:05:00-05:00");
      const midnight = (await lap()).tareas;
      expect(midnight.map((t) => t.id.split("|").slice(0, 2).join("|"))).toEqual(["cal|2026-12-17", "mail|2026-12-17", "mail|2026-12-16"]);
      expect(await lap(await answer(midnight))).toEqual({ tareas: [], espera: 30 });
      // Lo pedido vence en el plazo corto (aquí, 20 s), sin sumarle el descanso de dos minutos del modo directo.
      const began = performance.now();
      expect((await ana.req("POST", "/api/sheets", { enlace: LINK })).body.error).toMatch(/Intenta de nuevo en un minuto/);
      expect(performance.now() - began).toBeLessThan(40_000);
    } finally {
      clock.mockRestore();
    }
  });

  it("una dirección pública a la que Google no llega también funciona por el navegador, y vuelve a directo cuando llega", async () => {
    const { a, g, admin } = await setup(backend);
    const { browser: ana, user } = await addMember(a, admin, ANA, "Ana Pérez");
    await connect(g, ana, ANA);
    expect((await g.state(ANA)).triggers).toBe(1);
    await g.world({ net: "caida" });
    expect((await joinByBrowser(g, ana, ANA)).joined.status).toBe(200); // el mismo código, sin gastar
    expect(await g.state(ANA)).toMatchObject({ props: {}, triggers: 0 }); // deja de llamar cada minuto
    expect((await ana.req("GET", "/api/connectors/google/puente")).body).toMatchObject({ modo: "navegador", conectado: true });
    await g.world({ net: "ok" });
    await connect(g, ana, ANA);
    expect((await ana.req("GET", "/api/connectors/google/puente")).body).toMatchObject({ modo: "directo", conectado: true });
    expect((await a.store.bridge(user.id))!.keyHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("piezas", () => {
  it("el manifiesto pide solo lo que hace falta según a dónde llega Google", async () => {
    const manifest = async (o: string) => JSON.parse((await bridgeFiles(o)).find((f) => f.nombre === "appsscript.json")!.contenido) as { oauthScopes: string[]; urlFetchWhitelist?: string[]; webapp: unknown };
    const direct = await manifest(LINKY), tunnel = await manifest(TUNEL);
    expect(direct.urlFetchWhitelist).toEqual([`${LINKY}/`]);
    expect(direct.oauthScopes).toHaveLength(9);
    expect(tunnel.urlFetchWhitelist).toBeUndefined();
    expect(tunnel.oauthScopes.map((s) => s.split("/").pop())).toEqual(["calendar.readonly", "gmail.metadata", "gmail.send", "spreadsheets", "drive", "documents", "userinfo.email"]);
    expect(tunnel.webapp).toEqual(direct.webapp);
    expect((await bridgeFiles(TUNEL))[0].contenido).toContain(`var LINKY = '${TUNEL}';`);
  });

  it("la página de Linky puede saludar a la pestaña que abre; lo demás, y el equipo de una persona, siguen aislados", async () => {
    const config = loadConfig({ LINKY_WEB_DATA_DIR: tmpdir(), LINKY_WEB_MASTER_KEY: "x" });
    for (const [ownMachine, page, frames] of [[false, "same-origin-allow-popups", true], [true, "same-origin", false]] as const) {
      const app = await createHttp({ ...config, ownMachine }, { logger: false });
      app.get("/", (_req, reply) => reply.type("text/html; charset=utf-8").send("<p>Linky"));
      app.get("/api/x", (_req, reply) => reply.type("text/html; charset=utf-8").send("x"));
      app.get("/assets/a.js", (_req, reply) => reply.type("text/javascript").send("1"));
      const header = async (url: string) => (await app.inject(url)).headers;
      expect((await header("/"))["cross-origin-opener-policy"]).toBe(page);
      for (const u of ["/api/x", "/assets/a.js"]) expect((await header(u))["cross-origin-opener-policy"], u).toBe("same-origin");
      const csp = String((await header("/"))["content-security-policy"]);
      expect(csp.includes("frame-src 'self' https://script.google.com")).toBe(frames);
      expect(csp).toContain("frame-ancestors 'none'");
      await app.close();
    }
  });

  it("a qué direcciones podría llegar Google: lo mismo en el servidor y en el script", async () => {
    const g = await startGoogleApps(() => undefined as never);
    cleanup.push(g.close);
    for (const [o, yes] of [["https://linky.10-0-0-1.sslip.io", true], ["https://linky.empresa.com", true], ["https://203.0.113.9", true], ["https://linky.localhost:8443", false], ["https://linky.local", false], ["https://linky", false], ["https://10.1.2.3", false], ["https://172.20.0.4:8443", false], ["https://192.168.1.5", false], ["http://linky.empresa.com", false]] as const) {
      expect(googleCouldReach(o), o).toBe(yes);
      const code = (await bridgeFiles(o))[0].contenido;
      expect(vm.runInNewContext(`${code};linkyEsPublica_()`), o).toBe(yes);
    }
  });

  it("encabezados y fórmulas en español", () => {
    expect(headerRow([["Plan", "", ""], ["A", "B", "C"], ["x", "1", ""]])).toBe(2);
    expect(headerRow([])).toBe(0);
    expect(normalizeFormula('=SI(A1>0,5;SUMA(B1:B3);"a;b, SUMA(")')).toBe('=IF(A1>0.5,SUM(B1:B3),"a;b, SUMA(")');
    expect(normalizeFormula("=SUM(A1,B1)")).toBe("=SUM(A1,B1)");
    // Google las pide con los separadores de la hoja.
    expect(localFormula('=IF(A1>0.5,SUM(B1:B3),"a,b 1.5")', "es_CO")).toBe('=IF(A1>0,5;SUM(B1:B3);"a,b 1.5")');
    expect(localFormula("=1,5*SUM({1,2},A1)", "es_ES")).toBe("=1,5*SUM({1\\2};A1)");
    for (const idioma of ["en_US", "es_MX", ""]) expect(localFormula("=ROUND(A1*1.5,2)", idioma)).toBe("=ROUND(A1*1.5,2)");
  });
});
