# Vencimiento del PAT

## De dónde sale la fecha

1. `azure connect` la lee del correo que Azure envía al crear el token ("personal access token added"), con la sesión
   de Google de Linky. No se le pregunta a la persona.
2. `npm run linky -- azure expires --from-mail` la vuelve a leer para todas las organizaciones conectadas.
3. Si la persona la sabe: `azure connect --expires YYYY-MM-DD` o `azure expires --org <url> --date YYYY-MM-DD`.

Sin correo ni fecha, el vencimiento se detecta cuando el token deja de funcionar.

## Avisos

`npm run linky -- alerts` (y `linky_alerts`) avisa:

- 7 días antes del vencimiento o menos, y cuando ya venció.
- Cuando Azure envía su correo de token por vencer.
- Cuando el PAT ya no funciona (vencido o revocado).

Cada aviso trae el arreglo: crear un PAT nuevo (Full access, 90 días) y conectarlo con `azure connect`.

## Recordatorio del sistema operativo

Linky no instala tareas programadas. `npm run linky -- status` incluye `patReminder` y `localOsReminderPlan` (desactivado
por defecto, `localOsReminderOptIn`); si la persona lo quiere, programa ella misma `npm run linky -- alerts` con
Task Scheduler (Windows), launchd (macOS) o un timer de systemd/cron (Linux).
