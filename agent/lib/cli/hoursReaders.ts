/**
 * Lectores de horas por día de Azure, con la conexión de la persona: los comparten `reminders` y `ripor month`, para que
 * los dos digan lo mismo de lo que falta en Azure.
 */
import { readCompletedHours } from "../azure/activity.js";
import { loadAzureOrgs } from "../azure/orgs.js";
import type { HoursReader } from "../reminders/collect.js";
import { resolveAzureAccess } from "./azureCmd.js";

/** Horas completadas por día en todas las organizaciones conectadas (la jornada es del día completo: se suman). `null`: sin Azure conectado. */
export async function azureHoursReader(dataDir?: string): Promise<HoursReader> {
  const orgs = (await loadAzureOrgs(dataDir)).orgs;
  if (!orgs.length) return null;
  return async (days) => {
    const accesses = await Promise.all(orgs.map((o) => resolveAzureAccess({ org: o.organizationUrl, dataDir })));
    const perOrg = await Promise.all(accesses.map((acc) => readCompletedHours({ organizationUrl: acc.organizationUrl, auth: acc.auth, days })));
    return Object.fromEntries(days.map((d) => [d, perOrg.reduce((s, h) => s + (h[d] ?? 0), 0)]));
  };
}
