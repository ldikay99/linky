/**
 * Una automatización dicha en palabras, igual en la interfaz, en la tarjeta de permiso y para el asistente: el disparador
 * (Cuando), las condiciones (Si), cada paso (Entonces) y una frase que resume el flujo.
 */
import { AI_CAN, DRIVE_ROLE_LABEL, LINKY_DOC_LABEL, RULE_TRIGGERS, START, childrenOf, hasBranches, stepNeedsItems, type AiRules, type AutomationConditions, type AutomationStep, type AutomationWhen, type DayRef, type FlowGraphInput, type WorkPhase } from "./work.js";

export const PHASES: Record<WorkPhase, string> = { planeado: "Planeado", en_curso: "En curso", entregado: "Entregado", cerrado: "Cerrado" };
const FASES: Record<WorkPhase, string> = { planeado: "planeadas", en_curso: "en curso", entregado: "entregadas", cerrado: "cerradas" };
export const DAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"] as const;

export const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} y ${xs[xs.length - 1]}`);
const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n).trim()}…` : s);
const isWeek = (d: number[]) => d.length === 5 && [1, 2, 3, 4, 5].every((x) => d.includes(x));
const mine = (p?: string) => !p || /^yo$/i.test(p);
const whose = (p: string | undefined, what: string) => (mine(p) ? `tus ${what}` : /^equipo$/i.test(p!) ? `las ${what} de tu equipo` : `las ${what} de ${p}`);
const sprintName = (s: string) => (/^actual$/i.test(s) ? "el sprint en curso" : /^siguiente$/i.test(s) ? "el sprint siguiente" : /^anterior$/i.test(s) ? "el sprint anterior" : `el sprint ${s}`);
const dayRef = (d: DayRef, day: (ymd: string) => string) => (d === "hoy" ? "el día en que corre" : d === "siguiente_habil" ? "el día hábil siguiente" : day(d));
/** Los datos de cada HU o Task, en palabras. */
const tokens = (s: string) =>
  s
    .replace(/\{autor\}/g, "quien escribió")
    .replace(/\{mensaje\}/g, "su mensaje")
    .replace(/\{numero\}/g, "su número")
    .replace(/\{titulo\}/g, "su título")
    .replace(/\{estado\}/g, "su estado")
    .replace(/\{persona\}/g, "su persona")
    .replace(/\{hu\}/g, "su HU")
    .replace(/\{enlace\}/g, "el enlace del archivo")
    .replace(/\{nombre\}/g, "el nombre del archivo")
    .replace(/\{archivo\}/g, "el archivo")
    .replace(/\{carpeta\}/g, "la carpeta")
    .replace(/\{remitente\}/g, "quien escribió")
    .replace(/\{asunto\}/g, "el asunto")
    .replace(/\{hoy\}/g, "hoy")
    .replace(/\{fila:([^{}]+)\}/g, "«$1» de la fila")
    .replace(/\{nueva:([a-z]+)\}/g, (_, k: string) => `${NEW_WORDS[k] ?? k} de la creada`);
const NEW_WORDS: Record<string, string> = { numero: "el número", titulo: "el título", sprint: "el sprint", estado: "el estado", etiquetas: "las etiquetas", enlace: "el enlace" };
/** Un archivo o carpeta de Drive en palabras: el del paso anterior, una hoja por su nombre o un enlace. */
const fileWords = (ref: string, what = "el archivo") => {
  const r = ref.trim();
  if (!r) return `${what} por elegir`;
  if (r === "{archivo}") return `${what} del paso anterior`;
  if (r === "{carpeta}") return "la carpeta del paso anterior";
  return /^https?:\/\//i.test(r) ? `${what} del enlace` : `«${clip(r, 50)}»`;
};
/** A quién: lider, equipo, su_persona, remitente o correos. */
const people = (xs: string[]) => list(xs.map((x) => (/^lider$/i.test(x) ? "tu líder" : /^equipo$/i.test(x) ? "tu equipo" : /^su_persona$/i.test(x) ? "la persona de cada una" : /^remitente$/i.test(x) ? "quien escribió" : x)));

