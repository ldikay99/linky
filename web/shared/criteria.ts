/** Criterios de partida para una Task dentro de una HU que ya existe. */
export const EXAMPLE_TASK_CRITERIA = "Para crear la Task, la solicitud debe decir:\n- En qué HU va (su número).\n- Qué se va a hacer.\n- Qué día se entrega y cuántas horas toma.";

/** Criterios de partida para el líder; `example`: la solicitud que tiene delante. */
export const exampleCriteria = (example?: string) =>
  `Para crear la HU, la solicitud debe decir qué se necesita y para qué. Lo demás (cómo se sabrá que quedó listo, para cuándo) es opcional: si falta, la HU se crea igual y se completa al refinar.${example ? `\n\nEjemplo de este tipo de solicitud: «${example.slice(0, 600)}»` : ""}`;
