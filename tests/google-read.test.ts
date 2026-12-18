/**
 * Lectura de Calendar y Gmail con dobles del navegador (sin abrir Google): reintentos, tiempo agotado,
 * sesión vencida, cambio de página, alternativa de la vista del día y cierre del navegador.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { asGoogleError, GoogleReadError, isSignedOutUrl, retryGoogle } from "../agent/lib/browser/googleRead.js";
import { chipHasTime, eventsFromChips, parseEventChip, parseTimeRange } from "../agent/lib/calendar/agenda.js";
import { readCalendarDay } from "../agent/lib/calendar/export.js";
import { gmailDay } from "../agent/lib/mail/gmail.js";
import { isServiceLoaded } from "../agent/lib/cli/googleCmd.js";
import { createFakeSecretStore } from "../agent/lib/security/secretStore.js";
import { tempDir } from "./support/tempDir.js";

const SIGNIN = "https://accounts.google.com/v3/signin/identifier?continue=x";
const DAY = "2026-11-23";

// ---------- dobles ----------

/** Reloj falso: cada espera del doble adelanta la hora (las pruebas no esperan de verdad). */
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

type PageSpec = {
  /** URL donde termina cada `goto` (por defecto, la pedida). */
  land?: (requested: string) => string;
  /** Selectores que aparecen (true) o nunca (false). */
  ready?: Record<string, boolean | (() => boolean)>;
  /** Resultado de `page.evaluate` (estado de carga). */
  evaluate?: unknown;
  /** Resultado de `evaluateAll` por selector. */
  all?: Record<string, () => unknown[]>;
  counts?: Record<string, number>;
  /** Si Gmail aplica la búsqueda al presionar Enter. */
  searchApplies?: () => boolean;
};

function fakePage(spec: PageSpec) {
  let url = "about:blank";
  const page = {
    closed: false,
    url: () => url,
    goto: async (u: string) => {
      url = spec.land ? spec.land(u) : u;
      return null;
    },
    waitForTimeout: async (ms: number) => advance(ms),
    evaluate: async () => spec.evaluate ?? "complete",
    waitForURL: async (_p: unknown, o: { timeout: number }) => {
      if (spec.searchApplies?.()) {
        url = "https://mail.google.com/mail/u/0/#search/q";
        return;
      }
      advance(o.timeout);
      throw new Error(`page.waitForURL: Timeout ${o.timeout}ms exceeded.`);
    },
    locator: (sel: string) => locator(sel),
    close: async () => {
      page.closed = true;
    },
  };
  function locator(sel: string): Record<string, unknown> {
    const loc: Record<string, unknown> = {
      first: () => loc,
      last: () => loc,
      nth: () => loc,
      locator: (s2: string) => locator(`${sel} ${s2}`),
      waitFor: async (o?: { timeout?: number }) => {
        const ok = spec.ready?.[sel];
        if (typeof ok === "function" ? ok() : ok) return;
        advance(o?.timeout ?? 0);
        throw new Error(`locator.waitFor: Timeout ${o?.timeout}ms exceeded.`);
      },
      fill: async () => undefined,
      press: async () => undefined,
      evaluateAll: async () => spec.all?.[sel]?.() ?? [],
      count: async () => spec.counts?.[sel] ?? 0,
    };
    return loc;
  }
  return page;
}

type FakeResponse = { url: () => string; status: () => number; body: () => Promise<Buffer>; headers: () => Record<string, string> };
const response = (url: string, status: number, body: Buffer): FakeResponse => ({ url: () => url, status: () => status, body: async () => body, headers: () => ({}) });
const timeout = () => new Error("apiRequestContext.get: Timeout 40000ms exceeded.");

function fakeContext(opts: { cookies?: boolean; responses?: Array<FakeResponse | Error>; page?: PageSpec }) {
  const state = { requests: 0, closed: 0, pages: [] as Array<ReturnType<typeof fakePage>> };
  const ctx = {
    cookies: async () => (opts.cookies === false ? [] : [{ name: "SID", value: "x" }]),
    request: {
      get: async (_u: string, o: { timeout: number }) => {
        const list = opts.responses ?? [];
        const r = list[Math.min(state.requests++, list.length - 1)];
        if (r instanceof Error) {
          advance(o.timeout);
          throw r;
        }
        return r;
      },
    },
    pages: () => state.pages,
    newPage: async () => {
      const p = fakePage(opts.page ?? {});
      state.pages.push(p);
      return p;
    },
    close: async () => {
      state.closed++;
    },
  };
  return { ctx, state };
}

