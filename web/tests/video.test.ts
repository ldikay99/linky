/**
 * Videos de evidencia en el servidor: los topes se comprueban con los cuadros del archivo y no con lo que diga el navegador ni la
 * cabecera, se guardan sin la ubicación, y nunca llegan a un modelo. Sin red ni modelos reales.
 */
import { randomBytes } from "node:crypto";
import { MockTranscriptionModelV4 } from "ai/test";
import { afterEach, describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import { VIDEO, clockOf, maybeVideo, planVideo, tooLong } from "../shared/video.js";
import { readVideo } from "../server/files/extract/video.js";
import { createFiles } from "../server/files/files.js";
import { describeAttachment } from "../server/files/describe.js";
import { saveTopes } from "../server/uso/topes.js";
import { USO_TOPES } from "../shared/limits.js";
import type { Topes } from "../shared/uso.js";
import { loadConfig } from "../server/config.js";
import type { Ai } from "../server/ai/providers.js";
import { HOST, ORIGIN, addMember, bootstrapAdmin, makeApp, type App, type Browser } from "./harness.js";
import { SESSION_COOKIE, cookieName } from "../server/security/auth.js";
import { BACKENDS, closeTestStores, openTestStore } from "./stores.js";
import * as fx from "./archivos-fixtures.js";
import { lying, phone, videoOf } from "./video-fixtures.js";

afterEach(closeTestStores);

const refused = (p: Promise<unknown>) => p.then(() => null, (e: Error & { statusCode?: number }) => ({ status: e.statusCode, message: e.message }));
const MB = 1024 * 1024;
const DEF = Object.fromEntries(Object.entries(USO_TOPES).map(([k, v]) => [k, v.def])) as Topes;

describe("cómo se comprime cada video", () => {
  const screen = { width: 1920, height: 1080, fps: 30, seconds: 60, screen: true };
  const camera = { ...screen, screen: false };

  it("la pantalla conserva sus puntos y baja los cuadros; la cámara al revés; nada se agranda", () => {
    expect(planVideo(screen, 25 * MB, { constant: true })).toMatchObject({ width: 1920, height: 1080, fps: 15, quantizer: 28 });
    expect(planVideo({ ...screen, width: 3840, height: 2160 }, 25 * MB, { constant: true })).toMatchObject({ width: 2560, height: 1440 });
    expect(planVideo({ ...camera, width: 2160, height: 3840, fps: 60 }, 25 * MB, { constant: true })).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect(planVideo({ ...camera, width: 640, height: 360, fps: 24 }, 25 * MB, { constant: true })).toMatchObject({ width: 640, height: 360, fps: null });
  });

  it("con la duración máxima siempre cabe, y en el peor caso baja la resolución solo hasta donde se lee", () => {
    for (const seconds of [USO_TOPES.video.def, USO_TOPES.video.max]) {
      for (const v of [screen, camera]) {
        const p = planVideo({ ...v, seconds }, 25 * MB, { constant: false })!;
        expect(((p.bitrate + VIDEO.audioBitrate) * seconds) / 8).toBeLessThan(25 * MB);
        expect(Math.max(p.width, p.height)).toBeGreaterThanOrEqual(v.screen ? 1280 : 640);
      }
    }
  });

  it("si ni así se entiende, no hay plan: se dice en vez de entregar algo ilegible", () => {
    expect(planVideo({ ...screen, seconds: 180 }, 1 * MB, { constant: false })).toBeNull();
    expect(planVideo({ ...camera, seconds: 600 }, 2 * MB, { constant: false })).toBeNull();
  });

  it("reconoce un video por su contenido, no por el nombre", () => {
    expect([phone(), fx.fixture("grabado.webm"), fx.fixture("antiguo.avi")].map(maybeVideo)).toEqual([true, true, true]);
    const ts = Buffer.from("export const total = 3;\n".repeat(60));
    expect([fx.wav(), fx.mp3, fx.mp4("soun", "M4A "), fx.fixture("foto.heic"), fx.fixture("foto.png"), ts].map(maybeVideo)).toEqual([false, false, false, false, false, false]);
  });

  it("los relojes se leen como los de un reproductor", () => {
    expect([5, 65, 600, 3723].map(clockOf)).toEqual(["0:05", "1:05", "10:00", "1:02:03"]);
    expect([tooLong(180, 180), tooLong(180.4, 180), tooLong(181, 180)]).toEqual([false, false, true]);
  });
});

describe.each(BACKENDS)("el servidor comprueba lo que llega (%s)", (backend) => {
  async function setup(opts: Parameters<typeof createFiles>[3] = {}) {
    const t = await openTestStore(backend);
    const files = createFiles(t.dir, t.keys, t.store, opts);
    return { t, files, user: await t.store.createUser("Persona", null, "usuario") };
  }

  it("límite exacto: 30 segundos entran y 31 no; el del admin manda sobre el del servidor", async () => {
    const { t, files, user } = await setup({ videoSeconds: 30 });
    const ok = await files.save(user.id, "revision.mp4", await videoOf(30, { audio: true }));
    expect(ok).toMatchObject({ kind: "video", mediaType: "video/mp4", note: "0:30 · solo evidencia" });
    expect(await refused(files.save(user.id, "revision.mp4", await videoOf(31)))).toEqual({ status: 422, message: MSG.videoLong("revision.mp4", 31, 30) });
    await saveTopes(t.store, { ...DEF, video: 60 });
    expect(await files.save(user.id, "revision.mp4", await videoOf(31))).toMatchObject({ note: "0:31 · solo evidencia" });
    expect((await t.store.fileUsage(user.id)).files).toBe(2);
  });

  it("por defecto son 3 minutos", async () => {
    const { files, user } = await setup();
    expect(await files.save(user.id, "tres.mp4", await videoOf(180))).toMatchObject({ kind: "video" });
    expect(await refused(files.save(user.id, "tres.mp4", await videoOf(181)))).toMatchObject({ status: 422 });
  });

  it("un video que miente en su cabecera se mide por sus cuadros", async () => {
    const { t, files, user } = await setup();
    const liar = lying(await videoOf(600), 5);
    expect((await readVideo(liar)).seconds).toBeCloseTo(600, 0);
    expect(await refused(files.save(user.id, "corto.mp4", liar))).toEqual({ status: 422, message: MSG.videoLong("corto.mp4", 600, 180) });
    expect((await t.store.fileUsage(user.id)).files).toBe(0);
  });

  it("guarda el video sin la ubicación ni el teléfono, y se sigue pudiendo abrir", async () => {
    const { files, user } = await setup();
    const original = phone();
    expect(original.includes("+10.0000-020.0000")).toBe(true);
    const saved = await files.save(user.id, "VID_0001.mp4", original);
    const { bytes } = (await files.read(user.id, saved.id))!;
    for (const secret of ["+10.0000", "Telefono de prueba", "location"]) expect(bytes.includes(secret), secret).toBe(false);
    expect(bytes.length).toBe(original.length);
    expect(await readVideo(bytes)).toMatchObject({ seconds: 2, width: 180, height: 320, private: [] });
  });

  it("lo que no puede comprobar no entra: dañado, incompleto, formato antiguo o sin imagen real", async () => {
    const { files, user } = await setup();
    const whole = await videoOf(10);
    for (const [name, bytes] of [["sin-cuadros.mp4", whole.subarray(0, 900)], ["falso.mp4", fx.mp4("vide")], ["antiguo.avi", fx.fixture("antiguo.avi")]] as Array<[string, Buffer]>)
      expect(await refused(files.save(user.id, name, bytes)), name).toEqual({ status: 422, message: MSG.videoFormat(name) });
    // Un WebM sin pistas de verdad ni siquiera se reconoce como video.
    expect(await refused(files.save(user.id, "falso.webm", fx.webm("V_VP9")))).toEqual({ status: 415, message: MSG.fileType });
    expect(await files.save(user.id, "grabado.webm", fx.fixture("grabado.webm"))).toMatchObject({ mediaType: "video/webm", note: "0:02 · solo evidencia" });
  });

  it("cuentan para la cuota y se borran con la conversación, como los demás adjuntos", async () => {
    const clip = await videoOf(10);
    const { t, files, user } = await setup({ quota: { maxBytes: clip.length + 100, maxFiles: 10 } });
    const conv = await t.store.createConversation(user.id, "Chat");
    const saved = await files.save(user.id, "a.mp4", clip);
    expect(await refused(files.save(user.id, "b.mp4", clip))).toMatchObject({ status: 413 });
    await t.store.linkFiles(user.id, conv, [saved.id]);
    await t.store.deleteConversation(user.id, conv);
    await files.releaseConversationFiles(user.id, [saved.id]);
    expect(await files.read(user.id, saved.id)).toBeNull();
    expect((await t.store.fileUsage(user.id)).bytes).toBe(0);
  });
});

describe("un video es solo evidencia: ningún modelo lo recibe", () => {
  it("aunque el proveedor diga que lee todo y haya transcriptor, solo se cuenta el nombre, la duración y el peso", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, t.keys, t.store);
    const user = await t.store.createUser("Persona", null, "usuario");
    const asked: string[] = [];
    const greedy: Ai = {
      status: { configured: true, provider: "google", model: "simulado" },
      model: null,
      transcriber: new MockTranscriptionModelV4({ doGenerate: async () => (asked.push("transcriptor"), Promise.reject(new Error("no debía llamarse"))) }),
      embedder: null,
      problem: null,
      dictation: "server",
      readsNatively: () => true,
      transcribe: async () => (asked.push("transcribir"), "texto"),
      readAttachment: async () => (asked.push("leer"), "texto"),
      sees: () => true,
    };
    for (const [name, bytes, length] of [["demo.mp4", await videoOf(75, { audio: true }), "1:15"], ["grabado.webm", fx.fixture("grabado.webm"), "0:02"]] as Array<[string, Buffer, string]>) {
      const saved = await files.save(user.id, name, bytes);
      // Como en otro arranque del servidor: sin nada recordado.
      const fresh = createFiles(t.dir, t.keys, t.store);
      const parts = await describeAttachment({ files: fresh, ai: greedy }, user.id, { id: saved.id, name: saved.name, mediaType: saved.mediaType });
      expect(parts).toHaveLength(1);
      expect(parts[0].type).toBe("text");
      const text = (parts[0] as { text: string }).text;
      expect(text).toContain(name);
      expect(text).toContain(`dura ${length}`);
      expect(text).toMatch(/pesa \d+ KB/);
      expect(text).toMatch(/no los mira, no los escucha ni los transcribe/);
      expect((await files.textFor(user.id, saved.id)) ?? "").toBe("");
    }
    expect(asked).toEqual([]);
  });

  it("un audio con extensión de audio pero con imagen adentro también es video", async () => {
    const t = await openTestStore("sqlite");
    const user = await t.store.createUser("Persona", null, "usuario");
    const disguised = Buffer.from(await videoOf(3, { audio: true }));
    disguised.write("M4A ", 8);
    expect(await createFiles(t.dir, t.keys, t.store).save(user.id, "nota.m4a", disguised)).toMatchObject({ kind: "video" });
  });
});

