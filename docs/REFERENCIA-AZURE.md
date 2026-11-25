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
| `Microsoft.VSTS.Scheduling.StartDate` | Día del trabajo al crear una Task |
| Fecha de entrega real del proceso (nombre que contiene "entrega real") | Se llena al pasar a entregado |
| `Microsoft.VSTS.Common.Activity` y campos `Custom.*` | Valor explícito, luego `taskFieldDefaults` del perfil, luego el más usado en las Tasks hermanas; siempre dentro de los valores permitidos |

`azure fields` muestra cada campo que el equipo llena, con sus valores permitidos y ejemplos.

## Adjuntos

Las imágenes de evidencia (png, jpg, webp o gif, hasta 5 MB por defecto: `evidence` del perfil) se suben con
`POST /<proyecto>/_apis/wit/attachments`, se enlazan al work item con la relación `AttachedFile` y se muestran en la
descripción.

## Ejemplos

Solo `examples/synthetic/` (ficticios). IDs, URLs internas, nombres de terceros y evidencias reales no van al repo.
