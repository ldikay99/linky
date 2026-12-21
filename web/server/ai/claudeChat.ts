/**
 * El chat con los modelos de Claude que atan su razonamiento a la conversación (Sonnet 5.5, Opus 5.5, Haiku 5.5, Fable,
 * Mythos y los que aceptan lo mismo). Cada bloque de razonamiento queda ligado a lo que iba antes de él: las herramientas
 * (nombre, descripción y esquema), las instrucciones de arriba y los mensajes. Si algo de eso cambia a mitad de la
 * conversación, Anthropic rechaza la llamada y vuelve a escribir toda la caché. Por eso, con estos modelos:
 *
 * - `tools` es siempre el mismo arreglo: todas las herramientas del rol, en el mismo orden. Las de base van a la vista con
 *   la marca de caché; las demás, con `defer_loading` (el modelo no las lee hasta que se las muestran). Nunca se quita
 *   una: si no aplica, la herramienta responde que no está disponible.
 * - Las que se ponen a la vista después se muestran sin tocar `tools`: las que busca el asistente vuelven como
 *   `tool_reference` en el resultado de `herramientas_buscar` (solas: su texto va detrás), y las que trae cada pedido van
 *   en un mensaje de sistema después del mensaje de la persona (`tool_addition`), que queda en el historial.
 * - Las instrucciones de arriba son solo las fijas. Lo de la persona (fecha, modo, recuerdos, pendientes, tema) va en ese
 *   mismo mensaje de sistema, y solo cuando cambió.
 * - El historial solo crece: nada de lo enviado se reescribe.
 *
 * Los demás proveedores siguen como antes (ver showOnly en ai/select.ts): si el plan B de un chat de Claude es otro
 * proveedor, forOtherProvider le deja lo que espera.
 */
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4FunctionTool, LanguageModelV4Prompt } from "@ai-sdk/provider";
import { wrapLanguageModel, type LanguageModel } from "ai";
import { CACHE } from "./claude.js";
import { BASE_TOOLS, FIND_TOOL } from "./select.js";

/** Modelos que atan el razonamiento a la conversación y aceptan mensajes de sistema y herramientas a mitad de ella. */
const BOUND = /^claude-(opus-4-8|opus-5|sonnet-5-5|haiku-5-5|fable|mythos)/;

/** ¿El chat de este modelo va con herramientas e instrucciones fijas? */
export function boundModel(model: LanguageModel | null | undefined): boolean {
  if (!model || typeof model === "string") return false;
  return model.provider.startsWith("anthropic") && BOUND.test(model.modelId);
}

/** Lo que el resultado de herramientas_buscar dice que ya se puede usar (ver linky/tools.ts). */
export const FOUND = /^Ya puedes usar: ([a-z0-9_, ]+)\./m;
export const foundIn = (text: string) => (FOUND.exec(text)?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);

// ------------------------------------------------------------------------------------------------ en el historial

/** Mensaje de sistema que Linky agrega después del mensaje de la persona: lo de la persona y las herramientas que se suman. */
export type ContextMessage = { role: "system"; content: string; providerOptions: { anthropic: { toolChanges?: Array<{ type: "tool_addition"; toolName: string }> }; linky: { contexto: true } } };
type Msg = { role: string; content: unknown; providerOptions?: Record<string, Record<string, unknown>> };

export const isContext = (m: unknown): m is ContextMessage => (m as Msg)?.role === "system" && Boolean((m as Msg).providerOptions?.linky?.contexto);

export function contextMessage(text: string, tools: string[]): ContextMessage {
  return { role: "system", content: text, providerOptions: { anthropic: tools.length ? { toolChanges: tools.map((toolName) => ({ type: "tool_addition", toolName })) } : {}, linky: { contexto: true } } };
}

/**
 * ¿Este mensaje de sistema viaja? Solo si le sigue una respuesta del asistente o es el último (Anthropic no acepta uno
 * seguido de otro mensaje de la persona: queda así cuando un turno falló antes de responder). Se decide igual siempre,
 * así que lo enviado no cambia de una llamada a otra.
 */
