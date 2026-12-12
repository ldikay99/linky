/**
 * Reglas del área al escribir una Task (crear, avanzar, entregar o planear): lo que la escritura dejaría rompiendo
 * una regla sale en el preview, con su arreglo exacto, antes de aplicar.
 *
 * Bloquea lo que dejaría la Task mal con certeza y la persona corrige en el mismo comando: inicio y entrega planeada
 * en días distintos (MISMO_DIA) y entrega planeada fuera del sprint de la Task (TARGET_SPRINT). Advierte lo que puede
 * ser legítimo o no depende de la Task: día no hábil (la persona pudo trabajarlo), HU padre con código mal formado
 * (CECO; la HU la corrige su responsable) y campos que el proceso del equipo no tiene.
 */
import type { ProcessMeta } from "../types.js";
import { areaCecoFromProject, checkHuTitle } from "./ceco.js";
import type { createAzureReader } from "./http.js";
import { projectIterations, sprintForDay, type SprintInfo } from "./sprint.js";
import type { AreaRuleCode } from "./sprintRules.js";

/** Línea de bloqueo o aviso: código de la regla, qué pasa y el arreglo exacto. */
export const ruleNote = (codigo: AreaRuleCode, mensaje: string, arreglo: string) => `Regla del área ${codigo}: ${mensaje} Arreglo: ${arreglo}`;

/** Campo de fecha de entrega real del proceso (Custom.FechadeEntregaReal o equivalente); undefined si el equipo no lo usa. */
export const deliveryField = (meta: ProcessMeta) => meta.fields.find((f) => /entrega\s*real/i.test(f.name) || /fechadeentregareal/i.test(f.referenceName));

/** Iteraciones con fechas del proyecto; vacío si no se pueden leer (la regla del sprint no se evalúa). */
export async function readIterations(az: ReturnType<typeof createAzureReader>, project: string): Promise<SprintInfo[]> {
  try {
    return await projectIterations(az, project);
  } catch {
    return [];
  }
}

export const outsideSprint = (ymd: string, sprint: SprintInfo | undefined) => Boolean(sprint && (ymd < sprint.start || ymd > sprint.finish));

/** Bloqueo TARGET_SPRINT: la entrega planeada no cae en el sprint de la Task. `fix` dice cómo cambiarla en ese comando. */
export function targetSprintBlocker(input: { label: string; target: string; sprint: SprintInfo; iterations: SprintInfo[]; fix: (day: string) => string; iterationFix?: (path: string) => string }): string {
  const { label, target, sprint } = input;
  const other = sprintForDay(input.iterations, target);
  const options = [`elige un día hábil entre ${sprint.start} y ${sprint.finish} (${input.fix("<YYYY-MM-DD>")})`];
  if (other && input.iterationFix) options.push(`o deja ${target} y pon la Task en ${other.name} (${input.iterationFix(other.path)})`);
  return ruleNote(
    "TARGET_SPRINT",
    `${label}: la entrega planeada (${target}) queda fuera de su sprint ${sprint.name} (${sprint.start} a ${sprint.finish}); el área no la vería en ese sprint.`,
    `${options.join(" ")}.`,
  );
}

/** Aviso CECO: la HU padre sigue el formato HU_… pero con el código mal formado. undefined si está bien o no usa el formato. */
export function huParentNote(input: { id: number; title: string; project: string }): string | undefined {
  const title = input.title.trim();
  if (!/^HU[_-]/i.test(title)) return undefined;
  const check = checkHuTitle(title, { area: areaCecoFromProject(input.project) });
  const problems = check.problemas.filter((p) => /Dos códigos|formato/.test(p));
  if (!problems.length) return undefined;
  return ruleNote(
    "CECO",
    `la HU padre #${input.id} «${title}» tiene el código mal formado (${problems.join(" ")}). La Task se puede registrar; la HU queda marcada por el área.`,
    `${check.corregido ? `título corregido «${check.corregido}»; ` : ""}confirmar el CECO con npm run linky -- azure ceco --topic "<tema>" (herramienta azure_ceco) y corregir el título de la HU si su política lo permite o pedírselo al responsable.`,
  );
}
