/**
 * Varias cuentas de Google por persona: la principal como siempre y las adicionales de solo lectura, cada una con su sesión aparte.
 * Navegador, Google y calendarios simulados (sin red); la bóveda es de cada prueba, nunca el llavero de este equipo.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "./support/tempDir.js";

/** Un perfil del navegador simulado: con qué cuenta está (null: sin sesión) y su calendario. */
type Perfil = { cuenta: string | null; ics?: string };
const perfiles = new Map<string, Perfil>();
const abiertos: string[] = [];
const respuesta = (url: string, body: Buffer | string) => ({ url: () => url, status: () => 200, body: async () => Buffer.from(body), text: async () => String(body), headers: () => ({}) });

vi.mock("playwright-core", () => ({
  chromium: {
    launchPersistentContext: async (dir: string) => {
      const nombre = path.basename(dir);
      abiertos.push(nombre);
      const p = perfiles.get(nombre) ?? { cuenta: null };
      const cierres: Array<() => void> = [];
      let url = "about:blank";
      const page = {
        url: () => url,
        goto: async (u: string) => {
          if (/\/Logout$/.test(u)) p.cuenta = null;
          url = p.cuenta ? "https://calendar.google.com/calendar/u/0/r" : u;
        },
        waitForTimeout: async () => undefined,
        close: async () => undefined,
      };
      return {
        cookies: async () => (p.cuenta ? [{ name: "SID", value: "x" }] : []),
        pages: () => [page],
        newPage: async () => page,
        on: (_e: string, fn: () => void) => void cierres.push(fn),
        close: async () => cierres.splice(0).forEach((f) => f()),
        request: {
          get: async (u: string) => {
            if (u.includes("ListAccounts")) return respuesta(u, `[["gaia.l.a",1,"Persona","${p.cuenta ?? ""}"]]`);
            return p.cuenta ? respuesta(u, zip([[`${p.cuenta}.ics`, p.ics ?? ics([])]])) : respuesta("https://accounts.google.com/v3/signin/identifier", "");
          },
        },
      };
    },
  },
}));

const { readCalendarDay, readCalendarDayNoBrowser } = await import("../agent/lib/calendar/export.js");
const { eventUid, chipUid } = await import("../agent/lib/calendar/uid.js");
const { mergeCalendarDays } = await import("../agent/lib/calendar/merge.js");
const { runCalendarCommand } = await import("../agent/lib/cli/calendarCmd.js");
const { runGoogleCommand } = await import("../agent/lib/cli/googleCmd.js");
const { googleStatusFrom } = await import("../agent/lib/cli/googleStatus.js");
const { runDoctor } = await import("../agent/lib/cli/doctorCmd.js");
const { loadGoogleExtras, saveGoogleExtra } = await import("../agent/lib/google/accounts.js");
const { connectExtraOAuth } = await import("../agent/lib/google/extras.js");
const { loadIcalAddress } = await import("../agent/lib/calendar/ical.js");
const { loadGoogleAccount, saveGoogleAccount } = await import("../agent/lib/google/oauth.js");
const { mailDay } = await import("../agent/lib/mail/accounts.js");
const { mergePatExpiries } = await import("../agent/lib/cli/patMailCmd.js");
const { openSharedBrowser, sharedBrowserProfileDir } = await import("../agent/lib/browser/shared.js");
const { openSecretStore } = await import("../agent/lib/security/secretStore.js");
const { TOOLS } = await import("../agent/lib/mcp/tools.js");
const { argvHelpers } = await import("../agent/lib/cli/args.js");
type CalendarDay = Awaited<ReturnType<typeof readCalendarDay>>;

const DIA = "2026-11-25";
const PRINCIPAL = "persona@example.com";
const OTRA = "persona@otra.example.com";
const TERCERA = "persona@tercera.example.com";

type Evento = { uid: string; titulo: string; de: string; a: string; mas?: string[] };
function ics(eventos: Evento[]): string {
  const hora = (h: string) => `${DIA.replaceAll("-", "")}T${h.replace(":", "")}00`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...eventos.flatMap((e) => ["BEGIN:VEVENT", `UID:${e.uid}`, `SUMMARY:${e.titulo}`, `DTSTART;TZID=America/Bogota:${hora(e.de)}`, `DTEND;TZID=America/Bogota:${hora(e.a)}`, ...(e.mas ?? []), "END:VEVENT"]),
    "END:VCALENDAR",
  ].join("\r\n");
}

