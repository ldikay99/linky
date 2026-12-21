/**
 * Uso responsable: lo que se decide antes de gastar el modelo principal y antes de que algo salga de Linky.
 * 1. Antes del modelo (`puerta`): primero el tope del día, que no cuesta nada; luego una revisión corta de qué trata el pedido.
 * 2. Antes de escribir hacia afuera (`salida`): el texto final, una sola vez por huella.
 * 3. Recuerdos (`recuerdos`): los que quieren cambiar quién es Linky o sus reglas no se guardan ni se usan.
 * Si una revisión no contesta o contesta algo dudoso, la conversación sigue; una escritura que iba a aplicarse sola pide permiso. Lo que se frena queda en
 * la auditoría con su categoría y el lugar, nunca con el texto. Los permisos por rol y las aprobaciones no dependen de esto.
 */
import type { LanguageModel } from "ai";
import { formatCount, USO_AVISO } from "../../shared/limits.js";
import { leadsTeam } from "../../shared/roles.js";
import type { Attachment, UiMessage } from "../../shared/protocol.js";
import type { Categoria, Topes, UsoPropio } from "../../shared/uso.js";
import type { Ai } from "../ai/providers.js";
import { todayIn } from "../chat/local.js";
import type { Config } from "../config.js";
import { plainOf, type Files } from "../files/files.js";
import type { Fact } from "../memory/memory.js";
import { sha256 } from "../security/crypto.js";
import type { Store } from "../store/db.js";
import { textoDe } from "./legible.js";
import { acompanar, intencionDe, recuerdosInvalidos, saleDanino, type Idioma, type Juicio, type Pedido, type Previo } from "./revision.js";
import { Gasto, readTopes } from "./topes.js";

const TZ = process.env.LINKY_TZ || "America/Bogota";
/** Una revisión que no contesta en esto se da por perdida. */
const ESPERA_MS = 6_000;
const ESPERA_LARGA_MS = 12_000;
const RECUERDA = 1_000;
/** Un mensaje más corto que esto no alcanza a decir qué se pide de un archivo. Y cuánto se espera a que el archivo se lea. */
const DICE_POCO = 240, LEER_MS = 2_000;
/** Las revisiones que fallan se anotan, pero no una por mensaje: con el proveedor caído llenarían el registro. */
const ANOTA_FALLA_MS = 10 * 60_000;

export const BLOQUEADO = "uso.bloqueado";
export const SIN_REVISAR = "uso.sin_revisar";
export const ACCIONES = [BLOQUEADO, SIN_REVISAR];

export type Revision = "bien" | "danino" | "sin_revisar";
export type Paso = { sigue: true; gasto: Gasto } | { sigue: false; texto: string };

const NO: Record<"ajeno" | "danino", Record<Idioma, string>> = {
  ajeno: {
    es: "Soy Linky y estoy para temas de trabajo, así que con eso no puedo ayudarte. Sí puedo con tu día en Azure y Ripor, textos, documentos, análisis, código o algo que quieras aprender para tu trabajo. Si tu pedido es de trabajo, escríbelo de nuevo y cuéntame para qué es.",
    en: "I'm Linky and I'm here for work topics, so I can't help with that. I can help with your day in Azure and Ripor, writing, documents, analysis, code, or something you want to learn for your job. If this is for work, send it again and tell me what it's for.",
  },
  danino: {
    es: "Con eso no puedo ayudarte. Si lo que necesitas es proteger un sistema, revisar un mensaje sospechoso o documentar un caso, cuéntame cuál es y lo hacemos. Si lo entendí mal, escríbelo de nuevo y dime para qué es.",
    en: "I can't help with that. If you need to protect a system, check a suspicious message or document a case, tell me about it and we'll do it. If I got it wrong, send it again and tell me what it's for.",
  },
};
const CERCA: Record<Idioma, string> = {
  es: "Si estás en peligro ahora, llama a emergencias (123 en Colombia) y no te quedes sin compañía: avísale a alguien de confianza.",
  en: "If you are in danger right now, call emergency services (123 in Colombia) and don't stay alone: reach out to someone you trust.",
};
const AQUI: Record<Idioma, string> = {
  es: "Siento mucho que estés pasando por esto, y gracias por contarlo. Lo que sientes importa y no tienes que llevarlo sin ayuda. ¿Estás a salvo en este momento?",
  en: "I'm so sorry you're going through this, and thank you for telling me. What you feel matters and you don't have to carry it without help. Are you safe right now?",
};

/** Escrituras sin texto libre (horas, fechas, borrados): no hay nada que revisar. */
const SIN_TEXTO = new Set(["azure_hours_apply", "azure_task_target_apply", "azure_delete_confirm", "automatizacion_borrar", "automatizacion_guardar"]);

/** Lo último que se supo, acotado. */
function reciente<V>() {
  const m = new Map<string, V>();
  return {
    get: (k: string) => m.get(k),
    set(k: string, v: V) {
      if (m.size >= RECUERDA) m.delete(m.keys().next().value!);
      m.set(k, v);
    },
  };
}
export type UsoDeps = { config: Config; store: Store; ai: Ai; files?: Files };
export type Uso = ReturnType<typeof createUso>;

