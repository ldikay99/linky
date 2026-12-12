/**
 * MAÑANA (7:00, días hábiles): pasa a "2. En Curso" mis Tasks del 242 y del 453 que están en Planeación con fecha de hoy.
 * Sin --apply solo muestra lo que haría. Avisa: Tasks de días anteriores sin entregar y días sin espejo 242/453.
 * Uso: npx tsx auto/manana.ts [--apply] [--fecha YYYY-MM-DD]
 */
import { PROYECTOS, azure, esHabil, guardarJson, hoyYmd, log, type Tarea } from "./comun.js";
import { notificar } from "./notificar.js";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const dia = args.includes("--fecha") ? args[args.indexOf("--fecha") + 1] : hoyYmd();
const E = "mañana";

if (!esHabil(dia)) { log(dia, E, `${dia} no es día hábil: no se mueve nada.`); process.exit(0); }

const az = await azure();
const movidas: Tarea[] = [], errores: string[] = [], avisos: string[] = [];
const hoy: Record<string, Tarea[]> = {};
for (const p of PROYECTOS) {
  const planeadas = await az.misTasks(p, [p.planeacion]);
  const deHoy = planeadas.filter((t) => t.inicio === dia);
  const enCurso = await az.misTasks(p, [p.enCurso]);
  hoy[p.key] = [...deHoy, ...enCurso.filter((t) => t.inicio === dia)];
  for (const t of enCurso.filter((t) => t.inicio && t.inicio < dia)) avisos.push(`${p.key} ${t.id} sigue En Curso desde el ${t.inicio}: "${t.titulo}"`);
  for (const t of planeadas.filter((t) => !t.inicio)) avisos.push(`${p.key} ${t.id} está en Planeación sin fecha: "${t.titulo}"`);
  for (const t of deHoy) {
    if (!APPLY) { log(dia, E, `[prueba] movería ${p.key} ${t.id} → ${p.enCurso}: ${t.titulo}`); movidas.push(t); continue; }
    try {
      const r: any = await az.patch(t, [{ op: "add", path: "/fields/System.State", value: p.enCurso }]);
      if (r.fields["System.State"] !== p.enCurso) throw new Error(`quedó en ${r.fields["System.State"]}`);
      movidas.push(t); log(dia, E, `${p.key} ${t.id} → ${p.enCurso}: ${t.titulo}`);
    } catch (e: any) { errores.push(`${p.key} ${t.id}: ${e.message}`); log(dia, E, `ERROR ${p.key} ${t.id}: ${e.message}`); }
  }
}
// El 242 manda: cada día debe tener el mismo número de Tasks y horas en el 453.
const horas = (ts: Tarea[]) => ts.reduce((s, t) => s + (t.estimado ?? 0), 0);
if (hoy["242"].length !== hoy["453"].length || horas(hoy["242"]) !== horas(hoy["453"]))
  avisos.push(`El espejo no cuadra hoy: 242 tiene ${hoy["242"].length} Task(s) / ${horas(hoy["242"])} h y 453 tiene ${hoy["453"].length} / ${horas(hoy["453"])} h.`);
if (!hoy["242"].length) avisos.push("No hay Tasks del 242 con fecha de hoy.");
// Las horas planeadas son estimación y puede haber una Task por HU el mismo día: solo se avisa si lo planeado no alcanza las 8,5 h.
for (const k of ["242", "453"]) if (hoy[k].length && horas(hoy[k]) < 8.5) avisos.push(`El ${k} tiene solo ${horas(hoy[k])} h planeadas hoy (meta 8,5 al entregar).`);

const resumen = { dia, aplicado: APPLY, movidas: movidas.map((t) => ({ p: t.proyecto.key, id: t.id, titulo: t.titulo, horas: t.estimado, url: t.url })), avisos, errores };
guardarJson(`${dia}-manana.json`, resumen);
avisos.forEach((a) => log(dia, E, `AVISO ${a}`));

const lista = (k: string) => hoy[k].map((t) => `  • ${t.id} (${t.estimado ?? "?"} h) ${t.titulo}`).join("\n") || "  (ninguna)";
await notificar({
  asunto: `${errores.length ? "⚠ " : ""}Linky ${dia}: ${movidas.length} Task(s) ${APPLY ? "pasadas" : "por pasar"} a En Curso`,
  cuerpo: `Hoy ${dia}\n\n242 – INGENIERÍA DE DATOS:\n${lista("242")}\n\n453 – CPE:\n${lista("453")}\n` +
    (avisos.length ? `\nAvisos:\n${avisos.map((a) => `  • ${a}`).join("\n")}\n` : "") +
    (errores.length ? `\nErrores (no se movieron):\n${errores.map((a) => `  • ${a}`).join("\n")}\n` : "") +
    `\nA las 5:30 p. m. te llega la propuesta de entrega para aprobar.`,
  dia, etapa: E, prueba: !APPLY,
});
process.exit(errores.length ? 1 : 0);
