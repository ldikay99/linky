/**
 * Audio y video se distinguen por lo que de verdad traen sus pistas, no por la etiqueta que las nombra: un video disfrazado de audio no se
 * salta el tope de los videos ni llega al transcriptor. El audio tiene sus propios topes, y lo que se transcribe tiene el suyo y cuenta en
 * el consumo de la persona. Sin red ni modelos reales.
 */
import { randomBytes } from "node:crypto";
import { MockTranscriptionModelV4 } from "ai/test";
import { afterEach, describe, expect, it } from "vitest";
import { STT_CODE } from "../shared/dictation.js";
import { MSG } from "../shared/messages.js";
import { USO_TOPES } from "../shared/limits.js";
import type { Topes } from "../shared/uso.js";
import { AUDIO_TOKENS_PER_SECOND, createAiHub } from "../server/ai/hub.js";
import type { Ai } from "../server/ai/providers.js";
import { loadConfig } from "../server/config.js";
import { describeAttachment } from "../server/files/describe.js";
import { audioSeconds } from "../server/files/extract/audio.js";
import { createFiles } from "../server/files/files.js";
import { inspect } from "../server/files/sniff.js";
import { codedSeconds, quickSeconds, tracksOf } from "../server/files/tracks.js";
import { SESSION_COOKIE, cookieName } from "../server/security/auth.js";
import { saveTopes } from "../server/uso/topes.js";
import * as fx from "./archivos-fixtures.js";
import { KEYS, fakeFactory, fakeFetch } from "./e2e/ai.js";
import { HOST, ORIGIN, bootstrapAdmin, makeApp, type App, type Browser } from "./harness.js";
import { BACKENDS, closeTestStores, openTestStore } from "./stores.js";
import { audioOf, lying, videoOf } from "./video-fixtures.js";

afterEach(closeTestStores);

const DEF = Object.fromEntries(Object.entries(USO_TOPES).map(([k, v]) => [k, v.def])) as Topes;
const kindOf = (b: Buffer, name = "archivo") => {
  const v = inspect(b, name);
  return v.ok ? v.file.kind : v.why;
};

/** Cambia la etiqueta de cada pista (`hdlr`) de `from` a `to`, sin tocar lo que traen. */
export function relabel(b: Buffer, from: string, to: string): Buffer {
  const out = Buffer.from(b);
  for (let i = out.indexOf("hdlr"); i >= 0; i = out.indexOf("hdlr", i + 4)) if (out.toString("latin1", i + 12, i + 16) === from) out.write(to, i + 12, "latin1");
  return out;
}
/** Cambia el formato que declara cada pista (la entrada de su `stsd`). */
const reformat = (b: Buffer, from: string, to: string) => {
  const out = Buffer.from(b);
  for (let i = out.indexOf(from); i >= 0; i = out.indexOf(from, i + 4)) if (out.toString("latin1", i - 16, i - 12) === "stsd") out.write(to, i, "latin1");
  return out;
};

/** WebM: cambia bytes de un elemento por otros del mismo largo. */
const swapBytes = (b: Buffer, from: Buffer, to: Buffer) => {
  const out = Buffer.from(b);
  for (let i = out.indexOf(from); i >= 0; i = out.indexOf(from, i + 1)) to.copy(out, i);
  return out;
};
/** WebM: 70 KB de relleno (un elemento Void) antes de las pistas, y el tamaño del segmento al día. */
function padBeforeTracks(b: Buffer): Buffer {
  const seg = b.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67]));
  // La primera vez que aparece su número es la referencia del índice (SeekHead); la segunda, el elemento.
  const id = Buffer.from([0x16, 0x54, 0xae, 0x6b]);
  const tracks = b.indexOf(id, b.indexOf(id) + 4);
  const n = 70_000;
  const pad = Buffer.alloc(n);
  pad[0] = 0xec;
  pad[1] = 0x01;
  pad.writeUIntBE(n - 9, 3, 6);
  const out = Buffer.concat([b.subarray(0, tracks), pad, b.subarray(tracks)]);
  // El tamaño del segmento va en 8 bytes (0x01 y siete más); se le suma el relleno.
  const at = seg + 4;
  expect(out[at]).toBe(0x01);
  out.writeUIntBE(out.readUIntBE(at + 2, 6) + n, at + 2, 6);
  return out;
}
const webm = fx.fixture("audio-y-video.webm");

