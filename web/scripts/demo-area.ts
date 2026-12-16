/**
 * Área de demostración en este equipo: Linky con cuentas (admin, líder y dos personas) y un Azure ficticio que recuerda los
 * cambios. Sirve para probar los mensajes, las solicitudes y las automatizaciones entre personas sin tocar nada real.
 *
 *   npm run web:demo                  abre http://localhost:4790
 *   npm run web:demo -- --de-cero     borra lo hecho antes y empieza de nuevo
 *
 * Todo queda en ~/.linky-demo. La IA es la del entorno, si hay una configurada.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { shiftYmd, todayYmd } from "../../agent/lib/planning/dates.js";
import type { Role } from "../shared/roles.js";

const ROOT = path.join(homedir(), ".linky-demo");
const PORT = process.env.LINKY_DEMO_PORT ?? "4790";
const CLAVE = "demo de linky 2026";
const PERSONAS: Array<{ name: string; email: string; role: Exclude<Role, "owner">; teamTag?: string; leader?: string }> = [
  { name: "Administración", email: "admin@demo.co", role: "admin" },
  { name: "Laura Ríos", email: "laura@demo.co", role: "lider", teamTag: "LAURA RIOS" },
  { name: "Jonathan Contreras", email: "jonathan@demo.co", role: "usuario", leader: "laura@demo.co" },
  { name: "Ana Pérez", email: "ana@demo.co", role: "usuario", leader: "laura@demo.co" },
];
const PROYECTO = "Proyecto Demo";

/** Un sprint en curso con dos HU y Tasks de hoy, atrasadas y por venir. */
function azure() {
  const hoy = todayYmd();
  const lunes = shiftYmd(hoy, 1 - (new Date(`${hoy}T12:00:00Z`).getUTCDay() || 7));
  const sprint = (n: number, desde: string) => ({ name: `Sprint ${n}`, start: desde, finish: shiftYmd(desde, 11) });
  const persona = (email: string) => ({ displayName: PERSONAS.find((p) => p.email === email)!.name, uniqueName: email });
  const base = { "System.TeamProject": PROYECTO, "System.IterationPath": `${PROYECTO}\\Sprint 22`, "System.AreaPath": `${PROYECTO}\\Datos`, "System.Tags": "LAURA RIOS" };
  const items: Array<{ id: number; rev: number; fields: Record<string, unknown>; relations: Array<{ rel: string; url: string }> }> = [];
  const url = (id: number) => `https://dev.azure.com/EjemploOrg/_apis/wit/workItems/${id}`;
  const hu = (id: number, titulo: string, email: string, estado: string, tasks: Array<[titulo: string, email: string, estado: string, dia: string, estimado: number, hechas: number]>) => {
    const ids = tasks.map((_, i) => id + i + 1);
    items.push({ id, rev: 3, fields: { ...base, "System.WorkItemType": "User Story", "System.Title": titulo, "System.State": estado, "System.AssignedTo": persona(email), "System.Description": `<div>${titulo}: alcance acordado con el equipo de servicio.</div>` }, relations: ids.map((x) => ({ rel: "System.LinkTypes.Hierarchy-Forward", url: url(x) })) });
    tasks.forEach(([t, who, st, dia, estimado, hechas], i) =>
      items.push({
        id: ids[i],
        rev: 2,
        fields: {
          ...base,
          "System.WorkItemType": "Task",
          "System.Title": t,
          "System.State": st,
          "System.AssignedTo": persona(who),
          "System.Parent": id,
          "System.Description": `<div>${t}.</div>`,
          "Microsoft.VSTS.Common.Activity": "Development",
          "Custom.SubActividad": "Construcción",
          "Microsoft.VSTS.Scheduling.OriginalEstimate": estimado,
          "Microsoft.VSTS.Scheduling.CompletedWork": hechas,
          "Microsoft.VSTS.Scheduling.StartDate": `${dia}T12:00:00Z`,
          "Microsoft.VSTS.Scheduling.TargetDate": `${dia}T12:00:00Z`,
          ...(st === "Entregado" ? { "Custom.FechadeEntregaReal": `${dia}T12:00:00Z` } : {}),
        },
        relations: [{ rel: "System.LinkTypes.Hierarchy-Reverse", url: url(id) }],
      }),
    );
  };
  const d = (n: number) => shiftYmd(lunes, n);
  const [yo, ana, laura] = ["jonathan@demo.co", "ana@demo.co", "laura@demo.co"];
  hu(5100, "Tablero de solicitudes por canal - Datos", yo, "En Curso", [
    ["Diseñar el modelo de datos del tablero - Datos", yo, "Entregado", d(0), 4, 4],
    ["Construir la consulta de solicitudes por canal - Datos", yo, "En Curso", shiftYmd(hoy, -1), 6, 3],
    ["Publicar el tablero en el espacio del equipo - Datos", yo, "En Planeación", hoy, 3, 0],
    ["Validar los indicadores con servicio - Datos", ana, "En Planeación", d(8), 2, 0],
  ]);
  hu(5200, "Reporte de tiempos de atención - Datos", ana, "En Curso", [
    ["Levantar los requisitos del reporte - Datos", ana, "Entregado", d(0), 3, 3],
    ["Consulta de tiempos de atención - Datos", ana, "En Curso", hoy, 5, 2],
    ["Revisar el reporte con la líder - Datos", laura, "En Planeación", d(9), 1, 0],
  ]);
  hu(5300, "Calidad de los datos de origen - Datos", laura, "Nuevo", [["Definir las reglas de calidad - Datos", laura, "En Planeación", d(7), 4, 0]]);
  return { people: PERSONAS.map((p) => ({ name: p.name, email: p.email })), iterations: [sprint(21, shiftYmd(lunes, -14)), sprint(22, lunes), sprint(23, shiftYmd(lunes, 14))], items, nextId: 5400 };
}

