/**
 * Aviso de las alertas de la plataforma a Google Chat: validación de la dirección, un solo aviso por alerta,
 * mensaje de resuelta, fallos sin excepción (con alerta en el panel) y el secreto fuera de logs, API y mensajes.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PlatformAlert, PlatformHealth } from "../shared/protocol.js";
import { CHAT_ALERT_ID, CHAT_RETRY_MS, CHAT_TIMEOUT_MS, createChatAlerts, parseChatWebhook } from "../server/backup/chat-alerts.js";
import { createPlatform } from "../server/backup/platform.js";
import { loadConfig } from "../server/config.js";
import { tempDir } from "../../tests/support/tempDir.js";
import { Browser, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores, openTestStore } from "./stores.js";

afterEach(closeTestStores);

const SECRET_KEY = "k-secreto-de-prueba";
const SECRET_TOKEN = "t-secreto-de-prueba";
const WEBHOOK = `https://chat.googleapis.com/v1/spaces/AAAA1234/messages?key=${SECRET_KEY}&token=${SECRET_TOKEN}`;
const SECRETS = [SECRET_KEY, SECRET_TOKEN, "AAAA1234"];

const alert = (id: string, nivel: PlatformAlert["nivel"] = "atencion", titulo = `Alerta ${id}`): PlatformAlert => ({ id, nivel, titulo, detalle: "Detalle interno que no viaja a Chat." });

type Call = { url: string; text: string; init: RequestInit };

/** Chat simulado: guarda cada llamada y responde lo que diga `mode`. */
function fakeChat() {
  const calls: Call[] = [];
  const state = { mode: "ok" as "ok" | "http500" | "throw" | "timeout" };
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, text: (JSON.parse(String(init.body)) as { text: string }).text, init });
    if (state.mode === "throw") throw new Error(`connect ECONNREFUSED ${url}`);
    if (state.mode === "timeout") throw Object.assign(new Error(`timed out ${url}`), { name: "TimeoutError" });
    return state.mode === "http500" ? { ok: false, status: 500 } : { ok: true, status: 200 };
  };
  return { calls, state, fetch };
}

async function setup(webhook: string | null = WEBHOOK) {
  const dataDir = await tempDir("linky-chat-alerts-");
  const chat = fakeChat();
  const logs: string[] = [];
  let clock = Date.parse("2030-06-01T12:00:00Z");
  const make = () =>
    createChatAlerts({ webhook, dataDir, now: () => clock, fetch: chat.fetch, log: () => ({ warn: (o, m) => void logs.push(JSON.stringify({ o, m })) }) });
  return { dataDir, chat, logs, make, advance: (ms: number) => void (clock += ms), alerts: make() };
}