function zip(entradas: Array<[string, string]>): Buffer {
  const locales: Buffer[] = [];
  const centrales: Buffer[] = [];
  let offset = 0;
  for (const [nombre, texto] of entradas) {
    const data = deflateRawSync(Buffer.from(texto));
    const n = Buffer.from(nombre);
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
    locales.push(local, n, data);
    centrales.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(cd.length, 12);
  fin.writeUInt32LE(offset, 16);
  return Buffer.concat([...locales, cd, fin]);
}

const direccion = (cuenta: string, clave: string) => `https://calendar.google.com/calendar/ical/${encodeURIComponent(cuenta)}/private-${clave}/basic.ics`;
const perfilDe = (dir: string, cuenta?: string) => path.basename(sharedBrowserProfileDir(dir, cuenta));

/** Lo que responde la red simulada; lo demás falla (nada sale de la prueba). */
let red: Record<string, (init?: RequestInit) => Response> = {};
let pedidos: Array<{ url: string; cuerpo: string }> = [];
let salida: string[] = [];
let dir = "";

beforeEach(async () => {
  dir = await tempDir();
  perfiles.clear();
  abiertos.length = 0;
  red = {};
  pedidos = [];
  salida = [];
  vi.stubEnv("LINKY_DATA_DIR", dir);
  vi.stubEnv("LINKY_SECRET_BACKEND", "vault");
  vi.stubEnv("LINKY_VAULT_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("LINKY_TIMEZONE", "America/Bogota");
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    pedidos.push({ url, cuerpo: String(init?.body ?? "") });
    const clave = Object.keys(red).find((k) => url.startsWith(k));
    if (!clave) throw new TypeError(`fetch failed: ${new URL(url).origin}`);
    return red[clave](init);
  });
  vi.spyOn(console, "log").mockImplementation((s: unknown) => void salida.push(String(s)));
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const argv = (...args: string[]) => argvHelpers(["node", "linky", ...args]);
const json = () => JSON.parse(salida.splice(0).join("\n"));
const horas = (d: CalendarDay) => d.events.map((e) => `${e.start} ${e.title}`);
const leer = (extra: Partial<Parameters<typeof readCalendarDay>[0]> = {}) => readCalendarDay({ dateYmd: DIA, dataDir: dir, ...extra });

async function conectarNavegador(cuenta: string, eventos: Evento[] = []): Promise<void> {
  perfiles.set(perfilDe(dir, cuenta), { cuenta, ics: ics(eventos) });
  await saveGoogleExtra(cuenta, "navegador", dir);
}
async function conectarIcal(cuenta: string, clave: string, eventos: Evento[]): Promise<void> {
  red[direccion(cuenta, clave)] = () => new Response(ics(eventos));
  vi.stubEnv("LINKY_CALENDAR_ICAL_INPUT", direccion(cuenta, clave));
  await runCalendarCommand("connect", argv("calendar", "connect", "--extra"), dir);
}
const CLAVE = "a".repeat(32);
const CLAVE_2 = "b".repeat(32);
const SEGUIMIENTO: Evento = { uid: "seg-1@google.com", titulo: "Seguimiento", de: "09:00", a: "10:00" };
const COMITE: Evento = { uid: "com-1@google.com", titulo: "Comité", de: "11:00", a: "12:00" };
const DEMO: Evento = { uid: "dem-1@google.com", titulo: "Demo", de: "15:00", a: "15:30" };

describe("una sola cuenta: nada cambia", () => {
  it("el día sale con la misma forma, sin `cuentas`, y solo se abre el perfil de siempre", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento"]);
    expect(d).not.toHaveProperty("cuentas");
    expect(d.events[0]).not.toHaveProperty("cuentas");
    expect(d.events[0]).not.toHaveProperty("ref");
    expect(d.aviso).toBeUndefined();
    expect(new Set(abiertos)).toEqual(new Set(["linky"]));
    expect(await readdir(path.join(dir, "browser-profiles"))).toEqual(["linky"]);
    expect(existsSync(path.join(dir, "google-cuentas.json"))).toBe(false);
  });

  it("`google status` dice cuál es la principal y que no hay otras", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL });
    await runGoogleCommand("status", argv("google", "status"), dir);
    expect(json()).toMatchObject({ googleSession: true, principal: { cuenta: PRINCIPAL, lee: "Calendar y Gmail", estado: "conectada" }, cuentasAdicionales: [] });
  });
});

