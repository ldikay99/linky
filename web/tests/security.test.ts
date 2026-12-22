import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../server/config.js";
import { sniff, sniffAudio, safeName } from "../server/files/sniff.js";
import { parseDelimited } from "../server/files/files.js";
import { KeyRing } from "../server/security/crypto.js";
import { mapDoctor } from "../server/linky/connectors.js";
import { LIMITS, Schemas } from "../shared/schemas.js";
import { planLocal } from "../server/chat/local.js";

describe("cifrado por persona", () => {
  const keys = new KeyRing(randomBytes(32));
  it("abre lo propio y rechaza otra persona, otro propósito u otro registro", () => {
    const sealed = keys.seal("u1", "data", "conv:1", "hola");
    expect(keys.open("u1", "data", "conv:1", sealed).toString()).toBe("hola");
    expect(() => keys.open("u2", "data", "conv:1", sealed)).toThrow();
    expect(() => keys.open("u1", "files", "conv:1", sealed)).toThrow();
    expect(() => keys.open("u1", "data", "conv:2", sealed)).toThrow();
  });
  it("un byte alterado no se acepta", () => {
    const sealed = keys.seal("u1", "data", "x", "dato");
    sealed[sealed.length - 1] ^= 1;
    expect(() => keys.open("u1", "data", "x", sealed)).toThrow();
  });
});

describe("tipo real de los adjuntos", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  it("acepta imágenes, PDF, texto y SVG por contenido", () => {
    expect(sniff(png, "foto.exe")?.mediaType).toBe("image/png");
    expect(sniff(Buffer.from("%PDF-1.7\n..."), "a.pdf")?.kind).toBe("pdf");
    expect(sniff(Buffer.from("a,b\n1,2\n"), "datos.csv")?.mediaType).toBe("text/csv");
    expect(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), "x.svg")?.mediaType).toBe("image/svg+xml");
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(16)]);
    expect(sniff(heic, "IMG.HEIC")?.mediaType).toBe("image/heic");
  });
  it("rechaza ejecutables, binarios desconocidos y zips que no son Office; el audio y el video se aceptan (ver archivos.test.ts)", () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);
    expect(sniff(mp4, "video.mp4")?.kind).toBe("video"); // sin pistas legibles, como video: nunca va al transcriptor
    expect(sniff(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]), "x.exe")).toBeNull();
    expect(sniff(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("otra/cosa.txt")]), "x.zip")).toBeNull();
    expect(sniff(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]), "x.msi")).toBeNull();
  });
  it("audio solo para dictado", () => {
    expect(sniffAudio(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0]))).toBe("audio/webm");
    expect(sniffAudio(png)).toBeNull();
  });
  it("nombres sin rutas ni caracteres peligrosos", () => {
    expect(safeName("..\\..\\windows\\system32\\a.txt")).toBe("a.txt");
    expect(safeName('a<b>:"c|d?.png')).toBe("a_b___c_d_.png");
  });
  it("CSV con comillas y comas internas", () => {
    expect(parseDelimited('a,"b, c",d\n1,"dos ""2""",3\n', ",", "x").rows).toEqual([
      ["a", "b, c", "d"],
      ["1", 'dos "2"', "3"],
    ]);
  });
});