type W = Partial<AutomationWhen> & { tipo: AutomationWhen["tipo"] };

/** Cuando. `day`: cómo se dice un día (la interfaz y el servidor lo dicen distinto). */
export function whenWords(w: W, day: (ymd: string) => string): string {
  const c = w as Record<string, unknown>;
  if (w.tipo === "solicitud") return "Cuando llegue una solicitud de tu equipo";
  if (w.tipo === "chat") {
    const who = c.de === "equipo" ? "alguien de tu equipo" : "alguien";
    const says = c.contiene ? ` con «${clip(String(c.contiene), 40)}»` : "";
    if (c.evento === "mencion") return `Cuando ${who} te mencione en el espacio de Google Chat${says}`;
    if (c.evento === "mensaje") return `Cuando ${who} escriba en el espacio de Google Chat${says}`;
    const where = c.hilo === "mios" ? "uno de tus hilos" : c.hilo === "cualquiera" ? "un hilo" : "un hilo de la «Revisión Azure»";
    return `Cuando ${who} responda en ${where} de Google Chat${says}`;
  }
  if (w.tipo === "archivo") {
    const files = ((c.archivos as string[] | undefined) ?? []).map((f) => fileWords(f, "la hoja o el archivo"));
    const folder = c.carpeta ? `algo en ${fileWords(String(c.carpeta), "la carpeta")}` : "";
    return `Cuando cambie ${list([...files, folder].filter(Boolean)) || "una hoja o un archivo de Drive"}`;
  }
  if (w.tipo === "correo") {
    const f = [c.de ? `de ${String(c.de)}` : "", c.asunto ? `con «${clip(String(c.asunto), 60)}» en el asunto` : "", c.etiqueta ? `con la etiqueta «${String(c.etiqueta)}»` : ""].filter(Boolean);
    return `Cuando llegue un correo${f.length ? ` ${list(f)}` : ""}`;
  }
  if (w.tipo === "una_vez") return `El ${day(String(c.dia))} a las ${String(c.hora)}`;
  if (w.tipo === "sprint") return `${c.momento === "termina" ? "El último día de cada sprint" : "El primer día de cada sprint"} a las ${String(c.hora)}`;
  if (w.tipo === "regla") {
    const r = (c.reglas as string[] | undefined) ?? [];
    return `Cuando una Task tuya empiece a incumplir ${r.length === 1 ? `la regla ${r[0]} (${RULE_TRIGGERS[r[0] as keyof typeof RULE_TRIGGERS]?.toLowerCase() ?? ""})` : `las reglas ${list(r)}`}`;
  }
  const obj = c.objeto === "hu" ? "HU" : "Task";
  const of = (p: unknown) => (mine(p as string) ? "tuya" : /^equipo$/i.test(String(p)) ? "de tu equipo" : `de ${String(p)}`);
  if (w.tipo === "nueva") return `Cuando te asignen o aparezca una ${obj} ${of(c.persona)} en el sprint`;
  if (w.tipo === "cambio") {
    const items = (c.items as number[] | undefined) ?? [];
    const what = items.length ? `la ${list(items.map((i) => `#${i}`))}` : `una ${obj} ${of(c.persona)}`;
    if (!c.a) return items.length ? `Cuando ${what} cambie de estado` : `Cuando cambie de estado o aparezca una ${obj} ${of(c.persona)}`;
    return `Cuando ${what} pase${c.de ? ` de «${PHASES[c.de as WorkPhase]}»` : ""} a «${PHASES[c.a as WorkPhase]}»`;
  }
  const dias = [...((c.dias as number[] | undefined) ?? [])].sort();
  const days = dias.length === 7 ? "Todos los días" : isWeek(dias) ? "De lunes a viernes" : `Cada ${list(dias.map((d) => DAYS[d - 1]))}`;
  return `${days} a las ${String(c.hora)}${c.saltarFestivos === false ? "" : ", menos festivos"}`;
}