const listening = () => {
  const heard: number[] = [];
  const ai: Ai = { status: { configured: true, provider: "openai", model: "simulado" }, model: null, transcriber: null, embedder: null, problem: null, dictation: "server", transcribe: async (_u, _a, _t, _c, _s, seconds) => (heard.push(Math.round(seconds)), "lo que se dijo") };
  return { ai, heard };
};

describe("qué traen de verdad las pistas", () => {
  it("un MP4 con video y sonido sigue siendo video aunque la etiqueta de su imagen diga sonido, texto o datos", async () => {
    const v = await videoOf(20, { audio: true });
    expect(kindOf(v)).toBe("video");
    for (const to of ["soun", "text", "meta", "sbtl"]) {
      const disguised = relabel(v, "vide", to);
      expect(kindOf(disguised, "nota.m4a"), to).toBe("video");
      expect(tracksOf(disguised)).toMatchObject({ video: true, audio: true });
    }
    // También con la marca de un M4A.
    const m4a = Buffer.from(relabel(v, "vide", "soun"));
    m4a.write("M4A ", 8, "latin1");
    expect(kindOf(m4a, "nota.m4a")).toBe("video");
  });

  it("unas pocas imágenes fijas (portada o capítulos) siguen siendo audio; cientos, un video en JPEG", async () => {
    expect([fx.fixture("voz-portada.m4a"), fx.fixture("voz-portada.mp3")].map((b) => kindOf(b))).toEqual(["audio", "audio"]);
    const chapters = reformat(await videoOf(10, { audio: true }), "avc1", "jpeg");
    expect(tracksOf(chapters)).toMatchObject({ video: false, stills: true, audio: true });
    expect(kindOf(chapters)).toBe("audio");
    const motion = reformat(await videoOf(60, { fps: 5, audio: true }), "avc1", "jpeg");
    expect(kindOf(motion)).toBe("video");
  });

  it("una pista en un formato que nadie reconoce no deja decidir: no entra", async () => {
    const odd = reformat(await audioOf(5), "mp4a", "zzzz");
    expect(kindOf(odd)).toBe("unsupported");
  });

  it("OGG: la imagen cuenta aunque se anuncie después del sonido", () => {
    const ogg = fx.fixture("audio-y-video.ogg");
    expect(ogg.toString("latin1", 28, 35)).toBe("\x01vorbis");
    expect(kindOf(ogg)).toBe("video");
    expect(kindOf(fx.fixture("voz.ogg"))).toBe("audio");
  });

  it("WebM y Matroska: por el formato de cada pista, aunque cambie su tipo o venga después de 64 KB de relleno", () => {
    expect(kindOf(webm)).toBe("video");
    // Tipo de pista 1 (video) → 2 (audio): el formato sigue siendo VP9.
    expect(kindOf(swapBytes(webm, Buffer.from([0x83, 0x81, 0x01]), Buffer.from([0x83, 0x81, 0x02])))).toBe("video");
    expect(kindOf(padBeforeTracks(webm))).toBe("video");
    // Un formato inventado en una pista que dice ser de imagen se trata como video (nunca va al transcriptor) y, como nadie lo abre, no entra.
    expect(kindOf(swapBytes(webm, Buffer.from("V_VP9"), Buffer.from("A_VP9")))).toBe("video");
    expect(kindOf(fx.fixture("voz.webm"))).toBe("audio");
  });

  it("un MP3 que esconde otro contenedor después de su etiqueta no se puede medir: no entra", async () => {
    const id3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0]);
    const hidden = Buffer.concat([id3, await videoOf(5, { audio: true })]);
    await expect(audioSeconds(hidden)).rejects.toThrow();
  });
});

