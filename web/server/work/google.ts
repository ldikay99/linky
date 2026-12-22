/**
 * Drive y correo en las automatizaciones y en el chat: lo que haría cada paso (con los nombres reales de los archivos y carpetas,
 * leídos ahora) y hacerlo cuando la persona lo permite. Los documentos que arma Linky (informe de horas, evidencia de una Task) se
 * arman en la vista previa y se guardan en su espacio temporal: lo que se sube o se adjunta es exactamente lo que se mostró.
 *
 * Por rol: cada persona comparte y escribe a su líder y a sus compañeros del área (y responde a quien le escribió); el líder,
 * además, a su equipo y fuera de él (eso siempre pregunta, salvo que lo autorizara al crearla), arma el informe de su equipo y
 * envía como la dirección del área (la que tiene en «Enviar como» de Gmail).
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { HOURS_STATE_LABEL, type HoursPerson, type TeamHours } from "../../shared/hours.js";
import type { AzureDetail, AzureRow } from "../../shared/protocol.js";
import { cannot, driveIdOf, type DriveFile } from "../../shared/puente.js";
import { roleCan } from "../../shared/roles.js";
import { DRIVE_ROLE_LABEL, LINKY_DOC_LABEL, fillFlow, fillItem, usesItem, type AutomationStep, type LinkyDoc } from "../../shared/work.js";
import { buildDocument } from "../documents/build.js";
import { expected, isExpected } from "../errors.js";
import type { Workspace } from "../linky/workspace.js";
import type { Drive } from "../puente/drive.js";
import type { Store, UserRow } from "../store/db.js";

/** Lo que el flujo lleva de un paso a otro: lo del disparador y lo que dejó cada paso, y lo de cada HU o Task por su número. */
export type Flow = { data: Record<string, string>; items: Record<string, Record<string, string>> };
export const newFlow = (data: Record<string, string> = {}): Flow => ({ data: { ...data }, items: {} });
/** Un texto con los datos de la HU o Task (si hay) y los del flujo. */
export const fillAll = (t: string, flow: Flow, r?: Pick<AzureRow, "id" | "titulo" | "estado" | "persona" | "hu">) => fillFlow(r ? fillItem(t, r) : t, { ...flow.data, ...(r ? flow.items[String(r.id)] : {}) });

type Doc = { nombre: string; tipo: string; file: string; sha: string };
type Who = { correo: string; rol?: string };
/** Una acción ya resuelta: los ids reales y los nombres que se mostraron. `item`: la HU o Task de la que sale. */
export type GoogleAction =
  | { op: "copiar"; archivo: string; origen: string; nombre: string; carpeta?: string; reemplazos: Array<{ buscar: string; poner: string }>; clave: string; item?: number }
  | { op: "mover"; archivo: string; nombre: string; carpeta: string; antes: string[]; item?: number }
  | { op: "renombrar"; archivo: string; antes: string; nombre: string; item?: number }
  | { op: "compartir"; archivo: string; nombre: string; personas: Who[]; avisar: boolean; item?: number }
  | { op: "subir"; carpeta: string; doc: Doc; clave: string; item?: number }
  | { op: "reemplazar"; archivo: string; antes: string; nombre: string; base: string; doc: Doc; item?: number }
  | { op: "carpeta"; padre: string; nombre: string; clave: string; item?: number }
  | { op: "correo"; para: string[]; cc: string[]; asunto: string; cuerpo: string; de?: string; adjuntos: Doc[]; clave: string; item?: number };
/** `siempre`: por qué pregunta aunque su modo no lo pida (compartir o escribir fuera de su equipo). */
export type GooglePlan = { acciones: GoogleAction[]; lineas: string[]; avisos: string[]; siempre: string | null };
export type GoogleStep = Extract<AutomationStep, { tipo: `drive_${string}` | "correo" }>;

export type GoogleDeps = {
  store: Store;
  drive: () => Drive | undefined;
  workspaceFor: (u: UserRow) => Workspace;
  /** Su informe de horas del sprint en curso, o el de su equipo (líder). */
  hoursOf?: (u: UserRow, team: boolean) => Promise<HoursPerson | TeamHours>;
  /** Una HU o Task con sus comentarios y adjuntos (la evidencia). */
  item?: (u: UserRow, id: number) => Promise<AzureDetail>;
  leaderOf: (u: UserRow) => Promise<UserRow | null>;
  today: () => string;
};

