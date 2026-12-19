/**
 * La «cuenta del área para Google Chat»: una cuenta de Google del área (p. ej. la de Data), aparte de la de cada persona, que
 * Linky usa con la sesión de su navegador para leer el espacio del equipo con sus hilos y para escribir en él con hilos y
 * menciones. La conecta el admin o un líder; las automatizaciones de todas las personas la usan para lo suyo.
 */
import { z } from "zod";
import { MSG } from "./messages.js";

/** Un espacio de Google Chat abierto en el navegador (chat.google.com o Chat dentro de Gmail). */
export const SPACE_URL = /^https:\/\/(?:chat\.google\.com\/(?:u\/\d+\/)?(?:app\/)?(?:chat|room)\/[\w-]+|mail\.google\.com\/(?:chat|mail)\/u\/\d+\/[^#\s]*#chat\/space\/[\w-]+)\/?(?:[?#][^\s]*)?$/;

export const AreaChatSchemas = {
  account: z.object({
    enlace: z.string({ error: "Pega la dirección del espacio, como se ve en el navegador." }).trim().max(500).regex(SPACE_URL, { error: "Pega la dirección del espacio como se ve en el navegador (chat.google.com/room/… o mail.google.com/chat/…#chat/space/…)." }),
    nombre: z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(80, { error: MSG.tooLong(80) }),
  }),
};

/** Lo que ve el conector. `puede`: la configura (admin o líder); `navegador`: este Linky puede usarla; `ventana`: puede abrir la ventana para iniciar sesión. */
export type AreaChatView = {
  cuenta: {
    espacio: string;
    enlace: string;
    /** La cuenta de Google con sesión (la que se vio al probarla). */
    correo: string | null;
    conectadaPor: string | null;
    desde: number;
    probada: number | null;
    /** Qué falló la última vez, en palabras. */
    problema: string | null;
    /** Iniciar sesión quedó pendiente (la ventana sigue abierta). */
    entrando: boolean;
  } | null;
  puede: boolean;
  navegador: boolean;
  ventana: boolean;
};
