/**
 * Drive y correo por el puente (puente 5 en adelante): leer un archivo o una carpeta, buscar, y hacer lo que la persona permitió
 * (copiar, mover, renombrar, compartir, subir, crear carpetas, enviar un correo) con su permiso de Google. Lo que crea o envía lleva
 * una clave: si la misma orden llega otra vez (una respuesta que se perdió y se repite), el script devuelve lo que ya hizo.
 * Quién puede qué (compartir fuera del equipo, enviar como el área) lo decide quien llama; aquí solo se habla con Google.
 */
import { createHash } from "node:crypto";
import { DriveSchemas, driveIdOf, type DriveFile } from "../../shared/puente.js";
import { expected, isExpected } from "../errors.js";
import type { UserRow } from "../store/db.js";
import type { Puente } from "./puente.js";

/** Versión del puente que sabe de Drive y de enviar correos. */
export const DRIVE_BRIDGE = 5;
/** Buscar por ruta, traer archivos y reemplazar su contenido. */
export const DRIVE_FILES_BRIDGE = 6;
export const DRIVE_NEW_BRIDGE = "Para Drive y el correo hace falta la versión nueva del puente de Google: quien administra Linky la publica en Personas › Plataforma › Puente de Google y luego cada persona pulsa Volver a conectar Google.";
/** Errores del script antes de escribir: se sabe que no quedó nada. Cualquier otro, o ninguna respuesta, deja la duda. */
const BEFORE = new Set(["permiso", "sin_permiso", "limite", "cambio", "no_abre", "sin_drive", "sin_gmail", "desconocida", "ocupada"]);
/** Lo que se escribe espera más: una subida o un correo con adjunto puede tardar. */
const WRITE_WAIT_MS = 5 * 60_000;

export type DriveOp = "drive_copiar" | "drive_mover" | "drive_renombrar" | "drive_compartir" | "drive_subir" | "drive_carpeta" | "drive_reemplazar";
export type Sent = { id: string; hilo: string; de: string; ya?: boolean };
/** `uncertain`: no se sabe si quedó; repetirla es seguro (la clave evita duplicar), pero primero se mira. */
export type WriteResult<T> = { ok: true; value: T } | { ok: false; uncertain: boolean; text: string };

export type Drive = ReturnType<typeof createDrive>;

/** La clave de una orden: la misma automatización, el mismo paso y el mismo día (o la misma tarjeta del chat) dan la misma. */
export const orderKey = (...parts: Array<string | number>) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);

