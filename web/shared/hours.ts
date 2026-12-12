/**
 * Informe de horas del sprint en la web: los tipos de la respuesta (los mismos días y totales que calcula el núcleo),
 * los textos de cada estado y el formato de las horas, iguales en el servidor (CSV) y en la interfaz.
 */
import type { HoursDay, HoursDayState, HoursTotals } from "../../agent/lib/report/hours.js";

export type { HoursDay, HoursDayState, HoursTotals };

export type HoursSprintItem = { nombre: string; proyecto: string; inicio: string; fin: string; actual: boolean };

export type HoursTask = { id: number; title: string; horas: number; url: string };

/** Informe de una persona para un sprint. */
export type HoursReport = {
  sprint: { nombre: string; proyecto: string; inicio: string; fin: string };
  hoy: string;
  dias: HoursDay[];
  totales: HoursTotals;
  diasConDiferencias: string[];
  /** Tasks con horas en el sprint: solo en el informe propio. */
  tasks?: HoursTask[];
  sprintsDisponibles: HoursSprintItem[];
  fuentes: { azure: boolean; ripor: boolean };
  /** Por qué no se pudo leer una fuente (en palabras para la persona). */
  errores?: Record<string, string>;
  avisos: string[];
};

/** Una persona en el informe: con datos, sin conectar Azure o con un error de lectura. */
export type HoursPerson = {
  id: string;
  name: string;
  email: string | null;
  status: "ok" | "sin_conectar" | "error";
  error?: string;
  report?: HoursReport;
};

/** Informe del área: una fila por persona y una columna por día del sprint. */
export type TeamHours = {
  generatedAt: number;
  /** Sprint pedido, o null si se leyó el actual de cada persona. */
  sprint: string | null;
  /** Nombre del sprint que comparten las personas, o varios separados por coma si difieren. */
  sprintLabel: string;
  fechas: string[];
  sprintsDisponibles: HoursSprintItem[];
  people: HoursPerson[];
};

export const HOURS_STATE_LABEL: Record<HoursDayState, string> = {
  ok: "Completo",
  falta: "Sin horas",
  sin_ripor: "Falta en Ripor",
  sin_azure: "Falta en Azure",
  descuadre: "Descuadre",
  incompleto: "Incompleto",
  exceso: "Exceso",
  sin_lectura: "Sin lectura",
  festivo: "Festivo",
  "fin de semana": "Fin de semana",
  extra: "Horas extra",
  futuro: "Por venir",
};

/** Estados que piden revisar el día (los mismos que `diasConDiferencias`). */
export const HOURS_ATTENTION = new Set<HoursDayState>(["falta", "sin_ripor", "sin_azure", "descuadre", "incompleto", "exceso", "sin_lectura", "extra"]);

/** Horas con coma decimal ("8,5"); null es "—". */
export function formatHours(h: number | null | undefined): string {
  if (h === null || h === undefined) return "—";
  return String(Math.round(h * 100) / 100).replace(".", ",");
}
