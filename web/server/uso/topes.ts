/**
 * Topes de uso: los que guardó el admin o, sin ellos, los del servidor (config.ts). Se leen en cada mensaje, así un cambio rige
 * de inmediato en todas las instancias.
 */
import { USO_TOPES } from "../../shared/limits.js";
import { TOPES, topesSchema, type Tope, type Topes } from "../../shared/uso.js";
import type { Store } from "../store/db.js";

const SETTING = "uso.topes";
/** Con qué valores por defecto se guardó. Lo guardado antes de leer un millón de tokens sube a los de ahora. */
const VERSION = 2;
const RAISED: readonly Tope[] = ["adjuntos", "paso", "diario"];

/** Releer de la caché cuesta una décima parte: así cuenta en el tope del día. */
export const cuenta = (u: { inputTokens?: number; outputTokens?: number; cachedTokens?: number }) =>
  Math.round((u.inputTokens ?? 0) - 0.9 * Math.min(u.cachedTokens ?? 0, u.inputTokens ?? 0) + (u.outputTokens ?? 0));

export async function readTopes(store: Store, base: Topes): Promise<Topes> {
  const saved = await store.platformSetting(SETTING).catch(() => null);
  if (!saved) return base;
  try {
    const raw = JSON.parse(saved) as Record<string, unknown>;
    // Uno ilegible o fuera de rango no tumba a los demás.
    return Object.fromEntries(TOPES.map((k) => { const p = topesSchema.shape[k].safeParse(raw[k]); return [k, !p.success ? base[k] : raw.version !== VERSION && RAISED.includes(k) && p.data > 0 ? Math.max(p.data, USO_TOPES[k].def) : p.data]; })) as Topes;
  } catch {
    return base;
  }
}

/** Uno solo, para quien no necesita los demás. */
export async function readTope(store: Store, k: Tope, base: number): Promise<number> {
  return (await readTopes(store, { [k]: base } as Topes))[k];
}

export const saveTopes = (store: Store, t: Topes) => store.setPlatformSetting(SETTING, JSON.stringify({ ...t, version: VERSION }));

/** Lo que lleva gastado un turno: llamadas al modelo y tokens, contra sus topes y contra el consumo del día con el que empezó. */
export class Gasto {
  llamadas = 0;
  tokens = 0;
  /** Cómo terminó la última llamada del modelo. */
  fin = "";
  /** Se paró por un tope cuando el modelo iba a seguir. */
  pendiente = false;
  /** La revisión del pedido no fue clara (dudosa o sin respuesta): lo que se escriba hacia afuera lo decide la persona. */
  cuidado = false;
  constructor(
    readonly topes: Topes,
    readonly antes: number,
  ) {}
  paso(fin: string, usage: { inputTokens?: number; outputTokens?: number; inputTokenDetails?: { cacheReadTokens?: number } } | undefined) {
    this.llamadas++;
    this.tokens += cuenta({ inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens, cachedTokens: usage?.inputTokenDetails?.cacheReadTokens });
    this.fin = fin;
  }
  get restan() {
    return this.topes.llamadas - this.llamadas;
  }
  /** Lo que ya está anotado en la base, si es más: incluye revisiones, resúmenes y lecturas con otro proveedor. */
  anotado = 0;
  get hoy() {
    return Math.max(this.antes + this.tokens, this.anotado);
  }
  /** Se llegó al consumo del día. */
  get agotado() {
    return this.topes.diario > 0 && this.hoy >= this.topes.diario;
  }
}
