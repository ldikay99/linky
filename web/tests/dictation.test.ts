/**
 * Dictado: unión de trozos, texto provisional junto a lo escrito, pulido del texto y cortes del audio por pausas.
 */
import { describe, expect, it } from "vitest";
import { SEGMENT, Segmenter, afterServerFailure, cleanTranscript, composeDictation, joinSegments, polish, sanitizeContext, transcriptionOptions, type Cut } from "../shared/dictation.js";

describe("unión de trozos", () => {
  it("une con un espacio y sin repetir lo que quedó en la unión", () => {
    expect(joinSegments("", "hola")).toBe("hola");
    expect(joinSegments("hola", "")).toBe("hola");
    expect(joinSegments("Hoy revisé la HU de", "la HU de pagos")).toBe("Hoy revisé la HU de pagos");
    expect(joinSegments("creé la Task", "Task de pruebas")).toBe("creé la Task de pruebas");
  });

  it("no confunde una palabra corta repetida con eco", () => {
    expect(joinSegments("le dije que no", "no puedo")).toBe("le dije que no no puedo");
  });

  it("quita el punto del trozo anterior si la frase sigue en minúscula", () => {
    expect(joinSegments("Revisé la HU.", "y luego creé la Task.")).toBe("Revisé la HU y luego creé la Task.");
    expect(joinSegments("Revisé la HU.", "Luego creé la Task.")).toBe("Revisé la HU. Luego creé la Task.");
    expect(joinSegments("Pensé...", "y seguí")).toBe("Pensé... y seguí");
  });

  it("pega la puntuación sin espacio y respeta el salto de línea", () => {
    expect(joinSegments("listo", ", sigo")).toBe("listo, sigo");
    expect(joinSegments("listo.\n", "mañana sigo")).toBe("listo.\nmañana sigo");
  });

  it("descarta un trozo que solo repite el final", () => {
    expect(joinSegments("terminé la reunión de planeación", "reunión de planeación")).toBe("terminé la reunión de planeación");
  });
});

describe("pulido del texto", () => {
  it("vocabulario de Linky, muletillas y tropiezos", () => {
    expect(polish("eh hoy trabajé en la hu de azure dev ops y en ripor", { capitalizeStart: true })).toBe("Hoy trabajé en la HU de Azure DevOps y en Ripor");
    expect(polish("creé la task de de pruebas mmm en linky", { capitalizeStart: false })).toBe("creé la Task de pruebas en Linky");
    expect(polish("no no quiero", { capitalizeStart: false })).toBe("no no quiero");
  });

  it("no toca palabras que solo contienen el término", () => {
    expect(polish("huevos y tasca", { capitalizeStart: false })).toBe("huevos y tasca");
    expect(polish("contrapunto y aparte", { capitalizeStart: false })).toBe("contrapunto y aparte");
  });

  it("puntuación dictada y mayúsculas tras punto", () => {
    expect(polish("listo punto y aparte mañana sigo con la task punto seguido gracias", { capitalizeStart: true })).toBe("Listo.\nMañana sigo con la Task. Gracias");
    expect(polish("primero nueva línea segundo", { capitalizeStart: false })).toBe("primero\nSegundo");
    expect(polish("hola , qué tal", { capitalizeStart: false })).toBe("hola, qué tal");
  });
});

describe("texto del cuadro durante el dictado", () => {
  it("inserta en el cursor sin pisar lo escrito y marca lo provisional", () => {
    const c = composeDictation({ before: "Hoy:", after: "Fin.", finals: "revisé la hu", interim: "de pagos" });
    expect(c.value).toBe("Hoy: revisé la HU de pagos Fin.");
    expect(c.value.slice(c.interimStart, c.interimEnd)).toBe("de pagos");
    expect(c.value.slice(0, c.caret)).toBe("Hoy: revisé la HU de pagos");
  });

  it("mayúscula al empezar el cuadro o tras un punto; minúscula a mitad de frase", () => {
    expect(composeDictation({ before: "", after: "", finals: "hola", interim: "" }).value).toBe("Hola");
    expect(composeDictation({ before: "Listo. ", after: "", finals: "", interim: "sigo" }).value).toBe("Listo. Sigo");
    expect(composeDictation({ before: "Revisé", after: "", finals: "la task", interim: "" }).value).toBe("Revisé la Task");
  });

  it("sin dictado deja el texto tal cual", () => {
    const c = composeDictation({ before: "abc", after: "def", finals: "", interim: "" });
    expect(c.value).toBe("abcdef");
    expect(c.interimStart).toBe(c.interimEnd);
  });
});

