/** Lo que comparten el editor y el lienzo (que se carga aparte): cómo se describe cada nodo y cada arista. */
import type { NodeResult } from "../../../../shared/work";
import type { IconName } from "../../ui/icons";

/** Lo que el editor le da a cada nodo. */
export type CanvasNode = {
  id: string;
  kind: "inicio" | "si" | "paso";
  x: number;
  y: number;
  /** El grupo (Azure, Hojas y Drive…) y su color. */
  group: string;
  tone: string;
  icon: IconName;
  title: string;
  summary: string;
  /** Su número en el orden en que corre (los pasos). */
  order?: number;
  /** Usa IA. */
  ai: boolean;
  error?: string | null;
  result?: NodeResult;
};
export type CanvasEdge = { de: string; a: string; salida?: "si" | "no"; result?: NodeResult["estado"] };
export const DRAG_TYPE = "application/x-linky-nodo";
export const RESULT_LABEL: Record<NodeResult["estado"], string> = { hecha: "Hecho", espera: "Espera tu permiso", nada: "Nada que hacer", fallida: "No se pudo", omitida: "No corrió", descartada: "No permitido" };

