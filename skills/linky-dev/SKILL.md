---
name: linky-dev
description: Evidencia de desarrollo (opcional) — commits del día en los repos de Azure de la persona (cualquier rama), con enlace y Tasks mencionadas (AB#123), y PRs de Azure creados o cerrados. Solo para quien desarrolla.
---

# Linky — Desarrollo (opcional)

**Autor:** Jonathan Contreras

No todas las personas hacen commits. En el onboarding, pregunta si desarrolla; si no, omite esta skill. Herramientas
MCP: `dev_azure`, `dev_add`, `dev_repos` y `dev_day` (`dev remove` y `dev scan` son solo CLI).

## Activar (una vez)

Los repos salen de Azure con el mismo token que la persona ya conectó: no se piden carpetas, rutas ni clonar nada, así
que funciona igual en su equipo, en un servidor o en Docker.

```bash
npm run linky -- dev azure                      # busca los repos donde subió cambios (últimos 60 días) y los vincula
npm run linky -- dev repos                      # mostrar la lista a la persona
npm run linky -- dev remove --repo "<nombre>"   # quitar los que no son de trabajo
npm run linky -- dev azure --all                # todos los repos que su token ve (para vincular otro)
npm run linky -- dev add --repo "<proyecto/nombre>"
```

`dev scan --root "<carpeta>"` (carpetas locales) queda solo para quien usa el CLI en su equipo con repos fuera de
Azure (por ejemplo, GitHub).

## Uso

```bash
npm run linky -- dev day --date YYYY-MM-DD
```

- Commits del día en sus repos de Azure, de cualquier rama: lo que escribió ese día o subió ese día (sin merges
  automáticos ni commits de otras personas), con enlace web y Tasks mencionadas (`AB#123`).
- PRs de Azure creados o cerrados ese día por la persona.
- `ripor suggest` los ofrece como **evidencia alternativa** (un PR es evidencia más concreta que la HU).
- `azure hours` usa los commits que mencionan una Task como señal de trabajo en ella.
- Los mensajes de commit pueden traer fechas: en descripciones de Ripor/Azure no se copian fechas.