const DATE = { inicia_hoy: " que empiezan ese día", entrega_hoy: " con entrega ese día", vencidas: " con la entrega vencida", cualquiera: "" } as const;

/**
 * Si: a cuáles, en palabras. Vacío si no hay condiciones y el disparador ya dice cuáles, o si ningún paso toca HU o Tasks
 * (`needs` en false) y no se puso ninguna.
 */
export function conditionsWords(s: Partial<AutomationConditions> | undefined, w: W, needs = true): string {
  const si = { items: [], estados: [], fecha: "cualquiera" as const, ...s };
  if (!needs && !si.items.length && !si.estados.length && si.fecha === "cualquiera" && !si.etiqueta && !si.titulo && !si.proyecto && !si.sprint && !si.tipo) return "";
  if (si.items.length) return si.items.length > 4 ? `${si.items.length} HU o Tasks elegidas` : `${si.items.length > 1 ? "las" : "la"} ${list(si.items.map((i) => `#${i}`))}`;
  const fromEvent = w.tipo === "cambio" || w.tipo === "nueva" || w.tipo === "regla" || w.tipo === "chat" || w.tipo === "correo";
  const what = si.tipo === "hu" ? "HU" : si.tipo === "task" ? "Tasks" : fromEvent ? ((w as { objeto?: string }).objeto === "hu" ? "HU" : "Tasks") : "HU y Tasks";
  const parts: string[] = [];
  if (si.estados.length) parts.push(list(si.estados.map((e) => FASES[e])));
  const extra = [
    DATE[si.fecha].trim(),
    si.etiqueta ? `con la etiqueta «${si.etiqueta}»` : "",
    si.titulo ? `con «${si.titulo}» en el título` : "",
    si.proyecto ? `del proyecto ${si.proyecto}` : "",
    si.sprint ? `de ${sprintName(si.sprint)}` : "",
  ].filter(Boolean);
  if (fromEvent && !parts.length && !extra.length && !si.persona) return "";
  const base = fromEvent && !si.persona ? `las ${what}` : whose(si.persona, what);
  return [base, ...parts, ...extra].join(" ");
}

