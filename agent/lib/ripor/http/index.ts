import path from "node:path";
import { linkyDataDir } from "../../security/paths.js";
import type { SecretStore } from "../../security/secretStore.js";
import { withLock } from "../../storage/fileLock.js";
import type { RiporProfile, RiporTransportOption } from "../types.js";
import { createHttpRiporAdapter } from "./adapter.js";
import { createRiporHttpClient } from "./client.js";
import { accessExpiresAt, isAuthCookieName, loadRiporSession, resolveRiporSecretStore, riporRenewing, saveRiporSession, type RiporSession } from "./session.js";

export * from "./adapter.js";
export * from "./client.js";
export * from "./devalue.js";
export * from "./reports.js";
export * from "./session.js";

/**
 * Opciones de transporte tal como las define el formulario oficial de Ripor
 * (bundle público de /u/horas, verificado 2026-11-05). label = "icono nombre", formValue = id.
 */
export const KNOWN_RIPOR_TRANSPORTS: RiporTransportOption[] = [
  { label: "🚗 Vehículo particular", formValue: "vehiculo_particular", verifiedFromUi: true },
  { label: "🏍️ Moto particular", formValue: "moto_particular", verifiedFromUi: true },
  { label: "🚌 Transporte público", formValue: "transporte_publico", verifiedFromUi: true },
  { label: "🚲 Bicicleta", formValue: "bicicleta", verifiedFromUi: true },
  { label: "🛴 Patineta eléctrica", formValue: "patineta_electrica", verifiedFromUi: true },
  { label: "🚶 Caminata", formValue: "caminata", verifiedFromUi: true },
  { label: "🚗 Carro Compartido", formValue: "carpooling", verifiedFromUi: true },
  { label: "📱 Apps de movilidad (Uber, Picap, etc.)", formValue: "apps_movilidad", verifiedFromUi: true },
  { label: "🏠 Trabajo Remoto", formValue: "trabajo_remoto", verifiedFromUi: true },
];

export async function openRiporHttp(
  profile: RiporProfile,
  opts?: { store?: SecretStore; fetchImpl?: typeof fetch; dataDir?: string },
) {
  const store = opts?.store ?? (await resolveRiporSecretStore());
  const session = await loadRiporSession(store);
  if (!session) {
    throw new Error("No hay sesión Ripor. Ejecuta: npm run linky -- ripor login (o ripor login --paste).");
  }
  let current: RiporSession = session;
  const stored = session.source !== "env";
  const client = createRiporHttpClient(
    {
      cookies: () => current.cookies,
      async onRefresh(jar) {
        // Ripor borra las cookies cuando no pudo renovar: la guardada se conserva, por si fue una falla de un momento.
        if (!Object.keys(jar).some(isAuthCookieName)) return;
        const next: RiporSession = { cookies: jar, savedAt: new Date().toISOString(), source: "refresh" };
        if (stored) {
          // Entretanto la persona la desconectó o conectó otra: esta ya no se guarda.
          const saved = await loadRiporSession(store);
          if (!saved || (saved.savedAt !== current.savedAt && saved.source !== "refresh")) return void (current = next);
          if ((accessExpiresAt(saved.cookies) ?? 0) <= (accessExpiresAt(jar) ?? Infinity)) await saveRiporSession(next, store);
        }
        current = next;
      },
      renewing: () => stored && riporRenewing(current.cookies),
      exclusive: (send) =>
        withLock(
          path.join(linkyDataDir(opts?.dataDir), "ripor-session"),
          async () => {
            // Quien esperó su turno usa los tokens que dejó el anterior.
            const saved = await loadRiporSession(store);
            if (saved && (accessExpiresAt(saved.cookies) ?? 0) > (accessExpiresAt(current.cookies) ?? 0)) current = saved;
            return send();
          },
          45_000,
        ),
    },
    opts?.fetchImpl,
  );
  return { client, adapter: createHttpRiporAdapter({ client, profile }), session: () => current };
}