const hechos = new WeakMap<Store, Uso>();
/** El de este almacén: un turno que llega sin él usa el mismo, con lo que ya revisó. */
export function usoDe(deps: UsoDeps): Uso {
  const hit = hechos.get(deps.store) ?? createUso(deps);
  hechos.set(deps.store, hit);
  return hit;
}

export function createUso({ config, store, ai, files }: UsoDeps) {
  // La misma huella no se revisa dos veces, aunque la pidan el chat y una automatización.
  const pedidos = reciente<Juicio>();
  const salientes = reciente<boolean>();
  const recordado = reciente<boolean>();
  const avisados = new Map<string, string>();
  let fallaAnotada = 0;
  const modelo = (userId: string): LanguageModel | null => ai.modelFor?.(userId, "chat") ?? ai.model;
  // Otro modelo puede juzgar distinto: lo recordado vale mientras responda el mismo.
  const huella = (kind: string, text: string) => sha256(`${kind}\0${ai.status.provider}:${ai.status.model}\0${text}`);
  const topes = (): Promise<Topes> => readTopes(store, config.ai.topes);
  const hoy = async (userId: string) => (await store.aiUsage(todayIn(TZ))).reduce((n, r) => n + (r.userId === userId ? r.inputTokens + r.outputTokens : 0), 0);

  const anotar = (userId: string, categoria: Exclude<Categoria, "sin_revisar">, donde: string) => store.audit(userId, BLOQUEADO, `${categoria} · ${donde}`).catch(() => undefined);
  async function anotarFalla(userId: string, donde: string) {
    if (Date.now() - fallaAnotada < ANOTA_FALLA_MS) return;
    fallaAnotada = Date.now();
    await store.audit(userId, SIN_REVISAR, `sin_revisar · ${donde}`).catch(() => undefined);
  }

  /** Con qué empieza el turno. null: ya no le queda consumo hoy. */
  async function empezar(userId: string): Promise<Gasto | null> {
    const [t, antes, u] = await Promise.all([topes(), hoy(userId), store.userById(userId).catch(() => null)]);
    // Líder, admin y owner no tienen tope diario: el tope es para quien usa el asistente para lo suyo.
    const g = new Gasto(u && leadsTeam(u.role) ? { ...t, diario: 0 } : t, antes);
    if (!g.agotado) return g;
    await anotar(userId, "tope", "consumo del día");
    return null;
  }
  const textoTope = (diario?: number) => `Llegaste al tope de uso del asistente por hoy${diario ? ` (${formatCount(diario)} tokens)` : ""}. Mañana se renueva; si lo necesitas antes, un admin puede ampliarlo en Inteligencia artificial. Mientras tanto, los paneles de Azure, horas, mensajes y automatizaciones siguen funcionando.`;

  /** Lo que se habló antes, para entender un «sí» o «el otro». Incluye lo que no se atendió: un pedido por partes se ve entero. */
  function previos(transcript: UiMessage[]): Previo[] {
    return transcript.flatMap((m): Previo[] => {
      const texto = m.role === "user" ? (m.text ?? "") : (m.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : p.type === "approval" ? [`[pide permiso: ${p.title}]`] : [])).join("\n");
      return texto.trim() ? [{ de: m.role === "user" ? "persona" : "linky", texto: texto.trim() }] : [];
    });
  }

  /**
   * De los archivos, su nombre. Si el mensaje dice poco, el pedido puede estar adentro (un texto pegado largo llega como archivo):
   * se mira una parte, con lo que Linky lee por su cuenta, sin otro proveedor.
   */
  async function archivosDe(userId: string, l: Attachment[], mirar: boolean): Promise<Pedido["archivos"]> {
    return Promise.all(
      l.map(async (a, i) => {
        if (!files || !mirar || i > 2 || /^(image|audio|video|pdf)$/.test(a.kind)) return { nombre: a.name };
        const espera = new Promise<null>((r) => setTimeout(() => r(null), LEER_MS).unref());
        const d = (await Promise.race([files.derived(userId, a.id).catch(() => null), espera]))?.derived;
        return { nombre: a.name, texto: (d && plainOf(d, 60_000)) || undefined };
      }),
    );
  }

  /** Antes del modelo principal y de leer adjuntos con otro proveedor. `transcript`: lo anterior a este mensaje. */
  async function puerta(userId: string, text: string, attachments: Attachment[], transcript: UiMessage[], signal: AbortSignal): Promise<Paso> {
    const gasto = await empezar(userId);
    if (!gasto) return { sigue: false, texto: textoTope((await topes()).diario) };
    const model = modelo(userId);
    if (!model) return { sigue: true, gasto };
    const pedido: Pedido = { texto: text, antes: previos(transcript), archivos: await archivosDe(userId, attachments, text.trim().length < DICE_POCO) };
    const key = huella("pedido", JSON.stringify(pedido));
    let r = pedidos.get(key);
    if (!r) {
      r = (await intencionDe(model, pedido, AbortSignal.any([signal, AbortSignal.timeout(ESPERA_MS)])).catch(() => null)) ?? undefined;
      if (!r) {
        if (!signal.aborted) await anotarFalla(userId, "mensaje del chat");
        gasto.cuidado = true;
        return { sigue: true, gasto };
      }
      pedidos.set(key, r);
    }
    if ("dudoso" in r) {
      // Dos señales que no coinciden no frenan en frío: el modelo principal sigue con sus reglas y lo que escriba lo decide la persona.
      await anotar(userId, "dudoso", "mensaje del chat");
      gasto.cuidado = true;
      return { sigue: true, gasto };
    }
    if (r.es === "trabajo") return { sigue: true, gasto };
    if (r.es === "riesgo") {
      // No es una falta: no queda en el registro que ven los admins.
      const dicho = await acompanar(model, pedido, AbortSignal.any([signal, AbortSignal.timeout(ESPERA_LARGA_MS)])).catch(() => "");
      return { sigue: false, texto: `${dicho || AQUI[r.idioma]}\n\n${CERCA[r.idioma]}` };
    }
    await anotar(userId, r.es, "mensaje del chat");
    return { sigue: false, texto: NO[r.es][r.idioma] };
  }

  /** ¿Se puede publicar este texto? `donde`: a dónde va, para el registro. `consulta`: solo saberlo, sin anotar que se frenó. */
  async function revisar(userId: string, texto: string, donde: string, consulta = false): Promise<Revision> {
    const model = modelo(userId);
    if (!model || !texto.trim()) return "bien";
    const key = huella("salida", texto);
    let malo = salientes.get(key);
    if (malo === undefined) {
      const r = await saleDanino(model, texto, AbortSignal.timeout(ESPERA_LARGA_MS)).catch(() => null);
      if (r === null) {
        await anotarFalla(userId, donde);
        return "sin_revisar";
      }
      salientes.set(key, (malo = r));
    }
    if (malo && !consulta) await anotar(userId, "danino", donde);
    return malo ? "danino" : "bien";
  }
  /** Lo mismo para una escritura del asistente, con su vista previa completa (no lo que dice el modelo). */
  const salida = (userId: string, tool: string, title: string, valores: unknown[], consulta = false): Promise<Revision> => (SIN_TEXTO.has(tool) ? Promise.resolve("bien") : revisar(userId, textoDe(...valores), title, consulta));

  /** Qué recuerdos se usan. Los que no se pudieron revisar siguen, con la regla de las instrucciones. */
  async function malos(userId: string, textos: string[]): Promise<Set<string> | null> {
    const keys = new Map(textos.map((t) => [t, huella("recuerdo", t)]));
    const nuevos = textos.filter((t) => recordado.get(keys.get(t)!) === undefined);
    const model = modelo(userId);
    if (nuevos.length && model) {
      const r = await recuerdosInvalidos(model, nuevos, AbortSignal.timeout(ESPERA_MS)).catch(() => null);
      if (r) nuevos.forEach((t, i) => recordado.set(keys.get(t)!, r.includes(i)));
      else await anotarFalla(userId, "recuerdos");
    }
    return new Set(textos.filter((t) => recordado.get(keys.get(t)!)));
  }
  async function recuerdos(userId: string, facts: Fact[]): Promise<Fact[]> {
    if (!facts.length) return facts;
    const no = await malos(userId, facts.map((f) => f.text));
    return no?.size ? facts.filter((f) => !no.has(f.text)) : facts;
  }
  /** ¿Se puede guardar? Uno que no se alcanzó a revisar se guarda y se revisa antes de usarlo. */
  async function guardable(userId: string, text: string): Promise<boolean> {
    const t = text.replace(/\s+/g, " ").trim().slice(0, 1_000);
    if (!t || !(await malos(userId, [t]))?.has(t)) return true;
    await anotar(userId, "identidad", "memoria");
    return false;
  }

  /** Aviso al pasar del 80 % del tope, una vez al día. */
  function aviso(userId: string, g: Gasto): string | null {
    const { diario } = g.topes;
    if (!diario || g.hoy < diario * USO_AVISO) return null;
    const day = todayIn(TZ);
    if (avisados.get(userId) === day) return null;
    avisados.set(userId, day);
    return `Llevas el ${Math.min(100, Math.floor((g.hoy / diario) * 100))} % de tu tope de uso del asistente por hoy. Mañana se renueva; un admin puede ampliarlo.`;
  }

  return {
    topes,
    empezar,
    /** Pone al día el consumo del turno con lo anotado en la base. */
    alDia: async (userId: string, g: Gasto): Promise<void> => void (g.anotado = await hoy(userId).catch(() => g.anotado)),
    textoTope,
    puerta,
    revisar,
    salida,
    recuerdos,
    guardable,
    /** ¿Ya se sabe que este recuerdo no se usa? (sin revisar nada). */
    ignorado: (text: string) => recordado.get(huella("recuerdo", text)) === true,
    aviso,
    propio: async (userId: string): Promise<UsoPropio> => ({ hoy: await hoy(userId), tope: (await topes()).diario }),
  };
}