if (process.argv.includes("--de-cero")) rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
const keyFile = path.join(ROOT, "clave-maestra");
if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32).toString("base64"), { mode: 0o600 });
const azureFile = path.join(ROOT, "azure.json");
if (!existsSync(azureFile)) writeFileSync(azureFile, JSON.stringify(azure(), null, 1));

Object.assign(process.env, {
  LINKY_WEB_DATA_DIR: path.join(ROOT, "web"),
  LINKY_WEB_TENANCY: "multi",
  LINKY_WEB_MASTER_KEY: readFileSync(keyFile, "utf8").trim(),
  LINKY_WEB_PORT: PORT,
  LINKY_WEB_RECORDATORIOS: "0",
  LINKY_AZURE_MODE: "mock",
  LINKY_AZURE_MOCK_FILE: azureFile,
});
delete process.env.LINKY_WEB_PUBLIC_URL;

const { loadConfig } = await import("../server/config.js");
const { KeyRing, resolveMasterKey } = await import("../server/security/crypto.js");
const { hashPassword } = await import("../server/security/password.js");
const { openStore } = await import("../server/store/db.js");
const config = loadConfig();
const store = await openStore(config.dataDir, new KeyRing(await resolveMasterKey(config.masterKey, config.masterKeySource)), null);
for (const p of PERSONAS) {
  if (await store.userByEmail(p.email)) continue;
  const u = await store.createUser(p.name, p.email, p.role);
  const leaderId = p.leader ? (await store.userByEmail(p.leader))!.id : null;
  await store.updateUser(u.id, { onboarded: true, leaderId, teamTag: p.teamTag ?? null });
  await store.setPassword(u.id, await hashPassword(CLAVE));
  // Quién es cada cuenta en el Azure ficticio y su proyecto.
  const dir = path.join(config.dataDir, "users", u.id, "linky");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "azure-demo.json"), JSON.stringify({ name: p.name, email: p.email }));
}
await store.close();

process.stdout.write(`\n  Área de demostración (datos ficticios). Clave de todas las cuentas: ${CLAVE}\n${PERSONAS.map((p) => `    ${p.email.padEnd(18)} ${p.role.padEnd(8)} ${p.name}`).join("\n")}\n`);
await import("../server/index.js");
