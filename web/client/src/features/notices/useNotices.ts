/** Avisos de la persona: la lista, lo que falta por leer y cómo sale cada uno nuevo (tarjeta, notificación y sonido). */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Notice, NoticeLink, NoticesView } from "../../../../shared/work";
import { api } from "../../api";
import { useLatest } from "../../state/useLatest";
import { useLive } from "../../state/useLive";
import { useToast, useToaster } from "../../ui/primitives";
import { askPermission, claim, permission, playSound, prepareSound, readPrefs, systemNotice, watching, writePrefs, type NotifyPrefs, type Permission } from "./notify";

/** Los de un mensaje y el de prueba no se guardan: el mensaje ya queda sin leer en su chat. */
const kept = (n: Notice) => n.clase !== "mensaje" && n.enlace !== null;

/** Título y texto; uno que repite lo mismo lo dice una vez. */
export const saying = (n: Notice): [string, string] => (n.titulo.trim() === n.texto.trim() ? ["Recordatorio", n.texto] : [n.titulo, n.texto]);

/**
 * Un aviso que dice lo mismo que otro ya en pantalla lo renueva (y en el sistema reemplaza la notificación anterior en
 * vez de apilarla): los mensajes, uno por persona; lo que espera permiso, uno por ejecución; lo demás, por su texto.
 */
export const noticeKey = (n: Notice): string =>
  n.enlace?.tipo === "mensajes" ? `aviso:mensajes:${n.enlace.persona}` : n.ejecucion ? `aviso:permiso:${n.ejecucion}` : `aviso:${n.clase}:${n.titulo}:${n.texto}`;

export type Notices = ReturnType<typeof useNotices>;

/** `inView`: la persona ya tiene a la vista lo que dice el aviso (p. ej. ese chat abierto). */
export function useNotices(onOpen: (link: NoticeLink) => void, inView: (n: Notice) => boolean) {
  const [view, setView] = useState<NoticesView | null>(null);
  const [prefs, setPrefs] = useState<NotifyPrefs>(readPrefs);
  const [allowed, setAllowed] = useState<Permission>(permission);
  const toast = useToast();
  const { dismiss } = useToaster();
  /** Quien muestra el aviso en pantalla (NoticeToasts). */
  const shows = useRef(new Set<(n: Notice) => void>());
  const testing = useRef(0);
  const now = useRef({ prefs, onOpen, inView });
  now.current = { prefs, onOpen, inView };

  const latest = useLatest();
  const refresh = useCallback(async () => {
    try {
      await latest(api.notices(), setView);
    } catch {
      /* sin conexión: se conserva lo último que se vio */
    }
  }, [latest]);
  useEffect(() => void refresh(), [refresh]);
  useEffect(prepareSound, []);

  const read = useCallback(async (ids?: string[]) => {
    setView((v) => {
      if (!v) return v;
      const avisos = v.avisos.map((a) => (!ids || ids.includes(a.id) ? { ...a, leido: true } : a));
      return { avisos, sinLeer: ids ? Math.max(0, v.sinLeer - v.avisos.filter((a) => !a.leido && ids.includes(a.id)).length) : 0 };
    });
    await latest(api.readNotices(ids), setView).catch(() => undefined);
  }, [latest]);

  const openNotice = useCallback(
    (n: Notice) => {
      dismiss(noticeKey(n));
      if (!n.leido && kept(n)) void read([n.id]);
      if (n.enlace) now.current.onOpen(n.enlace);
    },
    [read, dismiss],
  );

  /** Lo que espera permiso se decide desde el mismo aviso: un clic y queda aplicado (o descartado). */
  const decide = useCallback(
    async (n: Notice, decision: "aplicar" | "descartar") => {
      dismiss(noticeKey(n));
      const done = await api.decideRun(n.ejecucion!, decision);
      await read([n.id]);
      return done;
    },
    [read, dismiss],
  );

  const arrive = useCallback(
    async (n: Notice) => {
      if (kept(n)) setView((v) => (v && !v.avisos.some((a) => a.id === n.id) ? { avisos: [n, ...v.avisos], sinLeer: v.sinLeer + 1 } : v));
      const mine = Date.now() < testing.current;
      const here = watching();
      if (!(await claim(n.id, here || mine))) return;
      const { prefs: p, inView: seen } = now.current;
      // Lo que ya tiene delante queda leído, sin avisarle.
      if (here && !mine && seen(n)) return void (kept(n) && read([n.id]));
      if (p.sound) playSound();
      // En pantalla o en el sistema, no en los dos (salvo la prueba, que muestra ambos).
      if (here) for (const show of shows.current) show(n);
      if ((!here || mine) && p.browser) systemNotice(noticeKey(n), ...saying(n), () => openNotice(n));
    },
    [openNotice, read],
  );

  useLive((e) => {
    if (e.tipo === "aviso") void arrive(e.aviso);
    else if (e.tipo === "reconectado" || (e.tipo === "cambio" && e.de === "avisos")) void refresh();
  });

  const unread = view?.sinLeer ?? 0;
  /** Sin contar los que llevan a un chat: esos ya cuentan como mensajes. */
  const apart = view?.avisos.filter((a) => !a.leido && a.enlace?.tipo !== "mensajes").length ?? 0;

  const change = useCallback((patch: Partial<NotifyPrefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      writePrefs(next);
      return next;
    });
  }, []);

  const enable = useCallback(async () => {
    const r = await askPermission();
    setAllowed(r);
    change({ browser: r === "granted", offered: true });
    return r;
  }, [change]);

  const test = useCallback(async () => {
    testing.current = Date.now() + 10_000;
    setAllowed(permission());
    try {
      await api.testNotice();
    } catch (e) {
      toast("error", (e as Error).message);
    }
  }, [toast]);

  const onArrive = useCallback((show: (n: Notice) => void) => {
    shows.current.add(show);
    return () => void shows.current.delete(show);
  }, []);

  return { view, unread, apart, refresh, read, openNotice, decide, onArrive, prefs, change, allowed, enable, test, recheck: useCallback(() => setAllowed(permission()), []) };
}