const MAX_ITEMS = 20;
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
const fileLine = (f: Pick<DriveFile, "nombre">) => `«${f.nombre}»`;
const canAdd = (f: DriveFile) => {
  if (!f.puedeAgregar) throw expected(cannot(f, "agregarle archivos"), 409);
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const strip = (html: string) => html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\n{3,}/g, "\n\n").trim();

export function googleWork(deps: GoogleDeps) {
  const drive = () => {
    const d = deps.drive();
    if (!d) throw expected("Drive y el correo no están disponibles en este servidor.", 409);
    return d;
  };

  // ---- a quién: su líder, su equipo, compañeros del área o fuera
  /** Quién está dentro del área de la persona (su equipo) y, para el líder, quiénes confirmó. */
  async function circle(user: UserRow) {
    const all = (await deps.store.listUsers()).filter((u) => !u.disabledAt && u.email);
    const can = roleCan(user.role);
    const leader = await deps.leaderOf(user);
    const mates = all.filter((u) => u.id === user.id || u.id === leader?.id || (user.leaderId && user.leaderConfirmed && u.leaderId === user.leaderId && u.leaderConfirmed) || (u.leaderId === user.id && u.leaderConfirmed) || can.everyone);
    const team = all.filter((u) => u.id !== user.id && (can.everyone || (u.leaderId === user.id && u.leaderConfirmed)));
    return { area: new Set(mates.map((u) => plain(u.email!))), team, leader };
  }
  /**
   * Los correos de una lista (lider, equipo, su_persona, remitente o correos). Una persona solo llega a su área (y a quien le
   * escribió); el líder también fuera, y eso lo dice `fuera`.
   */
  async function recipients(user: UserRow, list: string[], rows: AzureRow[], flow: Flow, what: string): Promise<{ correos: string[]; fuera: string[] }> {
    const can = roleCan(user.role);
    const c = await circle(user);
    const out = new Set<string>();
    const reply = flow.data.remitenteCorreo ? plain(flow.data.remitenteCorreo) : "";
    for (const raw of list) {
      const x = raw.trim();
      if (/^lider$/i.test(x)) {
        if (!c.leader?.email) throw expected("Aún no has elegido tu líder en Mensajes.", 409);
        out.add(plain(c.leader.email));
      } else if (/^equipo$/i.test(x)) {
        if (!can.teamView) throw expected(`${what} con todo un equipo es del líder.`, 409);
        for (const u of c.team) out.add(plain(u.email!));
      } else if (/^su_persona$/i.test(x)) {
        for (const r of rows) if (r.correo && EMAIL.test(r.correo)) out.add(plain(r.correo));
      } else if (/^remitente$/i.test(x)) {
        if (!reply) throw expected("No hay a quién responder: no llegó un correo.", 409);
        out.add(reply);
      } else {
        const e = plain(fillAll(x, flow, rows[0]));
        if (!EMAIL.test(e)) throw expected(`«${x.slice(0, 80)}» no es un correo.`, 400);
        out.add(e);
      }
    }
    const correos = [...out].slice(0, 50);
    const fuera = correos.filter((e) => !c.area.has(e) && e !== reply);
    if (fuera.length && !can.teamWrites) throw expected(`Con tu rol, ${what.toLowerCase()} es con tu líder y tus compañeros del área: ${fuera.join(", ")} no está en tu equipo. Fuera del equipo lo hace tu líder.`, 409);
    return { correos, fuera };
  }

  // ---- documentos que arma Linky
  async function saveDoc(user: UserRow, nombre: string, formato: "xlsx" | "pdf", spec: unknown): Promise<Doc> {
    const b = await buildDocument(spec, { author: user.name || user.email || "Linky", today: deps.today() });
    const ws = deps.workspaceFor(user);
    await mkdir(ws.scratchDir, { recursive: true, mode: 0o700 });
    const file = path.join(ws.scratchDir, `automatizacion-${randomUUID()}.${formato}`);
    await writeFile(file, b.bytes, { mode: 0o600 });
    return { nombre: `${safeName(nombre)}.${formato}`, tipo: formato === "pdf" ? "application/pdf" : XLSX, file, sha: sha(b.bytes) };
  }
  const H = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
  async function hoursDoc(user: UserRow, team: boolean, formato: "xlsx" | "pdf", nombre: string): Promise<{ doc: Doc; resumen: string }> {
    if (!deps.hoursOf) throw expected("El informe de horas no está disponible en este servidor.", 409);
    if (team && !roleCan(user.role).teamView) throw expected("El informe de horas del equipo es del líder.", 409);
    const r = await deps.hoursOf(user, team);
    const cols = [{ titulo: "Fecha" }, { titulo: "Día" }, { titulo: "Estado" }, { titulo: "Esperado", formato: "decimal" }, { titulo: "Azure", formato: "decimal" }, { titulo: "Ripor", formato: "decimal" }, { titulo: "Diferencia", formato: "decimal" }];
    if (!("people" in r)) {
      if (r.status !== "ok" || !r.report) throw expected(r.error ?? "Conecta Azure DevOps para armar tu informe de horas.", 409);
      const rep = r.report;
      const filas = rep.dias.map((d) => [d.fecha, d.dia, HOURS_STATE_LABEL[d.estado], H(d.esperado), H(d.azure), H(d.ripor), H(d.diferencia)]);
      const title = `Informe de horas · ${rep.sprint.nombre}`;
      const spec = formato === "xlsx" ? { formato, titulo: title, hojas: [{ nombre: "Horas", columnas: cols, filas, totales: true }] } : { formato, titulo: title, subtitulo: user.name || user.email || undefined, orientacion: "horizontal", secciones: [{ titulo: "", bloques: [{ tipo: "tabla", columnas: cols, filas, totales: true }] }] };
      return { doc: await saveDoc(user, nombre || `Informe de horas - ${rep.sprint.nombre} - ${user.name || user.email}`, formato, spec), resumen: `${rep.dias.length} días de ${rep.sprint.nombre}: ${H(rep.totales.azure) ?? "sin lectura"} h en Azure y ${H(rep.totales.ripor) ?? "sin lectura"} h en Ripor de ${H(rep.totales.esperado)} esperadas` };
    }
    const per = [{ titulo: "Persona" }, { titulo: "Sprint" }, { titulo: "Esperado", formato: "decimal" }, { titulo: "Azure", formato: "decimal" }, { titulo: "Ripor", formato: "decimal" }, { titulo: "Diferencia", formato: "decimal" }, { titulo: "Nota" }];
    const resumen = r.people.map((p) => (p.report ? [p.name, p.report.sprint.nombre, H(p.report.totales.esperado), H(p.report.totales.azure), H(p.report.totales.ripor), H(p.report.totales.diferencia), p.report.diasConDiferencias.length ? `${p.report.diasConDiferencias.length} días con diferencia` : ""] : [p.name, "", null, null, null, null, p.status === "sin_conectar" ? "Sin conectar Azure DevOps" : (p.error ?? "No se pudo leer")]));
    const detalle = r.people.flatMap((p) => (p.report ? p.report.dias.map((d) => [p.name, d.fecha, d.dia, HOURS_STATE_LABEL[d.estado], H(d.esperado), H(d.azure), H(d.ripor), H(d.diferencia)]) : []));
    const title = `Horas del equipo · ${r.sprintLabel || "sprint en curso"}`;
    const spec =
      formato === "xlsx"
        ? { formato, titulo: title, hojas: [{ nombre: "Resumen", columnas: per, filas: resumen, totales: true }, { nombre: "Por día", columnas: [{ titulo: "Persona" }, ...cols], filas: detalle }] }
        : { formato, titulo: title, orientacion: "horizontal", secciones: [{ titulo: "Resumen", bloques: [{ tipo: "tabla", columnas: per, filas: resumen, totales: true }] }, { titulo: "Por día", bloques: [{ tipo: "tabla", columnas: [{ titulo: "Persona" }, ...cols], filas: detalle.slice(0, 900) }] }] };
    return { doc: await saveDoc(user, nombre || `Horas del equipo - ${r.sprintLabel || "sprint"}`, formato, spec), resumen: `${r.people.length} personas de ${r.sprintLabel || "su sprint"}` };
  }
  async function evidenceDoc(user: UserRow, row: AzureRow, formato: "xlsx" | "pdf", nombre: string): Promise<{ doc: Doc; resumen: string }> {
    if (!deps.item) throw expected("La evidencia no está disponible en este servidor.", 409);
    const it = await deps.item(user, row.id);
    const datos = [
      ["Número", `#${it.id}`],
      ["Título", it.titulo],
      ["Estado", it.estado],
      ["Persona", it.persona || ""],
      ...(it.hu ? [["HU", `#${it.hu}`]] : []),
      ["Sprint", it.sprint],
      ...(it.estimado !== undefined ? [["Horas estimadas", String(it.estimado)]] : []),
      ...(it.hechas !== undefined ? [["Horas reales", String(it.hechas)]] : []),
    ];
    const textos = it.comentarios.map((c) => strip(c.texto)).filter(Boolean).slice(-10);
    const anexos = [...it.adjuntos, ...it.enlaces, ...it.prs.map((p) => `PR ${p.id}: ${p.titulo} (${p.url})`)].slice(0, 40);
    const title = `Evidencia #${it.id}`;
    const cols = [{ titulo: "Campo" }, { titulo: "Valor" }];
    const spec =
      formato === "xlsx"
        ? { formato, titulo: title, hojas: [{ nombre: "Evidencia", columnas: cols, filas: [...datos, ...textos.map((t) => ["Evidencia", t.slice(0, 2_000)]), ...anexos.map((a) => ["Adjunto o enlace", a])] }] }
        : {
            formato,
            titulo: title,
            subtitulo: it.titulo.slice(0, 200),
            secciones: [
              { titulo: "Datos", bloques: [{ tipo: "tabla", columnas: cols, filas: datos }] },
              { titulo: "Evidencia", bloques: textos.length ? textos.map((t) => ({ tipo: "parrafo", texto: t.slice(0, 4_000) })) : [{ tipo: "parrafo", texto: "La Task no tiene comentarios de evidencia.", estilo: "nota" }] },
              ...(anexos.length ? [{ titulo: "Adjuntos y enlaces", bloques: [{ tipo: "lista", items: anexos }] }] : []),
            ],
          };
    return { doc: await saveDoc(user, nombre || `Evidencia ${it.id} - ${it.titulo}`, formato, spec), resumen: `#${it.id} con ${textos.length} ${textos.length === 1 ? "comentario" : "comentarios"} y ${anexos.length} adjuntos o enlaces` };
  }
  /** Arma un documento de Linky. `row`: la Task, para la evidencia. */
  const makeDoc = (user: UserRow, kind: LinkyDoc, formato: "xlsx" | "pdf", nombre: string, row?: AzureRow) => (kind === "evidencia" ? evidenceDoc(user, row!, formato, nombre) : hoursDoc(user, kind === "horas_equipo", formato, nombre));

  // ---- lo que haría cada paso
  /** El archivo de un paso: un enlace, una hoja vinculada por su nombre, o el que dejó el disparador o un paso anterior. */
  async function fileOf(user: UserRow, ref: string, flow: Flow, r: AzureRow | undefined, sheetFile?: (u: UserRow, hoja: string) => Promise<{ archivo: string } | null>): Promise<string | null> {
    const v = fillAll(ref, flow, r).trim();
    if (!v || /\{(archivo|carpeta)\}/.test(v)) return null;
    const id = driveIdOf(v);
    if (id) return id;
    const s = sheetFile ? await sheetFile(user, v) : null;
    if (s) return s.archivo;
    throw expected(`«${v.slice(0, 80)}» no es un enlace de Drive, «Mi unidad» ni una hoja vinculada. Búscalo por su nombre o pega su enlace.`, 400);
  }

  /**
   * Lo que haría un paso de Drive o de correo, con los nombres reales. `key`: la clave de cada orden (la misma automatización, paso
   * y día). `dry`: «Ver qué haría ahora»: no arma documentos.
   */
  async function plan(user: UserRow, s: GoogleStep, o: { rows: AzureRow[]; flow: Flow; key: (n: string | number) => string; dry: boolean; sheetFile?: (u: UserRow, hoja: string) => Promise<{ archivo: string } | null> }): Promise<GooglePlan> {
    const out: GooglePlan = { acciones: [], lineas: [], avisos: [], siempre: null };
    const d = drive();
    const { rows, flow } = o;
    const can = roleCan(user.role);
    const each = (texts: string[]) => (texts.some(usesItem) && rows.length ? rows.slice(0, MAX_ITEMS) : [undefined]);
    if (rows.length > MAX_ITEMS && (s.tipo === "drive_subir" || s.tipo === "correo")) out.avisos.push(`Eran ${rows.length}: se tomaron las primeras ${MAX_ITEMS}.`);
    const folder = async (ref: string, r?: AzureRow) => {
      const id = await fileOf(user, ref, flow, r, o.sheetFile);
      if (!id) return null;
      const f = await d.info(user, id);
      if (!f.carpeta) throw expected(`«${f.nombre}» no es una carpeta: pega el enlace de una carpeta de Drive.`, 400);
      return f;
    };
    const target = async (ref: string, r?: AzureRow) => {
      const id = await fileOf(user, ref, flow, r, o.sheetFile);
      return id ? d.info(user, id) : null;
    };
    const later = "el archivo del paso anterior";

    switch (s.tipo) {
      case "drive_crear":
      case "drive_copiar": {
        const src = s.tipo === "drive_crear" ? s.plantilla : s.archivo;
        for (const r of each([s.nombre, src])) {
          const from = await target(src, r);
          const to = s.carpeta ? await folder(s.carpeta, r) : null;
          const nombre = fillAll(s.nombre, flow, r).trim() || (from ? `Copia de ${from.nombre}` : "Copia");
          const reemplazos = s.tipo === "drive_crear" ? s.reemplazos.map((x) => ({ buscar: x.buscar, poner: fillAll(x.poner, flow, r) })) : [];
          if (from?.puedeCopiar === false) throw expected(cannot(from, "copiarlo"), 409);
          if (to) canAdd(to);
          if (from?.carpeta) throw expected(`«${from.nombre}» es una carpeta: se copian archivos.`, 400);
          out.lineas.push(`Crear «${nombre}» copiando ${from ? fileLine(from) : later}${to ? ` en la carpeta ${fileLine(to)}` : ""}${reemplazos.length ? `, con ${reemplazos.map((x) => `«${x.buscar}» → «${x.poner}»`).join(", ")}` : ""}`);
          if (from) out.acciones.push({ op: "copiar", archivo: from.id, origen: from.nombre, nombre, ...(to ? { carpeta: to.id } : {}), reemplazos, clave: o.key(r?.id ?? "uno"), ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "drive_mover": {
        for (const r of each([s.archivo, s.carpeta])) {
          const f = await target(s.archivo, r);
          const to = await folder(s.carpeta, r);
          if (f && to && f.padres.length === 1 && f.padres[0] === to.id) {
            out.avisos.push(`${fileLine(f)} ya está en ${fileLine(to)}.`);
            continue;
          }
          if (f && !f.puedeEditar) throw expected(cannot(f, "moverlo"), 409);
          if (to) canAdd(to);
          out.lineas.push(`Mover ${f ? fileLine(f) : later} a la carpeta ${to ? fileLine(to) : "del paso anterior"}`);
          if (f && to) out.acciones.push({ op: "mover", archivo: f.id, nombre: f.nombre, carpeta: to.id, antes: f.padres, ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "drive_renombrar": {
        for (const r of each([s.archivo, s.nombre])) {
          const f = await target(s.archivo, r);
          const nombre = fillAll(s.nombre, flow, r).trim();
          if (f && f.nombre === nombre) {
            out.avisos.push(`${fileLine(f)} ya se llama así.`);
            continue;
          }
          if (f && !f.puedeEditar) throw expected(cannot(f, "renombrarlo"), 409);
          out.lineas.push(`Renombrar ${f ? fileLine(f) : later} como «${nombre}»`);
          if (f) out.acciones.push({ op: "renombrar", archivo: f.id, antes: f.nombre, nombre, ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "drive_compartir": {
        for (const r of each([s.archivo, ...s.con])) {
          const f = await target(s.archivo, r);
          const who = await recipients(user, s.con, r ? [r] : rows, flow, "Compartir");
          if (!who.correos.length) {
            out.avisos.push("No había con quién compartir.");
            continue;
          }
          if (f && !f.puedeCompartir) throw expected(cannot(f, "compartirlo"), 409);
          out.lineas.push(`Compartir ${f ? fileLine(f) : later} con ${who.correos.join(", ")} (${DRIVE_ROLE_LABEL[s.rol]})${s.avisar ? ", con aviso por correo" : ""}`);
          if (who.fuera.length) out.siempre = `Comparte fuera de tu equipo: ${who.fuera.join(", ")}.`;
          if (f) out.acciones.push({ op: "compartir", archivo: f.id, nombre: f.nombre, personas: who.correos.map((correo) => ({ correo, rol: s.rol })), avisar: s.avisar, ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "drive_subir": {
        if (s.documento === "horas_equipo" && !can.teamView) throw expected("El informe de horas del equipo es del líder.", 409);
        const list = s.documento === "evidencia" ? rows.slice(0, MAX_ITEMS) : [undefined];
        if (s.documento === "evidencia" && !list.length) {
          out.avisos.push("No había ninguna Task de la que subir la evidencia.");
          break;
        }
        for (const r of list) {
          const to = await folder(s.carpeta, r);
          const nombre = fillAll(s.nombre, flow, r).trim();
          const what = s.documento === "evidencia" ? `la evidencia de #${r!.id} «${r!.titulo}»` : LINKY_DOC_LABEL[s.documento].toLowerCase();
          if (o.dry) {
            out.lineas.push(`Armaría ${what} en ${s.formato === "pdf" ? "PDF" : "Excel"} y lo subiría a ${to ? `la carpeta ${fileLine(to)}` : "la carpeta del paso anterior"}`);
            continue;
          }
          if (!to) throw expected("Falta la carpeta de Drive donde subirlo.", 400);
          canAdd(to);
          const made = await makeDoc(user, s.documento, s.formato, nombre, r);
          out.lineas.push(`Subir «${made.doc.nombre}» a la carpeta ${fileLine(to)}: ${made.resumen}`);
          out.acciones.push({ op: "subir", carpeta: to.id, doc: made.doc, clave: o.key(r?.id ?? "uno"), ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "drive_carpeta": {
        for (const r of each([s.padre, s.nombre])) {
          const parent = await folder(s.padre, r);
          const nombre = fillAll(s.nombre, flow, r).trim();
          if (parent) canAdd(parent);
          out.lineas.push(`Crear la carpeta «${nombre}» en ${parent ? fileLine(parent) : "la carpeta del paso anterior"} (si ya existe, usa esa)`);
          if (parent) out.acciones.push({ op: "carpeta", padre: parent.id, nombre, clave: o.key(r?.id ?? "uno"), ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "correo": {
        if (s.como && !can.teamWrites) throw expected("Enviar como la dirección del área es del líder.", 409);
        if (s.adjunto === "horas_equipo" && !can.teamView) throw expected("El informe de horas del equipo es del líder.", 409);
        const per = usesItem(`${s.asunto} ${s.cuerpo}`) || s.adjunto === "evidencia";
        const list = per && rows.length ? rows.slice(0, MAX_ITEMS) : [undefined];
        if (s.adjunto === "evidencia" && !rows.length) {
          out.avisos.push("No había ninguna Task de la que adjuntar la evidencia.");
          break;
        }
        for (const r of list) {
          const to = await recipients(user, s.para, r ? [r] : rows, flow, "Enviar correos");
          const cc = await recipients(user, s.cc, r ? [r] : rows, flow, "Enviar correos");
          if (!to.correos.length) {
            out.avisos.push("No había a quién escribirle.");
            continue;
          }
          const asunto = fillAll(s.asunto, flow, r).replace(/[\r\n]+/g, " ").trim().slice(0, 250);
          const cuerpo = fillAll(s.cuerpo, flow, r);
          const adjuntos: Doc[] = [];
          let att = "";
          if (s.adjunto !== "ninguno") {
            if (o.dry) att = `, con ${s.adjunto === "evidencia" ? `la evidencia de #${r!.id}` : LINKY_DOC_LABEL[s.adjunto].toLowerCase()} en ${s.formato === "pdf" ? "PDF" : "Excel"}`;
            else {
              const made = await makeDoc(user, s.adjunto, s.formato, "", r);
              adjuntos.push(made.doc);
              att = `, con «${made.doc.nombre}» (${made.resumen})`;
            }
          }
          out.lineas.push(`Correo${s.como ? ` como ${s.como}` : ""} a ${to.correos.join(", ")}${cc.correos.length ? ` (copia: ${cc.correos.join(", ")})` : ""}: «${asunto}»${att}`, `Texto: ${cuerpo.replace(/\s+/g, " ").slice(0, 300)}${cuerpo.length > 300 ? "…" : ""}`);
          const fuera = [...to.fuera, ...cc.fuera];
          if (fuera.length) out.siempre = `Escribe fuera de tu equipo: ${[...new Set(fuera)].join(", ")}.`;
          out.acciones.push({ op: "correo", para: to.correos, cc: cc.correos, asunto, cuerpo, ...(s.como ? { de: s.como } : {}), adjuntos, clave: o.key(r?.id ?? "uno"), ...(r ? { item: r.id } : {}) });
        }
        break;
      }
      case "drive_buscar":
        break;
    }
    return out;
  }

  /** Busca un archivo por su nombre (solo lee): su enlace queda en el flujo. */
  async function find(user: UserRow, s: Extract<GoogleStep, { tipo: "drive_buscar" }>, flow: Flow, sheetFile?: (u: UserRow, hoja: string) => Promise<{ archivo: string } | null>): Promise<string[]> {
    const d = drive();
    const nombre = fillAll(s.nombre, flow).trim();
    const carpeta = s.carpeta ? await fileOf(user, s.carpeta, flow, undefined, sheetFile) : null;
    const found = await d.find(user, nombre, carpeta ?? undefined);
    const exact = found.find((f) => plain(f.nombre) === plain(nombre)) ?? found[0];
    if (!exact) throw expected(`No encontré «${nombre}»${carpeta ? " en esa carpeta" : " en tu Drive"}.`, 404);
    put(flow, exact);
    return [`Encontrado ${fileLine(exact)}: ${exact.enlace}`, ...(found.length > 1 ? [`Había ${found.length} con ese nombre: se tomó el más reciente.`] : [])];
  }

  /** Lo que deja un archivo en el flujo: su id, nombre, enlace y (si es carpeta) la carpeta. */
  function put(flow: Flow, f: DriveFile, item?: number) {
    const v = { archivo: f.id, nombre: f.nombre, enlace: f.enlace, ...(f.carpeta ? { carpeta: f.id } : {}) };
    Object.assign(flow.data, v);
    if (item !== undefined) flow.items[String(item)] = { ...flow.items[String(item)], ...v };
  }

  /** Hace lo permitido, en orden. Lo que se creó queda en el flujo para los pasos siguientes. Lo incierto lo dice y detiene. */
  async function apply(user: UserRow, p: GooglePlan, flow: Flow): Promise<{ status: "hecha" | "fallida"; detail: string[]; uncertain?: boolean }> {
    const d = drive();
    const detail: string[] = [];
    let any = false;
    const fail = (what: string, r: { uncertain: boolean; text: string }) => {
      detail.push(r.uncertain ? `No se supo si quedó ${what}: ${r.text} Mira en Drive o en tu correo antes de repetirla; si la ejecutas otra vez hoy, no se duplica.` : `No se hizo ${what}: ${r.text}`);
      return { status: "fallida" as const, detail, uncertain: r.uncertain };
    };
    const bytesOf = async (doc: Doc) => {
      const b = await readFile(doc.file).catch(() => null);
      if (!b || sha(b) !== doc.sha) throw expected(`El documento «${doc.nombre}» ya no está como se mostró: ejecútala otra vez para armarlo de nuevo.`, 409);
      return b;
    };
    for (const x of p.acciones) {
      try {
        if (x.op === "copiar") {
          const r = await d.copy(user, { archivo: x.archivo, nombre: x.nombre, ...(x.carpeta ? { carpeta: x.carpeta } : {}), reemplazos: x.reemplazos, clave: x.clave });
          if (!r.ok) return fail(`la copia «${x.nombre}»`, r);
          put(flow, r.value, x.item);
          detail.push(`${r.value.ya ? "Ya estaba" : "Creado"} ${fileLine(r.value)}: ${r.value.enlace}`, ...(r.value.avisos ?? []));
        } else if (x.op === "mover") {
          const r = await d.move(user, { archivo: x.archivo, carpeta: x.carpeta, antes: x.antes });
          if (!r.ok) return fail(`el cambio de carpeta de «${x.nombre}»`, r);
          put(flow, r.value, x.item);
          detail.push(`${fileLine(r.value)} ${r.value.ya ? "ya estaba en esa carpeta" : "quedó en su carpeta nueva"}.`);
        } else if (x.op === "renombrar") {
          const r = await d.rename(user, { archivo: x.archivo, nombre: x.nombre, antes: x.antes });
          if (!r.ok) return fail(`el nombre nuevo de «${x.antes}»`, r);
          put(flow, r.value, x.item);
          detail.push(`«${x.antes}» ahora se llama ${fileLine(r.value)}.`);
        } else if (x.op === "compartir") {
          const r = await d.share(user, { archivo: x.archivo, personas: x.personas.map((w) => ({ correo: w.correo, rol: w.rol ?? "lector" })), avisar: x.avisar });
          if (!r.ok) return fail(`el permiso de «${x.nombre}»`, r);
          put(flow, r.value, x.item);
          const done = (r.value.compartido ?? []).filter((c) => !c.ya).map((c) => c.correo);
          detail.push(done.length ? `${fileLine(r.value)} compartido con ${done.join(", ")}.` : `${fileLine(r.value)}: ya lo tenían.`);
        } else if (x.op === "subir") {
          const r = await d.upload(user, { carpeta: x.carpeta, nombre: x.doc.nombre, tipo: x.doc.tipo, clave: x.clave }, await bytesOf(x.doc));
          if (!r.ok) return fail(`«${x.doc.nombre}»`, r);
          put(flow, r.value, x.item);
          detail.push(`${r.value.ya ? "Ya estaba en Drive" : "Subido"} ${fileLine(r.value)}: ${r.value.enlace}`);
        } else if (x.op === "reemplazar") {
          const r = await d.replace(user, { archivo: x.archivo, nombre: x.nombre, antes: x.antes, base: x.base }, await bytesOf(x.doc));
          if (!r.ok) return fail(`el reemplazo de «${x.antes}»`, r);
          put(flow, r.value, x.item);
          detail.push(`${r.value.ya ? "Ya tenía ese contenido" : "Reemplazado el contenido de"} ${fileLine(r.value)}: ${r.value.enlace}`);
        } else if (x.op === "carpeta") {
          const r = await d.folder(user, { padre: x.padre, nombre: x.nombre, clave: x.clave });
          if (!r.ok) return fail(`la carpeta «${x.nombre}»`, r);
          put(flow, r.value, x.item);
          detail.push(`${r.value.ya ? "Se usa la carpeta" : "Carpeta creada"} ${fileLine(r.value)}: ${r.value.enlace}`);
        } else {
          const files = await Promise.all(x.adjuntos.map(async (a) => ({ nombre: a.nombre, tipo: a.tipo, bytes: await bytesOf(a) })));
          const r = await d.mail(user, { para: x.para, cc: x.cc, asunto: x.asunto, cuerpo: x.cuerpo, ...(x.de ? { de: x.de } : {}), clave: x.clave }, files);
          if (!r.ok) return fail(`el correo «${x.asunto}»`, r);
          const asAlias = x.de && r.value.de && !plain(r.value.de).includes(plain(x.de));
          detail.push(`${r.value.ya ? "Ya se había enviado" : "Correo enviado"} a ${x.para.join(", ")}: «${x.asunto}»`, ...(asAlias ? [`Salió como ${r.value.de}: ${x.de} no está en «Enviar como» de tu Gmail.`] : []));
        }
        any = true;
        await deps.store.audit(user.id, `google.${x.op}`, "ok");
      } catch (e) {
        if (!isExpected(e)) throw e;
        return { status: "fallida", detail: [...detail, (e as Error).message] };
      }
    }
    await drop(p);
    return { status: any || !p.acciones.length ? "hecha" : "fallida", detail };
  }

  /** Borra los documentos armados para una vista previa que ya no se usa. */
  async function drop(p: Pick<GooglePlan, "acciones">) {
    for (const x of p.acciones) for (const doc of x.op === "subir" || x.op === "reemplazar" ? [x.doc] : x.op === "correo" ? x.adjuntos : []) await rm(doc.file, { force: true }).catch(() => undefined);
  }

  /** La huella de lo que se mostró (sin los bytes, con la de cada documento). */
  const hashOf = (p: GooglePlan) => createHash("sha256").update(JSON.stringify(p.acciones)).digest("hex");

  /** Para el chat: un archivo o carpeta por su enlace, o los que se llaman así (en una carpeta o en todo su Drive). Solo lee. */
  async function look(user: UserRow, o: { enlace?: string; nombre?: string; carpeta?: string }, sheetFile?: (u: UserRow, hoja: string) => Promise<{ archivo: string } | null>): Promise<DriveFile | DriveFile[]> {
    const d = drive();
    if (o.enlace) {
      const id = await fileOf(user, o.enlace, newFlow(), undefined, sheetFile);
      if (!id) throw expected("Pega el enlace del archivo o de la carpeta.", 400);
      return d.open(user, id);
    }
    if (!o.nombre) throw expected("Di el enlace o el nombre.", 400);
    const carpeta = o.carpeta ? await fileOf(user, o.carpeta, newFlow(), undefined, sheetFile) : null;
    return d.find(user, o.nombre, carpeta ?? undefined);
  }
  /** Una carpeta por su enlace, comprobando que lo sea y que se pueda agregar en ella. */
  async function folderOf(user: UserRow, ref: string, sheetFile?: (u: UserRow, hoja: string) => Promise<{ archivo: string } | null>): Promise<DriveFile> {
    const id = await fileOf(user, ref, newFlow(), undefined, sheetFile);
    if (!id) throw expected("Di la carpeta de Drive (su enlace).", 400);
    const f = await drive().info(user, id);
    if (!f.carpeta) throw expected(`«${f.nombre}» no es una carpeta: pega el enlace de una carpeta de Drive.`, 400);
    canAdd(f);
    return f;
  }

  return { plan, apply, find, drop, hashOf, recipients, makeDoc, fileOf, look, folderOf, drive };
}
export type GoogleWork = ReturnType<typeof googleWork>;
