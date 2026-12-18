/**
 * Lo que el asistente pide con otras palabras, entendido a la primera. Antes de validar: los sinónimos razonables pasan al campo que
 * corresponde (estilo, tema o plantilla «glass» → tema vidrio; paleta «azul» → azules; unidad → nombre del eje Y; clase «barras» en
 * un diagrama → una gráfica), y un campo sobrante inofensivo (un texto corto, un número, un sí o no que ninguna pieza usa) se quita
 * con un aviso en vez de rechazar el pedido. Lo que lleva contenido (listas, objetos, textos largos) no se toca: se rechaza con
 * el campo exacto y sus valores válidos, para no perder nada sin que nadie lo note.
 */
import type { z } from "zod";
import { PALETTE_NAMES, type PaletteName } from "../../shared/colors.js";
import { DIAGRAM_KINDS } from "../../shared/diagram/index.js";
import { CHART_KINDS, TEMAS, type Tono } from "../../shared/documents.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** Minúsculas, sin tildes ni signos: «Glass-Morphism» → «glass morphism». */
const norm = (v: unknown) =>
  typeof v === "string"
    ? v
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
    : "";

const TEMA_WORDS: Array<[Tono, RegExp]> = [
  ["vidrio", /\b(vidrio|glass|cristal|glassmorph\w*|translucid\w*|moderno|moderna|futurista|neon|premium)\b/],
  ["oscuro", /\b(oscur\w*|dark|noche|nocturn\w*|negro|negra|black)\b/],
  ["claro", /\b(claro|clara|light|blanco|blanca|normal|clasic\w*|sencill\w*|simple|predeterminad\w*|default)\b/],
];
/** El tema que nombra una palabra («glass», «modo oscuro»), o null. */
export function temaDe(v: unknown): Tono | null {
  const s = norm(v);
  if (!s) return null;
  if ((TEMAS as readonly string[]).includes(s)) return s as Tono;
  return TEMA_WORDS.find(([, re]) => re.test(s))?.[0] ?? null;
}

const PALETA_WORDS: Array<[PaletteName, RegExp]> = [
  ["grises", /\b(gris\w*|gray|grey|monocrom\w*|blanco y negro)\b/],
  ["azules", /\b(azul\w*|blue|celeste\w*)\b/],
  ["verdes", /\b(verde\w*|green)\b/],
  ["calidos", /\b(calid\w*|warm|naranja\w*|rojo\w*|tierra)\b/],
  ["pastel", /\b(pastel\w*|suave\w*|soft)\b/],
  ["viva", /\b(viv[ao]s?|vibrante\w*|colorid\w*|brillante\w*|alegre\w*|vivid|bright)\b/],
  ["sobria", /\b(sobri\w*|corporativ\w*|formal\w*|profesional\w*|neutr\w*|elegante\w*|serio|seria)\b/],
];
/** La paleta que nombra una palabra («azul», «colores vivos»), o null. */
export function paletaDe(v: unknown): PaletteName | null {
  const s = norm(v);
  if (!s) return null;
  if ((PALETTE_NAMES as readonly string[]).includes(s)) return s as PaletteName;
  return PALETA_WORDS.find(([, re]) => re.test(s))?.[0] ?? null;
}

const CHART_WORDS: Array<[(typeof CHART_KINDS)[number], RegExp]> = [
  ["barras", /\b(barras? horizontal\w*|horizontal bar\w*|barh)\b/],
  ["columnas", /\b(columna\w*|barras? vertical\w*|barras?|bar|bars|column\w*)\b/],
  ["lineas", /\b(linea\w*|line|lines|tendencia)\b/],
  ["areas", /\b(area\w*)\b/],
  ["dona", /\b(dona|donut|doughnut|rosca|anillo)\b/],
  ["torta", /\b(torta|pie|pastel|circular|queso)\b/],
  ["dispersion", /\b(dispersion|scatter|puntos)\b/],
  ["histograma", /\b(histogram\w*)\b/],
  ["cascada", /\b(cascada|waterfall)\b/],
  ["combinada", /\b(combinad\w*|combo|mixta)\b/],
];
/** El tipo de gráfica que nombra una palabra («barras», «pie»), o null. */
export function graficaDe(v: unknown): (typeof CHART_KINDS)[number] | null {
  const s = norm(v);
  if (!s) return null;
  if ((CHART_KINDS as readonly string[]).includes(s)) return s as (typeof CHART_KINDS)[number];
  return CHART_WORDS.find(([, re]) => re.test(s))?.[0] ?? null;
}

