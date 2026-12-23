/**
 * Dictado desde la interfaz compilada con el servidor fallando, en un Chrome o Edge sin ventana. El transcriptor es un doble que
 * sabe qué trozo es cada audio por el orden en que el navegador lo grabó: así se comprueba que el texto queda completo y en orden.
 * - Apagado de verdad a mitad del dictado, con el micrófono de prueba de Chrome (un WAV); con LINKY_E2E_SCREENSHOTS=<carpeta>, capturas.
 * - Cambio de chat o de página, envío con trozos pendientes, sesión vencida, audio rechazado y micrófono que se cierra.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockTranscriptionModelV4 } from "ai/test";
import type { Browser as Chromium, Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { MSG } from "../shared/messages.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { freePort, openUi, shot, type Ui } from "./e2e/ui.js";
import { GOOD, ORIGIN, bootstrapAdmin, makeApp, type App } from "./harness.js";
import { closeTestStores } from "./stores.js";

const SAID = [
  "Esta mañana revisé el tablero del sprint.",
  "Después actualicé la documentación del módulo de reportes.",
  "También corregí dos validaciones del formulario.",
  "Probé la carga de archivos con datos de ejemplo.",
  "Dejé listas las evidencias de la Task.",
  "Por la tarde tuve la reunión de seguimiento.",
  "Al final organicé lo que sigue para mañana.",
  "Quedó pendiente revisar los permisos del ambiente de pruebas.",
  "También falta confirmar la fecha de entrega con el equipo.",
  "Lo demás quedó terminado.",
  "Eso es todo por hoy.",
];
const said = (n: number) => SAID[n] ?? `Punto adicional número ${n}.`;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => said(i)).join(" ");

let ui: Ui | null = null;
let fake: Chromium | null = null;
let tmp = "";

/** Voz de prueba: 1,6 s de tono y 1,4 s de silencio, así cada vuelta es un trozo. */
function wav(): Buffer {
  const rate = 48_000;
  const n = rate * 3;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < rate * 1.6; i++) {
    const t = i / rate;
    const v = [180, 360, 720, 1440].reduce((s, f, k) => s + Math.sin(2 * Math.PI * f * t) / (k + 1), 0) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t));
    b.writeInt16LE(Math.round(v * 9_000), 44 + i * 2);
  }
  return b;
}

