/**
 * Turnos del chat en curso. Cada turno corre en el servidor y no depende de la pestaña que lo pidió: cerrarla, recargar
 * o cambiar de chat solo deja de mirarlo. Quien vuelve al chat recibe la conversación como va y sigue en vivo.
 * Un turno termina solo, con Detener, al borrar su conversación o al apagar el servidor. Cada persona tiene hasta
 * LIMITS.workingChats a la vez. Viven en este proceso: si el servidor se cae, lo último guardado queda como detenido.
 */
import { LIMITS } from "../../shared/limits.js";
import { MSG } from "../../shared/messages.js";
import type { StreamEvent, UiMessage } from "../../shared/protocol.js";
import { expected } from "../errors.js";

/** Por qué se corta un turno: lo pidió la persona, se borró la conversación o se apaga el servidor. */
export type StopReason = "stop" | "deleted" | "shutdown";

export type Listener = (e: StreamEvent) => void;

/** `live` entrega la conversación en memoria apenas se carga: es la misma que el turno va modificando. */
export type RunJob = (emit: Listener, signal: AbortSignal, live: (transcript: UiMessage[]) => void) => Promise<void>;

type Job = { userId: string; abort: AbortController; listeners: Set<Listener>; transcript: UiMessage[] | null; ready: Promise<void>; ended: Promise<void> };

export type Watch = { ended: Promise<void>; leave: () => void };

const STOP_WAIT_MS = 5_000;
const ROOM_WAIT_MS = 15 * 60_000;

export function createJobs(max: number = LIMITS.workingChats) {
  const jobs = new Map<string, Job>();
  const key = (userId: string, conversationId: string) => `${userId}:${conversationId}`;
  const working = (userId: string) => [...jobs].filter(([, j]) => j.userId === userId).map(([k]) => k.slice(userId.length + 1));

  const watch = (job: Job, on: Listener): Watch => {
    job.listeners.add(on);
    return { ended: job.ended, leave: () => void job.listeners.delete(on) };
  };

  const finish = async (list: Job[], reason: StopReason) => {
    for (const j of list) j.abort.abort(reason);
    // Una escritura ya aprobada no se corta: se espera un momento y, si sigue, termina por su cuenta.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(list.map((j) => j.ended)), new Promise<void>((r) => (timer = setTimeout(r, STOP_WAIT_MS)))]);
    clearTimeout(timer);
  };

  return {
    working,
    isWorking: (userId: string, conversationId: string) => jobs.has(key(userId, conversationId)),
    /** La conversación como va, si está trabajando. */
    transcript: (userId: string, conversationId: string) => jobs.get(key(userId, conversationId))?.transcript ?? null,

    /** Lanza 409 si la conversación ya trabaja o si la persona llegó a su máximo. */
    assertRoom(userId: string, conversationId?: string) {
      if (conversationId && jobs.has(key(userId, conversationId))) throw expected(MSG.busyConversation, 409);
      if (working(userId).length >= max) throw expected(MSG.tooManyWorking(max), 409);
    },

    /** Espera un lugar entre los chats que la persona tiene trabajando (para lo que Linky lanza por su cuenta). */
    async room(userId: string, maxMs = ROOM_WAIT_MS): Promise<void> {
      const until = Date.now() + maxMs;
      while (working(userId).length >= max) {
        if (Date.now() > until) throw expected("Tenías todos tus chats ocupados y no alcanzó a correr.", 409);
        await new Promise((r) => setTimeout(r, 1_000));
      }
    },

    start(userId: string, conversationId: string, run: RunJob, on: Listener): Watch {
      this.assertRoom(userId, conversationId);
      const abort = new AbortController();
      const listeners = new Set<Listener>();
      let loaded!: () => void;
      const ready = new Promise<void>((r) => (loaded = r));
      const job: Job = { userId, abort, listeners, transcript: null, ready, ended: Promise.resolve() };
      const emit: Listener = (e) => {
        for (const l of listeners) l(e);
      };
      jobs.set(key(userId, conversationId), job);
      const w = watch(job, on);
      job.ended = Promise.resolve()
        .then(() =>
          run(emit, abort.signal, (t) => {
            job.transcript = t;
            loaded();
          }),
        )
        .catch(() => undefined) // quien lo lanza ya avisó y registró su error
        .finally(() => {
          jobs.delete(key(userId, conversationId));
          loaded();
        });
      return { ...w, ended: job.ended };
    },

    /**
     * Volver a un turno en curso: entrega la conversación como va y desde ahí cada evento, sin huecos ni repetidos (la
     * foto y la suscripción ocurren en el mismo paso). null si ya no está trabajando.
     */
    async follow(userId: string, conversationId: string, on: Listener): Promise<Watch | null> {
      const job = jobs.get(key(userId, conversationId));
      if (!job) return null;
      await job.ready;
      if (!job.transcript || jobs.get(key(userId, conversationId)) !== job) return null;
      on({ type: "snapshot", messages: job.transcript });
      return watch(job, on);
    },

    async stop(userId: string, conversationId: string, reason: StopReason = "stop"): Promise<boolean> {
      const job = jobs.get(key(userId, conversationId));
      if (!job) return false;
      await finish([job], reason);
      return true;
    },
    stopAll: (userId: string, reason: StopReason = "deleted") => finish([...jobs.values()].filter((j) => j.userId === userId), reason),
    shutdown: () => finish([...jobs.values()], "shutdown"),
  };
}

export type Jobs = ReturnType<typeof createJobs>;