describe("configuración segura", () => {
  it("fuera de loopback exige https y la clave maestra", () => {
    expect(() => loadConfig({ LINKY_WEB_HOST: "0.0.0.0" })).toThrow(/https/);
    expect(() => loadConfig({ LINKY_WEB_PUBLIC_URL: "https://linky.datos.local" })).toThrow(/MASTER_KEY/);
    expect(loadConfig({}).host).toBe("127.0.0.1");
  });
  it("las direcciones extra del servidor del área solo pueden ser https y se suman a los orígenes permitidos", () => {
    const base = { LINKY_WEB_HOST: "0.0.0.0", LINKY_WEB_PUBLIC_URL: "https://linky.datos.local", LINKY_WEB_MASTER_KEY: Buffer.alloc(32).toString("base64") };
    expect(() => loadConfig({ ...base, LINKY_WEB_EXTRA_URLS: "http://192.168.2.6" })).toThrow(/https/);
    expect(() => loadConfig({ ...base, LINKY_WEB_EXTRA_URLS: "no es una url" })).toThrow(/https/);
    const c = loadConfig({ ...base, LINKY_WEB_EXTRA_URLS: " https://192.168.2.6:443 , https://linky:8443 " });
    expect(c.publicUrl).toBe("https://linky.datos.local");
    expect([...c.origins]).toEqual(expect.arrayContaining(["https://linky.datos.local", "https://192.168.2.6", "https://linky:8443"]));
  });
  it("la clave del proveedor sale del archivo de secreto y va a la variable del proveedor elegido", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "linky-ai-key-"));
    const file = path.join(dir, "ai.key");
    writeFileSync(file, "  clave-de-prueba\n");
    const env: NodeJS.ProcessEnv = { LINKY_AI_PROVIDER: "google", LINKY_AI_API_KEY_FILE: file };
    loadConfig(env);
    expect(env.GOOGLE_GENERATIVE_AI_API_KEY).toBe("clave-de-prueba");
    // La variable explícita tiene prioridad; un archivo vacío o inexistente no pone nada.
    const explicit: NodeJS.ProcessEnv = { LINKY_AI_PROVIDER: "google", LINKY_AI_API_KEY_FILE: file, GOOGLE_GENERATIVE_AI_API_KEY: "otra" };
    loadConfig(explicit);
    expect(explicit.GOOGLE_GENERATIVE_AI_API_KEY).toBe("otra");
    const empty = path.join(dir, "vacio.key");
    writeFileSync(empty, "");
    const none: NodeJS.ProcessEnv = { LINKY_AI_PROVIDER: "openai", LINKY_AI_API_KEY_FILE: empty };
    loadConfig(none);
    expect(none.OPENAI_API_KEY).toBeUndefined();
    const missing: NodeJS.ProcessEnv = { LINKY_AI_PROVIDER: "anthropic", LINKY_AI_API_KEY_FILE: path.join(dir, "no-existe.key") };
    loadConfig(missing);
    expect(missing.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("valida organización y token sin aceptar basura", () => {
    const ok = (organizationUrl: string, pat = "x".repeat(52)) => Schemas.azureConnect.safeParse({ organizationUrl, pat }).success;
    expect(ok("https://dev.azure.com/MiOrg")).toBe(true);
    expect(ok("https://evil.com/dev.azure.com/x")).toBe(false);
    expect(ok("http://dev.azure.com/MiOrg")).toBe(false);
    expect(ok("https://dev.azure.com/MiOrg", "con espacios dentro del token largo")).toBe(false);
  });
  it("dirección iCal: solo la secreta de Google Calendar; sesión de Ripor con tope", () => {
    const key = "0123456789abcdef0123456789abcdef";
    const ical = (address: string) => Schemas.calendarIcal.safeParse({ address }).success;
    expect(ical(`https://calendar.google.com/calendar/ical/persona%40empresa.co/private-${key}/basic.ics`)).toBe(true);
    expect(ical(`https://calendar.google.com.evil.com/calendar/ical/x/private-${key}/basic.ics`)).toBe(false);
    expect(ical(`http://calendar.google.com/calendar/ical/x/private-${key}/basic.ics`)).toBe(false);
    expect(ical("https://calendar.google.com/calendar/ical/x/public/basic.ics")).toBe(false);
    expect(ical(`https://calendar.google.com/calendar/ical/x/private-${key}/basic.ics?r=1`)).toBe(false);
    const ripor = (session: string) => Schemas.riporSession.safeParse({ session }).success;
    expect(ripor(`cookie: ${"sb-" + "x" + "-auth-token"}=${key}`)).toBe(true);
    expect(ripor("corto")).toBe(false);
    expect(ripor("x".repeat(LIMITS.riporSessionChars + 1))).toBe(false);
  });
});