export const travels = (msgs: unknown[], i: number) => i === msgs.length - 1 || (msgs[i + 1] as Msg | undefined)?.role === "assistant";

/** Lo de la persona que ya va en los mensajes enviados (el último), y las herramientas que ya están a la vista en ellos. */
export function shownIn(msgs: unknown[]): { context: string; tools: Set<string> } {
  let context = "";
  const tools = new Set<string>();
  (msgs as Msg[]).forEach((m, i) => {
    if (isContext(m) && travels(msgs, i)) {
      if (m.content) context = m.content;
      for (const c of m.providerOptions.anthropic.toolChanges ?? []) tools.add(c.toolName);
    }
    if (m.role === "tool" && Array.isArray(m.content)) {
      for (const p of m.content as Array<{ type?: string; toolName?: string; output?: { value?: unknown } }>) {
        if (p.type === "tool-result" && p.toolName === FIND_TOOL && typeof p.output?.value === "string") for (const n of foundIn(p.output.value)) tools.add(n);
      }
    }
  });
  return { context, tools };
}

// --------------------------------------------------------------------------------------------- en cada llamada

/** Orden fijo: las de base en su orden y las demás por nombre. */
const order = (tools: LanguageModelV4FunctionTool[]) => {
  const base = BASE_TOOLS.flatMap((n) => tools.filter((t) => t.name === n));
  return [...base, ...tools.filter((t) => !BASE_TOOLS.includes(t.name)).sort((a, b) => a.name.localeCompare(b.name, "en"))];
};

/** Marca del texto de herramientas_buscar que viaja fuera de su resultado (ver withReferences). */
const SEARCHED = { linky: { buscar: true } };
const isSearched = (m: { providerOptions?: Record<string, Record<string, unknown>> }) => Boolean(m.providerOptions?.linky?.buscar);

/**
 * El resultado de herramientas_buscar con las que trajo como `tool_reference`. Anthropic exige que ese resultado lleve
 * solo las referencias, así que su texto (con las reglas que trajo) va en un mensaje de sistema justo después o, si ahí
 * sigue un mensaje de la persona (el turno terminó en la búsqueda), al comienzo de ese mensaje. Depende solo del
 * historial: lo ya enviado sale siempre igual.
 */
function withReferences(prompt: LanguageModelV4Prompt, deferred: Set<string>): LanguageModelV4Prompt {
  const out: LanguageModelV4Prompt = [];
  let carry: string[] = [];
  for (const [i, m] of prompt.entries()) {
    if (m.role === "user" && carry.length) {
      out.push({ ...m, content: [{ type: "text", text: carry.join("\n\n"), providerOptions: SEARCHED }, ...m.content] });
      carry = [];
      continue;
    }
    if (m.role !== "tool") {
      out.push(m);
      continue;
    }
    const texts: string[] = [];
    const content = m.content.map((p) => {
      if (p.type !== "tool-result" || p.toolName !== FIND_TOOL || p.output.type !== "text") return p;
      const refs = foundIn(p.output.value).filter((n) => deferred.has(n));
      if (!refs.length) return p;
      texts.push(p.output.value);
      return { ...p, output: { type: "content" as const, value: refs.map((toolName) => ({ type: "custom" as const, providerOptions: { anthropic: { type: "tool-reference", toolName } } })) } };
    });
    const next = prompt[i + 1];
    if (!texts.length || (next && next.role !== "assistant" && next.role !== "user")) {
      out.push(texts.length ? m : { ...m, content });
      continue;
    }
    out.push({ ...m, content });
    if (next?.role === "user") carry = texts;
    else out.push({ role: "system", content: texts.join("\n\n"), providerOptions: SEARCHED });
  }
  return out;
}

