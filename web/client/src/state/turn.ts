/**
 * Un turno entre las pestañas de Linky (navigator.locks): solo una lleva algo a la vez y, si se cierra, otra lo toma. `lead` corre
 * mientras se tiene el turno y devuelve cómo dejar de hacerlo. Devuelve cómo soltarlo.
 *
 * Cancelar una petición no garantiza que no se conceda: el navegador puede darla igual, después de que esta parte de la
 * interfaz se desmontó (React lo hace al montar dos veces, y al cerrar sesión). Si ese turno se quedara, nadie lo soltaría y las
 * demás pestañas esperarían para siempre. Por eso, si llega cuando ya se soltó, se devuelve enseguida.
 */
export function takeTurn(name: string, lead: () => () => void, locks: LockManager | undefined = navigator.locks): () => void {
  let over = false;
  let stop: (() => void) | null = null;
  if (!locks) {
    stop = lead();
    return () => {
      over = true;
      stop?.();
    };
  }
  const gone = new AbortController();
  let done: () => void = () => undefined;
  void locks
    .request(name, { signal: gone.signal }, () => {
      if (over) return; // llegó tarde: se suelta ya
      stop = lead();
      return new Promise<void>((r) => (done = r));
    })
    .catch(() => undefined); // se soltó antes de que le tocara
  return () => {
    if (over) return;
    over = true;
    gone.abort();
    stop?.();
    done();
  };
}
