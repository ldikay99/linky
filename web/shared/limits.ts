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
  /** Etiqueta de Azure de un líder (como en System.Tags). */
  teamTagChars: 100,
  pathChars: 500,
  /** Sesión de Ripor pegada (cabecera Cookie o «Copiar como cURL»). */
  riporSessionChars: 16_000,
  icalChars: 600,
  /** Contraseña que se compara (inicio de sesión, contraseña actual): con tope para no gastar de más al verificarla. */
  passwordInputChars: PASSWORD_MAX * 4,
  uploadMbDefault: 25,
  audioMb: 12,
} as const;

/** Número con separador de miles en español de Colombia (32.000). */
export const formatCount = (n: number) => n.toLocaleString("es-CO");
