/**
 * Superficie del CLI y su paridad con las herramientas MCP (`mcp/tools.ts`). La prueba de contrato
 * (tests/cli-contract.test.ts) verifica que cada herramienta use un comando de aquí, que cada comando tenga
 * herramienta o una razón en `CLI_ONLY`, y que el uso (`--help`) de cada grupo liste exactamente estos subcomandos.
 */
export const CLI_COMMANDS: Record<string, string[]> = {
  welcome: [],
  doctor: [],
  day: [],
  alerts: [],
  reminders: [],
  cleanup: [],
  profile: [],
  plan: [],
  preview: [],
  apply: [],
  reconcile: [],
  drafts: [],
  status: [],
  browser: ["setup", "status"],
  mcp: [],
  "mcp-config": [],
  azure: ["connect", "login", "orgs", "use", "expires", "logout", "activity", "projects", "find", "item", "board", "code", "manage", "hus", "hu-permission", "team", "ceco", "fields", "style", "task", "hours", "delete"],
  ripor: ["setup", "preview", "apply", "delete-preview", "status", "login", "logout", "session", "catalog", "list", "month", "suggest", "reconcile", "check", "gate"],
  calendar: ["day", "meetings", "confirm", "ignore", "download", "connect", "disconnect"],
  mail: ["day"],
  chat: ["login", "disconnect", "status", "read", "template", "draft", "send", "reconcile"],
  dev: ["azure", "add", "scan", "repos", "remove", "evidence", "day"],
  github: ["connect", "device", "status", "emails", "disconnect"],
  google: ["connect", "disconnect", "login", "logout", "status"],
  secrets: ["audit"],
  report: ["hours", "rules", "team-review"],
};

/**
 * Comandos sin herramienta MCP y por qué. Solo dos clases (la prueba de contrato lo exige):
 * "Login:" (navegador visible o entrada oculta de un secreto) y "Configuración:" (ajustes que la persona
 * decide en su terminal). Todo lo demás tiene herramienta.
 */
export const CLI_ONLY: Record<string, string> = {
  "azure connect": "Login: pide el PAT con entrada oculta (o LINKY_AZURE_PAT_INPUT en la terminal de la persona).",
  "azure login": "Login: navegador visible para que la persona inicie sesión.",
  "ripor login": "Login: navegador visible o cookie pegada con entrada oculta (o LINKY_RIPOR_SESSION_INPUT).",
  "calendar connect": "Login: pide la dirección secreta iCal con entrada oculta (o LINKY_CALENDAR_ICAL_INPUT); con --extra, la de otra cuenta.",
  "chat login": "Login: navegador visible para iniciar sesión en Google y elegir el chat de reporte.",
  "chat disconnect": "Configuración: olvida el chat de reporte; lo decide la persona.",
  "google login": "Login: navegador visible para iniciar sesión en Google; con --account, en una cuenta adicional.",
  "ripor catalog": "Configuración: proyectos, tareas y transportes que Ripor le ofrece a la persona.",
  "ripor setup": "Configuración: proyecto de área, tarea y transporte de Ripor; Linky los toma solo del último día reportado.",
  "chat template": "Configuración: formato de los mensajes del área.",
  "github connect": "Login: «Conectar con GitHub» espera la autorización en pantalla, o pide el token con entrada oculta (o LINKY_GITHUB_TOKEN_INPUT). El asistente usa github_device.",
  "github disconnect": "Configuración: olvida una cuenta de GitHub y su acceso; lo decide la persona.",
  "dev scan": "Configuración: repos en carpetas locales del equipo de la persona (solo CLI; en Azure se usa dev azure).",
  "dev remove": "Configuración: quita un repo personal del registro.",
  "azure use": "Configuración: cambia la organización principal.",
  "azure expires": "Configuración: registra el vencimiento del PAT (linky_alerts y linky_doctor avisan).",
  "azure logout": "Configuración: borra credenciales locales; lo decide la persona.",
  "ripor logout": "Configuración: borra la sesión local de Ripor; lo decide la persona.",
  "calendar disconnect": "Configuración: borra la dirección iCal guardada (o, con --account, una cuenta adicional); lo decide la persona.",
  "google connect": "Login: termina «Continuar con Google» con el código de un solo uso que recibe la web.",
  "google disconnect": "Configuración: quita el permiso de la cuenta de Google conectada (o, con --account, una adicional); lo decide la persona.",
  "google logout": "Configuración: cierra la sesión de Google del navegador de Linky; lo decide la persona.",
  browser: "Configuración: genera la configuración local de un MCP de navegador externo.",
  mcp: "Configuración: inicia el propio servidor MCP.",
  "mcp-config": "Configuración: imprime cómo registrar el servidor MCP en el cliente.",
};
