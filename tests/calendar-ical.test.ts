/**
 * Calendar por la dirección secreta iCal (sin navegador): validación de la dirección (solo la de Google Calendar),
 * lectura con tiempo y tamaño máximos y sin redirecciones, respaldo de readCalendarDay sin sesión de Google, y que la
 * dirección no sale en errores, salidas ni auditoría.
 */
import { describe, expect, it } from "vitest";
import { runCli } from "../agent/lib/mcp/server.js";
import { readCalendarDay } from "../agent/lib/calendar/export.js";
import { clearIcalAddress, fetchIcal, ICAL_INVALID, loadIcalAddress, parseIcalAddress, saveIcalAddress } from "../agent/lib/calendar/ical.js";
import { googleError } from "../agent/lib/browser/googleRead.js";
import { errorLine } from "../agent/lib/security/redact.js";
import { logicalSecretName, SECRET_NAME } from "../agent/lib/security/secretAudit.js";
import { createFakeSecretStore } from "../agent/lib/security/secretStore.js";
import { tempDir } from "./support/tempDir.js";

const KEY = "0123456789abcdef0123456789abcdef";
const ADDRESS = `https://calendar.google.com/calendar/ical/persona%40example.com/private-${KEY}/basic.ics`;
const DAY = "2026-11-25";
const ICS = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:rev-1",
  "SUMMARY:Revisión de avance",
  "DTSTART;TZID=America/Bogota:20261125T090000",
  "DTEND;TZID=America/Bogota:20261125T100000",
  "ATTENDEE;PARTSTAT=ACCEPTED:mailto:persona@example.com",
  "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:pausa-1",
  "SUMMARY:Pausa activa",
  "DTSTART;TZID=America/Bogota:20261125T150000",
  "DTEND;TZID=America/Bogota:20261125T151500",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

type Seen = { url: string; init?: RequestInit };
function fakeFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fn: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push({ url, init });
    return respond(url, init);
  };
  return { fn, seen };
}

const expectNoKey = (text: string) => expect(text).not.toContain(KEY);

