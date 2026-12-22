import { describeLocalOsReminderMethods } from "./patLifecycle.js";

export type LocalReminderPlan = {
  enabled: false;
  methods: string[];
  sampleCommands: string[];
  warning: string;
};

/** Genera plan documental; nunca ejecuta instalación. */
export function planLocalOsReminder(): LocalReminderPlan {
  return {
    enabled: false,
    methods: describeLocalOsReminderMethods(),
    sampleCommands: [
      '# Ejemplo documental Windows (NO auto):',
      'schtasks /Create /TN "LinkyPatReminder" /TR "npm run linky -- alerts" /SC DAILY /ST 09:00',
      '# Ejemplo documental Linux systemd user (NO auto): ver docs/RECORDATORIO-PAT.md',
    ],
    warning: "Recordatorio OS desactivado: si lo quieres, instala tú el scheduler. `alerts` y `doctor` muestran los días restantes al ejecutarse.",
  };
}
