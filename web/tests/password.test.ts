import { describe, expect, it } from "vitest";
import { MSG } from "../shared/messages.js";
import { passwordMessage, passwordProblem } from "../shared/password.js";
import { Schemas } from "../shared/schemas.js";
import { LOCKOUT, accountKey, deviceKey, deviceLabel, ipKey, lockMs, network, pairKey } from "../server/security/accounts.js";
import { PASSWORD_PARAMS, hashPassword, needsRehash, verifyPassword } from "../server/security/password.js";

describe("largo mínimo según el rol", () => {
  it("12 para owner y admin; 8 para líder y usuario; las comunes se rechazan también con 8", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(passwordProblem("onceletras1", { role })).toBe("corta");
      expect(passwordProblem("doce letras1", { role })).toBeNull();
      expect(passwordMessage("corta", role)).toContain("12");
    }
    for (const role of ["lider", "usuario"] as const) {
      expect(passwordProblem("siete77", { role })).toBe("corta");
      expect(passwordProblem("ocho8888", { role })).toBeNull();
      expect(passwordMessage("corta", role)).toContain("8");
      for (const c of ["password", "12345678", "Colombia", "Temporal123", "qwertyui"]) expect(passwordProblem(c, { role }), c).toBe("comun");
    }
  });
});

describe("hash de contraseñas (argon2id)", () => {
  it("con los parámetros de producción: formato PHC, sal propia y verificación", async () => {
    const h = await hashPassword("una frase larga que solo yo sé");
    expect(h).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(PASSWORD_PARAMS.memoryKiB).toBeGreaterThanOrEqual(19 * 1024);
    expect(await verifyPassword("una frase larga que solo yo sé", h)).toBe(true);
    expect(await verifyPassword("una frase larga que solo yo se", h)).toBe(false);
    expect(needsRehash(h)).toBe(false);
  });

  it("la misma contraseña da hashes distintos (sal por contraseña)", async () => {
    const p = { memoryKiB: 1024, passes: 1, parallelism: 1 };
    const [a, b] = await Promise.all([hashPassword("misma contraseña larga", p), hashPassword("misma contraseña larga", p)]);
    expect(a).not.toBe(b);
    expect(a.split("$")[4]).not.toBe(b.split("$")[4]);
    expect(needsRehash(a)).toBe(true);
  });

  it("un hash alterado, truncado o con parámetros abusivos no verifica", async () => {
    const p = { memoryKiB: 1024, passes: 1, parallelism: 1 };
    const h = await hashPassword("contraseña de prueba larga", p);
    const parts = h.split("$");
    const flipped = parts[5][0] === "A" ? "B" + parts[5].slice(1) : "A" + parts[5].slice(1);
    expect(await verifyPassword("contraseña de prueba larga", [...parts.slice(0, 5), flipped].join("$"))).toBe(false);
    expect(await verifyPassword("contraseña de prueba larga", h.slice(0, 40))).toBe(false);
    expect(await verifyPassword("contraseña de prueba larga", h.replace("m=1024", "m=99999999"))).toBe(false);
    expect(await verifyPassword("contraseña de prueba larga", h.replace("argon2id", "argon2i"))).toBe(false);
    expect(await verifyPassword("x", "")).toBe(false);
  });

  it("Unicode equivalente (NFKC) verifica igual", async () => {
    const p = { memoryKiB: 1024, passes: 1, parallelism: 1 };
    const h = await hashPassword("año de la contraseña", p);
    expect(await verifyPassword("año de la contraseña", h)).toBe(true);
  });
});

describe("política de contraseñas", () => {
  it("largo, comunes, repetidas y datos de la persona", () => {
    expect(passwordProblem("corta")).toBe("corta");
    expect(passwordProblem("x".repeat(129))).toBe("larga");
    expect(passwordProblem("Password1234")).toBe("comun");
    expect(passwordProblem("aaaaaaaaaaaaaaa")).toBe("comun");
    expect(passwordProblem("ababababababab")).toBe("comun");
    expect(passwordProblem("mi correo es jperez y ya", { email: "jperez@empresa.co" })).toBe("personal");
    expect(passwordProblem("Ramírez para siempre", { name: "Ana Ramírez" })).toBe("personal");
    expect(passwordProblem("una frase larga que solo yo sé", { email: "ana@empresa.co", name: "Ana Ramírez" })).toBeNull();
    expect(passwordMessage("corta")).toBe(MSG.passwordShort(8));
  });

  it("la interfaz y el servidor validan igual", () => {
    expect(Schemas.resetPassword.safeParse({ password: "corta" }).error?.issues[0].message).toBe(MSG.passwordShort(8));
    expect(Schemas.login.safeParse({ email: " Ana@Empresa.CO ", password: "x" }).data).toEqual({ email: "ana@empresa.co", password: "x" });
    expect(Schemas.login.safeParse({ email: "no-es-correo", password: "x" }).error?.issues[0].message).toBe(MSG.emailInvalid);
    expect(Schemas.newUser.safeParse({ name: "A", email: "a@b.co", role: "owner" }).success).toBe(false);
  });
});

describe("bloqueo progresivo", () => {
  it("desde el umbral: 1 minuto y se duplica hasta 1 hora", () => {
    expect(lockMs(LOCKOUT.account - 1, LOCKOUT.account)).toBe(0);
    expect(lockMs(LOCKOUT.account, LOCKOUT.account)).toBe(60_000);
    expect(lockMs(LOCKOUT.account + 1, LOCKOUT.account)).toBe(120_000);
    expect(lockMs(LOCKOUT.account + 3, LOCKOUT.account)).toBe(480_000);
    expect(lockMs(LOCKOUT.account + 50, LOCKOUT.account)).toBe(3600_000);
    expect(lockMs(LOCKOUT.ip - 1, LOCKOUT.ip)).toBe(0);
  });
  it("las llaves no guardan el correo ni la IP en claro", () => {
    expect(accountKey(" Ana@Empresa.co")).toBe(accountKey("ana@empresa.co"));
    expect(accountKey("ana@empresa.co")).not.toContain("ana");
    expect(ipKey("10.0.0.1")).toMatch(/^ip:[0-9a-f]{64}$/);
    for (const key of [pairKey("ana@empresa.co", "10.0.0.1"), deviceKey("ana@empresa.co", "x")]) expect(key).toMatch(/^(par|equipo):[0-9a-f]{64}$/);
  });
  it("IPv6 cuenta por red /64 y una IPv4 envuelta es la misma IPv4", () => {
    expect(network("2001:db8:1:2:aaaa::1")).toBe(network("2001:0db8:0001:0002:ffff:1:2:3"));
    expect(network("2001:db8:1:2::1")).not.toBe(network("2001:db8:1:3::1"));
    expect(network("::1")).toBe("0:0:0:0::/64");
    expect(ipKey("::ffff:10.0.0.1")).toBe(ipKey("10.0.0.1"));
  });
  it("el navegador se nombra en palabras y lo desconocido no se copia", () => {
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0")).toBe("Edge en Windows");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 (KHTML, like Gecko) Version/19.0 Mobile Safari/604.1")).toBe("Safari en iPhone");
    expect(deviceLabel("<script>alert(1)</script>")).toBe("Equipo sin identificar");
    expect(deviceLabel(undefined)).toBe("Equipo sin identificar");
  });
});
