import { useCallback, useRef } from "react";

/**
 * Para lecturas que se cruzan: entrega el resultado solo si nadie pidió otra después. Así una lectura que empezó antes de
 * un cambio y llega tarde no lo pisa.
 */
export function useLatest() {
  const turn = useRef(0);
  return useCallback(async <T,>(read: Promise<T>, use: (value: T) => void): Promise<void> => {
    const mine = ++turn.current;
    const value = await read;
    if (mine === turn.current) use(value);
  }, []);
}
