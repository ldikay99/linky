/**
 * Mantiene viva la sesión de Ripor de cada persona aunque no use Linky: una vez al día, de a una persona, Ripor cambia los
 * tokens y quedan guardados. El comando ya evita carreras con los demás procesos (agent/lib/ripor/http/session.ts). Si Ripor no
 * responde se reintenta en la siguiente pasada; si la sesión venció de verdad, se avisa una vez.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { Connectors } from "../linky/connectors.js";
import { cli, type Workspace } from "../linky/workspace.js";
import type { Store } from "../store/db.js";
import type { Work } from "../work/index.js";

/** La pasada es cada media hora; a cada persona le toca una al día, a una hora distinta. */
const PASS_MS = 30 * 60_000, EVERY_MS = 24 * 3600_000, RETRY_MS = 2 * 3600_000;
const START_MS = 3 * 60_000;

export type KeepState = "viva" | "sin_sesion" | "vencida" | "sin_respuesta";

export function createKeepRipor(deps: { store: Store; workspaceFor: (u: { id: string } & Parameters<Connectors["invalidate"]>[0]) => Workspace; connectors: Connectors; notices: Pick<Work["notices"], "send">; /** Solo en un servidor para otras personas: en el equipo de una, su Linky ya la renueva al usarla. */ on: boolean }) {
  const next = new Map<string, number>();
  const told = new Set<string>();
  let timer: NodeJS.Timeout | undefined, running = false;

  async function pass(now = Date.now()): Promise<Record<string, KeepState>> {
    const out: Record<string, KeepState> = {};
    if (running) return out;
    running = true;
    try {
      for (const u of await deps.store.listUsers()) {
        // Tras un reinicio todas empiezan de nuevo, repartidas en las primeras pasadas.
        if (u.disabledAt || now < (next.get(u.id) ?? 0)) continue;
        const ws = deps.workspaceFor(u);
        if (!existsSync(path.join(ws.linkyDir, "secrets", "vault.json"))) continue;
        const r = await cli(ws, ["ripor", "session", "--renew"], { timeoutMs: 90_000 }).catch(() => null);
        const state = ((r?.json as { estado?: KeepState } | null)?.estado ?? "sin_respuesta") as KeepState;
        out[u.id] = state;
        next.set(u.id, now + (state === "sin_respuesta" ? RETRY_MS : EVERY_MS - Math.floor(Math.random() * 3 * 3600_000)));
        if (state === "viva") told.delete(u.id);
        if (state === "vencida" && !told.has(u.id)) {
          told.add(u.id);
          deps.connectors.invalidate(u, "ripor");
          await deps.store.audit(u.id, "connector.ripor.expired");
          await deps.notices.send(u.id, "recordatorio", { title: "Vuelve a conectar Ripor", text: "Tu sesión de Ripor venció y Linky no puede registrar tus horas. Se conecta en un minuto en Conectores › Ripor.", link: { tipo: "conectores" } });
        }
      }
    } finally {
      running = false;
    }
    return out;
  }

  return {
    pass,
    start() {
      if (!deps.on || timer) return;
      setTimeout(() => void pass().catch(() => undefined), START_MS).unref();
      timer = setInterval(() => void pass().catch(() => undefined), PASS_MS);
      timer.unref();
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
