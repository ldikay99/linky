---
name: linky-mail
description: Leer los correos del día en Gmail (por defecto los enviados por la persona) como evidencia de lo hecho. Solo lectura, headless con la sesión de Google de Linky, sin API keys.
---

# Linky — Gmail

**Autor:** Jonathan Contreras

```bash
npm run linky -- mail day --date YYYY-MM-DD              # enviados por la persona (lo que hizo)
npm run linky -- mail day --date YYYY-MM-DD --received   # recibidos (bandeja de entrada)
npm run linky -- mail day --date YYYY-MM-DD --all
npm run linky -- day --mail                              # incluido en el resumen del día
```

Devuelve por correo: hora, asunto, personas, fragmento y enlace al hilo. Usa la sesión de Google del perfil de Linky
(`google login`) o, en la web, la cuenta que conectó en **Conectores → Google** (por el puente, sin fragmento). El día se cuenta en la zona de la jornada (Colombia por defecto, `LINKY_TZ`). Herramienta MCP:
`mail_day` (`box`: `sent`, `received` o `all`).

Con cuentas de Google adicionales, trae los correos de todas y cada uno dice de cuál es (`cuenta`); las conectadas solo con su dirección iCal no
traen correos. Si una no se pudo leer, `avisos` dice cuál: esos correos faltan, no es que no haya.

## Fallas

Si Gmail carga lento, Linky reintenta con espera creciente (unos 2 minutos como máximo). Una lista vacía significa
que ese día no hay correos; si Gmail no terminó de cargar, sale un error, nunca una lista vacía.

| Mensaje | Qué hacer |
|---|---|
| `Gmail: la sesión de Google venció…` | `npm run linky -- google login` y repetir. |
| `Gmail: Google no respondió a tiempo…` | Repetir en unos minutos. |
| `Gmail: la página de Google cambió…` | `npm run linky -- doctor` (revisa si hay actualización de Linky). |

En `day --mail`, si correos o Calendar fallan, el resto del día sale igual: `fuentes` marca lo que faltó,
`errores` dice por qué y `correosEnviados: null` / `reuniones: null` significan "no leído", no "vacío".

## Uso

- Evidencia: un correo enviado puede respaldar una tarea (entregas, coordinación con cliente). Su enlace sirve como
  evidencia de Azure o Ripor si la persona lo prefiere a la HU.
- Los recibidos son contexto, no trabajo hecho: no reportar como actividad propia sin confirmación.
- No copiar contenido de correos de terceros a Azure/Ripor/chat sin permiso de la persona.
- Solo lectura: Linky no envía ni modifica correos.