/** Un paso (Entonces) en palabras. `nameOf`: el nombre de una persona por su id. */
export function stepWords(p: AutomationStep | (Partial<AutomationStep> & { tipo: AutomationStep["tipo"] }), day: (ymd: string) => string, nameOf: (id: string) => string | undefined = () => undefined): string {
  const s = p as Record<string, unknown> & { tipo: AutomationStep["tipo"] };
  const str = (k: string) => String(s[k] ?? "");
  switch (s.tipo) {
    case "estado":
      return `Pasarlas a «${PHASES[s.a as WorkPhase] ?? "…"}»`;
    case "entregar":
      return `Entregarlas${s.evidencia ? ` con la evidencia «${clip(tokens(str("evidencia")), 60)}»` : ""}${s.horas !== undefined ? ` y ${String(s.horas)} h reales` : ""}`;
    case "asignar":
      return `Asignarlas a ${mine(str("persona")) ? "ti" : str("persona")}`;
    case "mover":
      return `Moverlas a ${sprintName(str("sprint") || "siguiente")}`;
    case "fechas": {
      const out = [s.dia ? `día ${dayRef(s.dia as DayRef, day)}` : "", s.estimado !== undefined ? `${String(s.estimado)} h estimadas` : "", s.hechas !== undefined ? `${String(s.hechas)} h completadas` : ""].filter(Boolean);
      return `Poner ${list(out) || "fechas u horas"}`;
    }
    case "crear_task":
      return `Crear la Task «${clip(tokens(str("titulo")), 60)}» ${s.hu ? `en la HU #${String(s.hu)}` : "bajo su HU"}${s.horas !== undefined ? `, ${String(s.horas)} h` : ""}${s.dia ? `, ${dayRef(s.dia as DayRef, day)}` : ""}`;
    case "crear_hu": {
      const area = [s.ceco ? `CECO ${clip(tokens(str("ceco")), 40)}` : "", s.servicio ? `servicio ${clip(tokens(str("servicio")), 40)}` : "", s.persona ? `para ${clip(tokens(str("persona")), 40)}` : ""].filter(Boolean);
      return `Crear la HU «${clip(tokens(str("titulo")), 60)}»${s.ceco ? " con el formato del área" : ""} en ${sprintName(str("sprint") || "actual")}${area.length ? ` (${list(area)})` : ""}`;
    }
    case "clonar_hu":
      return `Clonar su HU a ${sprintName(str("sprint") || "siguiente")}${s.conTasks === false ? "" : " con sus Tasks pendientes"}`;
    case "comentar":
      return `Comentar «${clip(tokens(str("texto")), 60)}»`;
    case "etiquetar": {
      const put = (s.poner as string[] | undefined) ?? [];
      const drop = (s.quitar as string[] | undefined) ?? [];
      return list([put.length ? `poner la etiqueta ${list(put)}` : "", drop.length ? `quitar ${list(drop)}` : ""].filter(Boolean)).replace(/^./, (c) => c.toUpperCase()) || "Poner o quitar etiquetas";
    }
    case "cerrar":
      return "Cerrarlas";
    case "cerrar_listas":
      return "Cerrar las Tasks listas para cerrar de tu equipo (con tu permiso)";
    case "crear_sprint":
      return "Crear el sprint siguiente, si aún no existe";
    case "sin_tasks": {
      const where = s.donde === "chat" ? "en el espacio de Google Chat" : s.donde === "ambos" ? "por Linky y en el espacio" : "por Linky";
      return `Recordar a quien no tiene Tasks hoy, ${where}: «${clip(str("texto"), 60)}»`;
    }
    case "informe_horas":
      return `Informe de horas de la semana ${s.alcance === "equipo" ? "de tu equipo" : "tuyo"} (Azure contra Ripor), ${s.donde === "chat" ? "en el espacio de Google Chat" : "en un aviso"}`;
    case "plan":
      return "Poner al día tu pestaña del plan del área";
    case "hoja": {
      const put = list(((s.poner as Array<{ columna: string; valor: string }> | undefined) ?? []).map((x) => `«${x.columna}» en ${x.valor ? `«${clip(tokens(x.valor), 40)}»` : "blanco"}`));
      const b = (s.buscar as { columna?: string; contiene?: string } | undefined) ?? {};
      if (s.filas === "leida") return `En la hoja «${str("hoja")}»${s.pestana ? ` (${str("pestana")})` : ""}, en la fila leída, poner ${put}`;
      return `En la hoja «${str("hoja")}»${s.pestana ? ` (${str("pestana")})` : ""}${s.solo ? `, las que estén en «${PHASES[s.solo as WorkPhase]}»` : ""}: en sus filas (donde «${b.columna ?? ""}» tenga ${tokens(b.contiene ?? "{numero}")}), poner ${put}`;
    }
    case "pestanas": {
      const ps = (s.personas as string[] | undefined) ?? [];
      return `Crear la pestaña del plan de ${ps.length ? list(ps.map((x) => nameOf(x) ?? "una persona")) : "quien de tu equipo aún no tenga"}`;
    }
    case "hoja_leer": {
      const b = (s.buscar as { columna?: string; contiene?: string; vacia?: boolean } | undefined) ?? {};
      if (b.vacia) return `Leer en la hoja «${str("hoja")}»${s.pestana ? ` (${str("pestana")})` : ""} la siguiente fila con «${b.columna ?? ""}» vacía`;
      return `Leer en la hoja «${str("hoja")}»${s.pestana ? ` (${str("pestana")})` : ""} la fila donde «${b.columna ?? ""}» tenga ${b.contiene ? `«${clip(tokens(b.contiene), 40)}»` : "…"}`;
    }
    case "hoja_fila": {
      const put = list(((s.valores as Array<{ columna: string; valor: string }> | undefined) ?? []).map((x) => `«${x.columna}» = ${x.valor ? `«${clip(tokens(x.valor), 40)}»` : "vacía"}`));
      return `Agregar una fila en la hoja «${str("hoja")}»${s.pestana ? ` (${str("pestana")})` : ""}${put ? `: ${put}` : ""}`;
    }
    case "pestana":
      return `Crear en la hoja «${str("hoja")}» la pestaña «${clip(tokens(str("nombre")), 40)}», copia de «${str("modelo")}»`;
    case "drive_crear":
      return `Crear «${clip(tokens(str("nombre")), 60)}» desde la plantilla ${fileWords(str("plantilla"), "la plantilla")}${s.carpeta ? ` en ${fileWords(str("carpeta"), "la carpeta")}` : ""}${(s.reemplazos as unknown[] | undefined)?.length ? `, cambiando ${(s.reemplazos as unknown[]).length} textos` : ""}`;
    case "drive_copiar":
      return `Copiar ${fileWords(str("archivo"))}${s.nombre ? ` como «${clip(tokens(str("nombre")), 60)}»` : ""}${s.carpeta ? ` en ${fileWords(str("carpeta"), "la carpeta")}` : ""}`;
    case "drive_mover":
      return `Mover ${fileWords(s.archivo === undefined ? "{archivo}" : str("archivo"))} a ${fileWords(str("carpeta"), "la carpeta")}`;
    case "drive_renombrar":
      return `Renombrar ${fileWords(s.archivo === undefined ? "{archivo}" : str("archivo"))} como «${clip(tokens(str("nombre")), 60)}»`;
    case "drive_compartir":
      return `Compartir ${fileWords(s.archivo === undefined ? "{archivo}" : str("archivo"))} con ${people((s.con as string[] | undefined) ?? []) || "…"} (${DRIVE_ROLE_LABEL[(s.rol as keyof typeof DRIVE_ROLE_LABEL) ?? "lector"] ?? "puede ver"})`;
    case "drive_subir":
      return `Subir ${(LINKY_DOC_LABEL[s.documento as keyof typeof LINKY_DOC_LABEL] ?? "un documento").replace(/^./, (c) => c.toLowerCase())} en ${s.formato === "pdf" ? "PDF" : "Excel"} a ${fileWords(str("carpeta"), "la carpeta")}`;
    case "drive_buscar":
      return `Buscar «${clip(tokens(str("nombre")), 60)}»${s.carpeta ? ` en ${fileWords(str("carpeta"), "la carpeta")}` : " en tu Drive"} y tomar su enlace`;
    case "drive_carpeta":
      return `Crear la carpeta «${clip(tokens(str("nombre")), 60)}» en ${fileWords(str("padre"), "la carpeta")}`;
    case "correo": {
      const att = s.adjunto && s.adjunto !== "ninguno" ? ` con ${(LINKY_DOC_LABEL[s.adjunto as keyof typeof LINKY_DOC_LABEL] ?? "un adjunto").replace(/^./, (c) => c.toLowerCase())} en ${s.formato === "xlsx" ? "Excel" : "PDF"}` : "";
      return `Enviar un correo a ${people((s.para as string[] | undefined) ?? []) || "…"}: «${clip(tokens(str("asunto")), 60)}»${att}${s.como ? ` como ${str("como")}` : ""}`;
    }
    case "recordar":
      return `Recordarte: ${clip(tokens(str("texto")))}`;
    case "mensaje": {
      const to = str("para");
      const who = to === "lider" ? "tu líder" : to === "equipo" ? "tu equipo" : to === "su_persona" ? "la persona de cada una" : (nameOf(to) ?? "una persona");
      return `Escribirle a ${who}: «${clip(tokens(str("texto")), 80)}»`;
    }
    case "revision":
      return s.publicar ? "Publicar la «Revisión Azure» del equipo en el espacio de Google Chat, cada persona en su hilo" : "Armar la «Revisión Azure» del equipo (vista previa; no publica)";
    case "google_chat":
      return `${s.hilo === "responder" ? "Responder en el hilo de Google Chat" : "Publicar en Google Chat"}${s.mencionar ? (s.hilo === "responder" ? ", mencionando a quien escribió," : ", mencionando a la persona de cada una,") : ""}: «${clip(tokens(str("texto")), 80)}»`;
    case "revisar_persona":
      return "Volver a revisar las reglas de quien escribió y responderle en el hilo si quedó al día o qué le falta";
    case "pedido":
      return `Pedirle a Linky: ${clip(str("texto"))}`;
    case "solicitud":
      return s.modo === "crear" ? `Revisar la solicitud con tus criterios y, si los cumple, crear la HU${s.criteriosTask ? " o la Task" : ""} en Azure` : `Revisar la solicitud con tus criterios y, si los cumple, dejarte la HU${s.criteriosTask ? " o la Task" : ""} lista para aprobar`;
  }
}

