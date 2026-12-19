/** Una automatización dicha en palabras en la interfaz: las mismas frases del servidor (shared/flowWords.ts) con los días a la manera del navegador. */
import { conditionsWords as conditionsBase, flowSentence as sentenceBase, stepWords as stepBase, whenWords as whenBase } from "../../../../shared/flowWords";
import type { AutomationDraft, AutomationStep, AutomationWhen, RunStatus } from "../../../../shared/work";

export { DAYS, PHASES } from "../../../../shared/flowWords";

export const RUN_LABEL: Record<RunStatus, string> = { corriendo: "En curso", hecha: "Hecha", espera: "Espera tu permiso", nada: "Nada que cambiar", fallida: "No se pudo", omitida: "No corrió", descartada: "No permitida" };

const otherYear = (d: Date) => (d.getFullYear() === new Date().getFullYear() ? {} : ({ year: "numeric" } as const));
export const dayWords = (ymd: string) => {
  const d = new Date(`${ymd}T12:00:00`);
  return Number.isNaN(d.getTime()) ? "día por elegir" : d.toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", ...otherYear(d) });
};

type Step = AutomationStep | AutomationDraft["pasos"][number];
export const whenWords = (w: AutomationWhen | AutomationDraft["cuando"]) => whenBase(w, dayWords);
export const conditionsWords = (si: AutomationDraft["si"], w: AutomationDraft["cuando"], needs = true) => conditionsBase(si as never, w, needs);
export const stepWords = (s: Step, nameOf?: (id: string) => string | undefined) => stepBase(s as AutomationStep, dayWords, nameOf);
/** La frase de arriba: el flujo entero en una línea. */
export const flowWords = (a: Pick<AutomationDraft, "cuando" | "si" | "pasos" | "grafo">, nameOf?: (id: string) => string | undefined) => sentenceBase({ cuando: a.cuando, si: a.si as never, pasos: a.pasos as AutomationStep[], grafo: a.grafo }, dayWords, nameOf);

export const nextWords = (ms: number) => {
  const d = new Date(ms);
  const hour = d.toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", hour12: false });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  return `${days === 0 ? "hoy" : days === 1 ? "mañana" : d.toLocaleDateString("es-CO", { weekday: "short", day: "numeric", month: "short", ...otherYear(d) })}, ${hour}`;
};