export function createDrive(deps: { puente: Puente }) {
  const { puente } = deps;

  async function ready(user: UserRow, min = DRIVE_BRIDGE) {
    const v = await puente.version(user.id);
    if (!v) throw expected("Conecta tu Google en Conectores › Google para usar Drive y el correo.", 409);
    if (v < min) throw expected(DRIVE_NEW_BRIDGE, 409);
  }
  const idOf = (ref: string) => {
    const id = driveIdOf(ref);
    if (!id) throw expected(`«${ref.slice(0, 80)}» no es un enlace de Drive. Pega el enlace del archivo o de la carpeta.`, 400);
    return id;
  };
  const read = async <T>(user: UserRow, body: Record<string, unknown>, parse: (v: unknown) => T, signal?: AbortSignal, min?: number): Promise<T> => {
    await ready(user, min);
    try {
      return parse(await puente.ask(user, "hoja_leer", body, signal));
    } catch (e) {
      if (isExpected(e) && /versión anterior/.test((e as Error).message)) throw expected(DRIVE_NEW_BRIDGE, 409);
      throw e;
    }
  };

  /** Un archivo o una carpeta por su enlace (o id). Solo lee. */
  const info = (user: UserRow, ref: string, signal?: AbortSignal) => read(user, { op: "drive_info", archivo: idOf(ref) }, (v) => DriveSchemas.archivo.parse(v), signal);
  /** Lo mismo y, si es una carpeta, lo que tiene. Solo lee. */
  const open = (user: UserRow, ref: string, signal?: AbortSignal) => read(user, { op: "drive_info", archivo: idOf(ref), contenido: true }, (v) => DriveSchemas.archivo.parse(v), signal);
  /** Archivos por su nombre, en una carpeta o en todo su Drive. Solo lee. */
  const find = (user: UserRow, nombre: string, carpeta?: string, signal?: AbortSignal) => read(user, { op: "drive_buscar", nombre, ...(carpeta ? { carpeta: idOf(carpeta) } : {}) }, (v) => DriveSchemas.lista.parse(v).archivos, signal);

  /** Por nombre o ruta, también dentro de subcarpetas. Con un puente anterior, solo un nombre y sin bajar a subcarpetas. */
  async function search(user: UserRow, partes: string[], carpeta?: string, signal?: AbortSignal) {
    if (partes.length === 1 && (await puente.version(user.id)) === DRIVE_BRIDGE) return { archivos: await find(user, partes[0], carpeta, signal), total: 0 };
    return read(user, { op: "drive_ruta", partes, ...(carpeta ? { carpeta: idOf(carpeta) } : {}) }, (v) => DriveSchemas.ruta.parse(v), signal, DRIVE_FILES_BRIDGE);
  }
  /** Un archivo con su ruta y su versión de ahora. Solo lee. */
  const locate = (user: UserRow, ref: string, signal?: AbortSignal) => read(user, { op: "drive_info", archivo: idOf(ref), ruta: true }, (v) => DriveSchemas.archivo.parse(v), signal, DRIVE_FILES_BRIDGE);
  /** El archivo con su contenido (lo de Google, como Office). Solo lee. */
  const download = (user: UserRow, ref: string, signal?: AbortSignal) => read(user, { op: "drive_bajar", archivo: idOf(ref) }, (v) => DriveSchemas.bajar.parse(v), signal, DRIVE_FILES_BRIDGE);

  /** Hace lo permitido y espera la respuesta. `extra`: lo pesado (el archivo o los adjuntos), que no pasa por la base. */
  async function write<T>(user: UserRow, op: DriveOp | "correo_enviar", body: Record<string, unknown>, parse: (v: unknown) => T, extra?: Record<string, unknown>): Promise<WriteResult<T>> {
    await ready(user);
    const id = await puente.send(user, "hoja_leer", { op, ...body }, extra);
    const t = await puente.wait(user, id, WRITE_WAIT_MS);
    if (!t) return { ok: false, uncertain: true, text: "Google aún no responde: no se sabe si quedó." };
    const error = (t.result as { error?: { clase?: string; texto?: string } } | null)?.error;
    if (t.status === "hecha" && !error) {
      try {
        return { ok: true, value: parse(t.result) };
      } catch {
        return { ok: false, uncertain: true, text: "Google respondió algo que Linky no reconoce: no se sabe si quedó." };
      }
    }
    const clase = error?.clase ?? "google";
    if (clase === "desconocida") return { ok: false, uncertain: false, text: DRIVE_NEW_BRIDGE };
    return { ok: false, uncertain: !BEFORE.has(clase), text: error?.texto ?? "Google no respondió." };
  }
  const file = (v: unknown) => DriveSchemas.archivo.parse(v);

  return {
    ready,
    idOf,
    info,
    open,
    find,
    search,
    locate,
    download,
    /** Contenido nuevo para el mismo archivo, solo si sigue como se vio (`base`: su md5; `antes`: su nombre). */
    replace: (user: UserRow, o: { archivo: string; nombre: string; antes: string; base: string }, bytes: Buffer) => write(user, "drive_reemplazar", { ...o, md5: createHash("md5").update(bytes).digest("hex") }, file, { contenido: bytes.toString("base64") }),
    /** Una copia (de una plantilla, con los textos cambiados en un Doc o una hoja de Google). */
    copy: (user: UserRow, o: { archivo: string; nombre: string; carpeta?: string; reemplazos?: Array<{ buscar: string; poner: string }>; clave: string }) => write(user, "drive_copiar", o, file),
    /** A otra carpeta, solo si sigue en las que se vieron (`antes`). */
    move: (user: UserRow, o: { archivo: string; carpeta: string; antes: string[] }) => write(user, "drive_mover", o, file),
    /** Otro nombre, solo si se sigue llamando `antes`. */
    rename: (user: UserRow, o: { archivo: string; nombre: string; antes: string }) => write(user, "drive_renombrar", o, file),
    share: (user: UserRow, o: { archivo: string; personas: Array<{ correo: string; rol: string }>; avisar: boolean; mensaje?: string }) => write(user, "drive_compartir", o, file),
    /** Sube un documento de Linky a una carpeta. */
    upload: (user: UserRow, o: { carpeta: string; nombre: string; tipo: string; clave: string }, bytes: Buffer) => write(user, "drive_subir", { carpeta: o.carpeta, nombre: o.nombre, mime: o.tipo, clave: o.clave, md5: createHash("md5").update(bytes).digest("hex") }, file, { contenido: bytes.toString("base64") }),
    folder: (user: UserRow, o: { padre: string; nombre: string; clave: string }) => write(user, "drive_carpeta", o, file),
    /** Envía un correo desde su Gmail (`de`: la dirección del área, si la tiene en «Enviar como»). */
    mail: (user: UserRow, o: { para: string[]; cc: string[]; asunto: string; cuerpo: string; de?: string; clave: string }, adjuntos: Array<{ nombre: string; tipo: string; bytes: Buffer }> = []) =>
      write(user, "correo_enviar", o, (v) => DriveSchemas.enviado.parse(v) as Sent, adjuntos.length ? { adjuntos: adjuntos.map((a) => ({ nombre: a.nombre, tipo: a.tipo, md5: createHash("md5").update(a.bytes).digest("hex"), contenido: a.bytes.toString("base64") })) } : undefined),
  };
}

export type { DriveFile };
