# Arranque para el área

Guía corta para que cada persona del área haga su primer registro con Linky en su propio equipo. Para usar la web del
área, ve al [manual de uso](MANUAL-DE-USO.md); si algo falla, a [soporte](SOPORTE.md).

## Requisitos

- Node.js 26 y git.
- Google Chrome o Microsoft Edge (Linky lo usa para el inicio de sesión de Google y de Ripor).
- Un asistente de IA con soporte MCP (por ejemplo Claude Code, Codex, Cursor o VS Code con Copilot). Sin asistente, los
  mismos pasos se ejecutan con `npm run linky -- <comando>`.
- Acceso a la organización de Azure DevOps del área, a Ripor y a la cuenta de Google de trabajo.
- Un token de acceso personal (PAT) de Azure DevOps con **Full access** y 90 días de vigencia. Linky te lo pide con
  entrada oculta; no lo pegues en archivos.

## Instalación

```bash
git clone https://github.com/ldikay99/linky.git
cd linky
npm install
npm run linky -- welcome
```

`welcome` muestra el logo y los pasos del onboarding. Si no hay errores, la instalación está lista.

## Abrir con tu asistente

Abre la carpeta `linky` con tu asistente. El repo trae `.mcp.json` y `.vscode/mcp.json`: el asistente detecta el
servidor `linky` y pide aprobarlo una vez. Si no lo detecta, ejecuta `npm run linky -- mcp-config` y registra lo que
imprime. El asistente sigue [AGENTS.md](../AGENTS.md); solo dile: "Haz el onboarding de Linky".

## Onboarding

Con tu asistente o por comandos, en este orden:

1. **Azure DevOps.** `azure connect --org https://dev.azure.com/<org> --primary`, `onboarding --deduce` (propone tu
   proyecto, tu etiqueta y en qué trabajas) y `onboarding --answers <json>` con lo que confirmes.
2. **Google.** `google login`, una sola vez: habilita Calendar, Gmail, Chat y el inicio de sesión de Ripor.
3. **Ripor.** `ripor login`, `ripor catalog --recent` (lo de tu último día reportado) y `ripor setup` con el proyecto de tu área.
4. **Chat (opcional).** Si tu equipo reporta inicio y cierre de jornada en Google Chat: `chat login` y `chat template`.
5. **Reuniones.** `calendar meetings --weeks 3`: confirma cuáles eventos son reuniones de trabajo.
6. **Desarrollo (opcional).** Si programas: `dev azure` busca tus repos en Azure con tu mismo token.
7. **Revisión.** `doctor` debe quedar en verde.

## Primer día registrado

Pídele a tu asistente: "Registra mi día con lo que hice en Azure". Linky arma el día (Tasks, reuniones, correos) y
muestra una vista previa de las horas de Azure y del reporte de Ripor. Revisa fechas, horas y descripciones, y responde
"sí" para aplicar. Linky verifica el resultado y nada se escribe sin tu aprobación.

La jornada es de lunes a jueves 8,5 h y viernes 8 h; sábados, domingos y festivos de Colombia no se exigen.

## Si `doctor` marca algo

Cada línea en rojo trae el comando exacto que la arregla en `fix`: ejecútalo y vuelve a correr `doctor`.

| Aviso | Qué hacer |
|---|---|
| Sin organizaciones conectadas | `azure connect --org <url> --primary` |
| Sin onboarding de Azure | `onboarding --answers <json>` |
| Sin setup de Ripor | `ripor login`, `ripor catalog` y `ripor setup` |
| Sin sesión de Ripor o de Google | `ripor login` o `google login` |
| Navegadores huérfanos | `cleanup` |
| Hay cambios nuevos de Linky | `git pull && npm install` |
| `AZURE_AUTH_INVALID` (organización, proyecto o PAT no válidos) | Revisa la URL de la organización y crea un PAT nuevo con `azure connect` |

Sin chat de reporte y las actualizaciones de Linky son informativos: no hacen fallar `doctor`.

## Mensaje de invitación para el chat del área

> Hola equipo. Ya está listo Linky, la herramienta que registra nuestro día en Azure DevOps y Ripor con evidencias de
> Calendar y Gmail, siempre con su aprobación antes de escribir. Se instala con la guía
> `docs/ARRANQUE-AREA.md` del repo de Linky. Tengan a mano su PAT de Azure DevOps (Full access, 90 días) y su cuenta de
> Google de trabajo. Quien se anime a hacer su primer registro, escríbame y lo acompaño.
