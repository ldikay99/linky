/**
 * Qué puede automatizar cada rol, dicho igual en la paleta, arriba del editor y en la tabla «Qué puede cada rol». Nada se
 * esconde sin explicación: lo que el rol (o el servidor) no permite sale con candado y su motivo. El servidor lo vuelve a
 * exigir al guardar (work/automations.ts › check).
 */
import { roleCan, type Role } from "../../../../shared/roles";
import { STEP_KINDS, type StepKind } from "../../../../shared/work";
import type { DraftWhen } from "./form";

/** Por qué un nodo no se puede usar: la etiqueta corta (en el candado) y el motivo completo. */
export type Lock = { etiqueta: string; motivo: string } | null;
/** `hu`: tiene «Puedo crear HU» activo en algún proyecto (crea y clona sus HU ahí sin pasar por el líder). */
export type AccessCtx = { role: Role; multi: boolean; ai: boolean; when: DraftWhen; steps: number; hu?: boolean };

const LEADER: Lock = { etiqueta: "Solo líder", motivo: "Lo hace quien tiene equipo: tu líder. Si lo necesitas, pídeselo con «Escribirle a alguien»." };
/** Crear o clonar HU sin el rol ni «Puedo crear HU»: el editor ofrece activarlo ahí mismo (ver HuPermission.tsx). */
export const HU_LOCK = { etiqueta: "Solo líder", motivo: "Crear o clonar HU le corresponde a tu líder: pídesela con «Escribirle a alguien». Si en Azure sí puedes crear tus HU, actívalo y Linky lo comprueba sin crear nada." };
const NO_AI: Lock = { etiqueta: "Sin IA conectada", motivo: "Necesita un proveedor de IA: lo conecta el admin en Inteligencia artificial." };

/** Si este paso se puede poner, o por qué no. */
export function stepLock(k: StepKind, c: AccessCtx): Lock {
  const can = roleCan(c.role);
  const ownHu = k === "crear_hu" || k === "clonar_hu";
  if (STEP_KINDS[k].lider && !can.teamView && !(ownHu && c.hu)) return ownHu ? HU_LOCK : LEADER;
  if (k === "mensaje" && !c.multi) return { etiqueta: "Con un equipo", motivo: "Los mensajes son entre personas del servidor del área." };
  if (k === "solicitud") {
    if (!c.multi) return { etiqueta: "Con un equipo", motivo: "Las solicitudes llegan de tu equipo en el servidor del área." };
    if (!c.ai) return NO_AI;
    if (c.when.tipo !== "chat" && c.when.tipo !== "solicitud") return { etiqueta: "Con su disparador", motivo: "Va con «Llega una solicitud» o con «Pasa algo en Google Chat»." };
    if (c.steps > 0 && c.when.tipo === "chat") return { etiqueta: "Va sola", motivo: "Atender la solicitud va sola en el flujo: responde en el hilo por su cuenta." };
  }
  if (STEP_KINDS[k].grupo === "IA" && !c.ai) return NO_AI;
  if (k === "revisar_persona" && (c.when.tipo !== "chat" || (c.when.evento ?? "respuesta") !== "respuesta")) return { etiqueta: "Con Google Chat", motivo: "Va con el disparador «Pasa algo en Google Chat» › «Responden en un hilo»." };
  if (c.when.tipo === "solicitud") return { etiqueta: "Va sola", motivo: "Con «Llega una solicitud», el flujo es atenderla: no lleva más nodos." };
  return null;
}
/** Si este disparador se puede elegir, o por qué no. */
export function triggerLock(id: string, c: AccessCtx): Lock {
  if (id !== "solicitud") return null;
  if (!roleCan(c.role).teamView) return LEADER;
  if (!c.multi) return { etiqueta: "Con un equipo", motivo: "Las solicitudes llegan de tu equipo en el servidor del área." };
  return null;
}
/** Un Si: con «Llega una solicitud» no hay ramas. */
export const ifLock = (c: AccessCtx): Lock => (c.when.tipo === "solicitud" ? { etiqueta: "Va sola", motivo: "Atender la solicitud va sola, sin «Si»." } : null);