describe.each(BACKENDS)("topes del audio (%s)", (backend) => {
  async function setup(opts: Parameters<typeof createFiles>[3] = {}) {
    const t = await openTestStore(backend);
    return { t, files: createFiles(t.dir, t.keys, t.store, opts), user: await t.store.createUser("Persona", null, "usuario") };
  }
  const refused = (p: Promise<unknown>) => p.then(() => null, (e: Error & { statusCode?: number }) => ({ status: e.statusCode, message: e.message }));

  it("un video disfrazado de audio no entra como audio ni llega al transcriptor, con o sin la marca de M4A", async () => {
    const { files, user } = await setup();
    const { ai, heard } = listening();
    for (const name of ["nota.m4a", "nota.mp4"]) {
      const disguised = relabel(await videoOf(600, { audio: true }), "vide", "soun");
      const saved = await files.save(user.id, name, disguised).catch(() => null);
      if (saved) {
        expect(saved.kind).toBe("video");
        await describeAttachment({ files, ai }, user.id, { id: saved.id, name: saved.name, mediaType: saved.mediaType });
      }
    }
    expect(heard).toEqual([]);
  });

  it("los ocho formatos de audio se miden; el tope es exacto y lo cambia el admin", async () => {
    const { t, files, user } = await setup({ audioSeconds: 30 });
    for (const n of ["voz.mp3", "voz.ogg", "voz.m4a", "voz.webm", "voz.flac", "voz.aiff", "voz.amr", "voz.wma"]) expect(await files.save(user.id, n, fx.fixture(n)), n).toMatchObject({ kind: "audio", note: "0:02" });
    expect(await files.save(user.id, "treinta.m4a", await audioOf(30))).toMatchObject({ note: "0:30" });
    expect(await refused(files.save(user.id, "largo.m4a", await audioOf(31)))).toEqual({ status: 422, message: MSG.audioLong("largo.m4a", 31, 30) });
    await saveTopes(t.store, { ...DEF, audio: 60 });
    expect(await files.save(user.id, "largo.m4a", await audioOf(31))).toMatchObject({ kind: "audio" });
  });

  it("un video con un formato que nadie abre tampoco entra como video", async () => {
    const { files, user } = await setup();
    expect(await refused(files.save(user.id, "raro.webm", swapBytes(webm, Buffer.from("V_VP9"), Buffer.from("A_VP9"))))).toEqual({ status: 422, message: MSG.videoFormat("raro.webm") });
  });

  it("un audio que miente en su cabecera se mide por sus cuadros, y uno que no se puede medir no entra", async () => {
    const { files, user } = await setup({ audioSeconds: 60 });
    const liar = lying(await audioOf(300), 5);
    expect(await audioSeconds(liar)).toBeCloseTo(300, 0);
    expect(await refused(files.save(user.id, "corto.m4a", liar))).toMatchObject({ status: 422, message: MSG.audioLong("corto.m4a", 300, 60) });
    expect(await refused(files.save(user.id, "cancion.mp3", fx.mp3))).toEqual({ status: 422, message: MSG.audioFormat("cancion.mp3") });
  });
});

