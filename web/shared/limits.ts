/**
 * Límites de la web: los usan los esquemas (shared/schemas.ts), los mensajes (shared/messages.ts), los campos de la
 * interfaz (maxLength) y el servidor. Un solo valor por límite.
 */
/** Líder y usuario. Owner y admin, que manejan las cuentas y ven lo de todas las personas, usan una más larga. */
export const PASSWORD_MIN = 8;
export const PASSWORD_MIN_ADMIN = 12;
export const PASSWORD_MAX = 128;

export const LIMITS = {
  messageChars: 32_000,
  attachments: 12,
  /** Chats trabajando a la vez por persona (puede tener todos los chats que quiera). */
  workingChats: 3,
  titleChars: 120,
  /** Texto pegado más largo que esto se adjunta como archivo (el modelo lo lee igual, y el chat queda legible). */
  pasteAsFileChars: 4_000,
  memoryChars: 1_000,
  requestChars: 4_000,
  nameChars: 200,
  emailChars: 320,
  pathChars: 500,
  /** Sesión de Ripor pegada (cabecera Cookie o «Copiar como cURL»). */
  riporSessionChars: 16_000,
  icalChars: 600,
  /** Contraseña que se compara (inicio de sesión, contraseña actual): con tope para no gastar de más al verificarla. */
  passwordInputChars: PASSWORD_MAX * 4,
  uploadMbDefault: 25,
  audioMb: 12,
} as const;

/**
 * Topes de uso de la IA: valor por defecto y rango. El servidor los puede fijar por entorno (server/config.ts) y el admin los
 * cambia en el panel Inteligencia artificial (server/uso/topes.ts).
 * - salida: tokens que puede escribir el modelo en una respuesta, con su razonamiento. 64.000 deja terminar un
 *   documento largo y cabe en los modelos actuales (el que menos admite es Gemini 3, con 65.536).
 * - adjuntos: caracteres de texto de adjuntos que viajan, sumados todos. ~3,5 caracteres por token.
 * - paso: caracteres que viajan en cada llamada al modelo: instrucciones, conversación, adjuntos y resultados. 3.000.000 son cerca
 *   de un millón de tokens; con un modelo que lee menos, viaja lo que le cabe (server/ai/window.ts).
 * - llamadas: llamadas al modelo para contestar un mensaje.
 * - video: segundos que puede durar un video de evidencia (no pasa por el modelo: shared/video.ts).
 * - audio: segundos que puede durar un audio adjunto. transcripcion: hasta cuántos segundos de audio se mandan a transcribir, en un
 *   adjunto o en un trozo de dictado; uno más largo se guarda y el asistente sabe que no lo escuchó.
 * - diario: tokens por persona y día, de entrada y de salida (los releídos de la caché cuentan una décima parte). 0: sin tope.
 *   Líder, admin y owner no tienen tope.
 */
export const USO_TOPES = {
  salida: { def: 64_000, min: 1_000, max: 128_000 },
  adjuntos: { def: 800_000, min: 5_000, max: 3_000_000 },
  paso: { def: 3_000_000, min: 80_000, max: 4_000_000 },
  llamadas: { def: 100, min: 4, max: 400 },
  video: { def: 180, min: 30, max: 600 },
  audio: { def: 1_800, min: 30, max: 7_200 },
  transcripcion: { def: 600, min: 30, max: 3_600 },
  diario: { def: 20_000_000, min: 0, max: 1_000_000_000 },
} as const;
/** Desde qué parte del tope diario se le avisa a la persona. */
export const USO_AVISO = 0.8;

/** Número con separador de miles en español de Colombia (32.000). */
export const formatCount = (n: number) => n.toLocaleString("es-CO");
