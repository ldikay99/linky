/**
 * Puente de Google y hojas de cálculo: lo que envía el puente (google/puente/Puente.gs), lo que muestra la interfaz y los
 * límites que comparten. Lo que llega del puente son datos de la persona: se valida todo y lo que sobra se descarta.
 */
import { z } from "zod";
import { MSG } from "./messages.js";
import type { PlanBody, PlanFormat, PlanView } from "./plan.js";

export const PUENTE = {
  version: 7,
  /** Vida del código que lleva a la persona de Linky a Google (o de Ripor a Linky). */
  codeMs: 10 * 60_000,
  /** Sin noticias por más de esto, el puente dejó de funcionar. */
  staleMs: 15 * 60_000,
  /** Por el navegador: cada cuánto pregunta Linky abierta, y cuánto silencio significa que no hay una página de Google junto a ella. */
  browserS: 30,
  browserGoneMs: 150_000,
  maxCells: 200,
  /** Un Excel de Drive más grande no se edita: viaja completo por el puente en cada cambio. */
  maxExcelBytes: 10 * 1024 * 1024,
} as const;
/** Lo que cabe en una vuelta del puente: un Excel completo en base64 y lo demás. */
export const LAP_BODY_BYTES = Math.ceil((PUENTE.maxExcelBytes * 4) / 3) + 4 * 1024 * 1024;

/**
 * Cómo se hablan Linky y el puente. `directo`: Google alcanza a Linky por internet y la llama cada minuto. `navegador`: no la
 * alcanza (red interna, túnel) y los datos pasan por el navegador de la persona mientras tiene Linky abierta.
 */
