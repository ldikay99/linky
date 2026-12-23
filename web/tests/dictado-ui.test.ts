/**
 * Dictado desde la interfaz compilada, en un Chrome o Edge sin ventana: el servidor transcribe, todos sus proveedores fallan y
 * la misma sesión sigue con el dictado del navegador sin cortar. El micrófono es un tono de prueba (habla unos segundos y
 * calla) y el reconocimiento del navegador es un doble; el audio sí pasa por el servidor real. Sin Chrome ni Edge se salta.
 * Con LINKY_E2E_SCREENSHOTS=<carpeta> guarda una captura.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { MockTranscriptionModelV4 } from "ai/test";
import type { Browser as Chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { MSG } from "../shared/messages.js";
import { cleanup, runCleanup } from "./e2e/day.js";
import { buildUi, readyDist } from "./e2e/ui.js";
import { GOOD, ORIGIN, bootstrapAdmin, makeApp } from "./harness.js";
import { closeTestStores } from "./stores.js";

const SHOTS = process.env.LINKY_E2E_SCREENSHOTS?.trim();

let browser: Chromium | null = null;
let dist = "";
let builtDir: string | null = null;
let skipReason = "";

beforeAll(async () => {
  let pw: typeof import("playwright-core");
  try {
    pw = await import("playwright-core");
  } catch {
    skipReason = "playwright-core no está instalado";
    return;
  }
  for (const channel of ["chrome", "msedge"]) {
    try {
      // Sin gesto de la persona el audio de prueba no suena: así el tono llega al micrófono simulado.
      browser = await pw.chromium.launch({ channel, headless: true, args: ["--autoplay-policy=no-user-gesture-required"] });
      break;
    } catch {
      browser = null;
    }
  }
  if (!browser) {
    skipReason = "no hay Chrome ni Edge en este equipo";
    return;
  }
  dist = readyDist() ?? "";
  if (!dist) {
    builtDir = await mkdtemp(path.join(tmpdir(), "linky-ui-"));
    await buildUi(builtDir);
    dist = builtDir;
  }
}, 300_000);

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});

afterAll(async () => {
  await browser?.close();
  if (builtDir) await rm(builtDir, { recursive: true, force: true });
}, 120_000);

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** Micrófono: un tono de 0,2 a 3 s y luego silencio (el trozo se corta en la pausa). Reconocimiento del navegador: un doble. */
const FAKES = () => {
  const w = window as unknown as Record<string, unknown>;
  w.__reconocimientos = 0;
  navigator.mediaDevices.getUserMedia = async () => {
    const ac = new AudioContext();
    await ac.resume();
    const osc = ac.createOscillator();
    osc.frequency.value = 220;
    const gain = ac.createGain();
    const t = ac.currentTime;
    gain.gain.setValueAtTime(0, t);
    gain.gain.setValueAtTime(0.8, t + 0.2);
    gain.gain.setValueAtTime(0, t + 3);
    const dest = ac.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    return dest.stream;
  };
  class Reconocimiento {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onresult: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    start() {
      w.__reconocimientos = Number(w.__reconocimientos) + 1;
      setTimeout(() => {
        const res = Object.assign([{ transcript: "sigo dictando con el navegador" }], { isFinal: true });
        this.onresult?.({ resultIndex: 0, results: [res] });
      }, 300);
    }
    stop() {
      setTimeout(() => this.onend?.(), 10);
    }
    abort() {
      setTimeout(() => this.onend?.(), 10);
    }
  }
  w.SpeechRecognition = Reconocimiento;
  w.webkitSpeechRecognition = Reconocimiento;
};

describe("dictado desde la interfaz (navegador sin ventana)", () => {
  it("si la transcripción del servidor falla con todos sus proveedores, sigue con el dictado del navegador sin cortar", async (ctx) => {
    if (!browser) {
      process.stdout.write(`\n  Dictado en la interfaz: prueba saltada (${skipReason}).\n`);
      ctx.skip();
    }
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    // El transcriptor del servidor (el único proveedor conectado) falla siempre: el hub lo intenta y lanza su error.
    let intentos = 0;
    let responde = false;
    const transcriber = new MockTranscriptionModelV4({
      doGenerate: async () => {
        intentos++;
        if (responde) return { text: "esto lo dije antes", segments: [], language: "es", durationInSeconds: 3, warnings: [], response: { timestamp: new Date(), modelId: "m", headers: {} } };
        throw new Error("El proveedor no respondió");
      },
    });
    const ai: Ai = { status: { configured: false, provider: null, model: null }, model: null, transcriber, embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", { origins: new Set([ORIGIN, origin]), port }, undefined, true, { staticDir: dist, ai });
    await a.app.listen({ host: "127.0.0.1", port });
    cleanup.push(() => a.app.close());
    await bootstrapAdmin(a);

    const context = await browser!.newContext({ locale: "es-CO", timezoneId: "America/Bogota", viewport: { width: 1280, height: 900 } });
    cleanup.push(() => context.close());
    await context.addInitScript(FAKES);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    const transcribe: number[] = [];
    page.on("response", (r) => r.url().endsWith("/api/transcribe") && transcribe.push(r.status()));

    await page.goto(origin);
    await page.getByLabel("Correo").fill("admin@empresa.co");
    await page.getByLabel("Contraseña", { exact: true }).fill(GOOD);
    await page.getByRole("button", { name: "Entrar" }).click();
    const box = page.getByRole("textbox", { name: "Mensaje" });
    await box.waitFor();

    await page.getByRole("button", { name: "Dictar por voz" }).click();
    // El trozo dicho llega al servidor, falla y el dictado sigue con el navegador: aviso, texto y el micrófono abierto.
    await page.getByText(MSG.sttFallback).waitFor();
    await expect.poll(() => box.inputValue(), { timeout: 30_000 }).toMatch(/sigo dictando con el navegador/i);
    expect(await page.getByRole("button", { name: "Dictar por voz" }).getAttribute("aria-pressed")).toBe("true");
    expect(intentos).toBeGreaterThan(0);
    expect(transcribe.every((s) => s >= 500)).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __reconocimientos: number }).__reconocimientos)).toBeGreaterThan(0);
    if (SHOTS) {
      await mkdir(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, "dictado-sigue-con-el-navegador.png") });
    }

    // Detener deja lo dictado en el cuadro; el trozo que falló sigue esperando y, al responder, entra antes de lo demás.
    await page.getByRole("button", { name: "Dictar por voz" }).click();
    await expect.poll(() => page.getByRole("button", { name: "Dictar por voz" }).getAttribute("aria-pressed")).toBe("false");
    expect(await box.inputValue()).toMatch(/sigo dictando con el navegador/i);
    await page.getByText("La transcripción no responde: 1 parte en espera").waitFor();
    responde = true;
    await page.getByRole("button", { name: "Reintentar", exact: true }).click();
    await expect.poll(() => box.inputValue(), { timeout: 30_000 }).toBe("Esto lo dije antes sigo dictando con el navegador");
    await page.locator(".dictation").waitFor({ state: "detached" });
    expect(pageErrors).toEqual([]);
  }, 180_000);
});
