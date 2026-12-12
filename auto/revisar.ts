/**
 * REVISAR la respuesta al correo de la tarde (cada 15 min de 5:45 a 9:00 p. m., y a las 6:45 a. m. del día siguiente).
 * APROBAR → (aplica CAMBIOS si los hay) → aplicar.ts → correo con el resultado.
 * Solo comentarios → genera propuesta nueva (tarde.ts --correcciones) y la manda.
 * Uso: npx tsx auto/revisar.ts [--fecha YYYY-MM-DD]   (sin --fecha: el último día con propuesta pendiente)
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AUTO_DIR, PROYECTOS, azure, guardarJson, log } from "./comun.js";
import { ajustarPropuesta, enviarCorreo, leerRespuesta } from "./claude.js";
import { validar } from "./validar.js";
import { CARPETAS } from "./carpetas.js";

const args = process.argv.slice(2);
let dia = args.includes("--fecha") ? args[args.indexOf("--fecha") + 1] : undefined;
const leer = (f: string) => JSON.parse(readFileSync(join(AUTO_DIR, f), "utf8"));
if (!dia) dia = readdirSync(AUTO_DIR).filter((f) => /-correo\.json$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse().find((d) => !existsSync(join(AUTO_DIR, `${d}-resultado.json`)) && !leer(`${d}-correo.json`).cerrado);
if (!dia) process.exit(0);
const E = "revisar";
const correo = leer(`${dia}-correo.json`);
const r = leerRespuesta(correo.threadId);
if (r.estado === "pendiente") { console.log(`${dia}: sin respuesta todavía`); process.exit(0); }
const tsx = (script: string, extra: string[]) => execFileSync(process.execPath, [join(import.meta.dirname, "..", "node_modules", "tsx", "dist", "cli.mjs"), join(import.meta.dirname, script), "--fecha", dia!, ...extra], { cwd: join(import.meta.dirname, ".."), encoding: "utf8", timeout: 40 * 60_000 });

if (r.estado === "correcciones") {
  if (correo.correccionesVistas === r.texto) process.exit(0);
  log(dia, E, `correcciones recibidas: ${r.texto.slice(0, 200)}`);
  guardarJson(`${dia}-correo.json`, { ...correo, correccionesVistas: r.texto, cerrado: true });
  tsx("tarde.ts", ["--correcciones", r.texto]);
  process.exit(0);
}

// Aprobado.
let prop = leer(`${dia}-propuesta.json`);
if (r.cambios.trim()) {
  log(dia, E, `aprobado con cambios: ${r.cambios.slice(0, 200)}`);
  prop = { ...ajustarPropuesta(prop, r.cambios, [...CARPETAS, AUTO_DIR]), cambiosAplicados: r.cambios };
  const az = await azure();
  const hoy: Record<string, Set<number>> = {};
  for (const p of PROYECTOS) hoy[p.key] = new Set((await az.misTasks(p, [p.enCurso, p.planeacion])).filter((t) => t.inicio === dia).map((t) => t.id));
  prop.tareas = (prop.tareas ?? []).filter((t: any) => !t.nueva && t.id242);
  const errores = validar(prop, dia, hoy["242"], hoy["453"]);
  if (errores.length) {
    guardarJson(`${dia}-propuesta.json`, { ...prop, errores });
    const threadId = enviarCorreo(`Linky ${dia}: tus cambios dejan la propuesta con errores`, `No apliqué nada. Al ajustar con tus cambios quedaron estos errores:\n${errores.map((e) => `  - ${e}`).join("\n")}\n\nTus cambios: ${r.cambios}\n\nResponde a ESTE correo con APROBAR y CAMBIOS corregidos, o con comentarios para una propuesta nueva.`);
    guardarJson(`${dia}-correo.json`, { ...correo, cerrado: true });
    guardarJson(`${dia}-correo.json`, { threadId, asunto: "errores", enviado: new Date().toISOString() });
    process.exit(1);
  }
} else log(dia, E, "aprobado tal cual");
guardarJson(`${dia}-propuesta.json`, { ...prop, errores: [], aprobada: new Date().toISOString() });
try {
  const salida = tsx("aplicar.ts", []);
  const res = leer(`${dia}-resultado.json`);
  enviarCorreo(`Linky ${dia}: entrega aplicada ✔`, `Quedó aplicado:\n${res.tareas.map((t: any) => `  • ${t.titulo} (${t.horas} h): 242 ${t.id242} → Entregado, 453 ${t.id453} → Cerrado`).join("\n")}\nRipor del día: ${res.riporTotal} h (${res.riporReportes.length} reportes).${(prop.nuevas ?? []).length ? `\n\nTasks nuevas que pediste (NO creadas todavía, Claude te las confirma):\n${prop.nuevas.map((n: any) => `  • ${n.titulo}`).join("\n")}` : ""}${r.cambios ? `\n\nCambios que pediste: ${r.cambios}` : ""}`);
  guardarJson(`${dia}-correo.json`, { ...correo, cerrado: true });
  log(dia, E, "aplicado y confirmado");
  void salida;
} catch (e: any) {
  log(dia, E, `ERROR al aplicar: ${e.message}`);
  enviarCorreo(`⚠ Linky ${dia}: falló la entrega`, `Algo falló al aplicar la propuesta aprobada. Lo que alcanzó a quedar está en ~/.linky/auto/${dia}-aplicado.json y al volver a correr retoma desde ahí.\n\nError: ${String(e.message).slice(0, 1500)}`);
  guardarJson(`${dia}-correo.json`, { ...correo, cerrado: true, error: true });
  process.exit(1);
}
