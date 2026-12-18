---
name: linky-dev
description: Evidencia de desarrollo (opcional) — commits y PR del día de la persona en Azure Repos y en GitHub (cualquier repo, rama y cuenta), con enlace y las Tasks que nombran (AB#123 o el número de una Task del día). Solo para quien desarrolla.
---

# Linky — Desarrollo (opcional)

**Autor:** Jonathan Contreras

No todas las personas hacen commits. En el onboarding, pregunta si desarrolla; si no, omite esta skill. Herramientas
MCP: `dev_azure`, `dev_add`, `dev_repos`, `dev_day`, `dev_evidence`, `github_device`, `github_status` y `github_emails` (`dev remove`,
`dev scan`, `github connect` y `github disconnect` son solo CLI).

## Azure Repos (una vez)

Los repos salen de Azure con el mismo token que la persona ya conectó: no se piden carpetas, rutas ni clonar nada.

```bash
npm run linky -- dev azure                      # busca los repos donde subió cambios (últimos 60 días) y los vincula
npm run linky -- dev repos                      # mostrar la lista a la persona
npm run linky -- dev remove --repo "<nombre>"   # quitar los que no son de trabajo
npm run linky -- dev azure --all                # todos los repos que su token ve (para vincular otro)
npm run linky -- dev add --repo "<proyecto/nombre>"
```

## GitHub (una vez por cuenta)

De empresa o personal, en repos suyos, de otros o de organizaciones. Linky solo lee: nunca crea, cambia ni borra nada en
GitHub, sin importar los permisos del acceso.

```bash
npm run linky -- github connect                 # «Conectar con GitHub»: código para github.com/login/device; ve todo lo de la cuenta
npm run linky -- github connect --token         # alterna: un token (fine-grained o clásico), con entrada oculta; ve lo que permita
npm run linky -- github connect --url https://github.tu-empresa.com   # GitHub Enterprise
npm run linky -- github emails --add <correo>   # commits hechos con otro correo
npm run linky -- github status
```

Con el asistente: `github_device` devuelve el código y el enlace; muéstraselos a la persona y, cuando diga que
autorizó, `github_device` con `check=true` (respeta el intervalo que devuelve). El trabajo se busca por su login y sus
correos, no por repo: búsqueda de commits (rama principal), eventos de push (cualquier rama) y PR que abrió, revisó o
fusionó. Los límites son los de la API de GitHub: Linky respeta sus encabezados (espera y reintenta), guarda cada día en
caché (5 minutos si es hoy, una hora los dos días siguientes y después ya no se vuelve a pedir) y repite consultas con ETag,
que no gastan cuota. Si un token no alcanza algo (repos privados,
correos u organizaciones), `github_status` lo dice en `noAlcanza`.

`dev scan --root "<carpeta>"` (carpetas locales) queda para quien usa el CLI en su equipo con repos en otro servicio.

## Qué cuenta como evidencia

Los repos personales o de práctica no se usan: `dev day` (y lo que lo usa: `day`, `azure hours`, `ripor suggest`) no los lee
ni los muestra. Cuando la persona diga cuáles son personales o cuáles son de trabajo, fíjalo aquí (además del recuerdo, en la
web); en la web también se cambia en Conectores › Repositorios y GitHub.

```bash
npm run linky -- dev evidence                              # la regla actual
npm run linky -- dev evidence --exclude "<dueño/nombre>"   # no usar como evidencia (de Azure o GitHub)
npm run linky -- dev evidence --include "<nombre>"         # vuelve a contar
npm run linky -- dev evidence --only "repo-a, repo-b"      # de GitHub, solo estos (los de Azure ya son los vinculados)
npm run linky -- dev evidence --all                        # todo vuelve a contar
```

## Uso

```bash
npm run linky -- dev day --date YYYY-MM-DD
```

- Commits del día de Azure Repos y GitHub, sin repetir el mismo commit (un espejo sale una vez), con enlace, fuente y
  Tasks o HU: `AB#123` en el mensaje, la rama o el PR, o el número de una Task de ese día.
- Azure y GitHub se consultan a la vez. Una organización de Azure que no responde se dice en `errores` sin esperarla
  (8 s para saber si responde, 30 s en total) y lo demás llega igual.
- `privado: true`: el enlace solo lo abre quien tenga acceso al repo. Dilo al proponerlo como evidencia.
- PRs creados, cerrados, fusionados o revisados ese día por la persona.
- `ripor suggest` los ofrece como **evidencia alternativa** (un PR es evidencia más concreta que la HU).
- `azure hours` usa los commits y PR que nombran una Task como señal de trabajo en ella.
- Los mensajes de commit pueden traer fechas: en descripciones de Ripor/Azure no se copian fechas.
