/**
 * Informe de cumplimiento de las reglas del área (solo cálculo, sin red): cada regla de AREA_RULES con su estado,
 * lo afectado y el arreglo, a partir de los hallazgos de evaluateSprintRules y de la revisión de CECO de las HU.
 */
import type { HuCecoFinding } from "../azure/cecoHus.js";
import { AREA_RULES, type AreaRuleCode, type SprintFinding } from "../azure/sprintRules.js";

/** cumple · no cumple · no aplica (el proceso no tiene el campo) · sin leer (la fuente no cargó). */
export type RuleState = "cumple" | "no cumple" | "no aplica" | "sin leer";

export type RuleRow = {
  codigo: AreaRuleCode;
  regla: string;
  estado: RuleState;
  nivel?: "alta" | "media";
  /** Un hallazgo por sprint (o por proyecto, en CECO). */
  hallazgos: Array<{ sprint?: string; mensaje: string; tasks?: number[]; dias?: string[]; hus?: Array<{ id: number; titulo: string; tituloCorregido?: string }> }>;
  arreglo?: string;
  nota?: string;
};

export type RulesReport = {
  cumpleTodo: boolean;
  resumen: Record<RuleState, number>;
  reglas: RuleRow[];
};

const SPRINT_SCOPE = "Solo se revisan las Tasks de la persona en el sprint.";

export function buildRulesReport(input: {
  hallazgos: SprintFinding[];
  /** null: los sprints no se pudieron leer. */
  sprints: Array<{ entregaReal: boolean }> | null;
  /** null: la revisión de HU no se pudo leer. */
  ceco: HuCecoFinding[] | null;
  errores?: { sprint?: string; ceco?: string };
}): RulesReport {
  const sprintRead = input.sprints !== null && input.sprints.length > 0;
  const deliveryUsed = (input.sprints ?? []).some((s) => s.entregaReal);
  const reglas = AREA_RULES.map<RuleRow>(({ codigo, regla }) => {
    if (codigo === "CECO") {
      if (input.ceco === null) return { codigo, regla, estado: "sin leer", hallazgos: [], nota: input.errores?.ceco ?? "No se pudieron leer las HU." };
      const nota = "Se revisan las HU abiertas donde la persona tiene Tasks y cuyo título empieza con HU_.";
      if (!input.ceco.length) return { codigo, regla, estado: "cumple", hallazgos: [], nota };
      return {
        codigo,
        regla,
        estado: "no cumple",
        nivel: "media",
        hallazgos: input.ceco.map((f) => ({ mensaje: f.mensaje, hus: f.hus.map((h) => ({ id: h.id, titulo: h.titulo, tituloCorregido: h.tituloCorregido })) })),
        arreglo: input.ceco[0].arreglo,
        nota,
      };
    }
    if (!sprintRead) return { codigo, regla, estado: "sin leer", hallazgos: [], nota: input.errores?.sprint ?? "No se encontró un sprint con Tasks de la persona." };
    if (codigo === "ENTREGA_REAL" && !deliveryUsed) return { codigo, regla, estado: "no aplica", hallazgos: [], nota: "El proceso del equipo no tiene el campo de fecha de entrega real." };
    const found = input.hallazgos.filter((h) => h.codigo === codigo);
    if (!found.length) return { codigo, regla, estado: "cumple", hallazgos: [], nota: SPRINT_SCOPE };
    return {
      codigo,
      regla,
      estado: "no cumple",
      nivel: found.some((f) => f.nivel === "alta") ? "alta" : "media",
      hallazgos: found.map((f) => ({ sprint: f.sprint, mensaje: f.mensaje, ...(f.tasks ? { tasks: f.tasks } : {}), ...(f.dias ? { dias: f.dias } : {}) })),
      arreglo: found[0].arreglo,
      nota: SPRINT_SCOPE,
    };
  });
  const resumen: Record<RuleState, number> = { cumple: 0, "no cumple": 0, "no aplica": 0, "sin leer": 0 };
  for (const r of reglas) resumen[r.estado] += 1;
  return { cumpleTodo: resumen["no cumple"] === 0 && resumen["sin leer"] === 0, resumen, reglas };
}