const DIAGRAM_WORDS: Array<[(typeof DIAGRAM_KINDS)[number], RegExp]> = [
  ["carriles", /\b(carril\w*|swim ?lane\w*|bpmn)\b/],
  ["linea_de_tiempo", /\b(linea de tiempo|cronolog\w*|timeline|hitos)\b/],
  ["mapa_mental", /\b(mapa mental|mind ?map|lluvia de ideas)\b/],
  ["entidades", /\b(entidad\w*|er|modelo de datos|base de datos)\b/],
  ["organigrama", /\b(organigrama|org chart|jerarquia)\b/],
  ["secuencia", /\b(secuencia|sequence)\b/],
  ["gantt", /\b(gantt|cronograma)\b/],
  ["arquitectura", /\b(arquitectura|infraestructura|componentes)\b/],
  ["flujo", /\b(flujo\w*|flujograma|proceso\w*|flowchart|diagrama de flujo)\b/],
];
const diagramaDe = (v: unknown) => {
  const s = norm(v).replace(/ /g, "_");
  if ((DIAGRAM_KINDS as readonly string[]).includes(s)) return s as (typeof DIAGRAM_KINDS)[number];
  return DIAGRAM_WORDS.find(([, re]) => re.test(norm(v)))?.[0] ?? null;
};

/** Palabras con que se pide el aspecto de todo el documento. */
const LOOK_KEYS = ["estilo", "plantilla", "apariencia", "look", "theme", "style", "modo", "aspecto", "diseno", "estiloVisual", "tipoDeDiseno"];
/** Palabras con que se pide el tipo de una gráfica. */
const KIND_KEYS = ["tipoGrafica", "tipo_grafica", "tipoDeGrafica", "chart", "chartType", "type"];

/** Un valor que se puede quitar sin perder contenido: corto y suelto. */
const harmless = (v: unknown) => v === null || typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 120);

/** El aspecto que se pidió con otro nombre o con otro valor, en «tema» y «paleta». */
function look(o: Obj, where: string, notes: string[], keys: string[]) {
  for (const k of keys) {
    if (!(k in o)) continue;
    const v = o[k];
    const tema = temaDe(v);
    const paleta = tema ? null : paletaDe(v);
    if (tema && o.tema === undefined) o.tema = tema;
    else if (paleta && o.paleta === undefined) o.paleta = paleta;
    if (k === "tema" && tema) continue;
    delete o[k];
    notes.push(tema ? `«${k}: ${String(v)}» se tomó como tema «${tema}»${where}` : paleta ? `«${k}: ${String(v)}» se tomó como paleta «${paleta}»${where}` : `se ignoró «${k}»${where}: el aspecto se pide con tema (${TEMAS.join(", ")}) y paleta (${PALETTE_NAMES.join(", ")})`);
  }
  if (typeof o.paleta === "string" && !(PALETTE_NAMES as readonly string[]).includes(o.paleta)) {
    const was = o.paleta;
    const p = paletaDe(was);
    const t = p ? null : temaDe(was);
    if (p) o.paleta = p;
    else if (t) {
      delete o.paleta;
      if (o.tema === undefined) o.tema = t;
    }
    if (p || t) notes.push(p ? `paleta «${String(was)}» → «${p}»${where}` : `paleta «${String(was)}» es un tema: se usó tema «${t}»${where}`);
  }
  if (typeof o.tema === "string" && !(TEMAS as readonly string[]).includes(o.tema)) {
    const was = o.tema;
    const t = temaDe(was);
    const p = t ? null : paletaDe(was);
    if (t) o.tema = t;
    else if (p) {
      delete o.tema;
      if (o.paleta === undefined) o.paleta = p;
    }
    if (t || p) notes.push(t ? `tema «${String(was)}» → «${t}»${where}` : `tema «${String(was)}» es una paleta: se usó paleta «${p}»${where}`);
  }
}

