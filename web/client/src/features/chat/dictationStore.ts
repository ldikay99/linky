/**
 * El dictado que sigue pendiente aunque su cuadro ya no esté en pantalla (la persona cambió de chat, abrió otra página o su
 * sesión venció): espera aquí, en memoria, y vuelve al chat donde se dijo. Nada se guarda en disco: cerrar la pestaña lo
 * borra, así que el navegador pregunta antes.
 */
import { LOGIN_EVENT, transcribe } from "../../api";
import { DictationQueue, MAX_HELD_BYTES } from "./dictationQueue";

type Parked = { owner: string; chat: string | null; before: string; after: string; queue: DictationQueue };

let parked: Parked[] = [];
let held = 0;
let locked = false;
const live = new Set<DictationQueue>();

const askBefore = (e: BeforeUnloadEvent) => e.preventDefault();
if (typeof window !== "undefined") {
  window.addEventListener("online", () => live.forEach((q) => q.kick()));
  // Sin sesión no sale nada: quien entre después puede ser otra persona.
  window.addEventListener(LOGIN_EVENT, () => {
    locked = true;
    parked.forEach((p) => p.queue.pause());
  });
}

export function newQueue(): DictationQueue {
  let mine = 0;
  const queue: DictationQueue = new DictationQueue({
    send: transcribe,
    onHold: (delta) => {
      mine += delta;
      held += delta;
      if (mine > 0) live.add(queue);
      else live.delete(queue);
      if (held > 0) window.addEventListener("beforeunload", askBefore);
      else window.removeEventListener("beforeunload", askBefore);
    },
  });
  return queue;
}

/** ¿Ya no cabe más audio en espera? */
export const heldFull = () => held >= MAX_HELD_BYTES;
export const sessionLost = () => locked;

/** Entró una persona: lo de cualquier otra se borra y lo suyo sigue. */
export function openDictations(owner: string) {
  locked = false;
  parked.filter((p) => p.owner !== owner).forEach((p) => p.queue.close());
  parked = parked.filter((p) => p.owner === owner);
  parked.forEach((p) => p.queue.resume());
}

export function parkDictation(p: Parked) {
  parked.push(p);
  if (locked) p.queue.pause();
}

export function takeDictation(chat: string | null): Parked | null {
  const p = parked.find((x) => x.chat === chat);
  if (p) parked = parked.filter((x) => x !== p);
  return p ?? null;
}

/** Se borró ese chat (o todos): lo que esperaba por él también. */
export function forgetDictations(chat?: string) {
  const gone = parked.filter((p) => chat === undefined || p.chat === chat);
  parked = parked.filter((p) => !gone.includes(p));
  gone.forEach((p) => p.queue.close());
}
