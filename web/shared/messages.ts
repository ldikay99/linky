/**
 * Mensajes de error de Linky: los mismos en el servidor y en la interfaz. Cortos, claros y sin detalles internos
 * (nada de rutas, trazas, tokens ni nombres de tablas). Los números salen de shared/limits.ts.
 */
import { VIDEO, clockOf } from "./video.js";
import { LIMITS, PASSWORD_MAX, formatCount } from "./limits.js";

export const MSG = {
  // generales
  network: "Sin conexión con Linky. Revisa que esté abierto.",
  internal: "Algo falló de nuestro lado. Intenta de nuevo.",
  invalid: "Datos inválidos.",
  notFound: "No encontrado.",
  tooMany: "Demasiadas solicitudes. Espera un momento.",
  tooLarge: "La solicitud es demasiado grande.",
  host: "Dirección no permitida.",
  origin: "Origen no permitido.",
  csrf: "La sesión cambió. Recarga la página.",
  session: "Sesión vencida. Recarga la página.",
  forbidden: "No tienes permiso para esta acción.",
  timeout: "Tardó demasiado. Intenta de nuevo.",
  serverBusy: "Linky está muy ocupado y esto no alcanzó a empezar; no se cambió nada. Intenta de nuevo en un momento.",
  personBusy: "Otra tarea tuya en Linky sigue en curso y esta no alcanzó a empezar; no se cambió nada. Intenta de nuevo en unos minutos.",
  unavailable: "Linky no respondió a tiempo. Intenta de nuevo en un momento.",
  slowAnswer: "Linky tardó demasiado en responder. Lo que llenaste sigue aquí: intenta de nuevo en un momento.",

  // cuentas y sesiones
  loginRequired: "Inicia sesión para continuar.",
  loginFailed: "Correo o contraseña incorrectos.",
  loginLocked: (min: number) => `Demasiados intentos. Intenta de nuevo en ${min} minuto${min === 1 ? "" : "s"}.`,
  newDevice: (device: string, ip: string) => `${device}, desde la dirección ${ip}. Si no fuiste tú, cambia tu contraseña: eso cierra las demás sesiones.`,
  loginLocal: "En este equipo se entra directo, sin contraseña.",
  passwordSame: "La contraseña nueva debe ser distinta de la actual.",
  passwordChangeRequired: "Cambia la contraseña que te dio quien administra Linky para seguir.",
  teamTag: "La etiqueta no puede llevar «;» (separa etiquetas en Azure).",
  leaderInvalid: "La persona a cargo debe ser una cuenta activa con rol Líder o Admin, y no la misma persona.",
  passwordShort: (min: number) => `Usa al menos ${min} caracteres.`,
  passwordLong: `Máximo ${PASSWORD_MAX} caracteres.`,
  passwordCommon: "Esa contraseña es muy común. Usa una frase que solo tú conozcas.",
  passwordPersonal: "No uses tu correo ni tu nombre en la contraseña.",
  passwordMismatch: "Las contraseñas no coinciden.",
  passwordWrong: "La contraseña actual no es correcta.",
  githubToken: "Pega el token completo de GitHub (empieza por github_pat_ o ghp_).",
  githubUrl: "La dirección de GitHub Enterprise va con https y sin ruta: https://github.tu-empresa.com",
  githubNoDevice: "«Conectar con GitHub» está apagado en esta instalación: conecta con un token.",
  githubEnterpriseToken: "Con GitHub Enterprise, conecta con un token: «Conectar con GitHub» es para github.com.",
  emailInvalid: "Escribe un correo válido.",
  emailTaken: "Ya hay una cuenta con ese correo.",
  userNotFound: "Persona no encontrada.",
  reminderBusy: "Ya se está revisando tu registro. Espera un momento.",
  selfChange: "No puedes cambiar tu propio rol ni desactivar tu cuenta.",
  userDisabled: "Esa cuenta está desactivada. Reactívala primero.",
  backupBusy: "Ya hay un respaldo o una prueba en curso. Espera a que termine.",
  ownerChange: "La cuenta owner no se cambia desde aquí.",

  // chat
  emptyMessage: "Escribe un mensaje o adjunta un archivo.",
  messageTooLong: `El mensaje supera ${formatCount(LIMITS.messageChars)} caracteres.`,
  tooManyAttachments: `Máximo ${LIMITS.attachments} adjuntos por mensaje.`,
  busyConversation: "Linky aún está trabajando en este chat. Espera a que termine, detenlo o abre otro chat.",
  tooManyWorking: (max: number) => `Ya tienes ${max} chats trabajando a la vez. Espera a que termine uno o detén alguno.`,
  conversationNotFound: "Conversación no encontrada.",
  approvalNotFound: "Aprobación no encontrada.",
  approvalDone: "Esta aprobación ya se resolvió.",
  titleEmpty: "El título no puede quedar vacío.",
  titleTooLong: `El título admite hasta ${LIMITS.titleChars} caracteres.`,

  aiAuth: "El proveedor de IA rechazó la clave configurada.",
  aiRate: "El proveedor de IA está saturado. Intenta en un momento.",
  aiFailed: "El asistente no pudo responder. Intenta de nuevo.",

  // archivos
  fileMissing: "No llegó ningún archivo.",
  fileType: "Formato no permitido. Acepto imágenes, documentos, hojas de cálculo, presentaciones, texto, correos, audio y video.",
  fileArchive: (name: string, label: string, disguised?: string) =>
    `«${name}» es un comprimido (${label})${disguised ? `, aunque su nombre diga .${disguised}` : ""}. Los comprimidos no se adjuntan: ábrelo y adjunta cada archivo por separado.`,
  fileDamaged: (name: string) => `No se pudo leer «${name}»: parece dañado o incompleto.`,
  videoLong: (name: string, seconds: number, max: number) => `«${name}» dura ${clockOf(seconds)} y el máximo es ${clockOf(max)}. Recorta la parte que sirve de evidencia.`,
  tooManyVideos: `Máximo ${VIDEO.perMessage} videos por mensaje.`,
  videoDamaged: (name: string) => `No se pudo abrir «${name}» como video: está dañado, incompleto o en un formato antiguo. Si lo puedes reproducir en tu equipo, expórtalo como MP4 y súbelo de nuevo.`,
  videoCodec: (name: string, mb: number) => `Tu navegador no puede abrir el formato de «${name}» y así pesa demasiado. Expórtalo como MP4 (H.264) de menos de ${mb} MB, o inténtalo desde Chrome o Edge al día.`,
  videoBrowser: (name: string, mb: number) => `Este navegador no puede comprimir «${name}». Ábrelo desde Chrome, Edge o Firefox al día, o súbelo ya en MP4 de menos de ${mb} MB.`,
  videoStillBig: (name: string, mb: number) => `«${name}» no cabe en ${mb} MB sin que deje de leerse. Recorta la parte que sirve de evidencia.`,
  videoHuge: (name: string) => `«${name}» pesa más de ${VIDEO.inputGb} GB, demasiado para abrirlo en el navegador. Recórtalo en tu equipo y súbelo de nuevo.`,
  videoFailed: (name: string) => `No se pudo comprimir «${name}»: puede estar dañado. Tu archivo sigue intacto en tu equipo; reintenta o expórtalo de nuevo.`,
  /** Lo que el servidor no puede comprobar no se guarda. */
  videoFormat: (name: string) => `No se pudo comprobar «${name}»: está dañado o en un formato de video antiguo. Expórtalo como MP4 y súbelo de nuevo.`,
  videoSide: (name: string) => `«${name}» pasa de ${VIDEO.longSide} píxeles de lado. Expórtalo en 1080p y súbelo de nuevo.`,
  videoPending: "El video sigue comprimiéndose. Cuando termine lo envías en otro mensaje.",
  audioLong: (name: string, seconds: number, max: number) => `«${name}» dura ${clockOf(seconds)} y el máximo para un audio es ${clockOf(max)}. Recorta la parte que necesitas y súbela de nuevo.`,
  audioFormat: (name: string) => `No se pudo medir cuánto dura «${name}»: está dañado o en un formato que Linky no sabe medir. Expórtalo como MP3 o M4A y súbelo de nuevo.`,
  transcribeDaily: "Ya no te queda consumo del asistente por hoy para transcribir. Mañana se renueva; un admin puede ampliarlo en Inteligencia artificial.",
  transcribeLong: (max: number) => `Ese audio pasa de ${clockOf(max)}, lo máximo que se transcribe.`,
  videoDictation: "Los videos no se transcriben.",
  evidenceNoCard: "Esa tarjeta ya no admite cambiar evidencias.",
  evidencePhotoMissing: "Esa evidencia ya no está en la tarjeta.",
  evidenceOnlyImages: "Como evidencia de una Task van fotos, videos o documentos (PDF, Word, Excel, PowerPoint, OpenDocument, CSV).",
  evidenceRebuild: (why: string) => `No se pudo rehacer la vista previa con ese cambio: ${why}`,
  fileUnreadable: (name: string) => `No se pudo convertir «${name}»: este formato de imagen no se puede leer. Expórtala como JPEG o PNG.`,
  fileUnseen: "No se pudo leer su contenido: el asistente no lo verá",
  fileBomb: (name: string) =>
    `«${name}» ocupa por dentro muchísimo más de lo que pesa, como los archivos hechos para bloquear programas, y no se abrió. Si es tuyo, ábrelo en su programa, guárdalo con otro nombre o divídelo, y adjunta esa copia.`,
  fileHeavy: (name: string) => `«${name}» es demasiado pesado de procesar. Prueba con una versión más pequeña.`,
  fileTooBig: (mb: number) => `El archivo supera ${mb} MB.`,
  fileQuotaBytes: (used: string, max: string) =>
    `No hay espacio para este adjunto: usas ${used} de ${max}. Borra conversaciones con adjuntos que ya no necesites y vuelve a intentarlo.`,
  fileQuotaCount: (max: number) => `Llegaste al máximo de ${max} adjuntos. Borra conversaciones con adjuntos que ya no necesites y vuelve a intentarlo.`,
  fileNotFound: "Archivo no encontrado.",
  filePreview: "Este formato no tiene vista previa. Puedes descargarlo.",
  fileViewHeavy: "Este archivo es muy pesado para mostrarlo aquí. Puedes descargarlo.",
  fileOpen: "No se pudo abrir este archivo. Puedes descargarlo.",

  uploadStalled: "La subida se detuvo. Reintenta.",
  uploadRetry: "Reintentar",
  pastedAsFile: "El texto era muy largo: se adjuntó como archivo.",

  // borrar mis datos
  deleteUncertain: (n: number) =>
    `Hay ${n} escritura${n === 1 ? "" : "s"} incierta${n === 1 ? "" : "s"} en Ripor, Azure o Google Chat sin conciliar: no se borra nada hasta conciliarlas. Pide en el chat "Concilia mis escrituras inciertas" (ripor reconcile, azure task reconcile, chat reconcile).`,

  // memoria
  memoryEmpty: "Escribe qué debe recordar Linky.",
  memoryTooLong: `Máximo ${formatCount(LIMITS.memoryChars)} caracteres por recuerdo.`,
  memorySecret: "Eso parece una clave o un token. Linky no guarda secretos en la memoria.",
  memoryIdentity: "La memoria es para formato y costumbres de trabajo: no cambia quién es Linky, sus reglas, permisos ni temas.",
  memoryNotFound: "Ese recuerdo ya no existe.",

  // dictado
  sttOff: "El dictado del servidor no está activo.",
  audioInvalid: "Audio no válido.",
  micDenied: "Permite el micrófono para dictar: toca el candado de la barra de direcciones y activa el micrófono.",
  micUnavailable: "No se pudo usar el micrófono.",
  micNotFound: "No encuentro un micrófono. Conéctalo y vuelve a intentar.",
  micBusy: "Otra aplicación está usando el micrófono. Ciérrala y vuelve a intentar.",
  micInsecure: "El micrófono solo funciona con https o abriendo Linky en este mismo equipo.",
  sttUnavailable: "El dictado no está disponible ahora.",
  sttNoBrowser: "Este navegador no trae dictado por voz. Usa Chrome o Edge, o pide activar la transcripción del servidor.",
  sttNoRecorder: "Este navegador no puede grabar audio para dictar.",
  sttNetwork: "Se perdió la conexión con el dictado. Revisa tu internet y vuelve a intentar.",
  sttIdle: "Detuve el dictado tras un minuto sin oír tu voz.",
  sttFallback: "La transcripción del servidor no respondió: sigo escuchando con el dictado del navegador.",

  // conectores
  orgUrl: "Usa https://dev.azure.com/tu-organizacion.",
  pat: "Token inválido: pégalo completo, sin espacios.",
  noInteractiveLogin: "Este servidor no puede abrir el inicio de sesión de Google o Ripor.",
  riporSession: "Pega la sesión de Ripor: la cabecera Cookie o la petición copiada como cURL.",
  icalUrl: "Pega la dirección secreta en formato iCal de tu Google Calendar.",
  googleNotReady: "«Continuar con Google» no está configurado en este servidor.",
  googleExpired: "Ese intento de conectar Google ya no es válido: empieza de nuevo.",
  googleDenied: "No conectaste Google: cerraste o rechazaste el permiso.",
  bridgeNotReady: "Quien administra Linky aún no ha publicado el puente de Google.",
  bridgeUrl: "Pega la dirección de la aplicación web de Apps Script: empieza por https://script.google.com y termina en /exec.",
  bridgeCode: "Ese código ya no sirve: vuelve a Linky y pulsa «Conectar» otra vez.",
  bridgePaused: "Tus datos de Google se actualizan mientras tienes Linky abierta. Pulsa «Actualizar Google» en Conectores › Google.",
  bridgeAccount: (google: string, linky: string) => `Entraste a Google como ${google || "otra cuenta"} y tu cuenta de Linky es ${linky}. Vuelve a conectarlo con ${linky}.`,
  sheetLink: "Pega el enlace de una hoja de cálculo de Google.",
  sheetNotFound: "Esa hoja no está vinculada o ya no la compartes.",
  chatLink: "Pega el enlace del espacio: en Google Chat, Apps e integraciones › Webhooks. Empieza por https://chat.googleapis.com.",
  riporCode: "Ese botón ya se usó o venció. Vuelve a Linky, crea uno nuevo y arrástralo otra vez.",
  googleLocalOnly: "Para leer también tus correos y hojas de cálculo, quien administra Linky debe publicar el puente de Google.",

  // perfil
  required: "Campo obligatorio.",
  hhmm: "Usa el formato HH:MM.",
  range: "La salida debe ser después de la entrada.",
  tooLong: (n: number) => `Máximo ${formatCount(n)} caracteres.`,
} as const;
