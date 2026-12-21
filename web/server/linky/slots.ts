/**
 * Cupo de procesos del CLI en todo el servidor. Cada herramienta es un proceso aislado por persona; sin tope, mucha gente
 * preguntando a la vez dejaría el servidor sin memoria y todos esperarían más. Cuando se libera un puesto pasa primero
 * quien menos procesos tiene corriendo: una persona con varios chats no deja esperando a las demás.
 */
import { availableParallelism, totalmem } from "node:os";

/** `maxWaitMs`: lo más que espera un puesto; si no lo consigue, no corre y falla con NoSlot (nada empezó). */
export type Slots = { run<T>(userId: string, fn: () => Promise<T>, opts?: { maxWaitMs?: number }): Promise<T>; idle(userId: string, ms: number): Promise<void>; active(): number; waiting(): number };

/** No hubo un puesto libre a tiempo: el proceso nunca empezó, así que no cambió nada. */
export class NoSlot extends Error {
  constructor() {
    super("Sin puesto libre a tiempo");
    this.name = "NoSlot";
  }
}

const MB = 1024 * 1024;
/** Lo que ocupa la web y lo que llega a ocupar cada proceso del CLI. */
const BASE_MB = 512, EACH_MB = 140;

/** Dos por núcleo y nunca más de los que caben en la memoria del contenedor: pasarse de ella lo mata con todos adentro. */
export function defaultSlots(cores = availableParallelism(), limitBytes = process.constrainedMemory(), total = totalmem()): number {
  const byCpu = Math.max(6, cores * 2);
  // Sin límite, el sistema devuelve 0, nada o un número mayor que la memoria de la máquina.
  if (!limitBytes || limitBytes >= total) return byCpu;
  return Math.max(2, Math.min(byCpu, Math.floor((limitBytes / MB - BASE_MB) / EACH_MB)));
}

/**
 * Procesos calientes a la vez, con los que esperan (ver agent/lib/mcp/warm.ts): los que esperan solo ocupan memoria. Caben los
 * que el contenedor aguante o, sin límite, hasta un cuarto de la memoria de la máquina; nunca menos que el cupo.
 */
export function defaultHosts(slots: number, limitBytes = process.constrainedMemory(), total = totalmem()): number {
  const fit = !limitBytes || limitBytes >= total ? total / 4 / MB / EACH_MB : (limitBytes / MB - BASE_MB) / EACH_MB;
  return Math.max(slots, Math.min(64, Math.floor(fit)));
}

export function createSlots(max: number = defaultSlots()): Slots {
  const running = new Map<string, number>();
  const queue: Array<{ userId: string; go: () => void }> = [];
  let total = 0;
  const count = (u: string) => running.get(u) ?? 0;

  const take = (userId: string) => {
    total++;
    running.set(userId, count(userId) + 1);
  };
  const next = () => {
    while (total < max && queue.length) {
      let best = 0;
      for (let i = 1; i < queue.length; i++) if (count(queue[i].userId) < count(queue[best].userId)) best = i;
      const [w] = queue.splice(best, 1);
      take(w.userId);
      w.go();
    }
  };
  const free = (userId: string) => {
    total--;
    const left = count(userId) - 1;
    if (left > 0) running.set(userId, left);
    else running.delete(userId);
    next();
  };

  return {
    async run(userId, fn, opts = {}) {
      if (total < max && !queue.length) take(userId);
      else {
        await new Promise<void>((go, fail) => {
          const w = { userId, go: () => (clearTimeout(timer), go()) };
          // Esperar cuenta dentro del tiempo de quien pide: pasado el suyo, sale de la fila sin haber empezado.
          const timer = opts.maxWaitMs === undefined ? undefined : setTimeout(() => {
            const i = queue.indexOf(w);
            if (i >= 0) queue.splice(i, 1);
            fail(new NoSlot());
          }, Math.max(0, opts.maxWaitMs));
          queue.push(w);
        });
      }
      try {
        return await fn();
      } finally {
        free(userId);
      }
    },
    /** Espera a que la persona no tenga procesos corriendo ni en espera (para borrar su espacio). */
    async idle(userId, ms) {
      const end = Date.now() + ms;
      while ((count(userId) || queue.some((w) => w.userId === userId)) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    },
    active: () => total,
    waiting: () => queue.length,
  };
}