function deps(ctx: unknown) {
  const sleeps: number[] = [];
  const logs: string[] = [];
  return {
    sleeps,
    logs,
    deps: {
      openBrowser: async () => ctx as import("playwright-core").BrowserContext,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        advance(ms);
      },
      log: (m: string) => void logs.push(m),
      icalAddress: async () => null,
    },
  };
}

function zip(entries: Array<[string, string]>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const data = deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const ICS = [
  "BEGIN:VCALENDAR",
  "BEGIN:VEVENT",
  "UID:demo-1",
  "SUMMARY:Reunión de seguimiento",
  "DTSTART;TZID=America/Bogota:20261123T100000",
  "DTEND;TZID=America/Bogota:20261123T110000",
  "X-GOOGLE-CONFERENCE:https://meet.google.com/aaa-bbbb-ccc",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");
const EXPORT_ZIP = zip([["persona@example.com.ics", ICS]]);
const OK = response("https://calendar.google.com/calendar/u/0/exporticalzip", 200, EXPORT_ZIP);
const BOUNCED = response(SIGNIN, 200, Buffer.from("<html>accounts.google.com/v3/signin</html>"));

/** Eventos de la vista del día (descripciones accesibles con datos inventados). */
const CHIPS = [
  { id: "a", desc: "De 10am a 12pm, Revisión de avance, Persona Demo, Aceptado, Sin ubicación, 23 de noviembre de 2026", lines: ["Revisión de avance", "10am – 12pm"] },
  { id: "b", desc: "De 4pm a 4:15pm, Pausa, Persona Demo, Requiere confirmación de asistencia, Sin ubicación, 23 de noviembre de 2026", lines: [] },
];
const DAY_VIEW: PageSpec = { ready: { '[role="main"]': true }, all: { "[data-eventid]": () => CHIPS } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-24T13:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------- reintentos ----------

describe("retryGoogle", () => {
  const policy = (sleeps: number[]) => ({
    attempts: 3,
    baseDelayMs: 2_000,
    budgetMs: 120_000,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      advance(ms);
    },
  });

  it("reintenta lo lento con espera creciente y devuelve el primer éxito", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const out = await retryGoogle("Gmail", "carga", policy(sleeps), async () => {
      if (++calls < 3) throw timeout();
      return "ok";
    });
    expect(out).toBe("ok");
    expect(calls).toBe(3);
    expect(sleeps).toEqual([2_000, 4_000]);
  });

  it("no reintenta una sesión vencida ni un cambio de página", async () => {
    for (const kind of ["sesion", "cambio"] as const) {
      let calls = 0;
      const err = await retryGoogle("Calendar", "exportación", policy([]), async () => {
        calls++;
        throw new GoogleReadError(kind, "Calendar", kind);
      }).catch((e) => e);
      expect(err).toBeInstanceOf(GoogleReadError);
      expect(err.kind).toBe(kind);
      expect(calls).toBe(1);
    }
  });

  it("se detiene al agotar los intentos con un aviso corto de tiempo agotado", async () => {
    let calls = 0;
    const err = await retryGoogle("Gmail", "carga", { ...policy([]), attempts: 2 }, async () => {
      calls++;
      throw timeout();
    }).catch((e) => e);
    expect(calls).toBe(2);
    expect(err.kind).toBe("lenta");
    expect(err.message).toMatch(/^Gmail: Google no respondió a tiempo/);
    expect(err.message.length).toBeLessThan(120);
  });

  it("no empieza otro intento si el presupuesto no alcanza", async () => {
    let calls = 0;
    const err = await retryGoogle("Gmail", "carga", { ...policy([]), budgetMs: 30_000 }, async () => {
      calls++;
      advance(28_000);
      throw timeout();
    }).catch((e) => e);
    expect(calls).toBe(1);
    expect(err.kind).toBe("lenta");
  });

  it("clasifica errores del navegador", () => {
    expect(asGoogleError(timeout(), "Calendar", "x").kind).toBe("lenta");
    expect(asGoogleError(new Error("net::ERR_CONNECTION_RESET"), "Gmail", "x").kind).toBe("lenta");
    expect(asGoogleError(new Error("algo raro\ncookie: SID=secreto"), "Gmail", "x").message).not.toMatch(/secreto/);
    expect(isSignedOutUrl(SIGNIN)).toBe(true);
    expect(isSignedOutUrl("https://workspace.google.com/intl/es/gmail/")).toBe(true);
    expect(isSignedOutUrl("https://www.google.com/intl/es/gmail/about/")).toBe(true);
    expect(isSignedOutUrl("https://mail.google.com/mail/u/0/#inbox")).toBe(false);
    expect(isSignedOutUrl("https://calendar.google.com/calendar/u/0/r/day/2026/11/23")).toBe(false);
  });

  it("google login solo da la sesión por lista cuando Calendar carga, no con cookies y la verificación de identidad", () => {
    expect(isServiceLoaded("https://calendar.google.com/calendar/u/0/r")).toBe(true);
    expect(isServiceLoaded("https://accounts.google.com/v3/signin/confirmidentifier?continue=x")).toBe(false);
    expect(isServiceLoaded(SIGNIN)).toBe(false);
    expect(isServiceLoaded("https://calendar.google.com/calendar/about/")).toBe(false);
    expect(isServiceLoaded("https://myaccount.google.com/")).toBe(false);
    expect(isServiceLoaded("no es url")).toBe(false);
  });
});

// ---------- vista del día ----------

describe("vista del día de Calendar", () => {
  it("lee horas en los formatos de Google", () => {
    expect(parseTimeRange("De 10am a 12pm")).toEqual({ start: "10:00", end: "12:00" });
    expect(parseTimeRange("De 11am a 11:15am")).toEqual({ start: "11:00", end: "11:15" });
    expect(parseTimeRange("10:00 a. m. a 11:30 a. m.")).toEqual({ start: "10:00", end: "11:30" });
    expect(parseTimeRange("2:00 p.m. a 3:00 p.m.")).toEqual({ start: "14:00", end: "15:00" });
    expect(parseTimeRange("10am to 11:30am")).toEqual({ start: "10:00", end: "11:30" });
    expect(parseTimeRange("11 – 12:30pm")).toEqual({ start: "11:00", end: "12:30" });
    expect(parseTimeRange("14:00 a 15:45")).toEqual({ start: "14:00", end: "15:45" });
    expect(parseTimeRange("23 de noviembre de 2026")).toBeUndefined();
  });

  it("convierte eventos: hora, título, respuesta; descarta los rechazados", () => {
    const [a, b] = eventsFromChips(CHIPS);
    expect(a).toMatchObject({ title: "Revisión de avance", start: "10:00", end: "12:00", minutes: 120, myResponse: "ACCEPTED", attachments: [] });
    expect(b).toMatchObject({ title: "Pausa", start: "16:00", end: "16:15", minutes: 15, myResponse: "NEEDS-ACTION" });
    const declined = { desc: "De 9am a 10am, Charla, Persona Demo, Rechazado, Sin ubicación, 23 de noviembre de 2026", lines: [] };
    expect(parseEventChip(declined)).toBeUndefined();
    expect(chipHasTime(declined)).toBe(true);
  });

  it("título con comas (desde el texto visible) y eventos de todo el día", () => {
    const comma = { desc: "De 9am a 9:30am, Daily, equipo A, Persona Demo, Aceptado, Sin ubicación, 23 de noviembre de 2026", lines: ["Daily, equipo A", "9 – 9:30am"] };
    expect(parseEventChip(comma)?.title).toBe("Daily, equipo A");
    const allDay = { desc: "Todo el día, Cierre de mes, 23 de noviembre de 2026", lines: ["Cierre de mes"] };
    expect(parseEventChip(allDay)).toMatchObject({ allDay: true, start: "todo el día", minutes: 0, title: "Cierre de mes" });
    expect(chipHasTime({ desc: "Algo sin hora", lines: [] })).toBe(false);
  });
});

// ---------- Calendar ----------

describe("readCalendarDay", () => {
  it("usa la exportación cuando llega y cierra el navegador", async () => {
    const { ctx, state } = fakeContext({ responses: [OK] });
    const d = deps(ctx);
    const day = await readCalendarDay({ dateYmd: DAY, timeZone: "America/Bogota", deps: d.deps });
    expect(day.fuente).toBe("exportacion");
    expect(day.events).toHaveLength(1);
    expect(day.events[0].meetUrl).toContain("meet.google.com");
    expect(day.aviso).toBeUndefined();
    expect(state.closed).toBe(1);
  });

  it("si la exportación pide iniciar sesión, abre Calendar (renueva) y vuelve a pedirla", async () => {
    const { ctx, state } = fakeContext({ responses: [BOUNCED, OK], page: DAY_VIEW });
    const day = await readCalendarDay({ dateYmd: DAY, timeZone: "America/Bogota", deps: deps(ctx).deps });
    expect(day.fuente).toBe("exportacion");
    expect(state.requests).toBe(2);
    expect(state.pages).toHaveLength(1);
    expect(state.pages[0].closed).toBe(true);
    expect(state.closed).toBe(1);
  });

  it("sesión vencida: un aviso corto, sin reintentos ni vista del día, y el navegador se cierra", async () => {
    const t0 = Date.now();
    const { ctx, state } = fakeContext({ responses: [BOUNCED], page: { land: () => SIGNIN } });
    const d = deps(ctx);
    const err = await readCalendarDay({ dateYmd: DAY, deps: d.deps }).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleReadError);
    expect(err.kind).toBe("sesion");
    expect(err.message).toBe("Calendar: la sesión de Google venció. Ejecuta: npm run linky -- google login");
    expect(state.requests).toBe(1);
    expect(d.sleeps).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(60_000); // antes: 90 s esperando una descarga que nunca llegaba
    expect(state.closed).toBe(1);
    expect(state.pages.every((p) => p.closed)).toBe(true);
  });

  it("sin cookie de Google no abre nada más", async () => {
    const { ctx, state } = fakeContext({ cookies: false, responses: [OK] });
    const err = await readCalendarDay({ dateYmd: DAY, deps: deps(ctx).deps }).catch((e) => e);
    expect(err.kind).toBe("sesion");
    expect(state.requests).toBe(0);
    expect(state.closed).toBe(1);
  });

  it("exportación con tiempo agotado: reintenta con espera y pasa a la vista del día", async () => {
    const { ctx, state } = fakeContext({ responses: [timeout(), timeout()], page: DAY_VIEW });
    const d = deps(ctx);
    const day = await readCalendarDay({ dateYmd: DAY, deps: d.deps, rules: { version: 1, meetings: ["revision de avance"], ignore: ["pausa"] } });
    expect(state.requests).toBe(2);
    expect(d.sleeps).toEqual([2_000]);
    expect(day.fuente).toBe("vista del día");
    expect(day.aviso).toMatch(/exportación de Calendar no llegó/);
    expect(day.events.map((e) => [e.title, e.reunion])).toEqual([
      ["Revisión de avance", true],
      ["Pausa", false],
    ]);
    expect(d.logs.some((l) => /reintento en 2 s/.test(l))).toBe(true);
    expect(state.closed).toBe(1);
    expect(state.pages.every((p) => p.closed)).toBe(true);
  });

  it("exportación y vista del día lentas: aviso de tiempo agotado (no un día vacío)", async () => {
    const { ctx, state } = fakeContext({ responses: [timeout()], page: { ready: { '[role="main"]': false }, evaluate: "loading" } });
    const err = await readCalendarDay({ dateYmd: DAY, deps: deps(ctx).deps }).catch((e) => e);
    expect(err.kind).toBe("lenta");
    expect(err.message).toMatch(/^Calendar: Google no respondió a tiempo \(exportación y vista del día\)/);
    expect(state.closed).toBe(1);
  });

  it("el día leído con el navegador se guarda unos minutos: no vuelve a abrirlo y aplica las reglas de ahora", async () => {
    const dataDir = await tempDir();
    const store = Object.assign(createFakeSecretStore(), { backend: "keyring" as const }); // guarda entre lecturas, como el llavero
    let opened = 0;
    const read = async (rules?: { version: 1; meetings: string[]; ignore: string[] }, more?: { otherDays: string[] }) => {
      const { ctx } = fakeContext({ responses: [OK] });
      const open = async () => (opened++, ctx as unknown as import("playwright-core").BrowserContext);
      return readCalendarDay({ dateYmd: DAY, dataDir, timeZone: "America/Bogota", rules, ...more, deps: { ...deps(ctx).deps, openBrowser: open, dayCache: store } });
    };
    const first = await read();
    expect(first.events[0].reunion).toBeNull();
    // En disco va cifrado: ni el título ni el enlace de la reunión se leen en el archivo.
    const saved = readFileSync(path.join(dataDir, "calendar-dia.json"), "utf8");
    expect(saved).not.toMatch(/seguimiento|meet\.google/);
    advance(60_000);
    // Otra lectura del mismo día un minuto después: sin navegador, y la reunión que la persona confirmó ya cuenta.
    const again = await read({ version: 1, meetings: ["reunion de seguimiento"], ignore: [] });
    expect(opened).toBe(1);
    expect(again.fuente).toBe("exportacion");
    expect(again.events.map((e) => [e.title, e.reunion])).toEqual([["Reunión de seguimiento", true]]);
    // Otro pedido (más días) es otra lectura; y pasados los minutos, se vuelve a leer.
    await read(undefined, { otherDays: ["2026-11-20"] });
    expect(opened).toBe(2);
    advance(5 * 60_000);
    await read();
    expect(opened).toBe(3);
  });

  it("la vista del día cambió (eventos sin hora legible): lo dice en vez de devolver un día vacío", async () => {
    const page: PageSpec = { ready: { '[role="main"]': true }, all: { "[data-eventid]": () => [{ id: "x", desc: "Formato nuevo", lines: ["Formato nuevo"] }] } };
    const { ctx } = fakeContext({ page });
    const err = await readCalendarDay({ dateYmd: DAY, mode: "vista", deps: deps(ctx).deps }).catch((e) => e);
    expect(err.kind).toBe("cambio");
    expect(err.message).toMatch(/página de Google cambió/);
  });
});