beforeAll(async () => {
  ui = await openUi();
  if (!ui) return;
  tmp = await mkdtemp(path.join(tmpdir(), "linky-voz-"));
  const file = path.join(tmp, "voz.wav");
  await writeFile(file, wav());
  const pw = await import("playwright-core");
  // El micrófono de prueba de Chrome: nunca el del equipo.
  const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${file}`, "--autoplay-policy=no-user-gesture-required"];
  for (const channel of ["chrome", "msedge"]) fake ??= await pw.chromium.launch({ channel, headless: true, args }).catch(() => null);
}, 300_000);
afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(async () => {
  await fake?.close();
  await ui?.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
}, 120_000);

/** Cuenta los trozos en el orden en que se graban y los identifica por su huella. */
const COUNT = () => {
  const w = window as unknown as { __trozo: (sha: string, n: number) => void };
  let n = 0;
  const Native = window.MediaRecorder;
  window.MediaRecorder = class extends Native {
    constructor(s: MediaStream, o?: MediaRecorderOptions) {
      super(s, o);
      const mine = n++;
      this.addEventListener("dataavailable", (e) => {
        void e.data
          .arrayBuffer()
          .then((b) => crypto.subtle.digest("SHA-256", b))
          .then((h) => w.__trozo(Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, "0")).join(""), mine));
      });
    }
  };
};
/** Micrófono de la página: calla hasta que la prueba «habla» con __voz(ms); __desconectar() es quitar el micrófono. */
const MIC = () => {
  const w = window as unknown as Record<string, unknown>;
  navigator.mediaDevices.getUserMedia = async () => {
    const ac = new AudioContext();
    await ac.resume();
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    gain.gain.value = 0;
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    w.__voz = (ms: number) => {
      gain.gain.setValueAtTime(0.8, ac.currentTime);
      gain.gain.setValueAtTime(0, ac.currentTime + ms / 1000);
    };
    w.__desconectar = () => dest.stream.getTracks().forEach((t) => t.stop());
    return dest.stream;
  };
  delete w.SpeechRecognition;
  delete w.webkitSpeechRecognition;
};
const speak = async (page: Page, ms = 1_200) => {
  await page.waitForFunction(() => typeof (window as unknown as { __voz?: unknown }).__voz === "function");
  await page.evaluate((t) => (window as unknown as { __voz: (n: number) => void }).__voz(t), ms);
};

async function open(browser: Chromium, scripts: Array<() => void>) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const order = new Map<string, number>();
  const heard: number[] = [];
  const transcriber = new MockTranscriptionModelV4({
    doGenerate: async (o) => {
      const sha = createHash("sha256").update(o.audio as Uint8Array).digest("hex");
      await expect.poll(() => order.has(sha), { timeout: 5_000 }).toBe(true);
      const n = order.get(sha)!;
      heard.push(n);
      return { text: said(n), segments: [], language: "es", durationInSeconds: 3, warnings: [], response: { timestamp: new Date(), modelId: "m", headers: {} } };
    },
  });
  const ai: Ai = { status: { configured: false, provider: null, model: null }, model: null, transcriber, embedder: null, problem: null };
  let a: App = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: ui!.dist, ai });
  await a.app.listen({ host: "127.0.0.1", port });
  const off = async () => {
    const closed = a.app.close();
    a.app.server.closeAllConnections();
    await closed;
  };
  const on = async () => {
    a = await makeApp("sqlite", "multi", {}, undefined, true, { staticDir: ui!.dist, ai, restart: a });
    await a.app.listen({ host: "127.0.0.1", port });
  };
  cleanup.push(off);
  await bootstrapAdmin(a, "admin@empresa.co", "Jonathan Contreras");
  const context = await browser.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 800 }, permissions: ["microphone"] });
  cleanup.push(() => context.close());
  await context.exposeFunction("__trozo", (sha: string, n: number) => void order.set(sha, n));
  for (const s of scripts) await context.addInitScript(s);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const login = async () => {
    await page.getByLabel("Correo").fill("admin@empresa.co");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
  };
  const box = page.getByRole("textbox", { name: "Mensaje" });
  return { a: () => a, page, box, origin, login, heard, errors, off, on, mic: page.getByRole("button", { name: "Dictar por voz" }), bar: page.locator(".dictation"), label: page.locator(".dictation__label") };
}

const skip = (ctx: { skip: () => void }, ready: unknown) => {
  if (ready) return;
  process.stdout.write("\n  Dictado con caídas: prueba saltada (no hay Chrome ni Edge en este equipo).\n");
  ctx.skip();
};

describe("el servidor se apaga a mitad del dictado", () => {
  it("se sigue grabando y, al volver, el texto queda completo, en orden y sin duplicados", async (ctx) => {
    skip(ctx, fake);
    const t = await open(fake!, [COUNT]);
    await t.page.goto(t.origin);
    await t.login();
    await t.box.waitFor();
    await t.mic.click();
    await expect.poll(() => t.box.inputValue(), { timeout: 20_000 }).toContain(said(1));

    await t.off();
    await expect.poll(() => t.label.textContent(), { timeout: 30_000 }).toMatch(/^El servidor no responde: sigo escuchando · [3-9] partes en espera$/);
    expect(await t.mic.getAttribute("aria-pressed")).toBe("true");
    const before = await t.box.inputValue();
    await shot(t.page, "linky-dictado-1");

    await t.on();
    await expect.poll(async () => (await t.box.inputValue()).length, { timeout: 40_000 }).toBeGreaterThan(before.length);
    await t.bar.getByRole("button", { name: "Listo" }).click();
    await t.bar.waitFor({ state: "detached", timeout: 40_000 });
    const n = Math.max(...t.heard) + 1;
    expect(n).toBeGreaterThanOrEqual(5);
    expect(await t.box.inputValue()).toBe(upTo(n));
    await shot(t.page, "linky-dictado-2");
    expect(t.errors).toEqual([]);
  }, 240_000);
});

describe("qué hace la persona mientras hay trozos pendientes", () => {
  it("cambia de chat o de página, envía, se le vence la sesión, le rechazan un audio o se le cierra el micrófono: nada se pierde ni cae en otro lado", async (ctx) => {
    skip(ctx, fake);
    const t = await open(fake!, [COUNT, MIC]);
    const { page, box } = t;
    const me = (await t.a().store.userByEmail("admin@empresa.co"))!;
    await t.a().store.createConversation(me.id, "Informe mensual");
    /** Qué responde el servidor a los trozos: null, lo de verdad. */
    let answer: number | null = null;
    await page.route("**/api/transcribe", (r) => (answer === null ? r.continue() : answer === 0 ? r.abort() : r.fulfill({ status: answer, contentType: "application/json", body: '{"error":"Audio no válido."}' })));
    await page.goto(t.origin);
    await t.login();
    await box.waitFor();
    const clear = async () => {
      await box.fill("");
      t.heard.length = 0;
    };
    const dictate = async () => {
      await t.mic.click();
      await speak(page);
    };
    const waiting = () => t.label.filter({ hasText: "El servidor no responde" }).waitFor();
    const recovered = async () => {
      await expect.poll(() => t.heard.length, { timeout: 40_000 }).toBeGreaterThan(0);
      await expect.poll(() => box.inputValue(), { timeout: 30_000 }).toBe(t.heard.map(said).join(" "));
      expect(t.heard).toHaveLength(1);
    };

    // Cambia de chat con un trozo pendiente: el otro chat queda limpio y al volver está completo.
    answer = 503;
    await dictate();
    await waiting();
    await page.getByRole("button", { name: "Informe mensual" }).first().click();
    await page.getByText(MSG.sttParked).waitFor();
    await t.bar.waitFor({ state: "detached" });
    expect(await box.inputValue()).toBe("");
    answer = null;
    await expect.poll(() => t.heard.length, { timeout: 40_000 }).toBe(1); // se transcribe aunque no lo esté mirando
    await box.pressSequentially("Lo de este chat");
    expect(await box.inputValue()).toBe("Lo de este chat");
    await box.fill("");
    await page.keyboard.press("Control+k");
    await recovered();
    await t.bar.waitFor({ state: "detached" });
    await clear();

    // Abre otra página y vuelve con el trozo todavía pendiente: sigue a la espera y se completa.
    answer = 0;
    await box.fill("Hoy:");
    await dictate();
    await waiting();
    await page.getByRole("button", { name: /^Automatizaciones/ }).first().click();
    await box.waitFor({ state: "detached" });
    await page.goBack();
    await box.waitFor();
    await waiting();
    expect(await box.inputValue()).toBe("Hoy:");
    answer = null;
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    await expect.poll(() => t.heard.length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => box.inputValue(), { timeout: 30_000 }).toBe(`Hoy: ${said(t.heard[0])}`);
    await t.bar.waitFor({ state: "detached" });
    await clear();

    // El servidor no acepta el audio: no insiste, lo dice y se puede reintentar; Enter no manda el mensaje a medias.
    answer = 415;
    await dictate();
    await page.getByText("Audio no válido.").waitFor();
    await t.bar.getByRole("button", { name: "Listo" }).click();
    await t.label.filter({ hasText: "No pude transcribir 1 parte de tu dictado" }).waitFor();
    await box.press("Enter");
    await page.getByText(MSG.sttPending).waitFor();
    answer = null;
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    await recovered();
    await clear();

    // Se desconecta el micrófono a mitad de la frase: lo dicho hasta ahí se transcribe.
    await dictate();
    await page.waitForTimeout(900);
    await page.evaluate(() => (window as unknown as { __desconectar: () => void }).__desconectar());
    await page.getByText(MSG.sttMicLost).waitFor();
    await recovered();
    await t.bar.waitFor({ state: "detached" });
    await clear();

    // Vence la sesión: al entrar de nuevo, lo dictado sigue en su chat.
    await dictate();
    await page.waitForTimeout(900);
    await page.context().clearCookies();
    await page.getByLabel("Correo").waitFor();
    await page.getByText(MSG.sttSession).first().waitFor();
    await t.login();
    await box.waitFor();
    await recovered();
    await t.bar.waitFor({ state: "detached" });
    await clear();

    // Envía con un trozo pendiente: sale solo, completo, cuando el servidor vuelve.
    answer = 504;
    await dictate();
    await waiting();
    await box.press("Enter");
    await t.label.filter({ hasText: "1 parte en espera · se envía al terminar" }).waitFor();
    expect(await page.locator(".msg--user").count()).toBe(0);
    answer = null;
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    await expect.poll(() => t.heard.length, { timeout: 30_000 }).toBe(1);
    await page.locator(".msg--user", { hasText: said(t.heard[0]) }).waitFor();
    expect(await box.inputValue()).toBe("");
    expect(t.errors).toEqual([]);
  }, 300_000);
});
