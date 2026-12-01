/**
 * Errores esperados (validación, cuota, formato, conversación ocupada): su mensaje es para la persona y sale tal cual.
 * Cualquier otro error es interno: la persona ve MSG.internal y el detalle queda solo en el log del servidor.
 * La marca es un símbolo propio: un error de una dependencia nunca pasa por esperado.
 */
const EXPECTED = Symbol("linky.expected");

export type ExpectedError = Error & { statusCode: number; [EXPECTED]: true };

export const expected = (message: string, statusCode: number): ExpectedError => Object.assign(new Error(message), { statusCode, [EXPECTED]: true as const });

export const isExpected = (e: unknown): e is ExpectedError => e instanceof Error && (e as Partial<ExpectedError>)[EXPECTED] === true;
