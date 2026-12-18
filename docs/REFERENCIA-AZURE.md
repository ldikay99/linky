# Referencia Azure DevOps

Linky usa la API REST de Azure DevOps (`api-version=7.1`) con el PAT de cada organización. Los campos de cada
proceso se leen en ejecución: ningún campo propio de un equipo está fijo en el código.

## Campos

| Campo | Uso |
|---|---|
| `System.Title`, `System.Description` | Título y descripción en HTML. La descripción lleva al final las evidencias y un marcador oculto `<!--ref=<hash>-->` para reconciliar sin duplicar (sin fechas) |
| `System.History` | Comentario con el resumen y la evidencia del día; menciones reales de Azure |
| `System.AssignedTo` | Persona asignada (identidad), separada de las etiquetas |
| `System.Tags` | Etiquetas de responsable o equipo |
| `System.IterationPath`, `System.AreaPath` | Heredados de la HU padre al crear una Task |
| `System.State` | Planeación, en curso, entregado; cerrar no lo hace Linky |
| Relación `System.LinkTypes.Hierarchy-Reverse` | HU padre de cada Task |
| `Microsoft.VSTS.Scheduling.OriginalEstimate`, `CompletedWork` | Estimación y horas reales, separadas |
| `Microsoft.VSTS.Scheduling.StartDate` | Día del trabajo al crear una Task, o el de `--target`; va el mismo día de la entrega planeada y se mueve con ella (regla MISMO_DIA) |
| `Microsoft.VSTS.Scheduling.TargetDate` | Entrega planeada: siempre se llena al crear (por defecto el día de inicio a las 17:00 de Colombia = 22:00 UTC, o `--target`); al avanzar una Task que no la tiene se completa; `azure task target --sprint` la corrige en lote. El área la usa para cerrar Tasks (reglas E5, A4, A7) y debe caer en un día hábil del sprint de la Task (TARGET_SPRINT: fuera del sprint, el preview bloquea) |
| Sprint (clasificación de iteraciones) | Fechas del sprint de la persona para las reglas del área (`alerts`, `report rules`) y para validar la entrega planeada al escribir; solo lectura |
| Fecha de entrega real del proceso (nombre que contiene "entrega real") | Se llena al pasar a entregado, también desde el preview del día (regla E2) |
| `Microsoft.VSTS.Common.Activity` y campos `Custom.*` | Valor explícito, luego `taskFieldDefaults` del perfil, luego el más usado en las Tasks hermanas; siempre dentro de los valores permitidos |

`azure fields` muestra cada campo que el equipo llena, con sus valores permitidos y ejemplos.

## Adjuntos

Las evidencias se suben con `POST /<proyecto>/_apis/wit/attachments` y se enlazan al work item con la relación
`AttachedFile`. Las imágenes (png, jpg, webp o gif, hasta 5 MB por defecto: `evidence` del perfil) se muestran en la
descripción; los videos (mp4, mov, webm) y los documentos (pdf, docx, xlsx, pptx, doc, xls, ppt, odt, ods, odp, csv),
de hasta 60 MB, quedan con su enlace. Un documento se revisa por su contenido (PDF, zip de Office u OpenDocument, OLE de
Office antiguo o texto) y el perfil puede apagarlos (`allowDocuments`, `maxDocumentBytes`).

## Ejemplos

Solo `examples/synthetic/` (ficticios). IDs, URLs internas, nombres de terceros y evidencias reales no van al repo.