/** Lo que dice arriba del editor: el rol y lo que puede automatizar, en dos o tres líneas. */
export const ROLE_SUMMARY: Record<Role, { rol: string; texto: string }> = {
  usuario: {
    rol: "Usuario",
    texto: "Puedes automatizar lo tuyo: tus HU y Tasks, tus hojas, tu Drive y tu correo, avisarte, publicar en Google Chat y escribirle a tu líder. Lo de tu equipo, cerrar HU y los sprints los hace tu líder: esos nodos salen con candado. Crear o clonar tus HU, si activas «Puedo crear HU» en tu proyecto.",
  },
  lider: {
    rol: "Líder",
    texto: "Puedes automatizar lo tuyo y lo de tu equipo: sus HU y Tasks, crear, clonar y cerrar HU, los sprints, la «Revisión Azure», atender solicitudes y compartir fuera del equipo.",
  },
  admin: {
    rol: "Admin",
    texto: "Puedes lo mismo que un líder, con todas las personas del área como tu equipo. Además conectas las cuentas del área, la IA y los conectores de la plataforma.",
  },
  owner: {
    rol: "Dueño",
    texto: "Puedes lo mismo que un admin (instalaste Linky en este equipo): lo tuyo, lo de todas las personas, las cuentas del área, la IA y los conectores.",
  },
};

/** La tabla «Qué puede cada rol»: cada fila con lo que puede un usuario, un líder y un admin o dueño. */
export const ROLE_TABLE: Array<{ que: string; usuario: string; lider: string; admin: string }> = [
  { que: "Sus HU y Tasks: estado, entregar, fechas, comentar, etiquetas, Tasks bajo su HU", usuario: "Sí", lider: "Sí", admin: "Sí" },
  { que: "Sus hojas, su Drive y su correo (con el adjunto que arma Linky)", usuario: "Sí", lider: "Sí", admin: "Sí" },
  { que: "Avisarse, escribirle a su líder y publicar en Google Chat", usuario: "Sí", lider: "Sí", admin: "Sí" },
  { que: "Pedirle algo a Linky (IA), con sus «Reglas para la IA»", usuario: "Sí, si hay IA", lider: "Sí, si hay IA", admin: "Sí, si hay IA" },
  { que: "Las HU y Tasks de su equipo; asignar a otros", usuario: "No", lider: "Su equipo", admin: "Todas las personas" },
  { que: "Crear y clonar sus HU", usuario: "Con «Puedo crear HU» en ese proyecto; si no, se lo pide al líder", lider: "Sí", admin: "Sí" },
  { que: "Cerrar HU; crear el sprint siguiente; cerrar las listas", usuario: "No: se lo pide al líder", lider: "Sí", admin: "Sí" },
  { que: "«Revisión Azure», informe de horas y pestañas del plan del equipo", usuario: "No", lider: "Sí", admin: "Sí" },
  { que: "Atender las solicitudes del equipo (IA)", usuario: "No", lider: "Sí, si hay IA", admin: "Sí, si hay IA" },
  { que: "Compartir fuera del equipo, escribirle a todo el equipo, enviar como la dirección del área", usuario: "No", lider: "Sí", admin: "Sí" },
  { que: "Plantillas: usar las de fábrica y compartir las suyas", usuario: "Usa las suyas («Para ti»)", lider: "Usa todas y comparte con su equipo", admin: "Usa todas y comparte con el área" },
  { que: "Conectar la cuenta del área de Google Chat", usuario: "No", lider: "Sí", admin: "Sí" },
  { que: "Cuentas de las personas, conectores de la plataforma y la IA", usuario: "No", lider: "No", admin: "Sí" },
];
