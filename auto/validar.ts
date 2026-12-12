import { existsSync, statSync } from "node:fs";
export const PROHIBIDO = /discurso|speech|parlamento|mon[oó]logo|manual[ _-]*de[ _-]*an[aá]lisis|transcript|recording|grabaci|\.mp4$|\.env|credencial|desktop\.ini/i;
/** Revisa una propuesta contra las Tasks de hoy. Devuelve la lista de errores (vacía = se puede aplicar). */
export function validar(prop: any, dia: string, ids242: Set<number>, ids453: Set<number>): string[] {
  const errores: string[] = [];
  if (prop.dia !== dia) errores.push(`dia ${prop.dia} ≠ ${dia}`);
  if (!/Bicicleta|Remoto/.test(prop.transporte ?? "")) errores.push(`transporte inválido: ${prop.transporte}`);
  if (!(prop.tareas ?? []).length) errores.push("la propuesta no trae Tasks");
  let suma = 0;
  for (const t of prop.tareas ?? []) {
    if (!ids242.has(t.id242)) errores.push(`id242 ${t.id242} no es una Task de hoy`);
    if (!ids453.has(t.id453)) errores.push(`id453 ${t.id453} no es una Task de hoy (falta espejo en el 453)`);
    if (!(t.horas >= 1) || (t.horas * 2) % 1) errores.push(`${t.id242}: horas ${t.horas} (mínimo 1, múltiplos de 0,5)`);
    suma += t.horas;
    if (!t.titulo || !t.descripcion) errores.push(`${t.id242}: falta título o descripción`);
    if (!t.realizado || t.realizado.length < 40) errores.push(`${t.id242}: "realizado" vacío o muy corto`);
    if ((t.realizado ?? "").length > 500) errores.push(`${t.id242}: "realizado" pasa de 500 caracteres (límite de Ripor)`);
    if (/PENDIENTE DE CONFIRMAR/i.test(`${t.realizado} ${t.descripcion} ${t.titulo}`)) errores.push(`${t.id242}: falta que confirmes lo realizado (responde APROBAR con CAMBIOS: contando qué hiciste)`);
    for (const e of t.evidencias ?? []) {
      if (PROHIBIDO.test(e)) errores.push(`${t.id242}: evidencia prohibida ${e}`);
      else if (!existsSync(e)) errores.push(`${t.id242}: no existe ${e}`);
      else if (statSync(e).size > 20 * 1024 * 1024) errores.push(`${t.id242}: evidencia de más de 20 MB ${e}`);
    }
  }
  if (Math.abs(suma - 8.5) > 1e-9) errores.push(`las horas suman ${suma}, no 8,5`);
  const vistos242 = (prop.tareas ?? []).map((t: any) => t.id242), vistos453 = (prop.tareas ?? []).map((t: any) => t.id453);
  if (new Set(vistos242).size !== vistos242.length || new Set(vistos453).size !== vistos453.length) errores.push("una Task aparece dos veces");
  return errores;
}