describe("`google status`: cuál es la principal, cuáles las adicionales y cómo se arregla cada una", () => {
  const estado = async () => (await runGoogleCommand("status", argv("google", "status"), dir), json());

  it("cada cuenta con lo que se lee de ella; la que venció trae su arreglo y las demás no cambian", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL });
    await conectarNavegador(OTRA);
    await conectarIcal(TERCERA, CLAVE, [DEMO]);
    salida.length = 0;
    perfiles.get(perfilDe(dir, OTRA))!.cuenta = null;
    const s = await estado();
    expect(s.principal).toMatchObject({ cuenta: PRINCIPAL, estado: "conectada" });
    expect(s.cuentasAdicionales).toMatchObject([
      { cuenta: OTRA, lee: "Calendar y Gmail", estado: "hay que volver a conectarla", arreglo: `npm run linky -- google login --account ${OTRA}` },
      { cuenta: TERCERA, lee: "solo Calendar", estado: "conectada" },
    ]);
    expect(s.cuentasAdicionales[1]).not.toHaveProperty("arreglo");
  });

  it("donde no se puede abrir un navegador responde igual, y en la web el arreglo es un lugar de la pantalla", async () => {
    vi.stubEnv("LINKY_NO_BROWSER", "1");
    vi.stubEnv("LINKY_SECRET_ACTOR", "web");
    expect(await estado()).toMatchObject({ googleSession: false, principal: null, cuentasAdicionales: [], arreglo: expect.stringContaining("Conectores › Google") });
    // La principal, solo con su dirección iCal; la otra, también.
    red[direccion(PRINCIPAL, CLAVE)] = () => new Response(ics([SEGUIMIENTO]));
    vi.stubEnv("LINKY_CALENDAR_ICAL_INPUT", direccion(PRINCIPAL, CLAVE));
    await runCalendarCommand("connect", argv("calendar", "connect"), dir);
    await conectarIcal(OTRA, CLAVE_2, [DEMO]);
    salida.length = 0;
    red[direccion(OTRA, CLAVE_2)] = () => new Response("", { status: 404 });
    const s = await estado();
    expect(s).toMatchObject({ principal: { cuenta: PRINCIPAL, lee: "solo Calendar", estado: "conectada" }, cuentasAdicionales: [{ cuenta: OTRA, estado: "hay que volver a conectarla", arreglo: expect.stringContaining("Conectores › Google") }] });
    expect(JSON.stringify(s)).not.toContain("npm run");
    // Sin ventana ni «Continuar con Google», de otra cuenta solo se puede el calendario: no se promete más.
    expect(s.agregarOtra).toMatch(/dirección secreta.*solo Calendar/);
    vi.stubEnv("LINKY_NO_BROWSER", "");
    expect((await estado()).agregarOtra).toMatch(/ventana.*Calendar y Gmail/);
    abiertos.length = 0;
    expect(abiertos).toEqual([]);
  });

  it("el puente por el navegador que espera a la persona está conectado, solo por actualizar", () => {
    const s = googleStatusFrom([{ area: "google puente", ok: false, fallo: "vencida", navegador: true, cuenta: PRINCIPAL, detail: "atrasado" }]);
    expect(s.principal).toMatchObject({ cuenta: PRINCIPAL, estado: "por actualizar", arreglo: expect.stringContaining("Actualizar Google") });
    expect(googleStatusFrom([{ area: "google puente", ok: false, fallo: "vencida", cuenta: PRINCIPAL, detail: "sin señal" }]).principal).toMatchObject({ estado: "hay que volver a conectarla" });
  });

  it("la principal no se desconecta como si fuera adicional, y dice dónde se hace", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL });
    await estado();
    await expect(runGoogleCommand("disconnect", argv("google", "disconnect", "--account", PRINCIPAL), dir)).rejects.toThrow(/es tu cuenta principal.*google logout/);
    expect(perfiles.get("linky")!.cuenta).toBe(PRINCIPAL);
  });

  it("por MCP, desconectar exige el sí de la persona y el correo", () => {
    const def = TOOLS.find((t) => t.name === "google_disconnect")!;
    expect(() => def.toArgs({ account: OTRA })).toThrow(/confirma con la persona/);
    expect(def.toArgs({ account: OTRA, approved: true })).toEqual(["google", "disconnect", `--account=${OTRA}`]);
    // Sin correo nunca cae en la principal.
    expect(def.toArgs({ account: " ", approved: true }).join(" ")).toContain("--account=");
  });
});