const IF_STATE: Record<WorkPhase, string> = { planeado: "en Planeado", en_curso: "en curso", entregado: "entregadas", cerrado: "cerradas" };
const IF_DATE = { inicia_hoy: "empiezan ese día", entrega_hoy: "entregan ese día", vencidas: "están vencidas", cualquiera: "" } as const;
/** Lo que mira un nodo Si, en palabras: «están en curso y tienen la etiqueta «Revisión»». */
export function ifWords(s: Partial<AutomationConditions> | undefined): string {
  const si = { items: [], estados: [], fecha: "cualquiera" as const, ...s };
  const parts = [
    si.items.length ? `son ${list(si.items.map((i) => `la #${i}`)).replace(/ y /, " o ")}` : "",
    si.tipo ? (si.tipo === "hu" ? "son HU" : "son Tasks") : "",
    si.estados.length ? `están ${list(si.estados.map((e) => IF_STATE[e])).replace(/ y ([^ ]+)$/, " o $1")}` : "",
    IF_DATE[si.fecha],
    si.persona ? (mine(si.persona) ? "son tuyas" : /^equipo$/i.test(si.persona) ? "son de tu equipo" : `son de ${si.persona}`) : "",
    si.etiqueta ? `tienen la etiqueta «${si.etiqueta}»` : "",
    si.titulo ? `dicen «${si.titulo}» en el título` : "",
    si.proyecto ? `son del proyecto ${si.proyecto}` : "",
    si.sprint ? `son de ${sprintName(si.sprint)}` : "",
    si.remitente ? `el correo es de «${si.remitente}»` : "",
    si.asunto ? `el asunto dice «${si.asunto}»` : "",
    si.autor ? `escribió «${si.autor}»` : "",
    si.mensaje ? `el mensaje dice «${si.mensaje}»` : "",
  ].filter(Boolean);
  return parts.length ? list(parts) : "…";
}

