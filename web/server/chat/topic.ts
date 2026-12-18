/**
 * El tema activo de una conversación: de qué se viene hablando (el archivo que la persona adjuntó, y el repo, proyecto,
 * organización o item que consultaron las herramientas). Viaja con las instrucciones para que una pregunta corta que sigue
 * («¿y en qué ramas trabajé?», «¿eso ya está?») se responda sobre ese tema y no sobre otro. Solo nombres e ids, nunca contenido.
 */

/** Lo que identifica de qué se habla en la llamada a una herramienta. */
const KEYS: Array<[string, string]> = [
  ["repo", "repo"],
  ["project", "proyecto"],
  ["org", "organización"],
  ["id", "item"],
  ["hu", "HU"],
  ["parent", "HU"],
  ["sprint", "sprint"],
  ["person", "persona"],
  ["text", "búsqueda"],
  ["date", "fecha"],
];
/** Mensajes recientes que se miran: el tema es lo último, no todo lo que se habló. */
const RECENT = 12;
const MAX_ITEMS = 4;

const clean = (v: unknown) =>
  String(v)
    .replace(/[\r\n\t<>«»"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

type Msg = { role: string; content: unknown };
type Part = { type?: string; name?: string; toolName?: string; input?: unknown };

/** Lo último de lo que se habló, del más reciente al más viejo; vacío si no hay nada que lo identifique. */
export function activeTopic(messages: unknown[], from = 0): string[] {
  const recent = (messages as Msg[]).slice(Math.max(from, messages.length - RECENT));
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (s: string) => {
    if (s && !seen.has(s) && out.length < MAX_ITEMS) {
      seen.add(s);
      out.push(s);
    }
  };
  for (const m of [...recent].reverse()) {
    if (!Array.isArray(m.content)) continue;
    for (const p of [...(m.content as Part[])].reverse()) {
      if (m.role === "user" && p.type === "attachment" && p.name) push(`el archivo adjunto «${clean(p.name)}»`);
      if (m.role === "assistant" && p.type === "tool-call" && p.toolName) {
        const input = (typeof p.input === "string" ? safeJson(p.input) : p.input) as Record<string, unknown> | null;
        const what = KEYS.flatMap(([k, label]) => (input && input[k] != null && input[k] !== "" && typeof input[k] !== "object" ? [`${label} ${clean(input[k])}`] : []));
        if (what.length) push(`${p.toolName} (${what.join(", ")})`);
      }
    }
  }
  return out;
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
