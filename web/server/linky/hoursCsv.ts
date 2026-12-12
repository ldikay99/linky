/**
 * CSV del informe de horas del área, para abrirlo directo en Excel en español: separador `;`, horas con coma decimal,
 * UTF-8 con marca de orden. Una fila por persona y día más una fila "Total hasta hoy" por persona. Los textos que
 * empiezan con =, +, - o @ se neutralizan para que una hoja de cálculo no los ejecute como fórmula.
 */
import { HOURS_STATE_LABEL, formatHours, type TeamHours } from "../../shared/hours.js";

const HEADER = ["Persona", "Correo", "Sprint", "Fecha", "Día", "Estado", "Esperado", "Azure", "Ripor", "Diferencia"];

/** Texto libre (nombre, correo, sprint): sin fórmulas ni saltos de línea, entre comillas si hace falta. */
function text(v: string): string {
  const flat = v.replace(/[\r\n]+/g, " ").trim();
  const safe = /^[=+\-@\t]/.test(flat) ? `'${flat}` : flat;
  return /[;"]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function hoursCsv(team: TeamHours): string {
  const rows: string[][] = [HEADER];
  for (const p of team.people) {
    if (!p.report) {
      const why = p.status === "sin_conectar" ? "Sin conectar Azure DevOps" : (p.error ?? "Error de lectura");
      rows.push([text(p.name), text(p.email ?? ""), "", "", "", text(why), "", "", "", ""]);
      continue;
    }
    const sprint = p.report.sprint.nombre;
    for (const d of p.report.dias) {
      rows.push([text(p.name), text(p.email ?? ""), text(sprint), d.fecha, d.dia, HOURS_STATE_LABEL[d.estado], formatHours(d.esperado), formatHours(d.azure), formatHours(d.ripor), formatHours(d.diferencia)]);
    }
    const t = p.report.totales;
    rows.push([text(p.name), text(p.email ?? ""), text(sprint), "Total hasta hoy", "", "", formatHours(t.esperado), formatHours(t.azure), formatHours(t.ripor), formatHours(t.diferencia)]);
  }
  return `﻿${rows.map((r) => r.join(";")).join("\r\n")}\r\n`;
}