describe("dirección iCal: solo la secreta de Google Calendar", () => {
  it("acepta la dirección secreta y saca el calendario", () => {
    expect(parseIcalAddress(`  ${ADDRESS}  `)).toEqual({ url: ADDRESS, calendarId: "persona@example.com" });
  });

  it.each([
    ["http", ADDRESS.replace("https:", "http:")],
    ["otro host", ADDRESS.replace("calendar.google.com", "evil.example.com")],
    ["host parecido", ADDRESS.replace("calendar.google.com", "calendar.google.com.evil.example.com")],
    ["usuario en la URL", ADDRESS.replace("https://", "https://calendar.google.com@evil.example.com/")],
    ["puerto", ADDRESS.replace("calendar.google.com", "calendar.google.com:8443")],
    ["consulta", `${ADDRESS}?x=1`],
    ["fragmento", `${ADDRESS}#x`],
    ["dirección pública", "https://calendar.google.com/calendar/ical/persona%40example.com/public/basic.ics"],
    ["otra ruta", `https://calendar.google.com/calendar/u/0/r/private-${KEY}/basic.ics`],
    ["subida de carpeta", `https://calendar.google.com/calendar/ical/../../private-${KEY}/basic.ics`],
    ["IP interna", `https://169.254.169.254/calendar/ical/x/private-${KEY}/basic.ics`],
    ["no es URL", `private-${KEY}`],
  ])("rechaza %s sin repetir lo pegado", (_name, raw) => {
    const err = (() => {
      try {
        parseIcalAddress(raw);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err?.message).toBe(ICAL_INVALID);
    expectNoKey(err!.message);
  });
});

describe("lectura por iCal", () => {
  it("GET a la dirección exacta, sin seguir redirecciones, y devuelve el calendario", async () => {
    const f = fakeFetch(() => new Response(ICS, { status: 200, headers: { "content-type": "text/calendar" } }));
    expect(await fetchIcal(ADDRESS, { fetch: f.fn })).toBe(ICS);
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0].url).toBe(ADDRESS);
    expect(f.seen[0].init?.redirect).toBe("manual");
    expect(f.seen[0].init?.method ?? "GET").toBe("GET");
  });

  it("valida antes de pedir: una dirección ajena no sale a la red", async () => {
    const f = fakeFetch(() => new Response(ICS));
    await expect(fetchIcal(`https://169.254.169.254/calendar/ical/x/private-${KEY}/basic.ics`, { fetch: f.fn })).rejects.toThrow(ICAL_INVALID);
    expect(f.seen).toEqual([]);
  });

  it.each([
    [302, /ya no funciona/],
    [404, /ya no funciona/],
    [403, /ya no funciona/],
    [503, /HTTP 503/],
  ])("HTTP %i: aviso claro sin la dirección", async (status, msg) => {
    const f = fakeFetch(() => new Response("x", { status, headers: status === 302 ? { location: "https://accounts.google.com/" } : {} }));
    const err = (await fetchIcal(ADDRESS, { fetch: f.fn }).catch((e) => e)) as Error;
    expect(err.message).toMatch(msg);
    expectNoKey(err.message);
  });

  it("tiempo agotado y red caída: mensajes propios, sin la causa (que puede traer la URL)", async () => {
    const hang = fakeFetch(
      (_u, init) =>
        new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
    );
    const slow = (await fetchIcal(ADDRESS, { fetch: hang.fn, timeoutMs: 20 }).catch((e) => e)) as Error;
    expect(slow.message).toMatch(/no respondió a tiempo/);
    const down = fakeFetch(() => Promise.reject(new TypeError(`fetch failed ${ADDRESS}`)));
    const err = (await fetchIcal(ADDRESS, { fetch: down.fn }).catch((e) => e)) as Error;
    expect(err.message).toMatch(/sin conexión/);
    expectNoKey(err.message);
  });

  it("tope de tamaño: por cabecera y leyendo el cuerpo", async () => {
    const declared = fakeFetch(() => new Response(ICS, { headers: { "content-length": String(10 * 1024 * 1024) } }));
    await expect(fetchIcal(ADDRESS, { fetch: declared.fn, maxBytes: 1024 })).rejects.toThrow(/supera/);
    const streamed = fakeFetch(() => new Response(`BEGIN:VCALENDAR\r\n${"X".repeat(4096)}`));
    await expect(fetchIcal(ADDRESS, { fetch: streamed.fn, maxBytes: 1024 })).rejects.toThrow(/supera/);
  });

  it("una respuesta que no es calendario no pasa como día vacío", async () => {
    const f = fakeFetch(() => new Response("<html>Iniciar sesión</html>"));
    await expect(fetchIcal(ADDRESS, { fetch: f.fn })).rejects.toThrow(/no devolvió un calendario/);
  });

  it("un error con la dirección completa sale sin su clave", () => {
    const line = errorLine(new Error(`GET ${ADDRESS} falló`));
    expectNoKey(line);
    expect(line).toContain("private-[REDACTADO]");
  });
});