describe("dos cuentas", () => {
  it("el día trae las reuniones de las dos en orden, cada una con su cuenta y desde su propio perfil", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO, { uid: "c", titulo: "Cierre", de: "16:00", a: "17:00" }]) });
    await conectarNavegador(OTRA, [COMITE]);
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento", "11:00 Comité", "16:00 Cierre"]);
    expect(d.events.map((e) => e.cuentas)).toEqual([[PRINCIPAL], [OTRA], [PRINCIPAL]]);
    expect(d.cuentas).toEqual([{ cuenta: PRINCIPAL, principal: true, ok: true }, { cuenta: OTRA, ok: true }]);
    expect(new Set(abiertos)).toEqual(new Set(["linky", perfilDe(dir, OTRA)]));
    expect(JSON.stringify(d)).not.toContain('"ref"');
  });

  it("la misma reunión en los dos calendarios cuenta una vez, aunque cada uno la llame distinto", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [{ ...SEGUIMIENTO, titulo: "Seguimiento (cliente)" }]);
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento"]);
    expect(d.events[0].cuentas).toEqual([PRINCIPAL, OTRA]);
    expect(d.events.reduce((s, e) => s + e.minutes, 0)).toBe(60);
  });

  it("dos reuniones distintas a la misma hora siguen siendo dos, también con el mismo título", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [{ ...SEGUIMIENTO, uid: "otra-distinta@google.com" }]);
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento", "09:00 Seguimiento"]);
    expect(d.events.map((e) => e.cuentas)).toEqual([[PRINCIPAL], [OTRA]]);
  });

  it("el mismo identificador a otra hora (otra ocurrencia de la serie) no se funde", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [{ ...SEGUIMIENTO, de: "14:00", a: "15:00" }]);
    expect(horas(await leer())).toEqual(["09:00 Seguimiento", "14:00 Seguimiento"]);
  });

  it("los días de más (clasificar varias semanas) también salen unidos", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [COMITE]);
    const d = await leer({ dateYmd: "2026-11-26", otherDays: [DIA] });
    expect(d.events).toEqual([]);
    expect(horas(d.otros![0])).toEqual(["09:00 Seguimiento", "11:00 Comité"]);
  });

  it("si de una cuenta solo se leyó un día de varios, se dice: los demás no pasan por días sin reuniones", () => {
    const dia = (dateYmd: string): CalendarDay => ({ dateYmd, timeZone: "America/Bogota", events: [], holidays: [], calendars: [] });
    const principal = { ...dia("2026-11-26"), fuente: "vista del día" as const };
    const otra = { ...dia("2026-11-26"), otros: [dia("2026-11-25"), dia("2026-11-24")] };
    const d = mergeCalendarDays(principal, [{ cuenta: OTRA, day: otra }], [], PRINCIPAL);
    expect(d.cuentas).toEqual([{ cuenta: PRINCIPAL, principal: true, ok: true, motivo: expect.stringContaining("2 de los 3 días") }, { cuenta: OTRA, ok: true }]);
    expect(d.aviso).toContain(`De ${PRINCIPAL} no se leyeron 2 de los 3 días`);
    expect(mergeCalendarDays({ ...principal, otros: otra.otros }, [{ cuenta: OTRA, day: otra }], [], PRINCIPAL).aviso).toBeUndefined();
  });

  it("lo leído hace unos minutos no mezcla cuentas ni vuelve a abrir navegadores", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [COMITE]);
    const uno = await leer();
    abiertos.length = 0;
    expect(await leer()).toEqual(uno);
    expect(abiertos).toEqual([]);
  });

  it("`calendar meetings` dice de qué cuenta es cada una", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [COMITE]);
    await runCalendarCommand("meetings", argv("calendar", "meetings", "--date", DIA), dir);
    expect(json().sinConfirmar.map((e: { titulo: string; cuentas: string[] }) => [e.titulo, e.cuentas])).toEqual([["Seguimiento", [PRINCIPAL]], ["Comité", [OTRA]]]);
  });
});

describe("una cuenta que falla", () => {
  it("adicional vencida: se avisa cuál, las demás siguen y no pasa por un día sin reuniones", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA);
    perfiles.get(perfilDe(dir, OTRA))!.cuenta = null;
    await conectarNavegador(TERCERA, [DEMO]);
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento", "15:00 Demo"]);
    expect(d.cuentas!.map((c) => [c.cuenta, c.ok])).toEqual([[PRINCIPAL, true], [TERCERA, true], [OTRA, false]]);
    expect(d.aviso).toContain(`No se leyó el calendario de ${OTRA}: su sesión de Google venció o se cerró: ejecuta: npm run linky -- google login --account ${OTRA}`);
    expect(d.aviso).toContain("Sus reuniones faltan aquí.");
    expect(d.aviso).not.toMatch(/google login(?! --account)/);
  });

  it("el perfil de una adicional quedó con otra cuenta: no se le atribuyen esas reuniones", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await saveGoogleExtra(OTRA, "navegador", dir);
    perfiles.set(perfilDe(dir, OTRA), { cuenta: TERCERA, ics: ics([COMITE]) });
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento"]);
    expect(d.cuentas!.find((c) => c.cuenta === OTRA)).toMatchObject({ ok: false });
  });

  it("si falla la principal, falla igual que con una sola cuenta", async () => {
    perfiles.set("linky", { cuenta: null });
    await conectarNavegador(OTRA, [SEGUIMIENTO]);
    await expect(leer()).rejects.toThrow("Calendar: no hay sesión de Google en el perfil de Linky. Ejecuta: npm run linky -- google login");
  });

  it("`doctor` revisa cada una por su lado y no falla por una adicional", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL });
    await conectarNavegador(OTRA);
    await conectarNavegador(TERCERA);
    perfiles.get(perfilDe(dir, OTRA))!.cuenta = null;
    const r = await runDoctor({ dataDir: dir, only: ["google"] });
    expect(r.ok).toBe(true);
    expect(r.checks.filter((c) => c.area.startsWith("google")).map((c) => [c.area, c.ok, c.fallo])).toEqual([
      ["google", true, undefined],
      [`google adicional ${OTRA}`, false, "vencida"],
      [`google adicional ${TERCERA}`, true, undefined],
    ]);
  });
});

