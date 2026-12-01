# Modo navegador guiado (Playwright MCP)

Alternativa manual al modo HTTP de Ripor ([REFERENCIA-RIPOR.md](REFERENCIA-RIPOR.md)): un asistente con cliente MCP
local opera el formulario de Ripor con el servidor público `@playwright/mcp`, y Linky valida cada operación antes y
después. Linky no arranca ese servidor ni opera el navegador en este modo; tampoco exporta cookies, almacenamiento,
trazas ni HAR.

## Configuración

```sh
npm run linky -- browser setup    # genera los archivos; no instala, abre ni conecta nada
npm run linky -- browser status   # dice si ya se generaron (no contacta el navegador)
```

`browser setup` escribe en `<datos>/browser-setup/` (carpeta `0700`, archivos `0600`) y no sobrescribe una
configuración existente:

| Archivo | Contenido |
|---|---|
| `playwright-headed.json` | Configuración de `@playwright/mcp` con ventana: perfil `<datos>/browser-profiles/ripor`, solo capacidad `core`, sin guardar sesión, salidas en `<datos>/browser-output` |
| `playwright-headless.json` | La misma, sin ventana |
| `mcp.generic.json` | Servidor `linky-ripor` para clientes con clave `mcpServers` (stdio) |
| `mcp.vscode.json` | El mismo servidor con clave `servers` (VS Code) |

El directorio de datos (`--data-dir` o `LINKY_DATA_DIR`) no puede quedar dentro del repo, aunque se llegue por un
enlace simbólico.

## Instalación en el cliente

1. Importar a mano uno de los archivos `mcp.*.json` en el cliente MCP. Con un solo servidor activo a la vez: un perfil
   admite un navegador.
2. El cliente ejecuta `npx -y @playwright/mcp@latest --config <ruta>`. Tras validarlo, fijar la versión en la copia
   local de la configuración. `@playwright/mcp` no es dependencia de Linky.
3. Si falta Chromium: `npx playwright install chromium`, con la versión compatible con ese MCP.
4. El cliente debe denegar `browser_evaluate`, `browser_run_code_unsafe` y las herramientas de red, almacenamiento y
   cookies.
5. El primer inicio de sesión (con MFA si aplica) lo hace la persona en la ventana; el asistente no pide ni extrae
   credenciales. Cambiar entre `headed` y `headless` requiere reiniciar el servidor con el mismo perfil.

## Flujo con validación

1. El asistente observa la página con las herramientas autorizadas y elige proyecto de área, tarea y transporte entre
   las opciones reales; verifica la lista completa de reportes del día.
2. Guarda la observación y la propuesta en un JSON privado fuera del repo, con el esquema `UiCheckInput` de
   `agent/lib/ripor/uiCheck.ts` (ejemplo sintético: `examples/synthetic/ripor-ui-check.json`).
3. `npm run linky -- ripor check --input <json>` valida horas, reportes existentes, cobertura, opciones, evidencia,
   fecha e IDs, y devuelve antes y después con su hash. No abre el navegador ni escribe.
4. Con la aprobación de la persona para esa operación, fecha, ID y contenido:
   `npm run linky -- ripor gate --input <json> --approve --by <persona> --snapshot <hash>` (borrar: además
   `--delete-confirmed`). Cualquier cambio en la observación invalida el hash. `gate` solo valida: no guarda nada.
5. Después del `gate`, el asistente ejecuta la acción en la página. En crear y editar, "Continuar" guarda de inmediato;
   en borrar, "Continuar" confirma el diálogo "¿Estás seguro que deseas eliminar este registro?".
6. Relee la página y compara proyecto, tarea, horas, descripción, evidencia y transporte. Un resultado incierto se
   reconcilia una sola vez; nunca se repite el guardado ni se borra y recrea como corrección.

`ripor check` y `ripor gate` validan lo que el asistente observó: no prueban que un enlace abra el trabajo correcto
ni que la página muestre lo declarado.

## Adaptador

`agent/lib/browser/mcpAdapter.ts` recibe un cliente MCP ya conectado (`listTools()`, `callTool({ name, arguments })`)
y ofrece `openPublicPage` (solo `https://ripor.co/u/horas`), `ensureSession`, `observeForm` y `observeOptions`
(opciones de proyecto, tarea y transporte). Solo llama herramientas de su lista permitida. Listar reportes y aplicar
cambios no están implementados en el adaptador: fallan con un error explícito.
