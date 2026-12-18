/**
 * En la web la persona nunca ve comandos del CLI: lo que se hace, se hace con herramientas o con botones. Las salidas del
 * núcleo (y las skills) sí traen comandos («npm run linky -- ripor preview --auto --date …») porque se escribieron para
 * el CLI y el MCP; aquí se convierten, antes de llegar al modelo, en la herramienta equivalente con sus datos. Así el
 * modelo no tiene un comando que repetirle a la persona. En el CLI no cambia nada.
 */
import { TOOLS } from "../../../agent/lib/mcp/tools.js";

const NAMES = new Set(TOOLS.map((t) => t.name));
/** Pasos que en la web se hacen desde el panel «Conectores» (inicios de sesión y configuración inicial). */
const PANEL = new Set(["login", "connect", "setup", "catalog", "device", "logout", "template"]);
/** Banderas que no cuentan: son del flujo de aprobación (la web lo lleva sola) o del entorno. */
const SKIP = new Set(["approve", "snapshot", "by", "mock", "no-browser", "out", "preview"]);
/** Banderas cuyo valor puede ser una palabra suelta. */
const WORD_VALUE = new Set(["state", "sprint", "kind", "month", "org", "project", "topic", "tag", "type", "role", "intent"]);
const VALUE = /^(?:"[^"]*"|'[^']*'|<[^>]*>|\{[^}]*\}|\d[\w:.\/+-]*|https?:\S+|[A-Z][A-Z0-9_]{2,}|[a-z]+=\S+)$/;

const VERBS = "ripor|azure|report|reminders|day|doctor|alerts|calendar|mail|chat|dev|google|github|cleanup|onboarding|welcome|apply|preview|reconcile|status";
/** `npm run linky -- …` (con o sin --silent) y, entre comillas invertidas, un comando que empieza por un paso del CLI. */
const COMMAND = new RegExp(`(\`?)(?:npm run (?:--silent )?linky -- |(?<=\`)(?=(?:${VERBS}) [^\`]))([^\\n\`]*)(\`?)`, "g");

type Rendered = { text: string; used: number };

/** La herramienta o el lugar de la interfaz que hace lo que dice el comando, y los datos que lleva. */
function render(rest: string): Rendered {
  let i = 0;
  const words: string[] = [];
  for (;;) {
    const m = /^\s*([a-z][a-z-]*)(?=\s|$|[.,;)])/.exec(rest.slice(i));
    if (!m) break;
    words.push(m[1]);
    i += m[0].length;
    if (words.length === 4) break;
  }
  let tool = "";
  let used = 0;
  for (let n = words.length; n >= 1 && !tool; n--) {
    const base = words.slice(0, n).join("_");
    for (const name of [base, `linky_${base}`]) {
      if (NAMES.has(name)) {
        tool = name;
        used = n;
        break;
      }
    }
  }
  // Solo lo que sigue a las palabras del comando son sus datos.
  let pos = 0;
  for (let k = 0; k < (tool ? used : Math.min(words.length, 2)); k++) pos += /^\s*[a-z][a-z-]*/.exec(rest.slice(pos))![0].length;
  const args: string[] = [];
  for (;;) {
    const flag = /^\s+--([\w-]+)/.exec(rest.slice(pos));
    if (!flag) break;
    pos += flag[0].length;
    const next = /^\s+("[^"]*"|'[^']*'|\S+)/.exec(rest.slice(pos));
    const takes = next && !next[1].startsWith("-") && (VALUE.test(next[1]) || (WORD_VALUE.has(flag[1]) && /^[\p{L}_-]+$/u.test(next[1])));
    let value = "";
    if (takes) {
      pos += next![0].length;
      value = /^<.*>$/.test(next![1]) ? "" : next![1].replace(/^["']|["']$/g, "");
    }
    if (!SKIP.has(flag[1])) args.push(value ? `${flag[1]}=${value}` : flag[1]);
  }
  // «a → b → c»: los pasos encadenados son del mismo comando.
  if (/^\s*→/.test(rest.slice(pos))) pos = rest.length;
  if (tool) return { text: `la herramienta ${tool}${args.length ? ` (${args.join(", ")})` : ""}`, used: pos };
  if (words.some((w) => PANEL.has(w))) return { text: "un paso del panel Conectores", used: pos };
  return { text: "la herramienta equivalente", used: pos };
}

/** El texto sin comandos: cada uno pasa a decir la herramienta (o el panel) y sus datos; lo que sigue del comando se conserva. */
export function sinComandos(text: string): string {
  return text.replace(COMMAND, (_all, _open: string, rest: string) => {
    const r = render(rest);
    return `${r.text}${rest.slice(r.used)}`;
  });
}

/** Pasos que en el CLI se muestran a la persona para que apruebe: en la web los lleva la interfaz (vista previa y permiso). */
const APPROVAL_HINT = /^(?:Mostrar a la persona|Tras aprobación del usuario)/i;

/** Lo que llega al modelo desde una herramienta: el JSON sin las instrucciones de aprobación del CLI y sin comandos. */
export function paraElModelo(text: string): string {
  if (!/npm run|linky --|`(?:ripor|azure|report|day|chat) /.test(text) && !/"siguientes?"/.test(text)) return text;
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const walk = (v: unknown): unknown => {
        if (typeof v === "string") return sinComandos(v);
        if (Array.isArray(v)) return v.map(walk);
        if (v && typeof v === "object") {
          const out: Record<string, unknown> = {};
          for (const [k, x] of Object.entries(v)) {
            if (/^siguientes?$/.test(k) && typeof x === "string" && APPROVAL_HINT.test(x)) continue;
            out[k] = walk(x);
          }
          return out;
        }
        return v;
      };
      return JSON.stringify(walk(JSON.parse(text)));
    } catch {
      /* no era JSON completo: se limpia como texto */
    }
  }
  return sinComandos(text);
}
