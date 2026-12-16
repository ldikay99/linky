/**
 * Contraseñas de las cuentas de la web: argon2id de Node (node:crypto, sin dependencias), sal aleatoria por
 * contraseña y comparación en tiempo constante. Se guarda en formato PHC (`$argon2id$v=19$m=…,t=…,p=…$sal$hash`),
 * así los parámetros viajan con el hash y se pueden subir sin invalidar las contraseñas ya guardadas.
 */
import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { MSG } from "../../shared/messages.js";
import { expected } from "../errors.js";

export type Argon2Params = { memoryKiB: number; passes: number; parallelism: number };

/** 64 MiB, 3 pasadas, 4 carriles: por encima del mínimo de OWASP (19 MiB, 2 pasadas) y ~0,3 s por intento. */
export const PASSWORD_PARAMS: Argon2Params = { memoryKiB: 64 * 1024, passes: 3, parallelism: 4 };

const SALT_BYTES = 16;
const HASH_BYTES = 32;
const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;
/** Límites al leer un hash guardado: uno alterado no puede pedir memoria o tiempo sin tope. */
const MAX = { memoryKiB: 1024 * 1024, passes: 16, parallelism: 16 };

const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");

/**
 * Cuántas se calculan a la vez (64 MiB cada una) y cuántas esperan. Una avalancha de intentos no agota la memoria ni los hilos
 * del proceso: las que pasan del tope reciben «espera un momento».
 */
const AT_ONCE = 3;
const WAITING_MAX = 60;
let running = 0;
const waiting: Array<() => void> = [];

async function turn<T>(work: () => Promise<T>): Promise<T> {
  if (running < AT_ONCE) running++;
  else {
    if (waiting.length >= WAITING_MAX) throw expected(MSG.tooMany, 429);
    // Quien termina cede su lugar sin soltarlo.
    await new Promise<void>((go) => waiting.push(go));
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

const derive = (password: string, salt: Buffer, p: Argon2Params, length: number) => turn(() => compute(password, salt, p, length));

function compute(password: string, salt: Buffer, p: Argon2Params, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    argon2(
      "argon2id",
      { message: Buffer.from(password.normalize("NFKC"), "utf8"), nonce: salt, parallelism: p.parallelism, tagLength: length, memory: p.memoryKiB, passes: p.passes },
      (err, key) => (err ? reject(err) : resolve(Buffer.from(key))),
    ),
  );
}

export async function hashPassword(password: string, params: Argon2Params = PASSWORD_PARAMS): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, params, HASH_BYTES);
  return `$argon2id$v=19$m=${params.memoryKiB},t=${params.passes},p=${params.parallelism}$${b64(salt)}$${b64(hash)}`;
}

type Parsed = { params: Argon2Params; salt: Buffer; hash: Buffer };

function parse(phc: string): Parsed | null {
  const m = PHC.exec(phc);
  if (!m) return null;
  const params = { memoryKiB: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]) };
  if (params.memoryKiB > MAX.memoryKiB || params.passes > MAX.passes || params.parallelism > MAX.parallelism || params.passes < 1 || params.parallelism < 1) return null;
  const salt = Buffer.from(m[4], "base64");
  const hash = Buffer.from(m[5], "base64");
  if (salt.length < 8 || hash.length < 16) return null;
  return { params, salt, hash };
}

export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const p = parse(phc);
  if (!p) return false;
  const got = await derive(password, p.salt, p.params, p.hash.length);
  return got.length === p.hash.length && timingSafeEqual(got, p.hash);
}

/** El hash se guardó con parámetros más débiles que los actuales: se rehace al próximo inicio de sesión. */
export function needsRehash(phc: string, params: Argon2Params = PASSWORD_PARAMS): boolean {
  const p = parse(phc);
  return !p || p.params.memoryKiB < params.memoryKiB || p.params.passes < params.passes || p.params.parallelism !== params.parallelism;
}

/**
 * Hash de relleno para cuando el correo no existe o la cuenta no tiene contraseña: se calcula igual, así el tiempo de
 * respuesta no revela si la cuenta existe.
 */
export function dummyHash(params: Argon2Params = PASSWORD_PARAMS): Promise<string> {
  return hashPassword(randomBytes(18).toString("base64url"), params);
}