describe("dirección del webhook", () => {
  it("acepta solo https en chat.googleapis.com con la ruta de un espacio", () => {
    expect(parseChatWebhook(WEBHOOK)).toBe(WEBHOOK);
    expect(parseChatWebhook(`  ${WEBHOOK}  `)).toBe(WEBHOOK);
  });

  it("rechaza otro esquema, otro dominio, credenciales, puerto, fragmento y rutas ajenas, sin repetir el valor", () => {
    const userinfo = ["https://", "usuario:clave", "@chat.googleapis.com/v1/spaces/AAAA1234/messages"].join("");
    const bad = [
      WEBHOOK.replace("https:", "http:"),
      "ftp://chat.googleapis.com/v1/spaces/AAAA1234/messages",
      "https://hooks.slack.com/v1/spaces/AAAA1234/messages",
      "https://chat.googleapis.com.ejemplo.net/v1/spaces/AAAA1234/messages",
      "https://chat.googleapis.com@ejemplo.net/v1/spaces/AAAA1234/messages",
      "https://ejemplo.net/chat.googleapis.com/v1/spaces/AAAA1234/messages",
      userinfo,
      "https://chat.googleapis.com:8443/v1/spaces/AAAA1234/messages",
      "https://chat.googleapis.com/v1/spaces/AAAA1234/messages#x",
      "https://chat.googleapis.com/",
      "https://chat.googleapis.com/v1/spaces/AAAA1234/otra",
      "no es una dirección",
      "",
    ];
    for (const raw of bad) {
      let message = "";
      try {
        parseChatWebhook(raw);
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message, raw).toContain("LINKY_WEB_ALERTAS_CHAT_WEBHOOK");
      if (raw) expect(message).not.toContain(raw);
    }
  });

  it("la configuración lo lee de la variable, lo trata como vacío sin valor y falla al arrancar con uno inválido sin mostrarlo", () => {
    const env = { LINKY_WEB_DATA_DIR: "datos" };
    expect(loadConfig(env).alertasChat.webhook).toBeNull();
    expect(loadConfig({ ...env, LINKY_WEB_ALERTAS_CHAT_WEBHOOK: "  " }).alertasChat.webhook).toBeNull();
    expect(loadConfig({ ...env, LINKY_WEB_ALERTAS_CHAT_WEBHOOK: WEBHOOK }).alertasChat.webhook).toBe(WEBHOOK);
    const invalid = WEBHOOK.replace("chat.googleapis.com", "ejemplo.net");
    let message = "";
    try {
      loadConfig({ ...env, LINKY_WEB_ALERTAS_CHAT_WEBHOOK: invalid });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("LINKY_WEB_ALERTAS_CHAT_WEBHOOK");
    for (const s of SECRETS) expect(message).not.toContain(s);
  });
});

describe("avisos a Google Chat", () => {
  it("avisa cada alerta nueva una sola vez, también tras un reinicio, y vuelve a avisar si sube de nivel", async () => {
    const x = await setup();
    await x.alerts.sync([alert("disco-datos", "atencion"), alert("errores", "atencion")]);
    expect(x.chat.calls).toHaveLength(1);
    expect(x.chat.calls[0]!.text).toContain("Alert");
    expect(x.chat.calls[0]!.text).toContain("Alerta disco-datos");
    expect(x.chat.calls[0]!.text).toContain("Alerta errores");

    await x.alerts.sync([alert("disco-datos", "atencion"), alert("errores", "atencion")]);
    await x.alerts.sync([alert("disco-datos", "atencion"), alert("errores", "atencion")]);
    expect(x.chat.calls).toHaveLength(1);

    // Reinicio del servidor: el estado persiste en la carpeta de datos.
    const restarted = x.make();
    await restarted.sync([alert("disco-datos", "atencion"), alert("errores", "atencion")]);
    expect(x.chat.calls).toHaveLength(1);
    expect(existsSync(path.join(x.dataDir, "alertas-chat.json"))).toBe(true);

    // Sube de Atención a Crítico: se avisa; bajar de nivel no avisa.
    await restarted.sync([alert("disco-datos", "critico"), alert("errores", "atencion")]);
    expect(x.chat.calls).toHaveLength(2);
    expect(x.chat.calls[1]!.text).toContain("CRÍTICO");
    expect(x.chat.calls[1]!.text).not.toContain("Alerta errores");
    await restarted.sync([alert("disco-datos", "atencion"), alert("errores", "atencion")]);
    expect(x.chat.calls).toHaveLength(2);
  });

  it("las alertas informativas y la del propio aviso no se mandan", async () => {
    const x = await setup();
    await x.alerts.sync([alert("respaldo-mismo-disco", "info"), alert(CHAT_ALERT_ID, "atencion")]);
    expect(x.chat.calls).toHaveLength(0);
  });

  it("manda un mensaje corto de resuelta cuando la alerta desaparece, y una sola vez", async () => {
    const x = await setup();
    await x.alerts.sync([alert("base", "critico", "La base de datos no responde")]);
    await x.alerts.sync([]);
    expect(x.chat.calls).toHaveLength(2);
    const text = x.chat.calls[1]!.text;
    expect(text).toContain("resuelta");
    expect(text).toContain("La base de datos no responde");
    expect(text.length).toBeLessThan(200);
    await x.alerts.sync([]);
    expect(x.chat.calls).toHaveLength(2);
    // Si vuelve, es nueva y se avisa otra vez.
    await x.alerts.sync([alert("base", "critico", "La base de datos no responde")]);
    expect(x.chat.calls).toHaveLength(3);
  });

  it("el mensaje lleva solo nivel y título: nada del detalle ni de la dirección", async () => {
    const x = await setup();
    await x.alerts.sync([{ id: "respaldo-fallo", nivel: "critico", titulo: "El último respaldo falló", detalle: "ENOENT /srv/linky/datos/ana@ejemplo.com token=abc" }]);
    const text = x.chat.calls[0]!.text;
    expect(text).toContain("[CRÍTICO] El último respaldo falló");
    expect(text).not.toMatch(/ENOENT|ejemplo\.com|token|\/srv/);
    expect(x.chat.calls[0]!.url).toBe(WEBHOOK);
    expect(x.chat.calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(x.chat.calls[0]!.init.redirect).toBe("error");
    expect(CHAT_TIMEOUT_MS).toBeLessThanOrEqual(15_000);
  });

  it("sin webhook no hace nada", async () => {
    const x = await setup(null);
    await x.alerts.sync([alert("base", "critico")]);
    expect(x.alerts.enabled).toBe(false);
    expect(x.alerts.failureAlert()).toBeNull();
    expect(x.chat.calls).toHaveLength(0);
  });
});

describe("fallos del webhook", () => {
  it.each(["http500", "throw", "timeout"] as const)("un fallo (%s) no lanza, queda como alerta y se reintenta solo pasado el plazo", async (mode) => {
    const x = await setup();
    x.chat.state.mode = mode;
    await expect(x.alerts.sync([alert("base", "critico")])).resolves.toBeUndefined();
    const failure = x.alerts.failureAlert();
    expect(failure).toMatchObject({ id: CHAT_ALERT_ID, nivel: "atencion", titulo: "No se pudo avisar por Google Chat" });
    expect(x.chat.calls).toHaveLength(1);

    // Sin tormenta de reintentos: dentro del plazo no se vuelve a llamar.
    x.advance(60_000);
    await x.alerts.sync([alert("base", "critico")]);
    await x.alerts.sync([alert("base", "critico")]);
    expect(x.chat.calls).toHaveLength(1);

    // Pasado el plazo se reintenta la misma alerta (no se había dado por avisada); al llegar, la alerta del aviso se quita.
    x.advance(CHAT_RETRY_MS);
    x.chat.state.mode = "ok";
    await x.alerts.sync([alert("base", "critico")]);
    expect(x.chat.calls).toHaveLength(2);
    expect(x.alerts.failureAlert()).toBeNull();
    await x.alerts.sync([alert("base", "critico")]);
    expect(x.chat.calls).toHaveLength(2);
  });

  it("un fallo al escribir el estado tampoco lanza", async () => {
    const x = await setup();
    const blocked = createChatAlerts({ webhook: WEBHOOK, dataDir: path.join(x.dataDir, "alertas-chat.json", "no-es-carpeta"), now: Date.now, fetch: x.chat.fetch });
    await expect(blocked.sync([alert("base", "critico")])).resolves.toBeUndefined();
  });

  it("la plataforma muestra el fallo como alerta en su estado y la quita al entregarse", async () => {
    const t = await openTestStore("sqlite");
    const chat = fakeChat();
    chat.state.mode = "http500";
    let clock = Date.parse("2030-06-01T12:00:00Z");
    const platform = createPlatform(
      { dataDir: t.dir, database: null, respaldo: { everyMs: 0, retain: 3, dir: path.join(t.dir, "respaldos"), diskAlertPct: 85 }, alertasChat: { webhook: WEBHOOK } },
      t.store,
      // Disco medio lleno: el resultado no depende del disco de la máquina que corre la prueba.
      { now: () => clock, chatFetch: chat.fetch, statfs: async () => ({ blocks: 1000, bsize: 4096, bavail: 500 }) },
    );
    expect((await platform.health()).alertas.map((a) => a.id)).not.toContain(CHAT_ALERT_ID);
    await expect(platform.notify()).resolves.toBeUndefined(); // hay alertas (respaldos apagados): intenta avisar y falla
    const h = await platform.health();
    expect(h.alertas.find((a) => a.id === CHAT_ALERT_ID)).toMatchObject({ nivel: "atencion" });
    expect(h.estado).toBe("atencion");
    clock += CHAT_RETRY_MS;
    chat.state.mode = "ok";
    await platform.notify();
    expect((await platform.health()).alertas.map((a) => a.id)).not.toContain(CHAT_ALERT_ID);
    expect(chat.calls.at(-1)!.text).toContain("Los respaldos automáticos están apagados");
  });
});

describe("el secreto no sale", () => {
  it("no aparece en logs, estado guardado, mensajes ni alertas, ni siquiera cuando el error de red lo trae", async () => {
    const x = await setup();
    x.chat.state.mode = "throw"; // el error simulado repite la dirección completa
    await x.alerts.sync([alert("base", "critico")]);
    x.advance(CHAT_RETRY_MS);
    x.chat.state.mode = "http500";
    await x.alerts.sync([alert("base", "critico")]);
    x.advance(CHAT_RETRY_MS);
    x.chat.state.mode = "timeout";
    await x.alerts.sync([alert("base", "critico")]);
    x.advance(CHAT_RETRY_MS);
    x.chat.state.mode = "ok";
    await x.alerts.sync([alert("base", "critico")]);
    await x.alerts.sync([]);

    expect(x.logs.length).toBeGreaterThan(0);
    const everything = [x.logs.join("\n"), readFileSync(path.join(x.dataDir, "alertas-chat.json"), "utf8"), ...x.chat.calls.map((c) => c.text), JSON.stringify(x.alerts.failureAlert())].join("\n");
    for (const s of SECRETS) expect(everything).not.toContain(s);
  });

  it("no sale por la API de administración ni por el log del servidor", async () => {
    const lines: string[] = [];
    const logStream = new (await import("node:stream")).Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const dir = await tempDir("linky-chat-api-");
    const a = await makeApp("sqlite", "multi", { dev: true, alertasChat: { webhook: WEBHOOK }, respaldo: { everyMs: 24 * 3600_000, retain: 3, dir, diskAlertPct: 85 } }, undefined, true, { logStream });
    const b: Browser = await bootstrapAdmin(a);
    const r = await b.req("GET", "/api/admin/platform");
    expect(r.status).toBe(200);
    expect((r.body as unknown as PlatformHealth).alertas).toBeInstanceOf(Array);
    const out = [r.raw, JSON.stringify(r.headers), lines.join("\n")].join("\n");
    for (const s of SECRETS) expect(out).not.toContain(s);
    await a.app.close();
  });
});