describe("cortes del audio", () => {
  /** Simula cuadros cada 50 ms con un nivel por tramo: [ms, rms]. */
  const run = (plan: [number, number][]) => {
    const s = new Segmenter();
    s.reset(0);
    const cuts: [number, Cut][] = [];
    let t = 0;
    for (const [ms, rms] of plan) {
      for (const end = t + ms; t < end; t += 50) {
        const v = s.feed(rms, t);
        if (v) cuts.push([t, v]);
      }
    }
    return cuts;
  };

  it("corta en la pausa después de hablar", () => {
    const cuts = run([
      [3_000, 0.08],
      [1_000, 0.002],
    ]);
    expect(cuts).toHaveLength(1);
    expect(cuts[0][1]).toBe("cut");
    expect(cuts[0][0]).toBeGreaterThanOrEqual(3_000 + SEGMENT.silenceMs - 50);
  });

  it("no corta pausas antes del mínimo y corta siempre al máximo", () => {
    expect(run([
      [800, 0.08],
      [700, 0.002],
      [800, 0.08],
    ])).toHaveLength(0);
    const long = run([[SEGMENT.hardMaxMs + 100, 0.08]]);
    expect(long[0]).toEqual([SEGMENT.hardMaxMs, "cut"]);
  });

  it("descarta tramos sin voz", () => {
    const cuts = run([[SEGMENT.maxMs + 200, 0.003]]);
    expect(cuts.map((c) => c[1])).toEqual(["drop"]);
  });
});

describe("transcriptor del servidor", () => {
  it("quita inventos del silencio y deja el texto real", () => {
    expect(cleanTranscript("Subtítulos realizados por la comunidad de Amara.org")).toBe("");
    expect(cleanTranscript("¡Gracias por ver el video!")).toBe("");
    expect(cleanTranscript("...")).toBe("");
    expect(cleanTranscript("  Revisé la HU de pagos. ")).toBe("Revisé la HU de pagos.");
  });

  it("español fijo, vocabulario y contexto acotado", () => {
    const o = transcriptionOptions(`x${"palabra ".repeat(60)}\u0007fin`);
    expect(o.language).toBe("es");
    expect(o.temperature).toBe(0);
    expect(o.prompt).toContain("Ripor");
    expect(sanitizeContext("a\u0000b")).toBe("a b");
    expect(sanitizeContext(42)).toBe("");
    expect(sanitizeContext("palabra ".repeat(60)).length).toBeLessThanOrEqual(200);
  });
});

describe("si el servidor no transcribe", () => {
  it("sigue con el dictado del navegador cuando fallan el servidor o sus proveedores; sin permiso, para", () => {
    for (const status of [0, 429, 500, 502, 503, 501, null]) expect(afterServerFailure(status, true), String(status)).toBe("browser");
    expect(afterServerFailure(401, true)).toBe("stop");
    expect(afterServerFailure(403, true)).toBe("stop");
    // Un audio que el servidor rechaza no es una falla del servidor: se avisa y se sigue grabando.
    expect(afterServerFailure(415, true)).toBe("notice");
    expect(afterServerFailure(413, true)).toBe("notice");
    // Sin dictado en el navegador: se avisa una vez; con el del servidor apagado, se para.
    expect(afterServerFailure(502, false)).toBe("notice");
    expect(afterServerFailure(501, false)).toBe("stop");
  });
});
