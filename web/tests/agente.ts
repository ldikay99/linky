/** Un asistente de solicitudes simulado: por cada vez que lo llaman, lo que haría el modelo. `vistas` junta lo que leyó. */
import type { Agent, AgentInput, Final, Kit } from "../server/work/requestAgent.js";
import type { WorkAction } from "../server/work/azureWork.js";

export type Guion = Final | ((input: AgentInput, kit: Kit) => Promise<Final>);
export const pregunta = (texto: string): Guion => ({ tipo: "preguntar", texto });
/** Propone; si Azure no lo deja, se lo deja al líder con el motivo, como haría el modelo al no poder corregirlo. */
export const propone = (acciones: WorkAction[], borrar: number[] = [], resumen = "la HU del reporte"): Guion => async (_i, kit) => {
  const r = await kit.proponer({ acciones, borrar, resumen });
  return r.lista ? { tipo: "propuesta" } : { tipo: "dejar", texto: "", motivo: r.motivos.join(" ") };
};
export const hu = (x: WorkAction = {}): Guion => propone([{ accion: "crear_hu", titulo: "Reporte de tiempos de respuesta - Datos", descripcion: "Como analista necesito el reporte de tiempos de respuesta.", ...x }]);

export const agente = (guion: Guion[], vistas: AgentInput[] = []): Agent => async (_m, input, kit) => {
  vistas.push(input);
  const g = guion.shift();
  if (!g) throw new Error("El guion del asistente simulado se acabó.");
  return typeof g === "function" ? g(input, kit) : g;
};
