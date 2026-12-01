/**
 * Título de HU y centro de costo (CECO). Formato del área de Data: `HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE>` con UN solo
 * código de tres dígitos (p. ej. HU_078_ID_005_…). El CECO de cliente (005, 006, …) va solo en HU de ese cliente; el
 * trabajo interno del área (productos propios como Linky o Vera) lleva el código del proyecto de Azure del equipo
 * (el prefijo numérico de «242 - INGENIERIA DE DATOS» → 242). Lógica pura, testeable.
 */

export type HuTitle = { numero: string; tipo: string; codigo: string; resto: string };

/** "HU_080_ID_005_REFACTORIZACION…" → { numero: "080", tipo: "ID", codigo: "005", resto }. undefined si no sigue el formato. */
export function parseHuTitle(title: string): HuTitle | undefined {
  const m = /^HU[_-]([\d.]+)_([A-Z]{2})_(\d{3})_(.*)$/.exec(title.trim());
  return m ? { numero: m[1], tipo: m[2], codigo: m[3], resto: m[4] } : undefined;
}

/** Código del proyecto de Azure del equipo: «242 - INGENIERIA DE DATOS» → "242". */
export function areaCecoFromProject(project: string | undefined): string | undefined {
  return /^\s*(\d{3})\s*[-–_ ]/.exec(project ?? "")?.[1];
}

export type HuTitleCheck = {
  titulo: string;
  formato: boolean;
  codigo?: string;
  /** Problemas que impiden usar el título tal cual. */
  problemas: string[];
  /** Título corregido cuando el arreglo es seguro (código repetido); si no, undefined. */
  corregido?: string;
};

/**
 * Valida un título de HU. `conocidos`: CECO que aparecen en otras HU del proyecto; `area`: código del proyecto del equipo.
 * Malformado: dos códigos seguidos (`_242_242_`), o un CECO que no aparece en ninguna otra HU ni es el del área.
 */
export function checkHuTitle(title: string, ctx: { area?: string; conocidos?: Iterable<string> } = {}): HuTitleCheck {
  const t = title.trim();
  const p = parseHuTitle(t);
  if (!p) return { titulo: t, formato: false, problemas: ["No sigue el formato HU_<consecutivo>_<TIPO>_<CECO>_<NOMBRE> (un solo código de tres dígitos)."] };
  const problemas: string[] = [];
  let corregido: string | undefined;
  const dup = /^(\d{3})_(.*)$/.exec(p.resto);
  if (dup) {
    problemas.push(`Dos códigos seguidos (${p.codigo} y ${dup[1]}): el título lleva un solo CECO.`);
    const keep = ctx.area && [p.codigo, dup[1]].includes(ctx.area) ? ctx.area : p.codigo;
    corregido = `HU_${p.numero}_${p.tipo}_${keep}_${dup[2]}`;
  }
  const known = new Set(ctx.conocidos ?? []);
  const code = corregido ? parseHuTitle(corregido)!.codigo : p.codigo;
  if (!known.has(code) && code !== ctx.area) {
    problemas.push(
      `El CECO ${code} no aparece en ninguna otra HU del proyecto${ctx.area ? ` ni es el código del área (${ctx.area})` : ""}: confirmarlo con la persona.`,
    );
  }
  return { titulo: t, formato: true, codigo: p.codigo, problemas, corregido };
}

export type CecoProposal = { codigo?: string; origen: string; ejemplo?: string };

/**
 * Propone el CECO. `previas`: HU previas del tema ya validadas (solo las bien formadas cuentan).
 * Interno (o sin HU previas del tema con código de cliente): el del área. Cliente: el que traen sus HU previas.
 */
export function proposeCeco(input: { area?: string; interno?: boolean; previas: Array<{ codigo: string; id: number }> }): CecoProposal {
  const { area, interno, previas } = input;
  if (interno) {
    return area
      ? { codigo: area, origen: `trabajo interno del área: código del proyecto de Azure (${area})` }
      : { origen: "trabajo interno, pero el proyecto de Azure no empieza con un código numérico: preguntar el CECO del área" };
  }
  const counts = new Map<string, number>();
  for (const p of previas) counts.set(p.codigo, (counts.get(p.codigo) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top) {
    const clienteDistinto = area && top[0] !== area;
    return {
      codigo: top[0],
      origen: `HU previas del tema con ese código (${top[1]} de ${previas.length})${clienteDistinto ? `; es distinto al del área (${area}): vale solo si la HU es para ese cliente` : ""}`,
    };
  }
  return area
    ? { codigo: area, origen: `sin HU previas del tema: código del área (${area}), válido si es trabajo interno; si es para un cliente, preguntar su CECO` }
    : { origen: "sin HU previas del tema ni código del área: preguntar a la persona el CECO" };
}
