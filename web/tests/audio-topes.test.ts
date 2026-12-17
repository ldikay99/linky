/**
 * Audio y video se distinguen por lo que de verdad traen sus pistas, no por la etiqueta que las nombra: un video disfrazado de audio no se
 * salta el tope de los videos ni llega al transcriptor. Sin red ni modelos reales.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Ai } from "../server/ai/providers.js";
import { describeAttachment } from "../server/files/describe.js";
import { createFiles } from "../server/files/files.js";
import { closeTestStores, openTestStore } from "./stores.js";
import { videoOf } from "./video-fixtures.js";

afterEach(closeTestStores);

/** Cambia la etiqueta de cada pista (`hdlr`) de `from` a `to`, sin tocar lo que traen. */
function relabel(b: Buffer, from: string, to: string): Buffer {
  const out = Buffer.from(b);
  for (let i = out.indexOf("hdlr"); i >= 0; i = out.indexOf("hdlr", i + 4)) if (out.toString("latin1", i + 12, i + 16) === from) out.write(to, i + 12, "latin1");
  return out;
}

describe("un video disfrazado de audio", () => {
  it("con la etiqueta de su imagen cambiada a «soun» no entra como audio ni llega al transcriptor", async () => {
    const t = await openTestStore("sqlite");
    const files = createFiles(t.dir, t.keys, t.store);
    const user = await t.store.createUser("Persona", null, "usuario");
    const heard: number[] = [];
    const ai = { status: { configured: true, provider: "openai", model: "simulado" }, model: null, transcriber: null, embedder: null, problem: null, dictation: "server", transcribe: async (_u: string, audio: Uint8Array) => (heard.push(audio.length), "lo que se dijo") } as unknown as Ai;
    const saved = await files.save(user.id, "nota.m4a", relabel(await videoOf(600, { audio: true }), "vide", "soun")).catch(() => null);
    if (saved) {
      expect(saved.kind).toBe("video");
      await describeAttachment({ files, ai }, user.id, { id: saved.id, name: saved.name, mediaType: saved.mediaType });
    }
    expect(heard).toEqual([]);
  });
});
