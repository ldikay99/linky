/** Personas del área y sus chats: lo comparten la barra lateral (cuántos sin leer) y el panel de mensajes. */
import { useCallback, useEffect, useState } from "react";
import type { PeopleView } from "../../../../shared/work";
import { api } from "../../api";
import { useLatest } from "../../state/useLatest";
import { useLive } from "../../state/useLive";

export type People = ReturnType<typeof usePeople>;

/** `on`: solo en el servidor del área (en el equipo de una persona no hay con quién hablar). */
export function usePeople(on: boolean) {
  const [view, setView] = useState<PeopleView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useLatest();
  const refresh = useCallback(async () => {
    if (!on) return;
    try {
      await latest(api.peopleThreads(), setView);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [on, latest]);
  useEffect(() => void refresh(), [refresh]);
  useLive((e) => {
    if (e.tipo === "mensaje" || e.tipo === "reconectado" || (e.tipo === "cambio" && e.de === "mensajes")) void refresh();
  });
  return { view, error, refresh, unread: view?.sinLeer ?? 0 };
}
