/**
 * Dictado: lógica pura que comparten la interfaz y el servidor (sin DOM ni red, para poder probarla).
 * - `polish`: puntuación dictada, muletillas, tartamudeos, mayúsculas y vocabulario de Linky.
 * - `joinSegments`: une trozos transcritos sin repetir lo que quedó en la unión.
 * - `composeDictation`: arma el texto del cuadro con lo escrito antes y después del cursor.
 * - `Segmenter`: decide dónde cortar el audio (pausas) para transcribirlo por trozos.
 * - `cleanTranscript` y `transcriptionOptions`: limpieza y opciones del transcriptor del servidor.
 */

/** Idioma del dictado, en orden de preferencia para el reconocimiento del navegador. */
export const DICTATION_LANGS = ["es-CO", "es-419", "es-ES"] as const;

/** Palabras del trabajo diario que el transcriptor debe escribir así. */
const TERMS: [RegExp, string][] = [
  [/azure|azur/, "Azure"],
  [/dev ?ops/, "DevOps"],
  [/r[ií]por/, "Ripor"],
  [/hu|hache ?u/, "HU"],
  [/task/, "Task"],
  [/tasks/, "Tasks"],
  [/link[yi]|linkie/, "Linky"],
  [/google chat/, "Google Chat"],
  [/g ?mail|ge mail/, "Gmail"],
  [/git ?hub/, "GitHub"],
];

/** Puntuación dictada en voz (frases sin ambigüedad en el trabajo diario). */
const SPOKEN: [RegExp, string][] = [
  [/punto y aparte/, ".\n"],
  [/nueva l[ií]nea|nuevo rengl[oó]n|nuevo p[aá]rrafo/, "\n"],
  [/punto y seguido|punto seguido|punto final/, "."],
];

/** Muletillas que no son palabras: eh, ehm, mmm, ah… */
const FILLER = /^(e+h+m*|e+m+|m{2,}|h+m+|a+h+)$/i;
/** Palabras cortas que, repetidas seguidas, son un tropiezo y no algo que se quiso decir. */
const STUTTER = new Set(["de", "la", "el", "los", "las", "que", "en", "un", "una", "y", "a", "con", "por", "para", "lo", "se", "del", "al"]);

/** Frase completa: ni pegada a otra letra ni a un número (\b no entiende tildes). */
const wordSource = (re: RegExp) => `(?<![\\p{L}\\p{N}])(?:${re.source})(?![\\p{L}\\p{N}])`;
const TERM_RES = TERMS.map(([re, to]) => [new RegExp(wordSource(re), "giu"), to] as const);
const SPOKEN_RES = SPOKEN.map(([re, to]) => [new RegExp(`[ \\t]*${wordSource(re)}[ \\t]*`, "giu"), to] as const);