describe("conectores desde doctor", () => {
  it("agrupa por área y marca lo opcional", () => {
    const r = mapDoctor([
      { area: "azure https://dev.azure.com/A (principal)", ok: true, detail: "pat: Persona" },
      { area: "google", ok: false, detail: "sin sesión", fix: "google login" },
      { area: "llavero", ok: false, detail: "no disponible" },
    ]);
    expect(r.connectors.find((c) => c.id === "azure")?.state).toBe("connected");
    expect(r.connectors.find((c) => c.id === "google")?.state).toBe("disconnected");
    expect(r.connectors.find((c) => c.id === "chat")?.state).toBe("optional");
    expect(r.problems[0]).toMatch(/almacén de secretos/);
  });
  it("Azure con un token que lee está conectado, aunque del perfil aún no se sepa el proyecto; sin mostrar el nombre como token", () => {
    const azure = mapDoctor([
      { area: "azure https://dev.azure.com/Org (principal)", ok: true, detail: "pat: Jonathan Contreras" },
      { area: "azure perfil", ok: true, detail: "Sin proyecto: no hay HU ni Tasks tuyas" },
    ]).connectors.find((c) => c.id === "azure")!;
    expect(azure.details).toEqual(["Conectado a Org como principal"]);
    expect(azure).toMatchObject({ state: "connected", hasOrg: true });
    expect(azure.label).toBeUndefined();
  });
  it("Azure completo queda conectado, y sin organización o con token roto no se maquilla", () => {
    const ok = mapDoctor([
      { area: "azure https://dev.azure.com/Org (principal)", ok: true, detail: "pat: Persona" },
      { area: "azure perfil", ok: true, detail: "Proyecto Datos" },
    ]).connectors.find((c) => c.id === "azure")!;
    expect(ok).toMatchObject({ state: "connected", hasOrg: true });
    expect(ok.label).toBeUndefined();
    expect(ok.details).toEqual(["Conectado a Org como principal"]);
    const none = mapDoctor([
      { area: "azure", ok: false, detail: "Sin organizaciones conectadas" },
    ]).connectors.find((c) => c.id === "azure")!;
    expect(none).toMatchObject({ hasOrg: false, state: "disconnected" });
    expect(none.label).toBeUndefined();
    expect(none.details[0]).toMatch(/^Aún no conectas ninguna organización/);
    const broken = mapDoctor([{ area: "azure https://dev.azure.com/Org (principal)", ok: false, detail: "401" }]).connectors.find((c) => c.id === "azure")!;
    expect(broken.hasOrg).toBe(false);
    expect(broken.details[0]).toMatch(/el token de Org no funciona/i);
  });
  it("Google, Ripor, chat y avisos generales salen en frases para una persona, sin prefijos, librerías ni comandos", () => {
    const r = mapDoctor([
      { area: "navegador", ok: false, detail: "playwright-core no está instalado", fix: "npm install" },
      { area: "ripor setup", ok: false, detail: "Sin setup de Ripor", fix: "npm run linky -- ripor catalog" },
      { area: "ripor sesión", ok: false, detail: "Sin sesión", fix: "npm run linky -- ripor login" },
      { area: "ripor journal", ok: true, detail: "sin operaciones pendientes" },
      { area: "google", ok: false, detail: "playwright-core no está instalado (dependencia opcional). Ejecuta `npm install`.", fix: "npm install" },
      { area: "chat", ok: false, detail: "Sin chat de reporte (opcional)", fix: "npm run linky -- chat login" },
    ]);
    const c = (id: string) => r.connectors.find((x) => x.id === id)!;
    expect(c("google").details).toEqual(["Sin conectar: conecta tu cuenta de Google para leer Calendar y Gmail."]);
    expect(c("ripor")).toMatchObject({ state: "disconnected", label: "Sin conectar", details: [expect.stringMatching(/^Sin conectar: inicia sesión en Ripor\./)] });
    expect(c("chat")).toMatchObject({ state: "optional", details: ["Opcional: el chat de reporte no está configurado."] });
    const all = JSON.stringify(r);
    expect(all).not.toMatch(/playwright|npm |google:|setup:|chat:|sesión: Sin/);
    expect(r.problems).toEqual(["El navegador de Linky no está disponible: instala Google Chrome en este equipo."]);
  });
  it("Google con la dirección iCal: Calendar conectado sin la sesión del navegador, sin detalles técnicos", () => {
    const google = (checks: Parameters<typeof mapDoctor>[0]) => mapDoctor(checks).connectors.find((c) => c.id === "google")!;
    const ical = google([
      { area: "google calendar", ok: true, detail: "Calendar por la dirección iCal secreta (persona@empresa.co)" },
      { area: "google", ok: false, detail: "browserType.launchPersistentContext: Executable doesn't exist", fix: "npm run linky -- google login" },
    ]);
    expect(ical).toMatchObject({ state: "connected", calendarIcal: true, details: ["Conectado: Linky lee tu Calendar con la dirección iCal."], issues: [] });
    expect(JSON.stringify(ical)).not.toMatch(/Executable|persona@|npm /);
    expect(google([{ area: "google calendar", ok: true }, { area: "google", ok: true }])).toMatchObject({ state: "connected", calendarIcal: true, details: ["Conectado: Linky lee tu Calendar y tu Gmail."] });
    expect(google([{ area: "google", ok: false, detail: "Sin sesión de Google" }])).toMatchObject({ state: "disconnected", calendarIcal: false });
  });
  it("Ripor sin sesión, conectado sin un día de dónde tomar el proyecto, y listo", () => {
    const sesion = mapDoctor([{ area: "ripor setup", ok: true }, { area: "ripor sesión", ok: false, detail: "Sin sesión" }]).connectors.find((x) => x.id === "ripor")!;
    expect(sesion).toMatchObject({ state: "disconnected", label: "Sin conectar" });
    const sinDia = mapDoctor([{ area: "ripor setup", ok: false, detail: "Sin un día reportado" }, { area: "ripor sesión", ok: true }]).connectors.find((x) => x.id === "ripor")!;
    expect(sinDia).toMatchObject({ state: "attention", label: "Elige tu proyecto", riporSession: true, details: [expect.stringMatching(/elígelo aquí/)] });
    const listo = mapDoctor([{ area: "ripor setup", ok: true }, { area: "ripor sesión", ok: true }, { area: "ripor journal", ok: true }, { area: "google", ok: true }, { area: "chat", ok: true }]);
    expect(listo.connectors.find((x) => x.id === "ripor")).toMatchObject({ state: "connected", details: ["Conectado: Ripor está listo para registrar tu día."] });
    expect(listo.connectors.find((x) => x.id === "google")?.details[0]).toMatch(/^Conectado/);
    expect(listo.connectors.find((x) => x.id === "chat")?.state).toBe("connected");
  });
  it("los arreglos que piden comandos del CLI no llegan a la web (allí son botones)", () => {
    const r = mapDoctor([
      { area: "google", ok: false, detail: "sin sesión", fix: "Ejecuta npm run linky -- google login" },
      { area: "llavero", ok: false, detail: "no disponible", fix: "npm run linky -- doctor" },
    ]);
    expect(r.connectors.find((c) => c.id === "google")?.fix).toBeUndefined();
    expect(r.problems).toEqual(["El almacén de secretos del servidor no está disponible. Avisa a quien administra Linky."]);
  });
});

describe("modo sin IA", () => {
  it("entiende pedidos comunes sin inventar", () => {
    expect(planLocal("estado", "America/Bogota")).toMatchObject({ kind: "tool", name: "linky_doctor" });
    expect(planLocal("mi día del 2026-11-10", "America/Bogota")).toMatchObject({ kind: "tool", name: "linky_day", input: { date: "2026-11-10" } });
    expect(planLocal("¿qué me falta en ripor este mes?", "America/Bogota")).toMatchObject({ name: "ripor_month" });
    expect(planLocal("quiero conectar mi token", "America/Bogota")).toMatchObject({ kind: "text", action: "open-connectors" });
    expect(planLocal("cuéntame un chiste", "America/Bogota").kind).toBe("text");
  });
});
