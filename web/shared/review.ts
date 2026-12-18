/**
 * «Revisión Azure» del equipo en la web: los ajustes del área que define el administrador (etiquetas de líder válidas,
 * quién no se revisa y el proyecto del área) y los tipos de la revisión que arma el núcleo (agent/lib/azure/teamReview.ts).
 */
import { z } from "zod";
import type { TeamReview, TeamReviewMessage } from "../../agent/lib/azure/teamReview.js";
import { MSG } from "./messages.js";

export type { TeamReview, TeamReviewMessage };

const tag = z.string().trim().min(1).max(100, { error: MSG.tooLong(100) }).refine((v) => !v.includes(";") && !v.includes(","), { error: "Cada etiqueta va sola: sin «;» ni «,»." });
const person = z.string().trim().min(1).max(200, { error: MSG.tooLong(200) }).refine((v) => !v.includes(";") && !v.includes(","), { error: "Una persona por línea: sin «;» ni «,»." });

export const reviewSettingsSchema = z.object({
  /** Etiquetas de líder válidas del área (regla E7). Se suman las de los líderes con cuenta. */
  etiquetasLider: z.array(tag).max(40).transform((l) => [...new Set(l)]).default([]),
  /** Correos o nombres que no se revisan (cuentas de servicio, personas que ya no están). */
  excluir: z.array(person).max(300).transform((l) => [...new Set(l)]).default([]),
  /** Proyecto del área (su sprint se le muestra a quien no tiene Tasks); vacío: el que más Tasks etiquetadas tiene. */
  proyecto: z.string().trim().max(200, { error: MSG.tooLong(200) }).default(""),
});
export type ReviewSettings = z.infer<typeof reviewSettingsSchema>;

export const reviewQuerySchema = z.object({ force: z.enum(["1"]).optional() });

/** Lo que devuelve la web: la revisión, sus mensajes y con qué etiquetas se armó. */
export type TeamReviewView = TeamReview & {
  mensajes: TeamReviewMessage[];
  /** Fecha y hora (ISO) de la lectura guardada que se usó, si no se leyó de nuevo. */
  cache?: string;
  /** Cómo se publica: por ahora, solo vista previa. */
  publicacion: string;
};
