/**
 * Ruta de dictado por trozos: sin transcriptor responde 501, solo acepta audio real y de tamaño acotado, fija el
 * español con vocabulario y contexto, limpia inventos del silencio, respeta el límite por minuto y no escribe el audio
 * en disco.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { APICallError } from "ai";
import { MockTranscriptionModelV4 } from "ai/test";
import type { TranscriptionModelV4CallOptions } from "@ai-sdk/provider";
import { afterEach, describe, expect, it } from "vitest";
import { DICTATION_PROMPT, STT_CODE } from "../shared/dictation.js";
import { MSG } from "../shared/messages.js";
import { LIMITS } from "../shared/schemas.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { createFiles } from "../server/files/files.js";
import { createHttp } from "../server/http.js";
import type { Connectors } from "../server/linky/connectors.js";
import { createWorkspaces } from "../server/linky/workspace.js";
import { createMemory } from "../server/memory/memory.js";
import { registerRoutes } from "../server/routes.js";
import { closeTestStores, openTestStore } from "./stores.js";

afterEach(closeTestStores);

const WEBM = readFileSync(new URL("./fixtures/archivos/voz.webm", import.meta.url));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** `reply`: lo que "oye" el transcriptor de prueba; `null` = servidor sin transcriptor. */
async function web(reply: ((o: TranscriptionModelV4CallOptions) => string) | null = () => "revisé la HU") {
  const t = await openTestStore("sqlite");
  const config = loadConfig({ LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single" });
  const calls: TranscriptionModelV4CallOptions[] = [];
  const transcriber =
    reply === null
      ? null
      : new MockTranscriptionModelV4({
          doGenerate: async (o) => {
            calls.push(o);
            return { text: reply(o), segments: [], language: "es", durationInSeconds: 2, warnings: [], response: { timestamp: new Date(), modelId: "mock", headers: {} } };
          },
        });
  const ai: Ai = { status: { configured: false, provider: null, model: null }, model: null, transcriber, embedder: null, problem: null };
  const user = await t.store.createUser("Persona", null, "owner");
  const app = await createHttp(config, { logger: false });
  app.addHook("onRequest", async (req) => {
    req.user = user;
  });
  registerRoutes(app, { config, ai, store: t.store, files: createFiles(t.dir, t.keys, t.store), workspaces: createWorkspaces(config, t.keys), memory: createMemory(t.store, null) }, { forget: () => undefined } as unknown as Connectors);
  const send = (audio: Buffer, context?: string) => {
    const b = `----linky${randomBytes(8).toString("hex")}`;
    const parts = [
      ...(context !== undefined ? [Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="context"\r\n\r\n${context}\r\n`)] : []),
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="dictado.webm"\r\nContent-Type: audio/webm\r\n\r\n`),
      audio,
      Buffer.from(`\r\n--${b}--\r\n`),
    ];
    return app.inject({ method: "POST", url: "/api/transcribe", headers: { "content-type": `multipart/form-data; boundary=${b}` }, payload: Buffer.concat(parts) });
  };
  return { t, app, send, calls };
}

describe("POST /api/transcribe", () => {
  it("sin transcriptor responde 501 con el mensaje en español", async () => {
    const { send } = await web(null);
    const r = await send(WEBM);
    expect(r.statusCode).toBe(501);
    expect(r.json().error).toBe(MSG.sttOff);
  });

  it("transcribe un trozo en español con vocabulario y contexto, y no deja el audio en disco", async () => {
    const { t, send, calls } = await web();
    const before = walk(t.dir).sort();
    const r = await send(WEBM, "Hoy en la mañana");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ text: "revisé la HU" });
    expect(calls).toHaveLength(1);
    expect(calls[0].mediaType).toBe("audio/webm");
    expect(calls[0].providerOptions?.openai).toEqual({ language: "es", temperature: 0, prompt: `${DICTATION_PROMPT} Hoy en la mañana` });
    expect(walk(t.dir).sort()).toEqual(before);
  });

  it("acota el contexto y limpia lo que el transcriptor inventa con silencio", async () => {
    const { send, calls } = await web(() => "Subtítulos realizados por la comunidad de Amara.org");
    const r = await send(WEBM, `${"palabra ".repeat(100)}\u0007`);
    expect(r.json()).toEqual({ text: "" });
    const prompt = String(calls[0].providerOptions?.openai?.prompt);
    expect(prompt.length).toBeLessThanOrEqual(DICTATION_PROMPT.length + 1 + 200);
    expect(prompt).not.toMatch(/\u0007/);
  });

  it("rechaza lo que no es audio y el audio demasiado grande", async () => {
    const { send, calls } = await web();
    const png = await send(PNG);
    expect(png.statusCode).toBe(415);
    expect(png.json().error).toBe(MSG.audioInvalid);
    const big = await send(Buffer.concat([WEBM, Buffer.alloc(LIMITS.audioMb * 1024 * 1024)]));
    expect([413, 415]).toContain(big.statusCode);
    expect(calls).toHaveLength(0);
  });

  it("la falla del transcriptor sale como 502 con su código: su 400 o 401 no se confunde con el audio ni con la sesión", async () => {
    for (const statusCode of [400, 401, 403, undefined]) {
      const { send } = await web(() => {
        throw new APICallError({ message: "llave inválida", url: "http://proveedor.prueba", requestBodyValues: {}, statusCode, isRetryable: false });
      });
      const r = await send(WEBM);
      expect(r.statusCode, String(statusCode)).toBe(502);
      expect(r.json()).toEqual({ error: MSG.sttProvider, code: STT_CODE.provider });
    }
  });

  it("respeta el límite de 30 trozos por minuto", async () => {
    const { send } = await web();
    for (let i = 0; i < 30; i++) expect((await send(WEBM)).statusCode).toBe(200);
    const r = await send(WEBM);
    expect(r.statusCode).toBe(429);
    expect(r.json()).toEqual({ error: MSG.tooMany });
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
  }, 120_000);
});
