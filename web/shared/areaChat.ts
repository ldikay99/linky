/**
 * La «cuenta del área para Google Chat»: una cuenta de Google del área (p. ej. la de Data), aparte de la de cada persona, con
 * la que Linky lee el espacio del equipo con sus hilos y escribe en él con hilos y menciones. La conecta el admin o un líder;
 * las automatizaciones de todas las personas la usan para lo suyo.
 *
 * Por la Google Chat API (`api`): con un cliente OAuth de Google Cloud de la empresa, la cuenta autoriza una vez y Linky guarda
 * su permiso cifrado; sirve en el servidor, sin navegador. Solo en el equipo de una persona y sin cliente OAuth, también puede
 * leer con el navegador de Linky (`navegador`).
 */
import { z } from "zod";
import { MSG } from "./messages.js";

/** Un espacio de Google Chat abierto en el navegador (chat.google.com o Chat dentro de Gmail). */
export const SPACE_URL = /^https:\/\/(?:chat\.google\.com\/(?:u\/\d+\/)?(?:app\/)?(?:chat|room)\/[\w-]+|mail\.google\.com\/(?:chat|mail)\/u\/\d+\/[^#\s]*#chat\/space\/[\w-]+)\/?(?:[?#][^\s]*)?$/;
/** El espacio como lo nombra la Chat API. */
export const SPACE_NAME = /^spaces\/[\w-]{4,80}$/;

export const AreaChatSchemas = {
  account: z.object({
    enlace: z
      .string({ error: "Elige el espacio o pega su dirección." })
      .trim()
      .max(500)
      .refine((v) => SPACE_URL.test(v) || SPACE_NAME.test(v), { error: "Elige el espacio o pega su dirección como se ve en el navegador (chat.google.com/room/…)." }),
    nombre: z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(80, { error: MSG.tooLong(80) }),
  }),
  /** El cliente OAuth de Google Cloud (tipo «Aplicación web»). */
  client: z.object({
    id: z.string({ error: MSG.required }).trim().regex(/^[\w.-]{10,200}\.apps\.googleusercontent\.com$/, { error: "El ID de cliente termina en .apps.googleusercontent.com." }),
    secreto: z.string({ error: MSG.required }).trim().min(10, { error: "Pega el secreto del cliente completo." }).max(200, { error: MSG.tooLong(200) }),
  }),
  finish: z.object({ code: z.string().min(10).max(2_000), state: z.string().min(20).max(200) }),
};

export type AreaChatView = {
  /** api: Google Chat API con OAuth; navegador: el de Linky en el equipo de la persona; null: no se puede aquí. */
  modo: "api" | "navegador" | null;
  /** El cliente OAuth: si está, de dónde viene y la dirección de regreso que se registra en Google Cloud. */
  cliente: { listo: boolean; desde: "entorno" | "panel" | "google" | null; redireccion: string };
  /** La cuenta que autorizó la Chat API (sin espacio elegido todavía, o con él). */
  autorizada: { correo: string | null } | null;
  /** El espacio que usa la cuenta. */
  cuenta: {
    espacio: string;
    enlace: string;
    /** La cuenta de Google con que se vio. */
    correo: string | null;
    conectadaPor: string | null;
    desde: number;
    probada: number | null;
    /** Qué falló la última vez, en palabras. */
    problema: string | null;
    /** Iniciar sesión con ventana quedó pendiente (modo navegador). */
    entrando: boolean;
  } | null;
  /** La configura (admin o líder). */
  puede: boolean;
  /** Pone el cliente OAuth (admin). */
  admin: boolean;
  /** Modo navegador: puede abrir la ventana para iniciar sesión. */
  ventana: boolean;
};
