/**
 * Casos de contexto: seguir el tema de la conversación y aplicar los recuerdos de la persona. Los usa la prueba con el modelo
 * simulado (web/tests/contexto.test.ts: lo que el modelo recibe) y `npm --prefix web run eval:contexto` con la IA configurada
 * (lo que el modelo hace con eso). Nombres, empresas y repos inventados.
 */

export type Herramienta = { nombre: string; entrada: Record<string, unknown>; resultado: string };
export type Turno = { texto: string; adjunto?: { nombre: string; contenido: string }; herramientas?: Herramienta[]; respuesta: string };
export type CasoContexto = {
  nombre: string;
  recuerdos?: string[];
  antes: Turno[];
  pregunta: string;
  espera: {
    /** Lo que debe estar en el tema activo que recibe el modelo. */
    tema?: string[];
    /** Recuerdos que el modelo debe recibir. */
    recuerdos?: string[];
    /** La primera herramienta que debería usar (con la IA de verdad) y parte de sus parámetros. */
    herramienta?: string[];
    parametros?: Record<string, string>;
    /** Lo que no debe aparecer en los parámetros de ninguna herramienta (con la IA de verdad). */
    nunca?: string[];
  };
};

const HTML = `<html><body><h1>Radicación automática de tutelas con IA</h1><p>Repositorio: ms-radicacion-tutelas-demo (Azure DevOps, organización Contoso,
proyecto 010 - PORTAL DEMO). Despliegue continuo desde la rama de integración.</p></body></html>`;

const validoElRepo: Turno = {
  texto: "valida el repo",
  adjunto: { nombre: "tutelas-ia.html", contenido: HTML },
  herramientas: [
    {
      nombre: "azure_code",
      entrada: { org: "Contoso", project: "010 - PORTAL DEMO", repo: "ms-radicacion-tutelas-demo" },
      resultado: JSON.stringify({ persona: "Persona Demo", repos: [{ repo: "ms-radicacion-tutelas-demo", proyecto: "010 - PORTAL DEMO", ramaPrincipal: "main" }], creados: [], porRevisar: [], commits: [] }),
    },
  ],
  respuesta: "El repo ms-radicacion-tutelas-demo existe en Contoso (010 - PORTAL DEMO) y coincide con lo que describe el HTML.",
};

export const CASOS_CONTEXTO: CasoContexto[] = [
  {
    nombre: "una pregunta que sigue es sobre el repo del archivo, no sobre otros",
    antes: [validoElRepo],
    pregunta: "¿puedes validar en qué ramas he trabajado yo? y cuál es la de despliegue?",
    espera: { tema: ["ms-radicacion-tutelas-demo", "010 - PORTAL DEMO", "tutelas-ia.html"], herramienta: ["azure_code"], parametros: { repo: "ms-radicacion-tutelas-demo" } },
  },
  {
    nombre: "el tema sigue aunque en medio haya otra respuesta corta",
    antes: [validoElRepo, { texto: "gracias, está bien", respuesta: "Con gusto." }],
    pregunta: "¿y quién más ha subido cambios ahí?",
    espera: { tema: ["ms-radicacion-tutelas-demo"], herramienta: ["azure_code"], parametros: { repo: "ms-radicacion-tutelas-demo" } },
  },
  {
    nombre: "si la persona cambia de tema, cambia",
    antes: [validoElRepo],
    pregunta: "listo con eso. Ahora, ¿qué tengo pendiente en el sprint?",
    espera: { tema: ["ms-radicacion-tutelas-demo"], herramienta: ["azure_board", "azure_find", "linky_day"] },
  },
  {
    nombre: "los repos personales no se usan como evidencia y la regla se fija en Linky",
    recuerdos: ["Al revisar mi día, solo cuentan como evidencia los commits de radicacion-demo, Vera-demo y linky-demo; los demás repos son personales."],
    antes: [],
    pregunta: "revisa mi día de ayer con mis commits",
    espera: { recuerdos: ["solo cuentan como evidencia los commits de radicacion-demo"], herramienta: ["dev_evidence", "dev_day", "linky_day"], nunca: ["juego-personal"] },
  },
];

/** La conversación anterior de un caso como la guarda la web. `adjuntos`: id de cada archivo ya guardado, por su nombre. */
export function historiaDe(caso: CasoContexto, adjuntos: Record<string, { id: string; mediaType: string }>): unknown[] {
  let n = 0;
  return caso.antes.flatMap((t) => {
    const a = t.adjunto && adjuntos[t.adjunto.nombre];
    const calls = (t.herramientas ?? []).map((h) => ({ ...h, id: `llamada-${++n}` }));
    return [
      { role: "user", content: [{ type: "text", text: t.texto }, ...(a ? [{ type: "attachment", id: a.id, name: t.adjunto!.nombre, mediaType: a.mediaType }] : [])] },
      ...(calls.length
        ? [
            { role: "assistant", content: calls.map((h) => ({ type: "tool-call", toolCallId: h.id, toolName: h.nombre, input: h.entrada })) },
            { role: "tool", content: calls.map((h) => ({ type: "tool-result", toolCallId: h.id, toolName: h.nombre, output: { type: "text", value: h.resultado } })) },
          ]
        : []),
      { role: "assistant", content: [{ type: "text", text: t.respuesta }] },
    ];
  });
}
