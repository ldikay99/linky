---
name: linky-chat
description: Opcional. Publicar los mensajes de inicio y cierre de jornada en el chat de Google Chat que la persona eligió, con borrador y aprobación. Solo si su área reporta así. Sin ventana tras un único inicio de sesión.
---

# Linky — Google Chat (opcional)

**Autor:** Jonathan Contreras

No todas las áreas reportan inicio y cierre de jornada en un chat. Pregunta a la persona si su equipo lo hace; si no,
no configures nada de esto (`doctor` no falla sin chat).

Google Chat no ofrece API de usuario sin un proyecto de Google Cloud propio, así que Linky usa su navegador (perfil
fuera del repo): inicio de sesión visible una vez y después todo sin ventana. La misma sesión de Google sirve para
Calendar, Gmail y Ripor. En el servidor del área usa el enlace entrante del espacio (**Conectores → Google Chat**): envía con el
nombre de la persona y no puede leer el espacio. Un envío incierto se concilia preguntándole a la persona si el mensaje está
(`chat reconcile --seen yes|no`).

## Configuración (una vez)

1. `npm run linky -- chat login`: la persona inicia sesión en Google, **abre el chat donde reporta** y **cierra la
   ventana** estando dentro.
2. `npm run linky -- chat read [--limit 15]`: confirma con la persona que es el chat correcto.
3. Con su permiso, usa sus mensajes anteriores de inicio y cierre como referencia de formato y largo.
4. Formato del área: `npm run linky -- chat template` muestra el actual; ajústalo a cómo reporta su equipo, por
   ejemplo:
   `chat template --inicio "Hola equipo ({fecha}):\n{tareas}" --cierre "Cierre {fecha}\nListo: {entregadas}\nSigue: {en_curso}" --item "- {titulo} (#{id})" --vacio "—"`
   - Mensaje: `{fecha}`, `{tareas}`, `{entregadas}`, `{en_curso}`. Por línea (`--item`): `{id}`, `{titulo}`,
     `{estado}`, `{url}`. `--vacio`: texto de una lista sin Tasks. `\n` es salto de línea.
   - Cada marcador se reemplaza una vez por plantilla.

## Inicio y cierre de jornada

```bash
npm run linky -- chat draft --inicio                 # Tasks abiertas de la persona (en curso primero, luego planeación)
npm run linky -- chat draft --cierre [--date …]      # entregadas o cerradas ese día y lo que sigue en curso
```

Salen de Azure (organización principal o `--org`), con los estados clasificados por categoría del proceso. Si el texto
pasa del tope, Linky acorta títulos y agrupa ("… y N más") conservando los números de Task. El texto se puede pulir
(`--text`) sin agregar trabajo que no esté en Azure.

## Enviar (siempre con aprobación)

```bash
npm run linky -- chat draft --text "<mensaje>"          # o --file <ruta>; devuelve el texto y su hash
npm run linky -- chat send --draft <out> --approve --snapshot <hash>
```

- Muestra el texto exacto a la persona y envía solo tras su "sí".
- Por defecto va al chat de reporte. Para otra conversación (p. ej. pedir una HU al líder):
  `chat draft --file <texto> --to <url de esa conversación>`; el destino queda en el hash.
- Tope: 600 caracteres en el chat de reporte (`maxChars` de `chat.json`) y 1500 en otra conversación.
- `send` verifica que el mensaje apareció. Un borrador no se envía dos veces; si quedó incierto,
  `chat reconcile [--id <hash>]` (`chat_reconcile`) lee el chat y lo marca `sent` o `not_sent` sin publicar nada.
