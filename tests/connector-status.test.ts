/**
 * Estado real de cada conexión: \`doctor --only\` distingue "nunca conectado", "venció" y "no respondió". Sin red: Azure y Google son simulados.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerAzureOrg, saveOrgPat } from "../agent/lib/azure/orgs.js";
import { readCalendarDay } from "../agent/lib/calendar/export.js";
import { probeIcal } from "../agent/lib/calendar/ical.js";
import { addMeetingRule, loadMeetingRules } from "../agent/lib/calendar/meetings.js";
import { disconnectChat, loadChatConfig, loadChatPreferences, saveChatConfig } from "../agent/lib/chat/config.js";
import { fetchAtMostEvery, runDoctor } from "../agent/lib/cli/doctorCmd.js";
import { findOrphanBrowsers, profileInUse } from "../agent/lib/browser/cleanup.js";
import { resolveRiporSecretStore } from "../agent/lib/ripor/http/session.js";
import { rememberGoogleSession } from "../agent/lib/browser/googleState.js";

const ORG = "https://dev.azure.com/OrgPrueba";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const dir = () => mkdtemp(path.join(tmpdir(), "linky-estado-"));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("doctor por partes", () => {
  it("sin marca de Chrome en los perfiles de Linky no hay navegadores huérfanos que buscar (no se listan los procesos)", async () => {
    const dataDir = await dir();
    expect(await profileInUse(dataDir)).toBe(false);
    const t0 = performance.now();
    expect(await findOrphanBrowsers(dataDir)).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(500); // en Windows, listar los procesos tarda segundos
    // Con la marca (un Chrome que lo usa o que se cerró a la fuerza) sí se buscan.
    const profile = path.join(dataDir, "browser-profiles", "linky");
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, process.platform === "win32" ? "lockfile" : "SingletonLock"), "");
    expect(await profileInUse(dataDir)).toBe(true);
  });

  it("las actualizaciones de Linky se consultan al remoto a lo sumo cada 10 minutos por copia (en la web lo pide cada persona)", async () => {
    const root = path.join(tmpdir(), `copia-de-linky-${Date.now()}-${Math.random()}`);
    let fetches = 0;
    const fetchNow = async () => void fetches++;
    expect(await fetchAtMostEvery(root, fetchNow)).toBe(true);
    expect(await fetchAtMostEvery(root, fetchNow)).toBe(false);
    expect(fetches).toBe(1);
    // Si el remoto no contesta, la próxima revisión lo intenta de nuevo.
    const other = `${root}-2`;
    await expect(fetchAtMostEvery(other, async () => Promise.reject(new Error("sin red")))).rejects.toThrow("sin red");
    expect(await fetchAtMostEvery(other, fetchNow)).toBe(true);
  });

  it("solo revisa lo pedido y nunca conectado es «falta», no un error", async () => {
    const dataDir = await dir();
    const r = await runDoctor({ dataDir, skipBrowser: true, only: ["chat", "dev"] });
    expect(r.checks.map((c) => c.area)).toEqual(["chat"]);
    expect(r.checks[0]).toMatchObject({ ok: false, fallo: "falta" });
    expect(r.ok).toBe(true);
  });

  it("Azure: un token rechazado venció; Azure caído no respondió", async () => {
    vi.stubEnv("LINKY_SECRET_BACKEND", "session");
    const dataDir = await dir();
    await saveOrgPat(await resolveRiporSecretStore(), ORG, "x".repeat(52));
    await registerAzureOrg({ organizationUrl: ORG, auth: "pat", expiresOn: "2027-03-01" }, { primary: true, dataDir });
    const org = async () => (await runDoctor({ dataDir, skipBrowser: true, only: ["azure"] })).checks.find((c) => c.area.startsWith("azure https"));
    vi.stubGlobal("fetch", async () => new Response("", { status: 401 }));
    expect(await org()).toMatchObject({ ok: false, fallo: "vencida", vence: "2027-03-01" });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    expect(await org()).toMatchObject({ ok: false, fallo: "sin_respuesta" });
    vi.stubGlobal("fetch", async () => json({ authenticatedUser: { id: "1", providerDisplayName: "Persona Prueba" } }));
    expect(await org()).toMatchObject({ ok: true, cuenta: "Persona Prueba", vence: "2027-03-01" });
  }, 30_000);

  it("la sesión de Google conserva el correo mientras siga activa y lo olvida al cerrarse", async () => {
    const dataDir = await dir();
    const google = async () => (await runDoctor({ dataDir, skipBrowser: true, only: ["google"] })).checks.find((c) => c.area === "google");
    await rememberGoogleSession(true, dataDir, "persona@empresa.co");
    await rememberGoogleSession(true, dataDir);
    expect(await google()).toMatchObject({ ok: true, cuenta: "persona@empresa.co" });
    await rememberGoogleSession(false, dataDir);
    expect((await google())?.cuenta).toBeUndefined();
  });

  it("la dirección iCal: viva, restablecida o Google caído", async () => {
    const address = `https://calendar.google.com/calendar/ical/persona%40empresa.co/private-${"a".repeat(32)}/basic.ics`;
    await probeIcal(address, async () => new Response("BEGIN:VCALENDAR\r\nEND:VCALENDAR"));
    await expect(probeIcal(address, async () => new Response("", { status: 404 }))).rejects.toThrow(/ya no funciona/);
    await expect(probeIcal(address, async () => new Response("", { status: 503 }))).rejects.toThrow(/no entregó el calendario/);
    await expect(probeIcal(address, async () => Promise.reject(new Error(address)))).rejects.toThrow(/^Google Calendar no respondió\.$/);
  });

  it("desconectar el chat conserva el formato de los mensajes", async () => {
    const dataDir = await dir();
    await saveChatConfig({ version: 1, target: { url: "https://mail.google.com/chat/u/0/#chat/dm/AbC123", confirmedAt: "2026-12-01" }, maxChars: 600, templates: { inicio: "Hola" } }, dataDir);
    await disconnectChat(dataDir);
    expect(await loadChatConfig(dataDir)).toBeNull();
    expect((await loadChatPreferences(dataDir))?.templates).toEqual({ inicio: "Hola" });
  });
});

describe("reuniones de varias semanas", () => {
  it("varias clasificadas a la vez quedan todas guardadas", async () => {
    const dataDir = await dir();
    await Promise.all(["Comité uno", "Pausa dos", "Comité tres", "Charla cuatro"].map((t, i) => addMeetingRule(i % 2 ? "ignore" : "meetings", t, dataDir)));
    const r = await loadMeetingRules(dataDir);
    expect([r.meetings.sort(), r.ignore.sort()]).toEqual([["comite tres", "comite uno"], ["charla cuatro", "pausa dos"]]);
  });

  it("salen de una sola lectura del calendario", async () => {
    const ics = ["BEGIN:VCALENDAR", ...["20261124", "20261125"].flatMap((d) => ["BEGIN:VEVENT", `UID:${d}`, "SUMMARY:Comité semanal", `DTSTART:${d}T140000Z`, `DTEND:${d}T150000Z`, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
    const fetchOnce = vi.fn(async () => new Response(ics));
    const url = `https://calendar.google.com/calendar/ical/persona%40empresa.co/private-${"a".repeat(32)}/basic.ics`;
    const day = await readCalendarDay({
      dateYmd: "2026-11-25",
      otherDays: ["2026-11-24", "2026-11-23"],
      timeZone: "America/Bogota",
      deps: { openBrowser: () => Promise.reject(new Error("sin navegador")), icalAddress: async () => ({ url, calendarId: "persona@empresa.co" }), fetch: fetchOnce },
    });
    expect(day.events).toHaveLength(1);
    expect(day.otros?.map((d) => d.events.length)).toEqual([1, 0]);
    expect(fetchOnce).toHaveBeenCalledTimes(1);
  });
});