type Flowish = { cuando: W; si?: Partial<AutomationConditions>; pasos: Array<Partial<AutomationStep> & { tipo: AutomationStep["tipo"] }>; grafo?: FlowGraphInput };
const lower = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
/**
 * Los pasos con sus ramas, en palabras: «comentar; si están vencidas: recordarte…; si no: …». Lo que junta dos ramas va
 * después del Si que las abrió: «…; si no: …; luego, en los dos casos: …».
 */
function treeWords(a: Flowish & { grafo: FlowGraphInput }, day: (ymd: string) => string, nameOf?: (id: string) => string | undefined): string[] {
  const g = a.grafo;
  const seen = new Set<string>();
  // Cuántas entradas le faltan a cada nodo: uno con varias se dice cuando llega la última, después de las ramas.
  const left = new Map<string, number>();
  for (const e of g.aristas) left.set(e.a, (left.get(e.a) ?? 0) + 1);
  const joins: string[] = [];
  const reach = (id: string): string[] => {
    const k = (left.get(id) ?? 1) - 1;
    left.set(id, k);
    if (k > 0) return [];
    if (g.aristas.filter((e) => e.a === id).length > 1) return (joins.push(id), []);
    return one(id);
  };
  const one = (id: string): string[] => {
    const n = g.nodos.find((x) => x.id === id);
    if (!n || seen.has(id)) return [];
    seen.add(id);
    if (n.clase === "paso") {
      const p = a.pasos[n.paso];
      return [...(p ? [lower(stepWords(p, day, nameOf).replace(/[.…]+$/, ""))] : []), ...after(n.id)];
    }
    const out = childrenOf(g, n.id);
    const from = joins.length;
    const yes = out.filter((e) => e.salida !== "no").flatMap((e) => reach(e.a));
    const no = out.filter((e) => e.salida === "no").flatMap((e) => reach(e.a));
    const then = joins.splice(from).flatMap(one);
    return [`si ${ifWords(n.si)}: ${list(yes) || "nada"}${no.length ? `; si no: ${list(no)}` : ""}${then.length ? `; luego, en los dos casos: ${list(then)}` : ""}`];
  };
  const after = (id: string) => childrenOf(g, id).flatMap((e) => reach(e.a));
  return [...after(START), ...joins.splice(0).flatMap(one)];
}