const upperFirst = (s: string) => s.replace(/^([\s¿¡("'«]*)(\p{Ll})/u, (_, p: string, c: string) => p + c.toUpperCase());
const core = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const hspace = (s: string) => s.replace(/^[ \t]+|[ \t]+$/g, "");

/** ¿El texto termina una oración (o está vacío)? Entonces lo siguiente empieza con mayúscula. */
export function endsSentence(text: string): boolean {
  const t = text.replace(/[ \t]+$/, "");
  return t === "" || /[.!?…\n]$/.test(t);
}

/** Pule lo dictado: puntuación hablada, muletillas, tropiezos, vocabulario y mayúsculas. */
export function polish(raw: string, opts: { capitalizeStart: boolean }): string {
  let t = raw.replace(/[ \t\r\f\v]+/g, " ");
  for (const [re, to] of SPOKEN_RES) t = t.replace(re, `${to} `);
  const out: string[] = [];
  for (const tok of t.split(" ")) {
    if (!tok) continue;
    const c = core(tok);
    if (c && FILLER.test(c)) {
      const end = /[.!?…]+$/.exec(tok)?.[0];
      if (end && out.length) out[out.length - 1] += end;
      continue;
    }
    const prev = out[out.length - 1];
    if (prev && STUTTER.has(c) && core(prev) === c && !/[,.;:!?…]$/.test(prev)) continue;
    out.push(tok);
  }
  t = out.join(" ");
  for (const [re, to] of TERM_RES) t = t.replace(re, to);
  t = t
    .replace(/ +([,.;:!?…])/g, "$1")
    .replace(/,+(?=[.!?…])/g, "")
    .replace(/([,;:])(?=\p{L})/gu, "$1 ")
    .replace(/ *\n */g, "\n")
    .replace(/([.!?…]\s+|\n)(\p{Ll})/gu, (_, p: string, c: string) => p + c.toUpperCase());
  t = hspace(t);
  return opts.capitalizeStart ? upperFirst(t) : t;
}

/**
 * Une un trozo nuevo al texto anterior: quita la repetición en la unión (el transcriptor a veces repite lo último que
 * oyó) y, si el anterior cerró con un punto pero el nuevo sigue la frase en minúscula, quita ese punto.
 */
export function joinSegments(prev: string, next: string): string {
  const a = hspace(prev);
  let b = hspace(next);
  if (!a) return b;
  if (!b) return a;
  const aw = a.split(/\s+/);
  const bw = b.split(/\s+/);
  for (let k = Math.min(8, aw.length, bw.length); k >= 1; k--) {
    const tail = aw.slice(-k).map(core).join(" ");
    if (tail && tail === bw.slice(0, k).map(core).join(" ") && (k >= 2 || tail.length >= 4)) {
      b = bw.slice(k).join(" ");
      break;
    }
  }
  if (!b) return a;
  if (/^[,.;:!?…)]/.test(b)) return a + b;
  if (/\n$/.test(a)) return a + b;
  const base = /[^.]\.$/.test(a) && /^\p{Ll}/u.test(b) ? a.slice(0, -1) : a;
  return `${base} ${b}`;
}

export type Composed = { value: string; caret: number; interimStart: number; interimEnd: number };

/**
 * Texto del cuadro durante el dictado: lo escrito antes del cursor + lo dictado (final y provisional) + lo de después.
 * `interimStart..interimEnd` marca lo provisional para mostrarlo distinto.
 */
export function composeDictation(d: { before: string; after: string; finals: string; interim: string }): Composed {
  const finals = polish(d.finals, { capitalizeStart: endsSentence(d.before) });
  const interim = polish(d.interim, { capitalizeStart: endsSentence(d.before + finals) });
  const gap = finals && interim && !/^[,.;:!?…\n]/.test(interim) && !finals.endsWith("\n") ? " " : "";
  const spoken = finals + gap + interim;
  const lead = d.before && spoken && !/\s$/.test(d.before) && !/^[,.;:!?…\n]/.test(spoken) ? " " : "";
  const trail = d.after && spoken && !/^[\s,.;:!?…)]/.test(d.after) ? " " : "";
  const start = d.before.length + lead.length;
  const interimStart = start + finals.length + gap.length;
  return { value: d.before + lead + spoken + trail + d.after, caret: start + spoken.length, interimStart, interimEnd: interimStart + interim.length };
}

// ---- segmentación del audio (modo servidor)

export const SEGMENT = {
  /** Un trozo no se corta antes de esto (también cuida el límite de transcripciones por minuto). */
  minMs: 2_500,
  /** Pausa que cierra un trozo. */
  silenceMs: 600,
  /** Desde aquí se corta en la primera pausa corta… */
  maxMs: 9_000,
  /** …y aquí siempre. */
  hardMaxMs: 12_000,
  /** Voz mínima para que valga la pena transcribir el trozo. */
  minSpeechMs: 200,
  /** Nivel RMS mínimo para contar como voz, y cuántas veces sobre el ruido de fondo. */
  minLevel: 0.012,
  ratio: 2.5,
};

export type Cut = "cut" | "drop" | null;

/** Decide, con el nivel del micrófono, cuándo cerrar un trozo ("cut") o descartarlo por no tener voz ("drop"). */
export class Segmenter {
  private start = 0;
  private last = 0;
  private lastSpeech = 0;
  private speechMs = 0;
  private floor = 0.004;
  speaking = false;

  constructor(private readonly o = SEGMENT) {}

  reset(now: number) {
    this.start = this.last = this.lastSpeech = now;
    this.speechMs = 0;
  }

  get hadSpeech() {
    return this.speechMs >= this.o.minSpeechMs;
  }

  feed(rms: number, now: number): Cut {
    const dt = Math.min(200, Math.max(0, now - this.last));
    this.last = now;
    // Ruido de fondo: baja rápido y sube muy despacio, así la voz sostenida no lo arrastra.
    this.floor = rms < this.floor ? this.floor * 0.8 + rms * 0.2 : this.floor + (rms - this.floor) * 0.001;
    this.speaking = rms > Math.max(this.o.minLevel, this.floor * this.o.ratio);
    if (this.speaking) {
      this.speechMs += dt;
      this.lastSpeech = now;
    }
    const age = now - this.start;
    const quiet = now - this.lastSpeech;
    let verdict: Cut = null;
    if (this.hadSpeech) {
      if ((age >= this.o.minMs && quiet >= this.o.silenceMs) || (age >= this.o.maxMs && !this.speaking) || age >= this.o.hardMaxMs) verdict = "cut";
    } else if (age >= this.o.maxMs && quiet >= this.o.silenceMs) verdict = "drop";
    if (verdict) this.reset(now);
    return verdict;
  }
}

/** Códigos que el servidor pone cuando el que falló es el transcriptor, o cuando a la persona no le queda consumo del día. */
export const STT_CODE = { provider: "transcriptor", daily: "consumo" } as const;

/**
 * Qué hacer con un trozo que no se pudo transcribir:
 * - "wait": se guarda y se reintenta (sin red, sin respuesta a tiempo, límite por minuto, servidor caído o transcriptor fallando).
 * - "session": se guarda hasta que la persona vuelva a entrar.
 * - "off": el servidor no va a transcribir (apagado, sin permiso o sin consumo del día): los demás trozos fallarían igual.
 * - "reject": el servidor no acepta este audio; reintentarlo solo no cambia nada.
 */
export type DictationFailure = "wait" | "session" | "off" | "reject";
export function dictationFailure(status: number | null, code?: string): DictationFailure {
  if (status === 401) return "session";
  if (status === 403 || status === 501 || code === STT_CODE.daily) return "off";
  if (!status || status === 408 || status === 425 || status === 429 || status >= 500) return "wait";
  return "reject";
}

// ---- transcriptor del servidor

/** Vocabulario que se le da al transcriptor para que acierte con los nombres propios del trabajo. */
export const DICTATION_PROMPT = "Dictado en español de Colombia sobre la jornada de trabajo: Azure DevOps, HU, Task, Ripor, Linky, Google Chat, Gmail, reunión, sprint.";
/** Máximo de texto previo que se envía como contexto para continuar la frase. */
export const CONTEXT_CHARS = 200;

/** Contexto seguro: sin caracteres de control, acotado y empezando en una palabra completa. */
export function sanitizeContext(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const t = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (t.length <= CONTEXT_CHARS) return t;
  const tail = t.slice(-CONTEXT_CHARS);
  const sp = tail.indexOf(" ");
  return sp > 0 && sp < 40 ? tail.slice(sp + 1) : tail;
}

/** Opciones del transcriptor: español fijo, sin creatividad y con el vocabulario y lo dicho antes como contexto. */
export function transcriptionOptions(context: string) {
  const ctx = sanitizeContext(context);
  return { language: "es", temperature: 0, prompt: ctx ? `${DICTATION_PROMPT} ${ctx}` : DICTATION_PROMPT };
}

/** Frases que el transcriptor inventa con silencio o ruido (créditos de subtítulos, despedidas de video). */
const HALLUCINATIONS = [/amara ?org/, /^subt[ií]tulos? (realizados|por|hechos)/, /^gracias por ver( el video)?$/, /^suscr[ií]bete( al canal)?$/, /^(m[uú]sica|silencio|aplausos|risas)$/];

/** Limpia lo que devuelve el transcriptor: quita inventos del silencio y el eco del vocabulario. */
export function cleanTranscript(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  const flat = flatten(t);
  if (!flat) return "";
  if (HALLUCINATIONS.some((re) => re.test(flat))) return "";
  if (flatten(DICTATION_PROMPT).includes(flat) && flat.split(" ").length > 3) return "";
  return t;
}

const flatten = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
