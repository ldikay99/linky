/** Llama a Claude Code sin conversación (claude -p) con herramientas limitadas y devuelve el texto final. */
import { spawnSync } from "node:child_process";
export function claude(prompt: string, opts: { tools: string[]; dirs?: string[]; timeoutMs?: number }): string {
  const args = ["-p", "--output-format", "json", "--allowedTools", ...opts.tools];
  for (const d of opts.dirs ?? []) args.push("--add-dir", d);
  const r = spawnSync("claude", args, { input: prompt, encoding: "utf8", timeout: opts.timeoutMs ?? 20 * 60_000, maxBuffer: 50 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`claude salió con ${r.status}: ${(r.stderr || r.stdout).slice(0, 500)}`);
  const j = JSON.parse(r.stdout);
  if (j.is_error) throw new Error(`claude: ${String(j.result).slice(0, 500)}`);
  return String(j.result ?? "");
}
/** Saca el JSON entre <<<JSON y JSON>>> del texto de Claude. */
export function jsonDe(texto: string): any {
  const m = texto.match(/<<<JSON\s*([\s\S]*?)\s*JSON>>>/);
  if (!m) throw new Error(`Claude no devolvió el bloque JSON. Texto: ${texto.slice(0, 300)}`);
  return JSON.parse(m[1]);
}
const GMAIL = "mcp__claude_ai_Gmail__";
export const CORREO_YO = "rafael.escalante@linktic.com";
/** Envía un correo a mí mismo con el conector de Gmail. Devuelve el threadId. */
export function enviarCorreo(asunto: string, cuerpo: string): string {
  const t = claude(`Envía con la herramienta send_message de Gmail exactamente este correo, sin cambiar nada del texto.
Para: ${CORREO_YO}
Asunto: ${asunto}
Cuerpo (texto plano):
-----
${cuerpo}
-----
Después responde SOLO con: <<<JSON {"threadId": "<id del hilo>", "messageId": "<id del mensaje>"} JSON>>>`, { tools: [`${GMAIL}send_message`], timeoutMs: 5 * 60_000 });
  return jsonDe(t).threadId;
}
/** Lee mis respuestas en el hilo. "APROBAR" (con o sin "CAMBIOS: ...") aprueba; otro texto pide una propuesta nueva. */
export function leerRespuesta(threadId: string): { estado: "aprobado" | "correcciones" | "pendiente"; cambios: string; texto: string } {
  const t = claude(`Con get_thread de Gmail lee el hilo ${threadId}. El primer mensaje es una propuesta enviada por Linky.
Busca la respuesta MÁS RECIENTE enviada por ${CORREO_YO} (mía) después de la propuesta. Ignora el texto citado del correo original.
- Si contiene la palabra APROBAR: estado "aprobado". Si además trae un apartado "CAMBIOS:" (o instrucciones de cambio), copia ese texto exacto en "cambios"; si no, "cambios" vacío.
- Si trae comentarios o cambios pero NO la palabra APROBAR: estado "correcciones" y en "texto" copia exactamente lo que escribí.
- Si no hay respuesta mía: estado "pendiente".
No hagas nada más. Responde SOLO: <<<JSON {"estado": "...", "cambios": "...", "texto": "..."} JSON>>>`, { tools: [`${GMAIL}get_thread`], timeoutMs: 5 * 60_000 });
  const r = jsonDe(t); return { estado: r.estado, cambios: r.cambios ?? "", texto: r.texto ?? "" };
}
/** Aplica a la propuesta los CAMBIOS que escribí al aprobar. Solo edita el JSON; no escribe en ningún sistema. */
export function ajustarPropuesta(prop: any, cambios: string, dirs: string[]): any {
  const t = claude(`Esta es una propuesta de entrega de Tasks (JSON). Rafael la APROBÓ pero pidió estos cambios:
"""${cambios}"""
Aplica SOLO esos cambios al JSON (títulos, descripciones, lo realizado, horas, evidencias, transporte). No cambies ids. No inventes datos.
Si pide una evidencia nueva, usa la ruta absoluta del archivo (puedes buscarlo con Glob/Read). Las horas deben seguir sumando 8,5.
"realizado" máximo 450 caracteres. Si al aplicar un cambio queda algo "PENDIENTE DE CONFIRMAR" que el cambio ya resuelve, quítalo.
Si pide CREAR Tasks nuevas, NO las metas en "tareas": ponlas en "nuevas": [{titulo, descripcion, evidencias, fecha_sugerida, por_que}] (se crean aparte, con confirmación).
Devuelve el JSON completo resultante: <<<JSON {...} JSON>>>

${JSON.stringify({ ...prop, errores: undefined }, null, 1)}`, { tools: ["Read", "Glob"], dirs, timeoutMs: 10 * 60_000 });
  return jsonDe(t);
}
