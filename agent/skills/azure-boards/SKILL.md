---
name: azure-boards
description: Adaptador opcional para el framework eve. La guía de Azure Boards está en skills/linky-azure-boards/SKILL.md.
---

# Adaptador eve (opcional)

Solo si corres el agente eve (`npm run dev`). Herramientas en `agent/tools/`: `linky_status`, `linky_build_day_plan`,
`linky_preview_azure_changes`, `linky_apply_azure_changes` (con `approval: always()`) y `linky_draft_day_messages`.

- Leen el PAT sin organización (cuenta `pat` del llavero, guardada por `onboarding`) o `LINKY_AZURE_PAT`; no los PAT
  por organización de `azure connect`.
- El JSON del día de estas herramientas no admite `partialDay`, `fields`, `stateOnly` ni `minutesEstimate`; para eso,
  el CLI o el MCP (`skills/linky-azure-boards/SKILL.md`).
- No actives tareas programadas al instalar.