describe("rutas", () => {
  const upload = async (a: App, b: Browser, name: string, body: Buffer, url = "/api/files", field = "file") => {
    const boundary = `----linky${randomBytes(8).toString("hex")}`;
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), body, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const r = await a.app.inject({ method: "POST", url, headers: { host: HOST, origin: ORIGIN, cookie: `${cookieName(a.config, SESSION_COOKIE)}=${b.sid}`, "user-agent": b.agent, "x-linky-csrf": b.csrf, "content-type": `multipart/form-data; boundary=${boundary}` }, remoteAddress: b.ip, payload });
    return { status: r.statusCode, body: r.json() as { id: string; error?: string } };
  };

  it("el admin cambia la duración entre 30 segundos y 10 minutos; nadie más, y rige de una vez", async () => {
    const a = await makeApp("sqlite", "multi", {}, undefined, true);
    const admin = await bootstrapAdmin(a);
    const { browser: person } = await addMember(a, admin, "persona@ejemplo.com");
    expect((await person.req("GET", "/api/files/video-limit")).body).toEqual({ seconds: 180 });
    expect((await person.req("PUT", "/api/admin/uso/topes", { ...DEF, video: 600 })).status).toBe(403);
    for (const video of [29, 601, 45.5, "60", null]) expect((await admin.req("PUT", "/api/admin/uso/topes", { ...DEF, video })).body.error, String(video)).toBe("Segundos por video: un número entero de 30 a 600.");
    for (const video of [600, 30]) expect((await admin.req("PUT", "/api/admin/uso/topes", { ...DEF, video })).body).toMatchObject({ topes: { video } });
    expect((await person.req("GET", "/api/files/video-limit")).body).toEqual({ seconds: 30 });
    expect(await upload(a, person, "largo.mp4", await videoOf(40))).toEqual({ status: 422, body: { error: MSG.videoLong("largo.mp4", 40, 30) } });
  });

  it("máximo dos videos por mensaje, aunque la interfaz no lo cuide", async () => {
    const a = await makeApp("sqlite", "multi", {}, undefined, true);
    const admin = await bootstrapAdmin(a);
    const { browser: person } = await addMember(a, admin, "persona@ejemplo.com");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await upload(a, person, `v${i}.mp4`, await videoOf(2 + i))).body.id);
    expect((await person.req("POST", "/api/chat", { kind: "message", text: "", attachmentIds: ids })).body).toEqual({ error: MSG.tooManyVideos });
    expect((await person.req("POST", "/api/chat", { kind: "message", text: "", attachmentIds: ids.slice(0, 2) })).status).toBe(200);
  });

  it("el dictado no recibe videos: no hay otra puerta al transcriptor", async () => {
    let heard = 0;
    const ai: Ai = { status: { configured: false, provider: null, model: null }, model: null, transcriber: new MockTranscriptionModelV4({ doGenerate: async () => (heard++, Promise.reject(new Error("no debía llamarse"))) }), embedder: null, problem: null };
    const a = await makeApp("sqlite", "multi", {}, undefined, true, { ai });
    const admin = await bootstrapAdmin(a);
    expect(await upload(a, admin, "dictado.webm", fx.fixture("grabado.webm"), "/api/transcribe", "audio")).toMatchObject({ status: 415, body: { error: MSG.videoDictation } });
    expect(await upload(a, admin, "dictado.m4a", await videoOf(3, { audio: true }), "/api/transcribe", "audio")).toMatchObject({ status: 415 });
    expect(heard).toBe(0);
  });

  it("la duración inicial sale del entorno, dentro de los mismos límites", () => {
    expect(loadConfig({}).files.videoSeconds).toBe(180);
    const set = loadConfig({ LINKY_WEB_VIDEO_SECONDS: "90" });
    expect([set.files.videoSeconds, set.ai.topes.video]).toEqual([90, 90]);
    for (const bad of ["29", "601", "x"]) expect(() => loadConfig({ LINKY_WEB_VIDEO_SECONDS: bad })).toThrow();
  });
});
