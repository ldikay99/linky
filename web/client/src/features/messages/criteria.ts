/** Criterios de partida para el líder; `example`: la solicitud que tiene delante. */
export const exampleCriteria = (example?: string) =>
  `Para crear la HU, la solicitud debe decir:\n- Qué se necesita y para qué.\n- Cómo se sabrá que quedó listo.\n- Para cuándo se necesita.${example ? `\n\nEjemplo de este tipo de solicitud: «${example.slice(0, 600)}»` : ""}`;