describe("conectar y desconectar", () => {
  it("dirección iCal de otra cuenta: se une, solo trae calendario y la dirección no sale en ningún lado", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarIcal(OTRA, CLAVE, [COMITE]);
    const texto = salida.join("\n");
    expect(json()).toMatchObject({ ok: true, cuenta: OTRA, adicional: true, lee: "solo Calendar, solo lectura" });
    expect(texto).not.toContain(CLAVE);
    expect(process.env.LINKY_CALENDAR_ICAL_INPUT).toBeUndefined();
    expect(await loadIcalAddress(await openSecretStore())).toBeNull(); // la principal sigue sin dirección
    expect(horas(await leer())).toEqual(["09:00 Seguimiento", "11:00 Comité"]);
    for (const f of await readdir(dir)) {
      if ((await stat(path.join(dir, f))).isFile()) expect(await readFile(path.join(dir, f), "utf8"), f).not.toContain(CLAVE);
    }
    if (process.platform !== "win32") expect((await stat(path.join(dir, "google-cuentas.json"))).mode & 0o077).toBe(0);
  });

  it("las dos por iCal y sin navegador, como en un servidor, también se unen", async () => {
    red[direccion(PRINCIPAL, CLAVE_2)] = () => new Response(ics([SEGUIMIENTO]));
    vi.stubEnv("LINKY_CALENDAR_ICAL_INPUT", direccion(PRINCIPAL, CLAVE_2));
    await runCalendarCommand("connect", argv("calendar", "connect"), dir);
    await conectarIcal(OTRA, CLAVE, [SEGUIMIENTO, COMITE]);
    vi.stubEnv("LINKY_NO_BROWSER", "1");
    const d = (await readCalendarDayNoBrowser({ dateYmd: DIA, dataDir: dir }))!;
    expect(horas(d)).toEqual(["09:00 Seguimiento", "11:00 Comité"]);
    expect(d.events[0].cuentas).toEqual([PRINCIPAL, OTRA]);
    expect(abiertos).toEqual([]);
  });

  it("la cuenta principal no se conecta otra vez como adicional", async () => {
    red[direccion(PRINCIPAL, CLAVE_2)] = () => new Response(ics([]));
    vi.stubEnv("LINKY_CALENDAR_ICAL_INPUT", direccion(PRINCIPAL, CLAVE_2));
    await runCalendarCommand("connect", argv("calendar", "connect"), dir);
    await expect(conectarIcal(PRINCIPAL, CLAVE, [])).rejects.toThrow("ya es tu cuenta principal");
    expect(await loadGoogleExtras(dir)).toEqual([]);
  });

  it("inicio de sesión en la ventana: queda en su perfil; con otra cuenta no se conecta ni deja la sesión", async () => {
    perfiles.set(perfilDe(dir, OTRA), { cuenta: OTRA });
    await runGoogleCommand("login", argv("google", "login", "--account", OTRA), dir);
    expect(json()).toMatchObject({ ok: true, cuenta: OTRA, adicional: true });
    expect((await loadGoogleExtras(dir)).map((x) => [x.email, x.via])).toEqual([[OTRA, "navegador"]]);

    perfiles.set(perfilDe(dir, TERCERA), { cuenta: "alguien@example.com" });
    await expect(runGoogleCommand("login", argv("google", "login", "--account", TERCERA), dir)).rejects.toThrow("Entraste a Google como alguien@example.com");
    expect((await loadGoogleExtras(dir)).map((x) => x.email)).toEqual([OTRA]);
    expect(existsSync(sharedBrowserProfileDir(dir, TERCERA))).toBe(false);
    expect(abiertos).not.toContain("linky");
  }, 30_000);

  it("si una adicional pasa a ser la principal, no queda dos veces", async () => {
    await conectarNavegador(OTRA);
    perfiles.set("linky", { cuenta: OTRA });
    await runGoogleCommand("login", argv("google", "login"), dir);
    expect(json()).toEqual({ ok: true, googleSession: true });
    expect(await loadGoogleExtras(dir)).toEqual([]);
    expect(perfiles.get("linky")!.cuenta).toBe(OTRA);
  }, 30_000);

  it("desconectar una borra solo lo suyo: ni la principal ni las demás se tocan", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([SEGUIMIENTO]) });
    await conectarNavegador(OTRA, [COMITE]);
    await conectarIcal(TERCERA, CLAVE, [DEMO]);
    await leer();
    salida = [];
    await runGoogleCommand("disconnect", argv("google", "disconnect", "--account", OTRA), dir);
    expect(json()).toMatchObject({ ok: true, cuenta: OTRA });
    expect(existsSync(sharedBrowserProfileDir(dir, OTRA))).toBe(false);
    expect(existsSync(sharedBrowserProfileDir(dir))).toBe(true);
    expect(perfiles.get("linky")!.cuenta).toBe(PRINCIPAL);
    expect((await loadGoogleExtras(dir)).map((x) => x.email)).toEqual([TERCERA]);
    expect(horas(await leer())).toEqual(["09:00 Seguimiento", "15:00 Demo"]);

    await runCalendarCommand("disconnect", argv("calendar", "disconnect", "--account", TERCERA), dir);
    expect(await loadIcalAddress(await openSecretStore(), TERCERA)).toBeNull();
    expect(await leer()).not.toHaveProperty("cuentas");
  });

  it.each([["disconnect"], ["logout"]])("`google %s --account` sin un correo conectado falla y nunca cae en la principal", async (sub) => {
    perfiles.set("linky", { cuenta: PRINCIPAL });
    for (const args of [["--account"], ["--account", "--json"], ["--account", OTRA]]) {
      await expect(runGoogleCommand(sub, argv("google", sub, ...args), dir)).rejects.toThrow(/correo de la cuenta adicional|No hay una cuenta adicional/);
    }
    expect(perfiles.get("linky")!.cuenta).toBe(PRINCIPAL);
    expect(abiertos).toEqual([]);
  });
});

