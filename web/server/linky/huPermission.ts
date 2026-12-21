/**
 * «Puedo crear HU» por persona y por proyecto de Azure (ver agent/lib/azure/huPermission.ts y docs/ROLES-Y-PERMISOS.md).
 *
 * - La persona lo activa ella misma (web, chat): Linky lo comprueba en Azure con su token sin crear nada y, si Azure lo
 *   permite, queda `activo`. Si no, se dice por qué y se ofrece pedírsela al líder.
 * - Su líder (solo a su equipo) o un admin se lo activan o se lo quitan: con la misma comprobación con el token de esa
 *   persona; si aún no tiene Azure conectado, queda `pendiente` y se comprueba al conectarlo.
 * - Si Azure luego niega crear una HU ahí, el CLI lo dice en su salida (`permisoHuRetirado`) y se quita (`revokeDenied`).
 * Es configuración de Linky: nada de esto escribe en Azure. Llega al CLI en LINKY_ACCESS (`huProjects`, solo los activos).
 */
import { orgId } from "../../../agent/lib/azure/scope.js";
import { isAdmin, roleCan } from "../../shared/roles.js";
import type { HuGrant, Store, UserRow } from "../store/db.js";
import { teamOf } from "./access.js";
import { cliError } from "./cliError.js";
import { cli, type Workspace } from "./workspace.js";

export type HuPlaceAsk = { org?: string; proyecto?: string };
/** Lo que respondió Azure al comprobar (o por qué no se pudo comprobar). */
export type HuCheckView = { puede: boolean; motivo: string; detalle: string; organizacion?: string; proyecto?: string; campos?: string[] };
export type HuChange = { estado: "activo" | "pendiente" | "no"; comprobacion?: HuCheckView; mensaje: string; proyectos: HuGrant[] };

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
export const sameGrant = (g: { org: string; proyecto: string }, p: { org?: string; proyecto?: string }) =>
  norm(g.proyecto) === norm(p.proyecto ?? "") && (!p.org || !g.org || orgId(g.org) === orgId(p.org));

/** ¿Crea HU ahí? Por su rol, o con «Puedo crear HU» activo en ese proyecto (sin proyecto: en alguno). */
export function createsHu(user: Pick<UserRow, "role" | "huProjects">, place?: HuPlaceAsk): boolean {
  if (roleCan(user.role).createHu) return true;
  const active = (user.huProjects ?? []).filter((g) => g.estado === "activo");
  return place?.proyecto ? active.some((g) => sameGrant(g, place)) : active.length > 0;
}

/** Sin Azure conectado (o sin organización ni proyecto que comprobar): se deja pendiente si lo activó otra persona. */
const NO_AZURE = /Falta organización Azure|Sin acceso a|azure connect|Falta el proyecto|Indica el proyecto/i;

/** Comprueba en Azure con el token de la persona dueña del espacio, sin crear nada. */
export async function checkHu(ws: Workspace, place: HuPlaceAsk): Promise<HuCheckView & { sinAzure?: boolean }> {
  const args = ["azure", "hu-permission", "--check", ...(place.org ? [`--org=${place.org}`] : []), ...(place.proyecto ? [`--project=${place.proyecto}`] : [])];
  const r = await cli(ws, args, { timeoutMs: 90_000 });
  const j = r.json as (HuCheckView & { puede?: boolean }) | null;
  if (r.ok && j && typeof j.puede === "boolean") return j;
  const why = cliError(r.text);
  return { puede: false, motivo: NO_AZURE.test(r.text) ? "sin_azure" : "error", detalle: why, sinAzure: NO_AZURE.test(r.text) };
}

const upsert = (list: HuGrant[], g: HuGrant) => [...list.filter((x) => !sameGrant(x, g)), g];

/** Quién puede cambiárselo a quién: la persona a sí misma; su líder (si la tiene a cargo) o un admin. */
export async function mayManage(store: Pick<Store, "userById" | "listUsers">, actor: UserRow, target: UserRow): Promise<boolean> {
  if (actor.id === target.id) return true;
  if (target.disabledAt) return false;
  if (isAdmin(actor)) return target.role !== "owner" || actor.role === "owner";
  return (await teamOf(store, actor)).some((u) => u.id === target.id);
}

/**
 * Activa «Puedo crear HU» de `target` en ese proyecto. Lo comprueba en Azure con el token de `target`: si Azure lo permite,
 * queda activo; si no, no se activa (y si lo tenía ahí, se quita). Sin Azure conectado: pendiente si lo pidió su líder o
 * un admin; si lo pidió la persona, se le dice que conecte Azure.
 */