describe("lo que se transcribe", () => {
  it("solo hasta su tope: uno más largo se guarda y el asistente sabe que no lo escuchó", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, t.keys, t.store, { transcribeSeconds: 30 });
    const user = await t.store.createUser("Persona", null, "usuario");
    const { ai, heard } = listening();
    const long = await files.save(user.id, "reunion.m4a", await audioOf(45));
    const said = (await describeAttachment({ files, ai }, user.id, { id: long.id, name: long.name, mediaType: long.mediaType }))[0] as { text: string };
    expect(said.text).toContain("Es un audio de 0:45: pasa de 0:30, lo máximo que se transcribe");
    const short = await files.save(user.id, "nota.m4a", await audioOf(20));
    expect(((await describeAttachment({ files, ai }, user.id, { id: short.id, name: short.name, mediaType: short.mediaType }))[0] as { text: string }).text).toContain("lo que se dijo");
    expect(heard).toEqual([20]);
  });

  it("cuenta en el consumo del día, a 32 tokens por segundo, y sin consumo no se transcribe", async () => {
    const t = await openTestStore("sqlite");
    const env = { LINKY_WEB_DATA_DIR: t.dir, LINKY_WEB_TENANCY: "single" };
    const hub = createAiHub({ config: loadConfig(env), store: t.store, env, fetch: fakeFetch(), factory: fakeFactory([]) });
    await hub.ready;
    const user = await t.store.createUser("Persona", null, "usuario");
    await hub.add({ provider: "openai", key: KEYS.openai }, user.id);
    const go = (seconds: number) => hub.transcribe!(user.id, new Uint8Array([1, 2, 3]), "audio/webm", "", new AbortController().signal, seconds);
    await go(10);
    const day = async () => (await t.store.aiUsage(new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }))).filter((r) => r.userId === user.id && r.purpose === "dictado");
    await expect.poll(async () => (await day()).reduce((n, r) => n + r.inputTokens, 0)).toBe(10 * AUDIO_TOKENS_PER_SECOND);
    await saveTopes(t.store, { ...DEF, diario: 400 });
    await expect(go(5)).rejects.toMatchObject({ message: MSG.transcribeDaily, statusCode: 429 });
    expect((await day()).reduce((n, r) => n + r.inputTokens, 0)).toBe(320);
  });
});

describe("cuánto dura un trozo de dictado, sin decodificarlo", () => {
  /** Como graba Chrome: cada grupo de cuadros sin tamaño, hasta el siguiente. */
  const live = (b: Buffer) => {
    const out = Buffer.from(b);
    for (let i = out.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75])); i >= 0; i = out.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]), i + 4)) {
      const len = Math.clz32(out[i + 4]) - 23;
      out[i + 4] = 0xff >> (len - 1) || 0xff;
      for (let k = 1; k < len; k++) out[i + 4 + k] = 0xff;
    }
    return out;
  };
  it("los cuatro formatos de los navegadores, también con grupos sin tamaño y con una cabecera que miente", async () => {
    const near = (s: number | null, want: number) => expect(Math.abs((s ?? -1) - want)).toBeLessThan(0.1);
    near(quickSeconds(fx.fixture("voz.webm")), 2);
    near(quickSeconds(fx.fixture("voz.ogg")), 2);
    near(quickSeconds(fx.fixture("voz.m4a")), 2);
    near(quickSeconds(fx.wav(3)), 3);
    near(quickSeconds(fx.fixture("dictado-vivo.webm")), 7);
    near(quickSeconds(live(fx.fixture("dictado-vivo.webm"))), 7);
    near(quickSeconds(lying(await audioOf(40), 5)), 40);
  });

  it("lo que suena manda: tiempos falsos en los paquetes no rebajan la medida ni el cobro", async () => {
    const near = (s: number | null, want: number) => expect(Math.abs((s ?? -1) - want)).toBeLessThan(0.15);
    for (const n of ["voz-opus.ogg", "voz.aac", "voz.mp3"]) near(codedSeconds(fx.fixture(n)), 2);
    // OGG: la posición de cada página en 1.000 muestras.
    const ogg = Buffer.from(fx.fixture("voz-opus.ogg"));
    for (let i = ogg.indexOf("OggS"); i >= 0; i = ogg.indexOf("OggS", i + 4)) if (ogg.readBigInt64LE(i + 6) > 0n) ogg.writeBigInt64LE(1000n, i + 6);
    near(quickSeconds(ogg), 2);
    // MP4: cada muestra dice durar una unidad de tiempo.
    const mp4 = Buffer.from(await audioOf(30));
    const stts = mp4.indexOf("stts");
    for (let k = 0; k < mp4.readUInt32BE(stts + 8); k++) mp4.writeUInt32BE(1, stts + 16 + k * 8);
    near(quickSeconds(mp4), 30);
    expect(await audioSeconds(mp4)).toBeGreaterThan(29.8);
    // WebM: se cuenta por paquetes, no por los tiempos de los grupos.
    near(codedSeconds(fx.fixture("voz.webm")), 2);
  });
});