/** Todas las herramientas siempre, en el mismo orden: las de base a la vista y las demás diferidas. */
export function fixedTools(model: LanguageModel): LanguageModel {
  if (typeof model === "string") return model;
  return wrapLanguageModel({
    model: model as LanguageModelV4,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        const all = (params.tools ?? []).filter((t): t is LanguageModelV4FunctionTool => t.type === "function");
        const tools = order(all);
        const last = tools.findLastIndex((t) => BASE_TOOLS.includes(t.name));
        const deferred = new Set(tools.filter((t) => !BASE_TOOLS.includes(t.name)).map((t) => t.name));
        return {
          ...params,
          tools: tools.map((t, i) => ({
            ...t,
            providerOptions: { ...t.providerOptions, anthropic: { ...t.providerOptions?.anthropic, ...(deferred.has(t.name) ? { deferLoading: true } : i === last ? CACHE.anthropic : {}) } },
          })),
          prompt: withReferences(params.prompt, deferred),
        };
      },
    },
  });
}

/**
 * Lo mismo para un proveedor que no es Claude (el plan B de un chat de Claude): solo las herramientas a la vista, sin
 * los mensajes de sistema de en medio (lo último de la persona pasa a las instrucciones) y sin las referencias.
 */
export function forOtherProvider(opts: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const visible = new Set<string>();
  let context = "";
  let changed = false;
  const lead = opts.prompt.findIndex((m) => m.role !== "system");
  const prompt: LanguageModelV4Prompt = [];
  for (const [i, m] of opts.prompt.entries()) {
    // El texto de una búsqueda vuelve a su resultado (más abajo).
    if (m.role === "system" && isSearched(m)) {
      changed = true;
      continue;
    }
    if (m.role === "system" && lead >= 0 && i > lead) {
      changed = true;
      if (m.content) context = m.content;
      for (const c of ((m.providerOptions?.anthropic as { toolChanges?: Array<{ toolName?: string }> } | undefined)?.toolChanges ?? [])) if (c.toolName) visible.add(c.toolName);
      continue;
    }
    if (m.role === "assistant") for (const p of m.content) if (p.type === "tool-call") visible.add(p.toolName);
    if (m.role === "tool") {
      const after = opts.prompt[i + 1];
      const searched =
        after?.role === "system" && isSearched(after) ? after.content : after?.role === "user" ? after.content.flatMap((p) => (p.type === "text" && isSearched(p) ? [p.text] : [])).join("\n\n") : "";
      prompt.push({
        ...m,
        content: m.content.map((p) => {
          if (p.type !== "tool-result") return p;
          const refs = p.output.type === "content" && p.output.value.some((v) => v.type === "custom");
          const named = p.output.type === "content" ? p.output.value.flatMap((v) => (v.type === "custom" ? [String((v.providerOptions?.anthropic as { toolName?: string } | undefined)?.toolName ?? "")] : [])).filter(Boolean) : [];
          const own = p.output.type === "text" ? p.output.value : p.output.type === "content" ? p.output.value.flatMap((v) => (v.type === "text" ? [v.text] : [])).join("\n") : "";
          const text = own || searched || (named.length ? `Ya puedes usar: ${named.join(", ")}.` : "");
          if (p.toolName === FIND_TOOL) for (const n of foundIn(text)) visible.add(n);
          if (!refs) return p;
          changed = true;
          return { ...p, output: { type: "text" as const, value: text } };
        }),
      });
      continue;
    }
    // El texto de una búsqueda que quedó al comienzo del mensaje de la persona ya está en el resultado.
    if (m.role === "user" && m.content.some((p) => p.type === "text" && isSearched(p))) {
      changed = true;
      prompt.push({ ...m, content: m.content.filter((p) => !(p.type === "text" && isSearched(p))) });
      continue;
    }
    prompt.push(m);
  }
  const deferred = (t: NonNullable<LanguageModelV4CallOptions["tools"]>[number]) => t.type === "function" && Boolean(t.providerOptions?.anthropic?.deferLoading);
  if (!changed && !opts.tools?.some(deferred)) return opts;
  if (context) prompt.splice(Math.max(0, prompt.findIndex((m) => m.role !== "system")), 0, { role: "system", content: context });
  return { ...opts, prompt, tools: opts.tools?.filter((t) => !deferred(t) || visible.has(t.name)) };
}