export type BridgeMode = "directo" | "navegador";
/** ¿Podría Google llegar a esta dirección? La misma regla que `linkyEsPublica_` en el script; que llegue de verdad lo prueba él. */
export function googleCouldReach(origin: string): boolean {
  if (!URL.canParse(origin)) return false;
  const { protocol, hostname: h } = new URL(origin);
  return protocol === "https:" && h.includes(".") && !/\.(localhost|local|lan|internal|intranet|home|corp|test|example)$/.test(h) && !/^(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(h);
}
/** De dónde escribe la página del puente: Google le da a cada script su propia dirección. */
export const GOOGLE_PAGE_ORIGIN = /^https:\/\/[a-z0-9-]+-script\.googleusercontent\.com$/;

const text = (max: number) => z.string().transform((s) => s.slice(0, max));
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ms = z.number().int().nonnegative();
const link = z.string().max(2_000).refine((u) => /^https?:\/\//i.test(u));

const event = z.object({
  id: text(300),
  titulo: text(500),
  todo: z.boolean(),
  inicio: z.union([ms, ymd]),
  fin: z.union([ms, ymd]),
  repite: z.boolean().default(false),
  respuesta: z.enum(["ACCEPTED", "DECLINED", "TENTATIVE", "NEEDS-ACTION"]).optional(),
  organizador: text(320).optional(),
  asistentes: z.number().int().min(0).max(100_000).default(0),
  meet: link.optional(),
  lugar: text(500).optional(),
  adjuntos: z.array(z.object({ url: link, titulo: text(300).optional(), tipo: text(120).optional() })).max(20).default([]),
  enlaces: z.array(link).max(20).default([]),
});
const mail = z.object({ id: text(100), hilo: text(100), caja: z.enum(["enviado", "recibido"]), asunto: text(500), personas: z.array(text(320)).max(20), hora: ms, etiquetas: z.array(text(200)).max(20).optional() });

const raw = z.union([z.string().max(50_000), z.number(), z.boolean(), z.object({ fecha: z.string().max(30) })]);
const byColumn = z.record(z.string().regex(/^\d{1,3}$/), z.string().max(50_000)).default({});
const row = z.union([
  z.object({ n: z.number().int().positive(), ajena: z.literal(true) }),
  z.object({ n: z.number().int().positive(), h: z.string().max(40), v: z.array(raw).max(200), t: byColumn, f: byColumn, m: byColumn, /** Cómo se ve cada celda con fondo o negrita: «B7B7B7», «B7B7B7*» (en negrita) o «*». */ e: z.record(z.string().regex(/^\d{1,3}$/), z.string().regex(/^([0-9A-F]{6})?\*?$/)).optional() }),
]);

const deliveries = z.array(z.object({ id: z.string().min(1).max(80), datos: z.unknown().optional(), error: z.object({ clase: text(30), texto: text(300) }).optional() })).max(20).default([]);

const zone = z.object({ f: z.number().int(), c: z.number().int(), h: z.number().int(), w: z.number().int() });
/** Una entrega del puente: los datos de una tarea o por qué no se pudo. */
export const PuenteSchemas = {
  canje: z.object({ codigo: z.string().min(20).max(200), correo: z.string().trim().toLowerCase().max(320), version: z.number().int() }),
  vuelta: z.object({ version: z.number().int(), entregas: deliveries }),
  /** Por el navegador: además, con qué cuenta de Google está abierta la página. */
  vueltaNavegador: z.object({ version: z.number().int(), correo: z.string().trim().toLowerCase().max(320), entregas: deliveries }),
  calendario: z.object({ eventos: z.array(event).max(1_500) }),
  correo: z.object({ correos: z.array(mail).max(500) }),
  hojaInfo: z.object({
    titulo: text(300),
    zona: text(60),
    idioma: text(20),
    pestanas: z.array(z.object({ gid: z.number().int().nonnegative(), nombre: text(200), filas: z.number().int().nonnegative(), columnas: z.number().int().nonnegative(), muestra: z.array(z.array(text(300)).max(200)).max(15) })).max(60),
  }),
  /** `protegidas`: zonas que el dueño protegió y la persona no puede cambiar (`libres`: lo que sí, dentro de ellas). */
  hojaLeer: z.object({ /** La fila de encima de los títulos, con las celdas combinadas repetidas en cada columna. */ arriba: z.array(text(1_000)).max(200).optional(), /** El color que el formato condicional pone a un valor exacto. */ leyenda: z.array(z.object({ valor: text(40), fondo: z.string().regex(/^[0-9A-F]{6}$/), rango: text(60) })).max(300).optional(), protegidas: z.array(zone.extend({ libres: z.array(zone).max(200) })).max(200).optional(), titulo: text(300), pestana: text(200), zona: text(60), idioma: text(20), encabezados: z.array(text(1_000)).max(200), filas: z.array(row).max(1_000), ultima: z.number().int(), maxima: z.number().int(), columnas: z.number().int(), hayMas: z.boolean() }),
  /** Crear, renombrar o borrar una pestaña (solo el líder, en la hoja del plan del área). */
  pestana: z.object({ gid: z.number().int().nonnegative(), nombre: text(200), borrada: z.boolean().optional() }),
  hojaCambio: z.object({ estado: z.enum(["hecha", "cambio", "rechazada", "incierta", "sin_aplicar", "distinta"]), motivo: text(400).optional(), celdas: z.array(text(12)).max(200).optional() }),
};
const excelMeta = z.object({
  nombre: text(300),
  md5: z.string().regex(/^[0-9a-f]{32}$/),
  revision: text(200).optional(),
  modificado: text(40).optional(),
  quien: text(200).optional(),
  tamano: z.number().int().nonnegative(),
  puedeEditar: z.boolean(),
});
const base64 = z.string().max(LAP_BODY_BYTES).regex(/^[A-Za-z0-9+/]*={0,2}$/);
/** Excel guardado en Drive: lo que devuelve el puente al bajarlo, subirlo y restaurarlo. `contenido`: el archivo en base64. */
export const ExcelSchemas = {
  bajar: z.object({ meta: excelMeta, igual: z.boolean().optional(), contenido: base64.optional() }),
  subir: z.object({ estado: z.enum(["subida", "cambio"]), meta: excelMeta, subida: z.object({ md5: z.string().regex(/^[0-9a-f]{32}$/), revision: text(200).optional() }).optional(), contenido: base64.optional() }),
  restaurar: z.object({ estado: z.enum(["restaurada", "cambio"]), meta: excelMeta }),
};
export type ExcelMeta = z.infer<typeof excelMeta>;

/** Un archivo o una carpeta de Drive como lo ve la persona. `ya`: lo pedido ya estaba hecho (la misma orden llegó otra vez). */
const driveFile = z.object({
  id: z.string().regex(/^[\w-]{10,200}$/),
  nombre: text(500),
  tipo: text(200),
  carpeta: z.boolean(),
  enlace: link,
  padres: z.array(z.string().max(200)).max(10).default([]),
  version: z.number().int().nonnegative().default(0),
  modificado: text(40).default(""),
  quien: text(200).optional(),
  puedeEditar: z.boolean().default(false),
  puedeCompartir: z.boolean().default(false),
  puedeAgregar: z.boolean().default(false),
  puedeCopiar: z.boolean().optional(),
  /** De quién es: de la persona (`propio`), de otra (`dueno`) o de una unidad compartida. Sin ellos, no se sabe. */
  propio: z.boolean().optional(),
  dueno: text(320).optional(),
  unidad: z.boolean().optional(),
  ya: z.boolean().optional(),
  md5: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  /** Lo que tiene una carpeta; `hayMas`: tiene más. */
  hijos: z.array(z.object({ nombre: text(500), tipo: text(200), carpeta: z.boolean(), enlace: link, modificado: text(40).default("") })).max(100).optional(),
  hayMas: z.boolean().optional(),
  tamano: z.number().int().nonnegative().optional(),
  /** Las carpetas donde está. */
  ruta: text(2_000).optional(),
  /** Quién lo puede ver: correos, dominios o `*` (cualquiera con el enlace). Sin él, no se sabe. */
  acceso: z.array(text(320)).max(600).optional(),
  cambiados: z.number().int().nonnegative().optional(),
  avisos: z.array(text(300)).max(10).optional(),
  compartido: z.array(z.object({ correo: text(320), rol: text(20), ya: z.boolean().optional() })).max(50).optional(),
});
/** Drive y correo por el puente: lo que devuelve cada tarea. */
export const DriveSchemas = {
  archivo: driveFile,
  lista: z.object({ archivos: z.array(driveFile).max(50) }),
  /** Lo hallado por ruta. `falta`: la parte que no está; `hay`: lo que sí hay donde se buscó; `cortado`: se llegó al tope;
   * `parecidos`: ninguno lleva todas sus palabras, son los más cercanos. */
  ruta: z.object({ archivos: z.array(driveFile).max(50), total: z.number().int().nonnegative().default(0), falta: text(500).optional(), hay: z.array(text(500)).max(30).optional(), cortado: z.boolean().optional(), parecidos: z.boolean().optional() }),
  /** Un archivo con su contenido; `exportado`: la extensión con la que sale uno de Google; `cortado`: no cupo entero. */
  bajar: driveFile.extend({ contenido: base64, exportado: text(10).optional(), cortado: z.boolean().optional() }),
  versiones: z.object({
    archivos: z.array(z.union([driveFile, z.object({ id: z.string().max(200), error: text(300) })])).max(20),
    carpetas: z.array(z.union([z.object({ id: z.string().max(200), hijos: z.array(driveFile).max(50) }), z.object({ id: z.string().max(200), error: text(300) })])).max(5),
  }),
  enviado: z.object({ id: text(100), hilo: text(100), de: text(320).default(""), ya: z.boolean().optional() }),
};
export type DriveFile = z.infer<typeof driveFile>;
/** De quién es, si no es de la persona. */
export const ownerOf = (f: Pick<DriveFile, "propio" | "dueno" | "unidad">): string | null =>
  f.unidad ? "está en una unidad compartida" : f.propio === false ? (f.dueno ? `es de ${f.dueno}` : "es de otra persona") : null;
/** Por qué no se puede (`que`: «editarlo», «moverlo»…) y de quién es, para saber a quién pedírselo. */
export const cannot = (f: Pick<DriveFile, "nombre" | "propio" | "dueno" | "unidad">, que: string) => {
  const de = ownerOf(f);
  return `Puedes ver «${f.nombre}», pero no ${que}${de ? `: ${de}` : ""}.`;
};
export type SheetRead = z.infer<typeof PuenteSchemas.hojaLeer>;
export type SheetReadRow = Extract<SheetRead["filas"][number], { h: string }>;
export type RawValue = z.infer<typeof raw>;

// ---------------------------------------------------------------------------------------------------------- hojas

/** Qué filas puede tocar alguien: todas las de la pestaña, o las que en una columna tienen su valor. */
export type SheetLimit = { tipo: "todo" } | { tipo: "filas"; columna: string; valor: string };
export type SheetTab = { gid: number; nombre: string; encabezado: number; columnas: string[]; filas: number };
/** `excel`: un archivo .xlsx guardado en Drive; se edita en su sitio, como nueva versión del mismo archivo. */
export type SheetBody = { archivo: string; titulo: string; pestanas: SheetTab[]; excel?: boolean; /** La vinculó el chat por su enlace, no la persona en Conectores. */ sola?: boolean; /** Es la hoja del plan de trabajo del área. */ plan?: PlanBody };
/** `plan`: la pestaña es la de la persona en el plan del área, con su formato. */
export type SheetShareBody = { archivo: string; titulo: string; pestana: SheetTab; limite: SheetLimit; excel?: boolean; plan?: PlanFormat };

export type SheetView = {
  id: string;
  titulo: string;
  enlace: string;
  /** De quién es, si la compartió otra persona. */
  de?: string;
  /** Un archivo de Excel guardado en Drive. */
  excel?: boolean;
  pestanas: Array<SheetTab & { limite: SheetLimit }>;
  personas?: Array<{ persona: string; nombre: string; gid: number; limite: SheetLimit }>;
  /** El plan de trabajo del área. */
  plan?: PlanView;
};
export type SheetChange = { id: string; hoja: string; pestana: string; estado: string; detalle: string[]; motivo?: string; creado: number; deshacer: boolean; /** No se supo si quedó: la persona mira la hoja y lo dice. */ porConfirmar: boolean; /** Excel de Drive: lo que cambió de verdad, leído otra vez del archivo después de subirlo. */ verificado?: string[] };
export type SheetsView = { hojas: SheetView[]; cambios: SheetChange[]; equipo: Array<{ id: string; nombre: string }>; conectado: boolean };
/** `siempre`: por qué se pregunta en cualquier modo. */
export type SheetPreview = { id: string; snapshotHash: string; resumen: string[]; avisos: string[]; siempre?: string };

const gid = z.number({ error: MSG.invalid }).int().nonnegative();
export const SheetSchemas = {
  link: z.object({ enlace: z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(500, { error: MSG.sheetLink }) }),
  shares: z.object({
    personas: z
      .array(
        z.object({
          persona: z.uuid({ error: MSG.invalid }),
          gid,
          encabezado: z.number({ error: MSG.invalid }).int().min(0).max(100, { error: MSG.invalid }),
          limite: z.discriminatedUnion("tipo", [
            z.object({ tipo: z.literal("todo") }),
            z.object({ tipo: z.literal("filas"), columna: z.string().trim().min(1, { error: "Elige la columna que dice de quién es cada fila." }).max(300), valor: z.string().trim().min(1, { error: "Escribe el nombre como aparece en la hoja." }).max(300) }),
          ]),
        }),
      )
      .max(200, { error: MSG.invalid }),
  }),
  confirm: z.object({ quedo: z.boolean({ error: MSG.invalid }) }),
  apply: z.object({ snapshot: z.string().min(10).max(100) }),
  chatSpace: z.object({ enlace: z.string({ error: MSG.chatLink }).trim().max(1_000, { error: MSG.chatLink }), nombre: z.string({ error: MSG.required }).trim().min(1, { error: MSG.required }).max(80, { error: MSG.tooLong(80) }), equipo: z.boolean().default(false) }),
  bridgeUrl: z.object({ url: z.union([z.literal(""), z.string().trim().regex(/^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros|a\/[\w.-]+\/macros)\/s\/[\w-]{20,120}\/exec$/, { error: MSG.bridgeUrl })]) }),
  /** Desde ripor.co: solo las cookies de su sesión. */
  riporHandOff: z.object({ codigo: z.string().min(20).max(200), sesion: z.string().min(20).max(20_000) }),
};

/** Si lo puede ver alguien de fuera de la empresa de la persona (otro dominio o cualquiera con el enlace), o no se sabe. */
export function seenOutside(acceso: string[] | undefined, email: string): boolean {
  const own = email.split("@").at(-1)!.toLowerCase();
  return !acceso || !own || acceso.some((x) => x.split("@").at(-1)!.toLowerCase() !== own);
}

/** La raíz del Drive de la persona, como la nombra la gente. */
export const isDriveRoot = (s: string) => /^(ra[ií]z|root|(la )?ra[ií]z de (mi )?(drive|unidad)|mi (unidad|drive)|my drive)$/i.test(s.normalize("NFC").replace(/\s+/g, " ").trim());

// El de una unidad («Mi unidad» o compartida) es más corto que los demás.
const DRIVE_ID = /^(?:[\w-]{20,100}|0A[\w-]{6,30}PVA)$/;

/** Id de un archivo o carpeta de Drive: de su enlace (Docs, Sheets, Slides, Drive o una carpeta), el id tal cual o «Mi unidad» (`root`). */
export function driveIdOf(ref: string): string | null {
  const v = ref.trim();
  if (isDriveRoot(v)) return "root";
  if (DRIVE_ID.test(v)) return v;
  const u = URL.canParse(v) ? new URL(v) : null;
  if (!u || u.protocol !== "https:" || !["docs.google.com", "drive.google.com"].includes(u.hostname)) return null;
  if (/^\/drive\/(?:u\/\d+\/)?my-drive\/?$/.test(u.pathname)) return "root";
  const id = /\/(?:d|folders)\/([\w-]+)/.exec(u.pathname)?.[1] ?? u.searchParams.get("id");
  return id && DRIVE_ID.test(id) ? id : null;
}

/** Id del archivo de un enlace de Google Sheets o de Drive; `excel` si es un archivo de Excel guardado en Drive. */
export function sheetIdOf(enlace: string): { id: string; excel: boolean } | null {
  const v = enlace.trim();
  const u = URL.canParse(v) ? new URL(v) : null;
  if (!u || u.protocol !== "https:" || !["docs.google.com", "drive.google.com"].includes(u.hostname)) return null;
  const id = /^\/(?:a\/[\w.-]+\/)?(?:spreadsheets\/(?:u\/\d+\/)?d|file\/(?:u\/\d+\/)?d)\/([\w-]{20,100})/.exec(u.pathname)?.[1];
  if (!id) return null;
  return { id, excel: u.searchParams.get("rtpof") === "true" || u.hostname === "drive.google.com" || id.length < 40 };
}

/** 1 → A, 27 → AA. */
export function columnName(c: number): string {
  let s = "";
  for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export function parseCell(a1: string): { f: number; c: number } | null {
  const m = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(a1.trim());
  if (!m) return null;
  return { f: Number(m[2]), c: [...m[1].toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) };
}

/** Lo que ve el admin para publicar el puente. `cambio`: se publicó con otra dirección de Linky y hay que actualizarlo. */
export type BridgeSetup = { url: string | null; modo: BridgeMode; origen: string; cambio: boolean; archivos: Array<{ nombre: string; contenido: string }>; conectadas: number; personas: number };
/** `modo`: cómo quedó conectada la persona (o cómo quedaría). `conectado`: sus datos están al día. */
export type BridgeStatus = { configurado: boolean; enlazado: boolean; conectado: boolean; modo: BridgeMode; cuenta: string | null; visto: number | null };
/** Lo que Linky responde en cada vuelta por el navegador: tareas para la página de Google y en cuántos segundos volver. */
export type BrowserLap = { tareas: Array<{ id: string; tipo: string } & Record<string, unknown>>; espera: number };