/** La frase de arriba: «Cada viernes a las 17:00, tus Tasks en curso con entrega ese día → entregarlas y poner al día tu pestaña». */
export function flowSentence(a: Flowish, day: (ymd: string) => string, nameOf?: (id: string) => string | undefined): string {
  const who = conditionsWords(a.si, a.cuando, a.pasos.some((p) => stepNeedsItems(p as { tipo: AutomationStep["tipo"]; hu?: number })));
  const steps =
    a.grafo && hasBranches(a as { grafo?: never })
      ? treeWords(a as Flowish & { grafo: FlowGraphInput }, day, nameOf)
      : a.pasos.map((p, i) => {
          const t = stepWords(p, day, nameOf).replace(/[.…]+$/, "");
          return i ? lower(t) : t;
        });
  const body = list(steps) || "…";
  return `${whenWords(a.cuando, day)}${who ? `, ${who}` : ""} → ${body.charAt(0).toUpperCase()}${body.slice(1)}.`;
}

/** Las «Reglas para la IA» en palabras. */
export function rulesText(r: AiRules): string[] {
  const out: string[] = [];
  const can = (Object.keys(AI_CAN) as Array<keyof typeof AI_CAN>).filter((k) => r.puede[k]).map((k) => AI_CAN[k].toLowerCase());
  out.push(`La IA puede: ${can.length ? list(can) : "nada sin ti"}; nunca borra`);
  if (r.contexto) out.push(`Lo que sabe: ${r.contexto}`);
  const f = r.formato;
  if (f.tituloHu) out.push(`Título de la HU: ${f.tituloHu}`);
  if (f.ceco) out.push(`CECO: ${f.ceco}`);
  if (f.feature) out.push(`Feature: #${f.feature}`);
  if (f.descripcionHu) out.push(`Descripción de la HU: ${f.descripcionHu}`);
  if (f.tituloTask) out.push(`Título de la Task: ${f.tituloTask}`);
  if (f.hoja) out.push(`Filas de la hoja: ${f.hoja}`);
  return out;
}
