/**
 * Ensayo del servidor del área, contra una instalación real levantada con `servidor.sh` (lo corre el CI en un Ubuntu
 * limpio). Entra por HTTPS con la CA del proxy, como lo haría un equipo del área.
 *
 *   node web/scripts/ensayo-servidor.mjs crear   <url> <estado.json> <correo admin> <contraseña inicial>
 *   node web/scripts/ensayo-servidor.mjs revisar <url> <estado.json>
 *
 * `crear`: cuentas de cada rol, qué puede y qué no cada una, solicitud al líder, un archivo y los conectores.
 * `revisar`: después de reiniciar, actualizar o restaurar, todo sigue ahí. La CA va en NODE_EXTRA_CA_CERTS.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [accion, url, archivo, correoAdmin, inicial] = process.argv.slice(2);
if (!["crear", "revisar"].includes(accion) || !url || !archivo) throw new Error("uso: ensayo-servidor.mjs crear|revisar <url> <estado.json> …");
const ok = (texto) => console.log(`  ✔ ${texto}`);
const clave = () => `una frase larga ${randomBytes(12).toString("hex")}`;

class Persona {
  cookies = new Map();
  csrf = "";
  async pedir(metodo, ruta, cuerpo) {
    const formulario = cuerpo instanceof FormData;
    const r = await fetch(`${url}${ruta}`, {
      method: metodo,
      redirect: "manual",
      headers: {
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...(metodo === "GET" ? {} : { origin: url, "x-linky-csrf": this.csrf, ...(formulario ? {} : { "content-type": "application/json" }) }),
      },
      ...(metodo === "GET" ? {} : { body: formulario ? cuerpo : JSON.stringify(cuerpo ?? {}) }),
    });
    for (const c of r.headers.getSetCookie()) {
      const [par] = c.split(";");
      const i = par.indexOf("=");
      if (par.slice(i + 1)) this.cookies.set(par.slice(0, i), par.slice(i + 1));
      else this.cookies.delete(par.slice(0, i));
    }
    const texto = await r.text();
    let datos = null;
    try {
      datos = JSON.parse(texto);
    } catch {
      datos = texto;
    }
    if (typeof datos?.csrf === "string") this.csrf = datos.csrf;
    return { estado: r.status, datos, cabeceras: r.headers };
  }
  async bien(metodo, ruta, cuerpo) {
    const r = await this.pedir(metodo, ruta, cuerpo);
    assert.equal(r.estado, 200, `${metodo} ${ruta}: ${r.estado} ${JSON.stringify(r.datos).slice(0, 300)}`);
    return r.datos;
  }
  static async entrar(correo, contrasena, nueva) {
    const p = new Persona();
    await p.bien("POST", "/api/auth/login", { email: correo, password: contrasena });
    await p.bien("GET", "/api/session");
    if (nueva) {
      await p.bien("POST", "/api/auth/password", { current: contrasena, next: nueva });
      await p.bien("GET", "/api/session");
    }
    return p;
  }
}

async function crear() {
  const salud = await fetch(`${url}/api/health`);
  assert.equal(salud.status, 200);
  assert.match(salud.headers.get("strict-transport-security") ?? "", /max-age/);
  ok("HTTPS con la CA del servidor y salud de la base");
  const anonimo = new Persona();
  assert.equal((await anonimo.pedir("GET", "/api/session")).estado, 401);
  ok("sin cuenta no se entra");

  const cuentas = { admin: { correo: correoAdmin, clave: clave() } };
  const admin = await Persona.entrar(correoAdmin, inicial, cuentas.admin.clave);
  const alta = async (rol, extra) => {
    const c = { correo: `${rol}@ensayo.local`, clave: clave() };
    const primera = clave();
    const u = await admin.bien("POST", "/api/admin/users", { name: `Persona ${rol}`, email: c.correo, role: rol, password: primera, ...extra });
    cuentas[rol] = { ...c, id: u.id };
    return Persona.entrar(c.correo, primera, c.clave);
  };
  const lider = await alta("lider", { teamTag: "LIDER ENSAYO" });
  const usuario = await alta("usuario", { leaderId: cuentas.lider.id });
  ok("cuentas de admin, líder y usuario, cada una con su contraseña");

  for (const [quien, p] of [["líder", lider], ["usuario", usuario]]) assert.equal((await p.pedir("GET", "/api/admin/users")).estado, 403, `${quien} no administra cuentas`);
  ok("líder y usuario no entran a la administración");

  await usuario.bien("POST", "/api/requests", { texto: "Necesito una HU para el tablero del ensayo", items: [] });
  const recibida = (await lider.bien("GET", "/api/requests")).recibidas[0];
  assert.equal(recibida.texto, "Necesito una HU para el tablero del ensayo");
  await lider.bien("POST", `/api/requests/${recibida.id}`, { estado: "hecha", respuesta: "Creada" });
  assert.equal((await usuario.bien("GET", "/api/requests")).enviadas[0].respuesta, "Creada");
  ok("la solicitud del usuario llega a su líder y vuelve resuelta");

  const datos = new FormData();
  datos.append("file", new Blob(["fecha,horas\nlunes,8.5\n"], { type: "text/csv" }), "ensayo.csv");
  const subido = await usuario.pedir("POST", "/api/files", datos);
  assert.equal(subido.estado, 200, JSON.stringify(subido.datos).slice(0, 300));
  const adjunto = Array.isArray(subido.datos) ? subido.datos[0] : (subido.datos.file ?? subido.datos);
  assert.equal((await lider.pedir("GET", `/api/files/${adjunto.id}`)).estado, 404);
  ok("un archivo queda guardado y otra persona no lo ve");

  // Las herramientas corren dentro del contenedor, que es de solo lectura.
  const azure = await usuario.bien("GET", "/api/connectors/azure?force=1");
  assert.equal(azure.state, "disconnected", JSON.stringify(azure));
  const ripor = await usuario.pedir("POST", "/api/connectors/ripor/session", { session: `cookie: ${["sb", "ensayo", "auth", "token"].join("-")}=no-es-una-sesion-real` });
  assert.equal(ripor.estado, 422);
  assert.match(ripor.datos.error, /Ripor no (aceptó|respondió)/);
  ok("los conectores revisan de verdad y no guardan lo que no sirve");
  writeFileSync(archivo, JSON.stringify({ cuentas, adjunto: adjunto.id }), { mode: 0o600 });
}

async function revisar() {
  const { cuentas, adjunto } = JSON.parse(readFileSync(archivo, "utf8"));
  const admin = await Persona.entrar(cuentas.admin.correo, cuentas.admin.clave);
  const personas = await admin.bien("GET", "/api/admin/users");
  assert.deepEqual(personas.map((p) => p.role).sort(), ["admin", "lider", "usuario"]);
  const usuario = await Persona.entrar(cuentas.usuario.correo, cuentas.usuario.clave);
  assert.equal((await usuario.bien("GET", "/api/requests")).enviadas[0].respuesta, "Creada");
  assert.match(String(await usuario.bien("GET", `/api/files/${adjunto}`)), /lunes,8\.5/);
  ok("las cuentas, las solicitudes y los archivos cifrados siguen ahí");
}

await (accion === "crear" ? crear() : revisar());