describe("el dictado", () => {
  const send = async (a: App, b: Browser, bytes: Buffer, name = "dictado.webm") => {
    const boundary = `----linky${randomBytes(8).toString("hex")}`;
    const payload = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const r = await a.app.inject({ method: "POST", url: "/api/transcribe", headers: { host: HOST, origin: ORIGIN, cookie: `${cookieName(a.config, SESSION_COOKIE)}=${b.sid}`, "user-agent": b.agent, "x-linky-csrf": b.csrf, "content-type": `multipart/form-data; boundary=${boundary}` }, remoteAddress: b.ip, payload });
    return { status: r.statusCode, body: r.json() as { text?: string; error?: string } };
  };

  it("solo recibe sonido, mide cada trozo y respeta el tope de lo que se transcribe", async () => {
    const lengths: number[] = [];
    const transcriber = new MockTranscriptionModelV4({ doGenerate: async () => (lengths.push(1), { text: "hola", segments: [], language: "es", durationInSeconds: 1, warnings: [], response: { timestamp: new Date(), modelId: "m", headers: {} } }) });
    const a = await makeApp("sqlite", "multi", {}, undefined, true, { ai: { status: { configured: false, provider: null, model: null }, model: null, transcriber, embedder: null, problem: null } });
    const admin = await bootstrapAdmin(a);
    expect(await send(a, admin, fx.fixture("voz.webm"))).toEqual({ status: 200, body: { text: "hola" } });
    expect(await send(a, admin, webm)).toMatchObject({ status: 415, body: { error: MSG.videoDictation } });
    expect(await send(a, admin, relabel(await videoOf(5, { audio: true }), "vide", "meta"), "dictado.m4a")).toMatchObject({ status: 415 });
    expect((await admin.req("PUT", "/api/admin/uso/topes", { ...DEF, transcripcion: 30 })).status).toBe(200);
    expect(await send(a, admin, await audioOf(40), "dictado.m4a")).toEqual({ status: 413, body: { error: MSG.transcribeLong(30) } });
    expect(await send(a, admin, lying(await audioOf(40), 5), "dictado.m4a")).toMatchObject({ status: 413 });
    // Sin consumo del día: su código lo distingue del límite por minuto, que sí se arregla esperando.
    expect((await admin.req("PUT", "/api/admin/uso/topes", { ...DEF, diario: 1 })).status).toBe(200);
    expect(await send(a, admin, fx.fixture("voz.webm"))).toEqual({ status: 429, body: { error: MSG.transcribeDaily, code: STT_CODE.daily } });
    expect(lengths).toEqual([1]);
  });
});

describe("los topes del audio en el panel y por entorno", () => {
  it("van con los demás topes y su rango", () => {
    expect(loadConfig({}).ai.topes).toMatchObject({ audio: 1800, transcripcion: 600 });
    const set = loadConfig({ LINKY_WEB_AUDIO_SECONDS: "120", LINKY_WEB_TRANSCRIBE_SECONDS: "60" });
    expect([set.ai.topes.audio, set.ai.topes.transcripcion, set.files.audioSeconds, set.files.transcribeSeconds]).toEqual([120, 60, 120, 60]);
    for (const [k, v] of [["LINKY_WEB_AUDIO_SECONDS", "29"], ["LINKY_WEB_AUDIO_SECONDS", "7201"], ["LINKY_WEB_TRANSCRIBE_SECONDS", "3601"]]) expect(() => loadConfig({ [k]: v })).toThrow();
  });
});
