/**
 * Regreso de «Continuar con Google»: Google vuelve a la página de Linky con un código de un solo uso en la dirección. Se
 * toma al cargar y se borra de la dirección y del historial enseguida; se entrega al servidor cuando hay sesión (si hubo
 * que iniciarla, espera).
 */
/** `area`: vuelve de autorizar la cuenta del área para Google Chat (a /cuenta-area), no de «Continuar con Google». */
export type GoogleReturn = ({ code: string; state: string } | { denied: true }) & { area?: boolean };

function read(): GoogleReturn | null {
  const q = new URLSearchParams(window.location.search);
  const state = q.get("state"), code = q.get("code");
  if (!state || !(code || q.has("error"))) return null;
  const area = window.location.pathname === "/cuenta-area";
  window.history.replaceState(null, "", area ? "/" : window.location.pathname);
  return { ...(code ? { code, state } : { denied: true as const }), ...(area ? { area } : {}) };
}

let pending = read();
export function takeGoogleReturn(): GoogleReturn | null {
  const p = pending;
  pending = null;
  return p;
}