describe("«Continuar con Google» (sin navegador)", () => {
  const evento = (id: string, titulo: string, h: number) => ({
    id,
    iCalUID: `${id}@google.com`,
    status: "confirmed",
    summary: titulo,
    start: { dateTime: `${DIA}T${String(h).padStart(2, "0")}:00:00-05:00` },
    end: { dateTime: `${DIA}T${String(h + 1).padStart(2, "0")}:00:00-05:00` },
  });
  /** Google con una cuenta por permiso: cada una ve solo lo suyo. Devuelve los permisos vencidos. */
  function google(cuentas: Record<string, { eventos: unknown[]; correo: string }>): Set<string> {
    vi.stubEnv("LINKY_GOOGLE_CLIENT_ID", "cliente");
    vi.stubEnv("LINKY_GOOGLE_CLIENT_SECRET", "secreto");
    const vencidas = new Set<string>();
    const de = (init?: RequestInit) => new Headers(init?.headers).get("authorization")!.replace("Bearer acceso-", "");
    red["https://oauth2.googleapis.com/token"] = (init) => {
      const permiso = new URLSearchParams(String(init?.body)).get("refresh_token")!;
      return vencidas.has(permiso) ? Response.json({ error: "invalid_grant" }, { status: 400 }) : Response.json({ access_token: `acceso-${permiso}`, expires_in: 3600 });
    };
    red["https://oauth2.googleapis.com/revoke"] = () => Response.json({});
    red["https://www.googleapis.com/calendar"] = (init) => Response.json({ items: cuentas[de(init)].eventos });
    red["https://gmail.googleapis.com/gmail/v1/users/me/messages?"] = () => Response.json({ messages: [{ id: "m1" }] });
    red["https://gmail.googleapis.com/gmail/v1/users/me/messages/m1"] = (init) =>
      Response.json({ id: "m1", threadId: "h1", internalDate: String(Date.parse(`${DIA}T15:00:00Z`)), snippet: "", payload: { headers: [{ name: "Subject", value: cuentas[de(init)].correo }, { name: "To", value: "equipo@example.com" }] } });
    return vencidas;
  }
  async function conectar(sufijo: string) {
    const store = await openSecretStore();
    await saveGoogleAccount(store, { refreshToken: `uno-${sufijo}`, email: PRINCIPAL, savedAt: "" });
    await connectExtraOAuth(store, { refreshToken: `dos-${sufijo}`, email: OTRA, savedAt: "" }, dir);
    return store;
  }

  it("calendario y correos de las dos, cada uno con su permiso; la misma reunión una vez", async () => {
    google({ "uno-a": { eventos: [evento("x1", "Seguimiento", 9)], correo: "Avance" }, "dos-a": { eventos: [evento("x1", "Seguimiento", 9), evento("x2", "Comité", 11)], correo: "Acta" } });
    await conectar("a");
    vi.stubEnv("LINKY_NO_BROWSER", "1");
    const d = await leer();
    expect(d.events.map((e) => [e.title, e.cuentas])).toEqual([["Seguimiento", [PRINCIPAL, OTRA]], ["Comité", [OTRA]]]);
    const { items, fallas } = await mailDay({ dateYmd: DIA, box: "sent", dataDir: dir });
    expect(fallas).toEqual([]);
    expect(items.map((m) => [m.subject, m.cuenta])).toEqual([["Avance", PRINCIPAL], ["Acta", OTRA]]);
    expect(items[1].url).toContain(`authuser=${encodeURIComponent(OTRA)}`);
  });

  it("adicional con el permiso vencido: lo de la principal sigue y se dice cuál faltó", async () => {
    google({ "uno-b": { eventos: [evento("x1", "Seguimiento", 9)], correo: "Avance" }, "dos-b": { eventos: [], correo: "" } }).add("dos-b");
    await conectar("b");
    const d = await leer();
    expect(horas(d)).toEqual(["09:00 Seguimiento"]);
    expect(d.cuentas!.find((c) => c.cuenta === OTRA)).toMatchObject({ ok: false, motivo: "su sesión de Google venció o se cerró: vuelve a conectarla en Conectores › Google" });
    const { items, fallas } = await mailDay({ dateYmd: DIA, box: "sent", dataDir: dir });
    expect(items.map((m) => m.subject)).toEqual(["Avance"]);
    expect(fallas.map((f) => f.cuenta)).toEqual([OTRA]);
  });

  it("desconectar la adicional quita solo su permiso", async () => {
    google({ "uno-c": { eventos: [], correo: "" }, "dos-c": { eventos: [], correo: "" } });
    const store = await conectar("c");
    await runGoogleCommand("disconnect", argv("google", "disconnect", "--account", OTRA), dir);
    expect(pedidos.filter((p) => p.url.includes("/revoke")).map((p) => p.cuerpo)).toEqual(["token=dos-c"]);
    expect(await loadGoogleAccount(store, OTRA)).toBeNull();
    expect((await loadGoogleAccount(store))?.email).toBe(PRINCIPAL);
  });
});

