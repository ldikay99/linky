/** Aviso al usuario: correo a mí mismo (Gmail de Linktic vía Claude) + notificación de Windows + .txt en ~/.linky/auto. */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTO_DIR, log } from "./comun.js";
import { enviarCorreo } from "./claude.js";

export async function notificar(m: { asunto: string; cuerpo: string; dia: string; etapa: string; prueba?: boolean }): Promise<void> {
  const f = join(AUTO_DIR, `${m.dia}-${m.etapa === "mañana" ? "manana" : m.etapa}-aviso.txt`);
  writeFileSync(f, `${m.asunto}\n\n${m.cuerpo}\n`);
  if (m.prueba) { log(m.dia, m.etapa, `[prueba] aviso guardado en ${f} (no se envía)`); return; }
  try {
    const ps = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null;` +
      `$t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);` +
      `$x = $t.GetElementsByTagName('text'); $x.Item(0).AppendChild($t.CreateTextNode($env:L_A)) > $null; $x.Item(1).AppendChild($t.CreateTextNode($env:L_B)) > $null;` +
      `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Linky').Show([Windows.UI.Notifications.ToastNotification]::new($t))`;
    execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], { env: { ...process.env, L_A: m.asunto, L_B: m.cuerpo.slice(0, 200) }, stdio: "ignore" });
  } catch { /* la notificación es opcional; el .txt queda */ }
  try { enviarCorreo(m.asunto, m.cuerpo); log(m.dia, m.etapa, `correo: ${m.asunto}`); }
  catch (e: any) { log(m.dia, m.etapa, `no se pudo enviar el correo (${e.message}); queda el aviso de Windows y el .txt`); }
}
