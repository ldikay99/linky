/** Automatizaciones de la persona: las comparten la barra lateral (cuántas esperan permiso) y su panel. */
import { useCallback, useEffect, useState } from "react";
import type { AutomationsView } from "../../../../shared/work";
import { api } from "../../api";
import { useLatest } from "../../state/useLatest";
import { useLive } from "../../state/useLive";

export type Automations = ReturnType<typeof useAutomations>;

export function useAutomations() {
  const [view, setView] = useState<AutomationsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useLatest();
  const refresh = useCallback(async () => {
    try {
      await latest(api.automations(), setView);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [latest]);
  useEffect(() => void refresh(), [refresh]);
  useLive((e) => {
    if (e.tipo === "reconectado" || (e.tipo === "cambio" && e.de === "automatizaciones")) void refresh();
  });
  return { view, error, refresh, waiting: view?.automatizaciones.reduce((n, a) => n + a.esperan, 0) ?? 0 };
}