describe("vencimiento del token de Azure", () => {
  const correo = (organization: string, expiresOn: string, receivedOn: string, kind: "added" | "nearing" = "added") => ({ kind, organization, expiresOn, receivedOn });

  it("si las dos cuentas tienen token en la misma organización, vale el de la principal aunque el otro sea más reciente", () => {
    const r = mergePatExpiries([correo("Acme", "2027-03-01", "2026-12-01")], [correo("acme", "2027-06-20", "2026-12-20"), correo("acme", "2026-12-30", "2026-12-23", "nearing")]);
    expect(r.latestAdded.get("acme")?.expiresOn).toBe("2027-03-01");
    expect(r.nearing).toEqual([]);
  });

  it("de una organización que solo está en la otra cuenta, sale de ahí", () => {
    const r = mergePatExpiries([correo("Acme", "2027-03-01", "2026-12-01")], [correo("Beta", "2027-06-20", "2026-12-20")]);
    expect(r.latestAdded.get("beta")?.expiresOn).toBe("2027-06-20");
  });
});

describe("lo que solo usa la principal", () => {
  it("Ripor, Chat y cualquier otro uso del navegador abren el perfil de siempre, aunque haya cuentas adicionales", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL });
    await conectarNavegador(OTRA);
    await (await openSharedBrowser({ headless: true, dataDir: dir })).close();
    expect(abiertos).toEqual(["linky"]);
  });

  it("solo la lectura de Calendar y Gmail (y quien las conecta) conoce las cuentas adicionales: ni Ripor, ni Chat, ni Azure", async () => {
    const raiz = path.resolve("agent/lib");
    const usan: string[] = [];
    for (const f of await readdir(raiz, { recursive: true })) {
      if (f.endsWith(".ts") && /google\/(extras|accounts)\.js|loadGoogleExtras/.test(await readFile(path.join(raiz, f), "utf8"))) usan.push(f.split(path.sep).join("/"));
    }
    expect(usan.sort()).toEqual(["calendar/export.ts", "calendar/merge.ts", "cli/calendarCmd.ts", "cli/doctorCmd.ts", "cli/googleCmd.ts", "google/accounts.ts", "google/extras.ts", "mail/accounts.ts", "mail/gmail.ts"]);
  });

  it("los adjuntos (Drive) solo se bajan de la principal, y se dice", async () => {
    perfiles.set("linky", { cuenta: PRINCIPAL, ics: ics([]) });
    await conectarNavegador(OTRA, [{ ...COMITE, mas: ["ATTACH;FMTTYPE=image/png:https://drive.google.com/open?id=abc"] }]);
    await runCalendarCommand("download", argv("calendar", "download", "--date", DIA), dir);
    const r = json();
    expect(r.descargados).toEqual([]);
    expect(r.sinRevisar).toContain(OTRA);
    expect(abiertos).not.toContain(perfilDe(dir, OTRA));
  });
});