/** Una gráfica pedida con otras palabras: su tipo, su unidad y su aspecto. */
function chart(o: Obj, where: string, notes: string[]) {
  for (const k of KIND_KEYS) {
    if (!(k in o) || typeof o[k] !== "string") continue;
    const g = graficaDe(o[k]);
    if (g && o.grafica === undefined) {
      o.grafica = g;
      notes.push(`«${k}» se tomó como grafica «${g}»${where}`);
      delete o[k];
    }
  }
  if (typeof o.grafica === "string" && !(CHART_KINDS as readonly string[]).includes(o.grafica)) {
    const g = graficaDe(o.grafica);
    if (g) {
      notes.push(`grafica «${o.grafica}» → «${g}»${where}`);
      o.grafica = g;
    }
  }
  if ("unidad" in o) {
    const u = o.unidad;
    delete o.unidad;
    if (typeof u === "string" && u.trim() && o.ejeY === undefined && o.grafica !== "torta" && o.grafica !== "dona") {
      o.ejeY = u.trim().slice(0, 80);
      notes.push(`«unidad» quedó como nombre del eje Y${where}`);
    } else notes.push(`se ignoró «unidad»${where}: la unidad va en el nombre del eje (ejeY)`);
  }
  look(o, where, notes, ["estilo", "tema", "plantilla", "theme", "style"]);
  // El tema es de todo el documento: en una gráfica solo deja su paleta.
  if (typeof o.tema === "string") {
    if (o.paleta === undefined && o.colores === undefined && o.tema !== "claro") o.paleta = "viva";
    delete o.tema;
  }
}

/** Un diagrama con su clase dicha con otras palabras. */
function diagram(o: Obj, where: string, notes: string[]) {
  if (typeof o.clase === "string" && !(DIAGRAM_KINDS as readonly string[]).includes(o.clase)) {
    const d = diagramaDe(o.clase);
    if (d) {
      notes.push(`clase «${o.clase}» → «${d}»${where}`);
      o.clase = d;
    }
  }
}

/** ¿Pidió una gráfica a la herramienta de diagramas? Datos por categoría o una clase que es tipo de gráfica. */
export function isChartRequest(input: Obj): boolean {
  if (Array.isArray(input.nodos) && input.nodos.length) return false;
  return typeof input.grafica === "string" || Array.isArray(input.series) || Array.isArray(input.categorias) || (typeof input.clase === "string" && !diagramaDe(input.clase) && !!graficaDe(input.clase));
}

/** Pasa los sinónimos al campo que corresponde en todo el pedido. Trabaja sobre una copia; devuelve los avisos. */
export function relaxInput(input: unknown): { value: unknown; notes: string[] } {
  if (!isObj(input)) return { value: input, notes: [] };
  const o = structuredClone(input);
  const notes: string[] = [];
  look(o, "", notes, ["tema", ...LOOK_KEYS.filter((k) => !(k === "plantilla" && typeof o.plantilla === "string" && /^[0-9a-f-]{36}$/i.test(o.plantilla)))]);
  const sections = Array.isArray(o.secciones) ? o.secciones : [];
  sections.forEach((s, i) => {
    if (!isObj(s) || !Array.isArray(s.bloques)) return;
    s.bloques.forEach((b, j) => {
      if (!isObj(b)) return;
      const where = ` en secciones[${i + 1}].bloques[${j + 1}]`;
      // Un bloque de gráfica que dijo su tipo de gráfica como «tipo».
      if (typeof b.tipo === "string" && b.tipo !== "grafica" && !["parrafo", "subtitulo", "lista", "tabla", "diagrama", "imagen", "firmas", "salto"].includes(b.tipo) && graficaDe(b.tipo) && Array.isArray(b.series)) {
        b.grafica ??= graficaDe(b.tipo);
        b.tipo = "grafica";
      }
      if (b.tipo === "grafica") chart(b, where, notes);
      if (b.tipo === "diagrama") diagram(b, where, notes);
    });
  });
  (Array.isArray(o.diapositivas) ? o.diapositivas : []).forEach((d, i) => {
    if (isObj(d) && isObj(d.grafica)) chart(d.grafica, ` en diapositivas[${i + 1}].grafica`, notes);
    if (isObj(d) && isObj(d.diagrama)) diagram(d.diagrama, ` en diapositivas[${i + 1}].diagrama`, notes);
  });
  (Array.isArray(o.hojas) ? o.hojas : []).forEach((h, i) => {
    if (isObj(h) && Array.isArray(h.graficas)) h.graficas.forEach((g, j) => isObj(g) && chart(g, ` en hojas[${i + 1}].graficas[${j + 1}]`, notes));
  });
  return { value: o, notes };
}