describe("readCalendarDay sin sesión de Google", () => {
  const rules = { version: 1 as const, meetings: ["revision de avance"], ignore: ["pausa"] };
  const icalAddress = async () => parseIcalAddress(ADDRESS);
  const ok = () => fakeFetch(() => new Response(ICS));

  it("sin navegador: lee la dirección iCal y clasifica las reuniones igual", async () => {
    const f = ok();
    const day = await readCalendarDay({
      dateYmd: DAY,
      timeZone: "America/Bogota",
      rules,
      deps: { openBrowser: async () => Promise.reject(new Error("Executable doesn't exist")), icalAddress, fetch: f.fn },
    });
    expect(day.fuente).toBe("ical");
    expect(day.account).toBe("persona@example.com");
    expect(day.events.map((e) => [e.title, e.start, e.end, e.reunion])).toEqual([
      ["Revisión de avance", "09:00", "10:00", true],
      ["Pausa activa", "15:00", "15:15", false],
    ]);
    expect(day.events[0].meetUrl).toContain("meet.google.com");
    expect(JSON.stringify(day)).not.toContain(KEY);
  });

  it("navegador sin sesión de Google: lo cierra y usa la dirección iCal", async () => {
    let closed = 0;
    const ctx = { cookies: async () => [], close: async () => void closed++ } as unknown as import("playwright-core").BrowserContext;
    const day = await readCalendarDay({ dateYmd: DAY, timeZone: "America/Bogota", deps: { openBrowser: async () => ctx, icalAddress, fetch: ok().fn } });
    expect(day.fuente).toBe("ical");
    expect(closed).toBe(1);
  });

  it("sin dirección guardada, el error del navegador sigue igual; con sesión, la dirección no se usa", async () => {
    const sesion = googleError("sesion", "Calendar");
    const f = ok();
    const err = await readCalendarDay({ dateYmd: DAY, deps: { openBrowser: async () => Promise.reject(sesion), icalAddress: async () => null, fetch: f.fn } }).catch((e) => e);
    expect(err).toBe(sesion);
    expect(f.seen).toEqual([]);
  });
});

describe("dirección iCal en el almacén de secretos", () => {
  it("se guarda validada, se lee y se borra; se audita con su nombre lógico", async () => {
    const store = createFakeSecretStore();
    await expect(saveIcalAddress(store, "https://evil.example.com/x.ics")).rejects.toThrow(ICAL_INVALID);
    expect(store.dump()).toEqual({});
    await saveIcalAddress(store, ADDRESS);
    expect(await loadIcalAddress(store)).toEqual({ url: ADDRESS, calendarId: "persona@example.com" });
    await clearIcalAddress(store);
    expect(await loadIcalAddress(store)).toBeNull();
    expect(logicalSecretName("linky-google-calendar", "ical")).toBe("google.calendar-ical");
    expect(SECRET_NAME.test("google.calendar-ical")).toBe(true);
  });
});

describe("CLI sin terminal: variables de un solo uso", () => {
  it("calendar connect rechaza otra dirección sin salir a la red ni repetirla; disconnect borra", async () => {
    const dataDir = await tempDir();
    const env = { LINKY_DATA_DIR: dataDir, LINKY_SECRET_BACKEND: "session" };
    const bad = `https://evil.example.com/calendar/ical/x/private-${KEY}/basic.ics`;
    const r = await runCli(["calendar", "connect"], 60_000, { env: { ...env, LINKY_CALENDAR_ICAL_INPUT: bad } });
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, error: ICAL_INVALID });
    expectNoKey(r.stdout + r.stderr);
    const off = await runCli(["calendar", "disconnect"], 60_000, { env });
    expect(off.code).toBe(0);
  }, 120_000);

  it("ripor login --paste lee LINKY_RIPOR_SESSION_INPUT; la variable genérica de entrada oculta ya no sirve", async () => {
    const dataDir = await tempDir();
    const env = { LINKY_DATA_DIR: dataDir, LINKY_SECRET_BACKEND: "session" };
    const value = `sesion-${KEY}`;
    const cookie = `${"sb-" + "demoref" + "-auth-token"}=${value}`;
    const old = await runCli(["ripor", "login", "--paste"], 60_000, { env: { ...env, LINKY_HIDDEN_INPUT_FALLBACK: cookie } });
    expect(old.code).toBe(1);
    expect(JSON.parse(old.stdout).error).toMatch(/No hay terminal/);
    const r = await runCli(["ripor", "login", "--paste"], 60_000, { env: { LINKY_RIPOR_MODE: "mock", ...env, LINKY_RIPOR_SESSION_INPUT: cookie } });
    expect(r.code, r.stdout).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true });
    expect(r.stdout + r.stderr + old.stdout + old.stderr).not.toContain(value);
  }, 120_000);
});