describe("el mismo evento, venga de donde venga", () => {
  it("exportación, API, ocurrencia de una serie y vista del día dan el mismo identificador", () => {
    const id = "abc123def456";
    for (const x of [id, `${id}@google.com`, `${id}_20261125T140000Z`, `${id}_20261125`]) expect(eventUid(x), x).toBe(`${id}@google.com`);
    expect(chipUid(Buffer.from(`${id}_20261125T140000Z ${OTRA}`).toString("base64"))).toBe(`${id}@google.com`);
    expect(chipUid("no-es-un-id")).toBeUndefined();
    expect(eventUid("ABC@outlook.example.com")).toBe("abc@outlook.example.com");
  });

  // El UID de Outlook y Teams no lleva «@»: por iCal llega tal cual y por el puente o la vista del día, como id importado.
  const OUTLOOK = "040000008200E00074C5B7101A82E00800000000D0A1B2C3D4E5DB01000000000000000010000000A1B2C3D4E5F60718293A4B5C6D7E8F90";
  const importado = (uid: string) => {
    const bits = [...Buffer.from(uid)].map((b) => b.toString(2).padStart(8, "0")).join("");
    return `_${(bits.match(/.{1,5}/g) ?? []).map((x) => "0123456789abcdefghijklmnopqrstuv"[parseInt(x.padEnd(5, "0"), 2)]).join("")}`;
  };

  it("una invitación de Outlook o Teams da el mismo identificador tal cual, importada y como ocurrencia de una serie", () => {
    const id = importado(OUTLOOK);
    expect(id).toMatch(/^_60q30c1g60o30e1i60o4ac1g60rj8gpl88rj2c1h/);
    for (const x of [OUTLOOK, id, `${id}_20261125T140000Z`]) expect(eventUid(x), x).toBe(`${OUTLOOK.toLowerCase()}@google.com`);
    expect(chipUid(Buffer.from(`${id} ${OTRA}`).toString("base64"))).toBe(`${OUTLOOK.toLowerCase()}@google.com`);
    expect(eventUid(importado("ABC@outlook.example.com"))).toBe("abc@outlook.example.com");
  });

  it("la reunión de Outlook que está en la principal (puente) y en la adicional (iCal) cuenta una vez", () => {
    const dia = (uid: string): CalendarDay => ({
      dateYmd: DIA, timeZone: "America/Bogota", holidays: [], calendars: [],
      events: [{ title: "Comité", start: "09:00", end: "10:00", allDay: false, minutes: 60, recurring: false, attachments: [], links: [], attendees: 0, calendar: "", reunion: true, ref: { uid: eventUid(uid), at: Date.parse(`${DIA}T14:00:00Z`) } }],
    });
    const m = mergeCalendarDays(dia(importado(OUTLOOK)), [{ cuenta: OTRA, day: dia(OUTLOOK) }], [], PRINCIPAL);
    expect(m.events.map((e) => [e.title, e.minutes, e.cuentas])).toEqual([["Comité", 60, [PRINCIPAL, OTRA]]]);
  });

  it("sin identificador (vista del día) solo coincide con igual título y horario", () => {
    const evento = (title: string, start: string, end: string) => ({ title, start, end, allDay: false, minutes: 60, recurring: false, attachments: [], links: [], attendees: 0, calendar: "", reunion: null });
    const dia = (events: ReturnType<typeof evento>[]): CalendarDay => ({ dateYmd: DIA, timeZone: "America/Bogota", events, holidays: [], calendars: [] });
    const otra = dia([evento("seguimiento ", "09:00", "10:00"), evento("Seguimiento", "09:00", "10:30"), evento("Comité", "09:00", "10:00")]);
    const m = mergeCalendarDays(dia([evento("Seguimiento", "09:00", "10:00")]), [{ cuenta: OTRA, day: otra }], [], PRINCIPAL);
    expect(m.events.map((e) => [e.title, e.end, e.cuentas])).toEqual([
      ["Seguimiento", "10:00", [PRINCIPAL, OTRA]],
      ["Seguimiento", "10:30", [OTRA]],
      ["Comité", "10:00", [OTRA]],
    ]);
  });
});