export async function activateHu(store: Store, ws: Workspace, actor: UserRow, target: UserRow, place: HuPlaceAsk): Promise<HuChange> {
  const fresh = (await store.userById(target.id)) ?? target;
  const check = await checkHu(ws, place);
  const at = Date.now();
  let list = fresh.huProjects ?? [];
  let estado: HuChange["estado"] = "no";
  let mensaje: string;
  if (check.puede) {
    list = upsert(list, { org: check.organizacion ?? place.org ?? "", proyecto: check.proyecto ?? place.proyecto ?? "", estado: "activo", por: actor.id, at });
    estado = "activo";
    mensaje = `Activo: en «${check.proyecto}» ${actor.id === target.id ? "creas, clonas y refinas tus HU" : `${target.name} crea, clona y refina sus HU`} sin pasar por el líder, siempre con vista previa y aprobación. Azure lo permitió y no se creó nada.`;
  } else if (check.sinAzure && actor.id !== target.id && place.proyecto) {
    list = upsert(list, { org: place.org ?? "", proyecto: place.proyecto, estado: "pendiente", por: actor.id, at });
    estado = "pendiente";
    mensaje = `Pendiente de comprobar: ${target.name} aún no tiene Azure conectado. Linky lo comprueba cuando lo conecte.`;
  } else {
    if (check.proyecto) list = list.filter((g) => !sameGrant(g, { org: check.organizacion, proyecto: check.proyecto }));
    mensaje = check.sinAzure || actor.id !== target.id ? `No se activó: ${check.detalle}` : `No se activó: ${check.detalle} Puedes pedírsela al líder.`;
  }
  if (list !== fresh.huProjects) await store.updateUser(target.id, { huProjects: list });
  await store.audit(actor.id, "azure.hu-permission.on", `${actor.id === target.id ? "propio" : `de ${target.id}`}: ${estado}${check.motivo ? ` (${check.motivo})` : ""}`);
  return { estado, comprobacion: check, mensaje, proyectos: list };
}

/** Quita «Puedo crear HU» en ese proyecto (sin proyecto: en todos). No toca Azure. */
export async function deactivateHu(store: Store, actor: UserRow, target: UserRow, place: HuPlaceAsk): Promise<HuChange> {
  const fresh = (await store.userById(target.id)) ?? target;
  const before = fresh.huProjects ?? [];
  const list = place.proyecto ? before.filter((g) => !sameGrant(g, place)) : [];
  await store.updateUser(target.id, { huProjects: list });
  await store.audit(actor.id, "azure.hu-permission.off", actor.id === target.id ? "propio" : `de ${target.id}`);
  const where = place.proyecto ? `en «${place.proyecto}»` : "en todos los proyectos";
  return {
    estado: "no",
    proyectos: list,
    mensaje: list.length < before.length ? `Quitado ${where}: las HU ${actor.id === target.id ? "vuelven a pedirse" : `de ${target.name} vuelven a pedirse`} al líder.` : `No estaba activo ${where}.`,
  };
}

/** Al conectar Azure: lo que su líder o un admin dejó pendiente se comprueba ya. */
export async function checkPending(store: Store, ws: Workspace, user: UserRow): Promise<void> {
  const fresh = (await store.userById(user.id)) ?? user;
  for (const g of (fresh.huProjects ?? []).filter((x) => x.estado === "pendiente")) {
    const check = await checkHu(ws, { org: g.org || undefined, proyecto: g.proyecto });
    if (check.sinAzure) continue;
    const now = (await store.userById(user.id))?.huProjects ?? [];
    const rest = now.filter((x) => !sameGrant(x, g));
    await store.updateUser(user.id, { huProjects: check.puede ? [...rest, { ...g, org: check.organizacion ?? g.org, proyecto: check.proyecto ?? g.proyecto, estado: "activo", at: Date.now() }] : rest });
    await store.audit(user.id, "azure.hu-permission.pending", check.puede ? "activo" : `no (${check.motivo})`);
  }
}

/** Azure negó crear una HU: se quita el permiso de ese proyecto (lo llama el CLI con `permisoHuRetirado`). */
export async function revokeDenied(store: Pick<Store, "userById" | "updateUser" | "audit">, userId: string, place: { org: string; proyecto: string }): Promise<boolean> {
  const u = await store.userById(userId);
  const list = u?.huProjects ?? [];
  const rest = list.filter((g) => !sameGrant(g, place));
  if (!u || rest.length === list.length) return false;
  await store.updateUser(userId, { huProjects: rest });
  await store.audit(userId, "azure.hu-permission.denied", place.proyecto);
  return true;
}

/** Lo que el CLI dejó en su salida cuando Azure negó crear una HU. */
export function deniedIn(text: string): { org: string; proyecto: string } | null {
  const m = /"permisoHuRetirado"\s*:\s*\{\s*"organizacion"\s*:\s*"([^"]+)"\s*,\s*"proyecto"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(text);
  return m ? { org: m[1], proyecto: JSON.parse(`"${m[2]}"`) as string } : null;
}
