/**
 * Filas cifradas que no abren con la clave maestra actual (otra clave o un dato dañado). Una sola fila así no tumba una
 * lista: las lecturas la saltan (o, si se pidió esa sola, responden que no está) y el registro lo dice una vez por fila,
 * con el conteo de su tabla y sin datos. Para listarlas o borrarlas: `npm run web:mantenimiento -- ilegibles`.
 */
import { UnreadableError } from "../security/crypto.js";

export type UnreadableNote = { tabla: string; nuevas: number; total: number };
type Row = Record<string, unknown>;

const DEFAULT_NOTE = (n: UnreadableNote) =>
  process.stderr.write(`Linky web: ${n.nuevas} fila(s) de ${n.tabla} no abren con la clave maestra actual y se omiten (${n.total} en total). Para verlas o borrarlas: npm run web:mantenimiento -- ilegibles\n`);
let report: (n: UnreadableNote) => void = DEFAULT_NOTE;
/** Por tabla, las filas ya registradas (solo su id): la misma fila no se vuelve a registrar en cada lectura. */
const seen = new Map<string, Set<string>>();
const SEEN_MAX = 100_000;

/** Dónde se registran (el servidor las manda a su log). Sin argumento, vuelve a la salida de errores. */
export function onUnreadable(fn?: (n: UnreadableNote) => void) {
  report = fn ?? DEFAULT_NOTE;
}

/** Filas ilegibles vistas en este proceso, por tabla. */
export const unreadableSeen = (): Record<string, number> => Object.fromEntries([...seen].map(([t, s]) => [t, s.size]));

/** Registra filas que no abrieron (por su id), cada una una sola vez. */
export function noteUnreadable(table: string, keys: string[]) {
  let s = seen.get(table);
  if (!s) seen.set(table, (s = new Set()));
  let fresh = 0;
  for (const k of keys) {
    if (s.has(k)) continue;
    if (s.size < SEEN_MAX) s.add(k);
    fresh++;
  }
  if (fresh) report({ tabla: table, nuevas: fresh, total: s.size });
}

const idOf = (r: unknown) => String((r as Row).id);

/** Abre cada fila; las que no abren con la clave actual se saltan y se registran. Otro error sigue siendo error. */
export function readable<R, T>(table: string, rows: R[], open: (r: R) => T, keyOf: (r: R) => string = idOf): T[] {
  const out: T[] = [];
  const bad: string[] = [];
  for (const r of rows) {
    try {
      out.push(open(r));
    } catch (e) {
      if (!(e instanceof UnreadableError)) throw e;
      bad.push(keyOf(r));
    }
  }
  if (bad.length) noteUnreadable(table, bad);
  return out;
}

/** Una fila: null si no existe o no abre con la clave actual. */
export function readableOne<R, T>(table: string, row: R | null | undefined, open: (r: R) => T, keyOf: (r: R) => string = idOf): T | null {
  return row ? (readable(table, [row], open, keyOf)[0] ?? null) : null;
}
