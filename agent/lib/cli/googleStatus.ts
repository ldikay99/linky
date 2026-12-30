/**
 * Las cuentas de Google de la persona: cuál es la principal y cuáles son adicionales, qué se lee de cada una, si funciona y cómo se
 * arregla. Sale de la misma revisión que `doctor`, así que sirve igual con la sesión del navegador, «Continuar con Google», el puente o
 * la dirección iCal, y también donde Linky no puede abrir un navegador.
 */
import { browserForbidden } from "../browser/shared.js";
import { googleClient } from "../google/oauth.js";
import { runDoctor, type Check } from "./doctorCmd.js";

type Estado = "conectada" | "por actualizar" | "hay que volver a conectarla" | "no respondió" | "le faltan permisos";
export type GoogleAccountStatus = { cuenta: string | null; conexion: string; lee: string; estado: Estado; detalle?: string; arreglo?: string };
export type GoogleStatus = {
  /** ¿La principal funciona con algo que lee también los correos (sesión, permiso o puente)? */
  googleSession: boolean;
  principal: GoogleAccountStatus | null;
  cuentasAdicionales: GoogleAccountStatus[];
  uso: string;
  /** Cómo se agrega otra en esta instalación y qué se leería de ella (depende de si aquí se puede abrir una ventana o entrar con Google). */
  agregarOtra: string;
  /** Cómo conectar la principal, si no hay ninguna. */
  arreglo?: string;
};

const EXTRA = /^google adicional /;
/** Cómo está conectada la principal: el nombre de cada revisión de `doctor`. */
const MAIN: Record<string, { conexion: string; lee: string }> = {
  "google cuenta": { conexion: "Continuar con Google", lee: "Calendar y Gmail" },
  "google puente": { conexion: "Puente de Linky", lee: "Calendar, Gmail, Drive y hojas de cálculo" },
  google: { conexion: "sesión en el navegador de Linky", lee: "Calendar y Gmail" },
  "google calendar": { conexion: "dirección iCal", lee: "solo Calendar" },
};
const VIA: Record<NonNullable<Check["forma"]>, { conexion: string; lee: string }> = {
  navegador: { conexion: MAIN.google.conexion, lee: "Calendar y Gmail" },
  google: MAIN["google cuenta"],
  ical: MAIN["google calendar"],
};
const USE = "Ripor, Google Chat, Drive, las hojas de cálculo y todo lo que se escribe usan la cuenta principal. De las adicionales solo se lee; sus reuniones y correos entran en el día con el nombre de su cuenta.";

/** El camino que de verdad existe aquí: el mismo que ofrece Conectores. */
function addAnother(): string {
  if (!onWeb()) return "npm run linky -- google login --account <correo> (abre su ventana; lee Calendar y Gmail) o, solo su calendario, npm run linky -- calendar connect --extra";
  const at = "Conectores › Google › «Agregar otra cuenta de Google»";
  if (!browserForbidden()) return `${at}: escribe el correo y entra en la ventana que se abre. Se leen Calendar y Gmail.`;
  if (googleClient()) return `${at} › «Continuar con otra cuenta de Google». Se leen Calendar y Gmail.`;
  return `${at}: pega la dirección secreta de su calendario (con esa cuenta, en Google Calendar: Configuración › su calendario › Integrar el calendario › Dirección secreta en formato iCal). Se lee solo Calendar: sus reuniones entran en el día; sus correos, no. Aquí no se inicia sesión con otra cuenta.`;
}

const onWeb = () => process.env.LINKY_SECRET_ACTOR === "web";

function state(c: Check, how: { conexion: string; lee: string }, extra: boolean): GoogleAccountStatus {
  // El puente por el navegador se actualiza solo mientras la persona tiene Linky abierta: atrasado no es desconectado.
  if (!c.ok && c.navegador && c.fallo === "vencida") return { cuenta: c.cuenta ?? null, ...how, estado: "por actualizar", detalle: "Sigue conectada: se actualiza sola mientras Linky está abierta en el navegador.", arreglo: "Conectores › Google: «Actualizar Google»" };
  const estado: Estado = c.ok ? "conectada" : c.fallo === "sin_respuesta" ? "no respondió" : c.fallo === "revisar" ? "le faltan permisos" : "hay que volver a conectarla";
  const place = extra ? "Conectores › Google, en esa cuenta: «Volver a conectar»" : "Conectores › Google: volver a conectar la principal";
  const fix = c.ok ? undefined : c.fallo === "sin_respuesta" ? "Reintenta en un momento: la conexión sigue guardada." : onWeb() ? place : c.fix;
  return { cuenta: c.cuenta ?? null, ...how, estado, ...(c.ok || !c.detail ? {} : { detalle: c.detail }), ...(fix ? { arreglo: fix } : {}) };
}

export function googleStatusFrom(checks: Check[]): GoogleStatus {
  const main = checks.filter((c) => MAIN[c.area]);
  const full = main.find((c) => c.area !== "google calendar"), ical = main.find((c) => c.area === "google calendar");
  // Sin sesión pero con la dirección iCal, la principal está conectada: solo que de ella no se leen correos.
  const chosen = full?.ok ? full : ical?.ok ? ical : full && full.fallo !== "falta" ? full : (ical ?? full);
  const principal = chosen && !(chosen.fallo === "falta" && !chosen.cuenta) ? state(chosen, MAIN[chosen.area], false) : null;
  return {
    googleSession: full?.ok === true,
    principal,
    cuentasAdicionales: checks.filter((c) => EXTRA.test(c.area)).map((c) => state(c, VIA[c.forma ?? "navegador"], true)),
    uso: USE,
    agregarOtra: addAnother(),
    ...(principal ? {} : { arreglo: onWeb() ? "Conectores › Google: «Conectar Google»" : "npm run linky -- google login" }),
  };
}

export const googleStatus = async (dataDir?: string): Promise<GoogleStatus> => googleStatusFrom((await runDoctor({ dataDir, only: ["google"] })).checks);
