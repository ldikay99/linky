/**
 * TARDE (5:30 p. m., días hábiles): arma el contexto del día, pide a Claude la propuesta de entrega,
 * la valida y la manda por correo para aprobar (responder APROBAR). No escribe en Azure ni Ripor.
 * Uso: npx tsx auto/tarde.ts [--fecha YYYY-MM-DD] [--sin-correo] [--correcciones "texto"]
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_DIR, PROYECTOS, azure, esHabil, guardarJson, hoyYmd, log, type Tarea } from "./comun.js";
import { claude, enviarCorreo, jsonDe } from "./claude.js";
import { notificar } from "./notificar.js";
import { PROHIBIDO, validar } from "./validar.js";
import { CARPETAS } from "./carpetas.js";

const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const dia = arg("--fecha") ?? hoyYmd();
const correcciones = arg("--correcciones") ?? "";
const E = "tarde";

if (!esHabil(dia)) { log(dia, E, `${dia} no es día hábil.`); process.exit(0); }

// 1. Tasks de hoy En Curso (y planeadas de hoy que no se movieron).
const az = await azure();
const hoy: Record<string, Tarea[]> = {};
for (const p of PROYECTOS) hoy[p.key] = (await az.misTasks(p, [p.enCurso, p.planeacion])).filter((t) => t.inicio === dia);
if (!hoy["242"].length) {
  await notificar({ asunto: `Linky ${dia}: no hay Tasks del 242 para hoy`, cuerpo: "No encontré Tasks del 242 con fecha de hoy (En Curso o Planeación). Revisa la planeación; hoy no hay propuesta.", dia, etapa: E });
  process.exit(0);
}

// 2. Archivos modificados hoy (PowerShell: más rápido que recorrer G: desde Node).
const ps = `$d=[datetime]::ParseExact($env:L_DIA,'yyyy-MM-dd',$null); foreach($r in ($env:L_DIRS -split '\\|')){ if(Test-Path -LiteralPath $r){ Get-ChildItem -LiteralPath $r -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -ge $d -and $_.LastWriteTime -lt $d.AddDays(1) -and $_.FullName -notmatch '\\\\(BACKUP|backups|node_modules|\\.git)\\\\' } | ForEach-Object { "{0}|{1}|{2}" -f $_.LastWriteTime.ToString('HH:mm'), $_.Length, $_.FullName } } }`;
const listado = execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { env: { ...process.env, L_DIA: dia, L_DIRS: CARPETAS.join("|") }, encoding: "utf8", timeout: 10 * 60_000, maxBuffer: 20 * 1024 * 1024 });
const archivos = listado.split(/\r?\n/).filter(Boolean).map((l) => { const [hora, bytes, ...r] = l.split("|"); return { hora, kb: Math.round(Number(bytes) / 1024), ruta: r.join("|").replace(/\\/g, "/") }; })
  .filter((a) => !PROHIBIDO.test(a.ruta)).slice(0, 300);
log(dia, E, `${hoy["242"].length} Task(s) 242, ${hoy["453"].length} del 453, ${archivos.length} archivo(s) de hoy`);

// 3. Propuesta de Claude.
const contexto = {
  dia,
  tareas: { "242": hoy["242"].map(({ id, titulo, descripcion, estimado, padre }) => ({ id, titulo, descripcion, horas_plan: estimado, padre })), "453": hoy["453"].map(({ id, titulo, descripcion, estimado, padre }) => ({ id, titulo, descripcion, horas_plan: estimado, padre })) },
  archivos, correcciones,
};
const prompt = readFileSync(join(import.meta.dirname, "PROMPT_TARDE.md"), "utf8") + "\n\n## Contexto\n```json\n" + JSON.stringify(contexto, null, 1) + "\n```\n";
const texto = claude(prompt, { tools: ["Read", "Glob", "Grep", "mcp__claude_ai_Google_Calendar__list_events"], dirs: [...CARPETAS, AUTO_DIR] });
const prop = jsonDe(texto);

// 4. Validación (si falla, no se puede aprobar).
const ids242 = new Set(hoy["242"].map((t) => t.id)), ids453 = new Set(hoy["453"].map((t) => t.id));
const errores = validar(prop, dia, ids242, ids453);
for (const id of ids242) if (!(prop.tareas ?? []).some((t: any) => t.id242 === id)) prop.avisos = [...(prop.avisos ?? []), `La Task 242 ${id} de hoy no está en la propuesta: queda En Curso.`];
prop.errores = errores; prop.generada = new Date().toISOString(); prop.correcciones = correcciones || undefined;
const f = guardarJson(`${dia}-propuesta.json`, prop);
log(dia, E, `propuesta en ${f}${errores.length ? ` con ${errores.length} error(es)` : ""}`);

// 5. Correo para aprobar.
const cuerpo = [
  `Propuesta de entrega del ${dia} (transporte en Ripor: ${prop.transporte}).`,
  errores.length ? `\n⚠ NO SE PUEDE APROBAR: la propuesta tiene errores:\n${errores.map((e) => `  - ${e}`).join("\n")}\nResponde con las correcciones para generar otra.\n` : "",
  ...(prop.tareas ?? []).map((t: any, i: number) => `\n── ${i + 1}. ${t.titulo}  (${t.horas} h)\n   242: ${t.id242} → 3. Entregado (mención a Yolanda)   |   453: ${t.id453} → 4. Cerrado   |   Ripor: 1 reporte\n` +
    (t.cambia_titulo ? `   ⚠ CAMBIA EL TÍTULO (lo planeado era otra cosa)\n` : "") +
    `   Descripción: ${t.descripcion}\n   Lo realizado (Discusión y Ripor): ${t.realizado}\n   Evidencias: ${(t.evidencias ?? []).map((e: string) => e.split("/").pop()).join(", ") || "ninguna"}\n   Sustento: ${t.por_que ?? ""}`),
  (prop.no_planeado ?? []).length ? `\nTrabajo sin Task (no se crea nada):\n${prop.no_planeado.map((x: string) => `  - ${x}`).join("\n")}` : "",
  (prop.avisos ?? []).length ? `\nAvisos:\n${prop.avisos.map((x: string) => `  - ${x}`).join("\n")}` : "",
  `\n\nCÓMO RESPONDER\n  • Para aplicar tal cual:   APROBAR\n  • Para aplicar con ajustes:\n        APROBAR\n        CAMBIOS: (escribe aquí lo que quieres cambiar)\n  • Para pedir otra propuesta (sin aplicar): responde solo con tus comentarios.\nSi no respondes, nada se escribe en Azure ni en Ripor.`,
].join("\n");
const asunto = `Linky ${dia}: propuesta de entrega${errores.length ? " (con errores)" : ""}${correcciones ? " v2" : ""}`;
if (args.includes("--sin-correo")) { console.log(`\n${asunto}\n\n${cuerpo}`); process.exit(0); }
const threadId = enviarCorreo(asunto, cuerpo);
guardarJson(`${dia}-correo.json`, { threadId, asunto, enviado: new Date().toISOString(), errores: errores.length });
log(dia, E, `correo enviado (hilo ${threadId})`);
