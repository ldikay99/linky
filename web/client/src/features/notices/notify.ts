/**
 * Cómo avisa el navegador: notificación del sistema y un sonido corto hecho con WebAudio. Las preferencias son de cada
 * navegador. Con varias pestañas, un aviso suena y sale una sola vez: lo toma primero la que la persona está mirando.
 */
const KEY = "linky.avisos";

export type NotifyPrefs = { browser: boolean; sound: boolean; offered: boolean };
const DEFAULTS: NotifyPrefs = { browser: true, sound: true, offered: false };

export function readPrefs(): NotifyPrefs {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<NotifyPrefs>) };
  } catch {
    return DEFAULTS;
  }
}

export function writePrefs(p: NotifyPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* sin almacenamiento: vale para esta visita */
  }
}

export type Permission = NotificationPermission | "unsupported";
export const permission = (): Permission => (typeof Notification === "undefined" || !window.isSecureContext ? "unsupported" : Notification.permission);
export async function askPermission(): Promise<Permission> {
  if (permission() === "unsupported") return "unsupported";
  return Notification.requestPermission();
}

/** ¿La persona está mirando esta pestaña? */
export const watching = () => document.visibilityState === "visible" && document.hasFocus();

// ---------- sonido

let audio: AudioContext | null = null;
/** El navegador solo deja sonar después de un clic o una tecla: se prepara con el primero. */
export function prepareSound() {
  const wake = () => {
    try {
      audio ??= new AudioContext();
      void audio.resume();
    } catch {
      audio = null;
    }
  };
  window.addEventListener("pointerdown", wake, { once: true });
  window.addEventListener("keydown", wake, { once: true });
  return () => {
    window.removeEventListener("pointerdown", wake);
    window.removeEventListener("keydown", wake);
  };
}
export const canSound = () => audio?.state === "running";

/** Dos notas suaves, menos de medio segundo. */
export function playSound() {
  if (!audio || audio.state !== "running") return;
  const at = audio.currentTime;
  for (const [i, hz] of [659.25, 880].entries()) {
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    const start = at + i * 0.13;
    tone.type = "sine";
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.16, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
    tone.connect(gain).connect(audio.destination);
    tone.start(start);
    tone.stop(start + 0.32);
  }
}

// ---------- una sola pestaña por aviso

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const HOLD_MS = 5_000;

/** true en una sola pestaña: la que se mira, luego una que puede sonar, y si no, cualquiera. */
export async function claim(id: string, first: boolean): Promise<boolean> {
  if (!navigator.locks) return true;
  await sleep(first ? 0 : canSound() ? 150 : 350);
  return new Promise<boolean>((done) => {
    void navigator.locks
      .request(`linky-aviso-${id}`, { ifAvailable: true }, async (lock) => {
        done(Boolean(lock));
        if (lock) await sleep(HOLD_MS);
      })
      .catch(() => done(false));
  });
}

/** Notificación del sistema. false si el navegador no la pudo mostrar. */
export function systemNotice(id: string, title: string, text: string, onClick: () => void): boolean {
  if (permission() !== "granted") return false;
  try {
    // silent: el sonido es el de Linky, para que no suenen dos.
    const n = new Notification(title, { body: text, tag: id, icon: "/favicon.svg", silent: true });
    n.onclick = () => {
      window.focus();
      n.close();
      onClick();
    };
    return true;
  } catch {
    return false; // algunos celulares solo las permiten desde una app instalada
  }
}
