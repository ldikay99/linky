# PAT de Azure DevOps: permisos, almacenamiento y revocación

## Crear el PAT

1. Azure DevOps → **User settings** → **Personal access tokens** → **New Token**.
2. **Organization:** la organización donde trabaja la persona. Un PAT vale para una organización: uno por cada una.
3. **Expiration:** *Custom defined* → 90 días. Linky lee la fecha del correo de Azure
   ([RECORDATORIO-PAT.md](RECORDATORIO-PAT.md)).
4. **Scopes:** **Full access** (recomendado: cubre todo el flujo de Linky). Mínimo: **Work Items (Read & Write)**, que
   alcanza para leer metadatos, escribir work items y subir adjuntos.
5. Conectarlo: `npm run linky -- azure connect --org https://dev.azure.com/<org>` (pide el token con entrada oculta).

`azure connect` valida el token contra la organización antes de guardarlo. `onboarding` comprueba que puede leer el
proyecto y no escribe work items. Linky no lee los scopes del token: el alcance lo declara la persona en `onboarding`
(`scopeChoice`: `full_access`, que exige `fullAccessAcknowledged: true`, o `work_items_rw`, el valor por defecto).

## Dónde se guarda

| Almacén | Cuándo | Ubicación |
|---|---|---|
| Llavero del sistema (`@napi-rs/keyring`) | Por defecto | Servicio `linky-azure-devops`, cuenta `pat:<organización>` (y `pat` para el de `onboarding`) |
| Bóveda cifrada | Con `LINKY_VAULT_KEY` (web en Docker y servidores) | `<datos>/secrets/vault.json` |
| Memoria del proceso | `LINKY_SECRET_BACKEND=session` o `env` | No se escribe |
| Variable de entorno | `LINKY_AZURE_PAT` definida | Tiene prioridad sobre lo guardado |

No hay archivo en texto plano. Si existe el archivo legado `<datos>/secrets/azure-pat`, Linky se niega a leer o
guardar el PAT hasta que se elimine.

## Revocación

1. Azure DevOps → **Personal access tokens** → **Revoke**.
2. `npm run linky -- azure logout --org <url>`: borra el PAT de esa organización, su sesión web y su registro local.
   Con `LINKY_AZURE_PAT`, quitar la variable.
