/**
 * Cuánto texto cabe en una llamada según el modelo. Los modelos de hoy leen cerca de un millón de tokens; de los que leen menos,
 * unos se saben y los demás se aprenden: si el proveedor rechaza una llamada por larga, desde ahí se le manda menos.
 */
const CHARS_PER_TOKEN = 3;
const SMALL: Array<[RegExp, number]> = [
  [/claude-(haiku-4|sonnet-4-5|opus-4-[015]|3)/, 200_000],
  [/gpt-4o|gpt-4-turbo/, 128_000],
  [/gpt-5(?!\.[4-9])/, 400_000],
];
const learned = new Map<string, number>();
const FLOOR = 60_000;

/** Caracteres que admite el modelo, con lugar para su respuesta. Infinity: no se le conoce un límite menor. */
export function windowChars(modelId: string): number {
  const known = SMALL.find(([re]) => re.test(modelId))?.[1];
  return Math.min(known ? Math.floor(known * CHARS_PER_TOKEN * 0.75) : Infinity, learned.get(modelId) ?? Infinity);
}

/** El proveedor rechazó la llamada porque la conversación no le cabe. */
export function isOverflow(e: unknown): boolean {
  const x = e as { statusCode?: number; message?: string; responseBody?: unknown; lastError?: unknown };
  if (x?.lastError) return isOverflow(x.lastError);
  if (![400, 413, 422].includes(x?.statusCode ?? 0)) return false;
  return /context.{0,20}(length|window|limit)|prompt is too long|input (is )?too long|token count.{0,60}exceeds|maximum.{0,30}tokens|too many (input )?tokens|request too large/i.test(`${x.message ?? ""} ${String(x.responseBody ?? "")}`);
}

/** Lo que se mandó no cupo: la próxima va con bastante menos. false: ya no se puede bajar más. */
export function shrink(modelId: string, sent: number): boolean {
  const next = Math.floor(Math.min(sent, windowChars(modelId)) * 0.6);
  if (next < FLOOR) return false;
  learned.set(modelId, next);
  return true;
}
