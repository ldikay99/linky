/**
 * `linky day` con una fuente caída: el día se arma con lo que sí cargó y dice qué faltó (dobles, sin red).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googleError } from "../agent/lib/browser/googleRead.js";
import { saveGoogleExtra } from "../agent/lib/google/accounts.js";
import { tempDir } from "./support/tempDir.js";

const ORG = "https://dev.azure.com/demo";

const calendarMock = vi.fn();
const gmailMock = vi.fn();

vi.mock("../agent/lib/calendar/export.js", () => ({ readCalendarDay: (...a: unknown[]) => calendarMock(...a) }));
vi.mock("../agent/lib/mail/gmail.js", () => ({ gmailDay: (...a: unknown[]) => gmailMock(...a) }));
vi.mock("../agent/lib/calendar/meetings.js", () => ({ loadMeetingRules: async () => ({ version: 1, meetings: [], ignore: [] }) }));
vi.mock("../agent/lib/azure/orgs.js", () => ({ loadAzureOrgs: async () => ({ orgs: [{ organizationUrl: ORG }], primary: ORG }) }));
vi.mock("../agent/lib/cli/azureCmd.js", () => ({ resolveAzureAccess: async () => ({ organizationUrl: ORG, auth: {} }) }));
vi.mock("../agent/lib/azure/activity.js", () => ({
  readDayActivity: async () => ({
    completedWorkHours: 3,
    items: [{ id: 7, title: "Task de ejemplo", type: "Task", project: "Demo", state: "Active", stateChanges: [], completedWorkDelta: 3, createdToday: false, url: `${ORG}/_workitems/edit/7` }],
  }),
}));
vi.mock("../agent/lib/chat/dayMessages.js", () => ({ myOpenTasks: async () => [], deliveredOn: async () => [], renderDayMessage: () => "" }));
vi.mock("../agent/lib/chat/config.js", () => ({ loadChatConfig: async () => null }));
vi.mock("../agent/lib/cli/riporHttp.js", () => ({
  futureDateBlocker: () => undefined,
  currentRiporProfile: async () => ({ setupComplete: true }),
  requireRiporSetup: (p: unknown) => p,
  openRiporHttpFresh: async () => ({ adapter: { reportsForDate: async () => [{ id: 1, hours: 4, description: "Avance", evidence: "x" }] } }),
}));
vi.mock("../agent/lib/cli/devCmd.js", async (original) => ({ ...(await original<typeof import("../agent/lib/cli/devCmd.js")>()), devDay: async () => ({ commits: [], prs: [], errores: [] }) }));

const { runDay } = await import("../agent/lib/cli/dayCmd.js");

function argv(flags: string[], args: Record<string, string> = { "--date": "2026-11-23" }) {
  return { arg: (n: string) => args[n], has: (n: string) => flags.includes(n) } as unknown as Parameters<typeof runDay>[0];
}

let out: string[] = [];
beforeEach(async () => {
  out = [];
  vi.stubEnv("LINKY_DATA_DIR", await tempDir()); // sin cuentas adicionales ni nada de este equipo
  vi.stubEnv("LINKY_SECRET_BACKEND", "session");
  calendarMock.mockReset();
  gmailMock.mockReset();
  vi.spyOn(console, "log").mockImplementation((s: unknown) => void out.push(String(s)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const result = () => JSON.parse(out.join("\n"));

describe("day parcial", () => {
  it("sesión de Google vencida: Azure y Ripor salen igual, Calendar y correos faltan y no se espera a Gmail", async () => {
    calendarMock.mockRejectedValue(googleError("sesion", "Calendar"));
    await runDay(argv(["--mail"]));
    const j = result();
    expect(gmailMock).not.toHaveBeenCalled();
    expect(j.azure.organizaciones[0].actividad).toHaveLength(1);
    expect(j.ripor.reportado).toBe(4);
    expect(j.reuniones).toBeNull(); // no leído ≠ sin reuniones
    expect(j.correosEnviados).toBeNull();
    expect(j.fuentes).toMatchObject({ azure: "ok", ripor: "ok", calendar: "faltó", correos: "faltó", desarrollo: "ok" });
    expect(j.errores.calendar).toBe("Calendar: la sesión de Google venció. Ejecuta: npm run linky -- google login");
    expect(j.errores.correos).toMatch(/^Gmail: la sesión de Google venció/);
    expect(j.siguientesPasos[0]).toMatch(/google login/);
    expect(j.siguientesPasos.some((p: string) => /Día parcial: falta calendar, correos/.test(p))).toBe(true);
    expect(j.siguientesPasos.some((p: string) => /Ripor: faltan 4\.5 h/.test(p))).toBe(true);
  });

  it("Gmail lento con Calendar desde la vista del día: reuniones presentes, correos faltan", async () => {
    calendarMock.mockResolvedValue({
      dateYmd: "2026-11-23",
      timeZone: "America/Bogota",
      events: [{ title: "Revisión", start: "10:00", end: "11:00", allDay: false, minutes: 60, recurring: false, attachments: [], links: [], attendees: 0, calendar: "vista del día", reunion: null }],
      holidays: [],
      calendars: [],
      fuente: "vista del día",
      aviso: "La exportación de Calendar no llegó; reuniones leídas de la vista del día, sin adjuntos, Meet ni enlaces.",
    });
    gmailMock.mockRejectedValue(googleError("lenta", "Gmail", "la bandeja siguió cargando"));
    await runDay(argv(["--mail"]));
    const j = result();
    expect(gmailMock).toHaveBeenCalledTimes(1);
    expect(j.reuniones).toHaveLength(1);
    expect(j.correosEnviados).toBeNull();
    expect(j.fuentes.calendar).toBe("vista del día (sin adjuntos ni Meet)");
    expect(j.fuentes.correos).toBe("faltó");
    expect(j.errores.correos).toMatch(/^Gmail: Google no respondió a tiempo/);
    expect(j.siguientesPasos.some((p: string) => /exportación de Calendar no llegó/.test(p))).toBe(true);
    expect(j.siguientesPasos.some((p: string) => /google login/.test(p))).toBe(false);
  });

  it("una cuenta de Google adicional vencida: lo demás sale, cada cosa con su cuenta, y se dice cuál faltó", async () => {
    await saveGoogleExtra("otra@example.com", "navegador");
    const evento = { title: "Revisión", start: "10:00", end: "11:00", allDay: false, minutes: 60, recurring: false, attachments: [], links: [], attendees: 0, calendar: "a", reunion: null, cuentas: ["persona@example.com"] };
    calendarMock.mockResolvedValue({
      dateYmd: "2026-11-23",
      timeZone: "America/Bogota",
      events: [evento],
      holidays: [],
      calendars: [],
      fuente: "exportacion",
      cuentas: [{ cuenta: "persona@example.com", principal: true, ok: true }, { cuenta: "otra@example.com", ok: false, motivo: "su sesión de Google venció" }],
    });
    gmailMock.mockImplementation(async (i: { extra?: unknown }) => {
      if (i.extra) throw googleError("sesion", "Gmail");
      return [{ time: "09:00", subject: "Avance", people: [], url: "https://mail.google.com/mail/u/0/#all/t1" }];
    });
    await runDay(argv(["--mail"]));
    const j = result();
    expect(j.reuniones.map((r: { titulo: string; cuentas: string[] }) => [r.titulo, r.cuentas])).toEqual([["Revisión", ["persona@example.com"]]]);
    expect(j.correosEnviados.map((m: { asunto: string }) => m.asunto)).toEqual(["Avance"]);
    expect(j.fuentes).toMatchObject({ azure: "ok", ripor: "ok", calendar: "parcial", correos: "parcial" });
    expect(j.errores["calendar otra@example.com"]).toBe("otra@example.com: su sesión de Google venció");
    expect(j.errores["correos otra@example.com"]).toMatch(/^otra@example\.com: su sesión de Google venció/);
    expect(j.siguientesPasos.some((p: string) => /Día parcial: falta calendar, correos/.test(p))).toBe(true);
  });

  it("todo cargó: sin día parcial", async () => {
    calendarMock.mockResolvedValue({ dateYmd: "2026-11-23", timeZone: "America/Bogota", events: [], holidays: [], calendars: [], fuente: "exportacion" });
    gmailMock.mockResolvedValue([]);
    await runDay(argv(["--mail"]));
    const j = result();
    expect(j.reuniones).toEqual([]);
    expect(j.correosEnviados).toEqual([]);
    expect(Object.values(j.fuentes).every((v) => v === "ok")).toBe(true);
    expect(j.errores).toEqual({});
    expect(j.siguientesPasos.some((p: string) => /Día parcial/.test(p))).toBe(false);
  });
});