/** Los valores de «poner» con otras palabras: en todo el documento (doc) o en una gráfica. */
export function relaxValues(values: Obj, onDoc: boolean, where: string): { value: Obj; notes: string[] } {
  const o = structuredClone(values);
  const notes: string[] = [];
  if (onDoc) look(o, where, notes, ["tema", ...LOOK_KEYS]);
  else if (typeof o.grafica === "string" || "unidad" in o || KIND_KEYS.some((k) => k in o)) chart(o, where, notes);
  else {
    look(o, where, notes, ["tema", "plantilla", "theme", "style", ...(typeof o.estilo === "string" && !["normal", "destacado", "nota"].includes(o.estilo) ? ["estilo"] : [])]);
    // El tema es de todo el documento: quien llama lo pone allá.
    delete o.tema;
  }
  return { value: o, notes };
}

const at = (root: unknown, path: PropertyKey[]): unknown => path.reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Obj)[k as string] : undefined), root);
const show = (path: PropertyKey[]) => path.map((k) => (typeof k === "number" ? `[${k + 1}]` : `.${String(k)}`)).join("").replace(/^\./, "");

/**
 * Valida con el esquema y quita los campos sobrantes inofensivos que el esquema no admite, con un aviso por cada uno. Lo demás se
 * devuelve como error del esquema.
 */
export function parseLenient<T>(schema: z.ZodType<T>, input: unknown): { success: true; data: T; notes: string[] } | { success: false; error: z.ZodError; notes: string[] } {
  const value = structuredClone(input);
  const notes: string[] = [];
  for (let pass = 0; pass < 6; pass++) {
    const r = schema.safeParse(value);
    if (r.success) return { success: true, data: r.data, notes };
    const extra = issuesOf(r.error).filter((i) => i.code === "unrecognized_keys");
    let removed = 0;
    for (const i of extra) {
      const owner = at(value, i.path);
      if (!isObj(owner)) continue;
      for (const k of (i as { keys?: string[] }).keys ?? []) {
        if (!harmless(owner[k])) continue;
        delete owner[k];
        removed++;
        notes.push(`se ignoró «${k}»${i.path.length ? ` en ${show(i.path)}` : ""}: no es un campo de esa pieza`);
      }
    }
    if (!removed) return { success: false, error: r.error, notes };
  }
  const r = schema.safeParse(value);
  return r.success ? { success: true, data: r.data, notes } : { success: false, error: r.error, notes };
}

/** Las observaciones de zod, también las de dentro de una unión (el bloque que dijo ser de un tipo), con su ruta completa. */
function issuesOf(e: z.ZodError): Array<z.core.$ZodIssue> {
  const out: Array<z.core.$ZodIssue> = [];
  const walk = (list: readonly z.core.$ZodIssue[], base: PropertyKey[]) => {
    for (const i of list) {
      const path = [...base, ...i.path];
      if (i.code === "invalid_union" && i.errors?.length) for (const branch of i.errors) walk(branch, path);
      else out.push({ ...i, path } as z.core.$ZodIssue);
    }
  };
  walk(e.issues, []);
  return out;
}
