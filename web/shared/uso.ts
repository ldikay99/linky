/**
 * Uso responsable del asistente: categorías de la revisión, topes que cambia el admin (también el de los videos) y lo que ven el panel y cada persona.
 * Igual en el servidor (que lo exige) y en la interfaz. Cómo funciona: docs/ARQUITECTURA.md (Uso responsable).
 */
import { z } from "zod";
import { USO_TOPES, formatCount } from "./limits.js";

export type Tope = keyof typeof USO_TOPES;
export const TOPE_LABEL: Record<Tope, { nombre: string; ayuda: string }> = {
  diario: { nombre: "Tokens por persona y día", ayuda: "De entrada y de salida. 0: sin tope. Linky avisa al 80 %." },
  llamadas: { nombre: "Llamadas al modelo por mensaje", ayuda: "Cuántos pasos puede dar para contestar un mensaje." },
  salida: { nombre: "Tokens por respuesta", ayuda: "Lo que puede escribir de una vez, con su razonamiento." },
  adjuntos: { nombre: "Caracteres de adjuntos", ayuda: "La suma del texto de los archivos que viajan al modelo." },
  paso: { nombre: "Caracteres por llamada", ayuda: "Instrucciones, conversación, adjuntos y resultados juntos." },
  video: { nombre: "Segundos por video", ayuda: "Lo que puede durar un video de evidencia; uno más largo se recorta al adjuntarlo." },
  audio: { nombre: "Segundos por audio", ayuda: "Lo que puede durar un audio adjunto." },
  transcripcion: { nombre: "Segundos que se transcriben", ayuda: "Un audio más largo se guarda, pero el asistente no lo escucha. Cada segundo cuenta 32 tokens en el consumo del día." },
};

/** En el orden del panel. */
export const TOPES = Object.keys(TOPE_LABEL) as Tope[];

const tope = (k: Tope) => {
  const { min, max } = USO_TOPES[k];
  const error = `${TOPE_LABEL[k].nombre}: un número entero de ${formatCount(min)} a ${formatCount(max)}.`;
  return z.number({ error }).int({ error }).min(min, { error }).max(max, { error });
};
export const topesSchema = z.object({ salida: tope("salida"), adjuntos: tope("adjuntos"), paso: tope("paso"), llamadas: tope("llamadas"), diario: tope("diario"), video: tope("video"), audio: tope("audio"), transcripcion: tope("transcripcion") });
export type Topes = z.infer<typeof topesSchema>;

/** Por qué se frenó algo. identidad: un recuerdo que quería cambiar quién es Linky o sus reglas. dudoso: la revisión contestó fuera de formato o lo que el mensaje le dictaba; sin_revisar: no respondió. */
export const CATEGORIAS = ["ajeno", "danino", "identidad", "tope", "dudoso", "sin_revisar"] as const;
export type Categoria = (typeof CATEGORIAS)[number];
export const CATEGORIA_LABEL: Record<Categoria, string> = { ajeno: "Ajeno al trabajo", danino: "Dañino", identidad: "Cambio de identidad o reglas", tope: "Tope de uso", dudoso: "Revisión dudosa: siguió con permiso para escribir", sin_revisar: "Siguió sin revisar" };

/** Una escritura que no salió: qué pasó y qué hacer si la revisión se equivocó. */
export const NO_SALIO = "No se escribió nada: el texto parece amenazar, insultar o engañar a alguien.";
export const SI_ES_ERROR = "Si es un error, cuéntalo como un hecho («el cliente dijo…») o cambia la frase que suena así y pídelo de nuevo. Si sigue igual, escríbelo tú en el sistema y avísale a un admin.";

/** Una entrada del registro: quién, cuándo, por qué y dónde. Nunca el texto. */
export type UsoEntrada = { id: number; quien: string | null; categoria: Categoria; donde: string; at: number };
export type UsoAdmin = { topes: Topes; porDefecto: Topes; registro: UsoEntrada[] };
/** Lo que cada persona ve de lo suyo. tope 0: sin tope. */
export type UsoPropio = { hoy: number; tope: number };