// ---------- Gmail ----------

const GMAIL_ROWS = [
  { subject: "Entrega de informe", people: ["cliente@example.com"], time: "lun, 23 nov 2026, 9:15", url: "https://mail.google.com/mail/u/0/#all/1" },
  { subject: "Otro día", people: [], time: "dom, 22 nov 2026, 18:00", url: "https://mail.google.com/mail/u/0/#all/2" },
];

describe("gmailDay", () => {
  it("sesión vencida: Google se queda en inicio de sesión → aviso corto, un solo intento", async () => {
    const { ctx, state } = fakeContext({ page: { land: () => SIGNIN } });
    const d = deps(ctx);
    const err = await gmailDay({ dateYmd: DAY, timeZone: "America/Bogota", deps: d.deps }).catch((e) => e);
    expect(err.kind).toBe("sesion");
    expect(err.message).toBe("Gmail: la sesión de Google venció. Ejecuta: npm run linky -- google login");
    expect(d.sleeps).toEqual([]);
    expect(state.closed).toBe(1);
  });

  it("Gmail lento: reintenta con espera y lee el día cuando carga", async () => {
    let loads = 0;
    const page: PageSpec = {
      ready: { 'input[name="q"]': () => ++loads > 1 },
      evaluate: { ready: "interactive", loading: true },
      searchApplies: () => true,
      all: { '[role="main"] tr.zA': () => GMAIL_ROWS },
    };
    const { ctx, state } = fakeContext({ page });
    const d = deps(ctx);
    const items = await gmailDay({ dateYmd: DAY, timeZone: "America/Bogota", deps: d.deps });
    expect(items.map((i) => i.subject)).toEqual(["Entrega de informe"]);
    expect(d.sleeps).toEqual([2_000]);
    expect(d.logs[0]).toMatch(/bandeja siguió cargando\)\. Intento 2/);
    expect(state.closed).toBe(1);
  });

  it("página distinta (cargó sin caja de búsqueda): cambio, sin reintentar", async () => {
    const page: PageSpec = { ready: { 'input[name="q"]': false }, evaluate: { ready: "complete", loading: false } };
    const { ctx, state } = fakeContext({ page });
    const d = deps(ctx);
    const err = await gmailDay({ dateYmd: DAY, deps: d.deps }).catch((e) => e);
    expect(err.kind).toBe("cambio");
    expect(d.sleeps).toEqual([]);
    expect(state.closed).toBe(1);
  });

  it("sin resultados estables en el tiempo: tiempo agotado tras los intentos (no una lista vacía)", async () => {
    const page: PageSpec = { ready: { 'input[name="q"]': true }, searchApplies: () => true };
    const { ctx, state } = fakeContext({ page });
    const d = deps(ctx);
    const err = await gmailDay({ dateYmd: DAY, deps: d.deps }).catch((e) => e);
    expect(err.kind).toBe("lenta");
    expect(err.message).toMatch(/resultados no terminaron de cargar/);
    expect(d.sleeps.length).toBeGreaterThanOrEqual(1);
    expect(state.closed).toBe(1);
  });

  it("día sin correos: Gmail muestra 'sin resultados' y se devuelve vacío", async () => {
    const page: PageSpec = { ready: { 'input[name="q"]': true }, searchApplies: () => true, counts: { '[role="main"] td.TC:visible': 1 } };
    const { ctx } = fakeContext({ page });
    expect(await gmailDay({ dateYmd: DAY, deps: deps(ctx).deps })).toEqual([]);
  });
});
