/**
 * Regreso de «Continuar con Google»: Google vuelve a la página de Linky con un código de un solo uso en la dirección. Se
 * toma al cargar y se borra de la dirección y del historial enseguida; se entrega al servidor cuando hay sesión (si hubo
 * que iniciarla, espera).
 */
export type GoogleReturn = { code: string; state: string } | { denied: true };

function read(): GoogleReturn | null {
  const q = new URLSearchParams(window.location.search);
  const state = q.get("state"), code = q.get("code");
  if (!state || !(code || q.has("error"))) return null;
  window.history.replaceState(null, "", window.location.pathname);
  return code ? { code, state } : { denied: true };
}

let pending = read();
export function takeGoogleReturn(): GoogleReturn | null {
  const p = pending;
  pending = null;
  return p;
}
