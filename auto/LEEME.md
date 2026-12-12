# Linky automático (242 manda, 453 espejo)

| Hora (L-V hábiles) | Script | Qué hace | Escribe |
|---|---|---|---|
| 7:00 a. m. | `manana.ts --apply` | Tasks del 242 y 453 en Planeación con fecha de hoy → 2. En Curso. Correo con lo del día y avisos. | Solo estados |
| 5:30 p. m. | `tarde.ts` | Lee Tasks de hoy, archivos modificados hoy y calendario; Claude propone título/descripción/realizado/horas/evidencias; valida; correo para aprobar. | Nada |
| 5:45–9:00 p. m. c/15 min y 6:45 a. m. | `revisar.ts` | Lee tu respuesta. APROBAR (con o sin CAMBIOS:) → `aplicar.ts` y correo de confirmación. Solo comentarios → propuesta nueva. | Azure + Ripor (solo con APROBAR) |

Responder al correo de la tarde:
```
APROBAR
CAMBIOS: (opcional) lo que quieras ajustar antes de aplicar
```
Reglas en el código: 242 → 3. Entregado + tag/mención a Yolanda (nunca Cerrado); 453 → 4. Cerrado; Ripor un reporte por Task del 453; 8,5 h/día; mínimo 1 h por Task; evidencias sin grabaciones/transcripts/discurso/manual de análisis.

Pruebas sin escribir: `npx tsx auto/manana.ts` · `npx tsx auto/tarde.ts --sin-correo` · `npx tsx auto/aplicar.ts --fecha AAAA-MM-DD --prueba`
Registro y logs: `~/.linky/auto/` (AAAA-MM-DD.log, propuesta, aplicado, resultado; programador.log).
Programar: `powershell -File auto/registrar-tareas.ps1` · Quitar: `Unregister-ScheduledTask -TaskName 'Linky*' -Confirm:$false`
