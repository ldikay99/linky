# Vencimiento del PAT

## De dónde sale la fecha

1. `azure connect` la lee del correo que Azure envía al crear el token ("personal access token", remitente
   `azuredevops@microsoft.com`) con la sesión de Google del navegador de Linky. No se le pregunta a la persona. En la web
   el token se valida y se guarda sin esperar el correo (`--no-mail`): la fecha se lee después, en segundo plano, si la
   persona tiene Google conectado.
2. `npm run linky -- azure expires --from-mail` la vuelve a leer para todas las organizaciones conectadas.
3. Si la persona la sabe: `azure connect --expires YYYY-MM-DD` o `azure expires --org <url> --date YYYY-MM-DD`.

La fecha queda en `azure-orgs.json` (campo `expiresOn` de cada organización en `azure orgs`). `onboarding` no la
pide: toma la de su organización y, si no hay (o ya pasó), sigue sin fecha. `patExpiresOn` en las respuestas solo
reemplaza esa fecha. El correo de Azure la corrige al leerse, y un token vencido o revocado se detecta cuando deja de
funcionar.

## Avisos

`npm run linky -- alerts` (`linky_alerts`) avisa:

- 7 días antes del vencimiento o menos, y cuando ya venció.
- Cuando Azure envía su correo de token por vencer.
- Cuando el PAT deja de funcionar (vencido o revocado).

Cada aviso trae el arreglo: crear un PAT nuevo ([PERMISOS-PAT.md](PERMISOS-PAT.md)) y conectarlo con `azure connect`.

## Recordatorio del sistema operativo

Linky no instala tareas programadas. `npm run linky -- status` devuelve `patReminder` (días restantes; `null` sin
fecha) y `localOsReminderPlan` (desactivado salvo `localOsReminderOptIn: true` en el onboarding, con el comando de
Windows de la tabla). Para programarlo, la persona agenda `npm run linky -- alerts` en su sistema:

| Sistema | Cómo |
|---|---|
| Windows | `schtasks /Create /TN "LinkyPatReminder" /TR "npm run linky -- alerts" /SC DAILY /ST 09:00` (desde la carpeta del repo) |
| macOS | Un `LaunchAgent` de launchd con `StartCalendarInterval` |
| Linux | Un timer de systemd de usuario (`OnCalendar=*-*-* 09:00`) o cron (`0 9 * * *`) que ejecute el comando en la carpeta del repo |
