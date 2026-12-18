/** Criterios de partida para una Task dentro de una HU que ya existe. */
export const EXAMPLE_TASK_CRITERIA = "Para crear la Task, la solicitud debe decir:\n- En qué HU va (su número).\n- Qué se va a hacer.\n- Qué día se entrega y cuántas horas toma.";

/** Criterios de partida para el líder; `example`: la solicitud que tiene delante. */
export const exampleCriteria = (example?: string) =>
  `Para crear la HU, la solicitud debe decir:\n- Qué se necesita y para qué.\n- Cómo se sabrá que quedó listo.\n- Para cuándo se necesita.${example ? `\n\nEjemplo de este tipo de solicitud: «${example.slice(0, 600)}»` : ""}`;
