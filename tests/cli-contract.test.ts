/**
 * Contrato del CLI con quien lo usa (la IA por MCP, la web, una persona): stdout es un solo JSON, los errores tienen
 * la misma forma y traen el comando que los arregla, el uso de cada grupo lista sus subcomandos reales, y cada
 * comando tiene herramienta MCP o una razón para no tenerla. Sin red: datos en un temporal y secretos en memoria.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_COMMANDS, CLI_ONLY } from "../agent/lib/cli/commands.js";
import { errorOutput, LinkyError } from "../agent/lib/cli/output.js";
import { runCli } from "../agent/lib/mcp/server.js";
import { TOOLS, jsonSchema } from "../agent/lib/mcp/tools.js";
import { tempDir } from "./support/tempDir.js";

async function cli(args: string[]) {
  const env = { LINKY_DATA_DIR: await tempDir("linky-contract-"), LINKY_SECRET_BACKEND: "session", LINKY_SECRET_ACTOR: "cli" };
  const r = await runCli(args, 60_000, { env });
  return { ...r, json: JSON.parse(r.stdout) as Record<string, unknown> };
}

const expectError = (json: Record<string, unknown>) => {
  expect(json.ok).toBe(false);
  expect(typeof json.error).toBe("string");
  expect(String(json.error).length).toBeGreaterThan(5);
};

describe("contrato de salida del CLI", () => {
  it("un error es JSON en stdout con ok=false, error y el comando que lo arregla; código 1", async () => {
    const r = await cli(["ripor", "preview", "--mock"]);
    expect(r.code).toBe(1);
    expectError(r.json);
    expect(r.json.error).toMatch(/Falta ripor setup/);
    expect(r.json.siguiente).toBe("npm run linky -- ripor login");
    expect(r.stderr).not.toMatch(/at .*\.ts:\d+/);
  }, 90_000);

  it("onboarding desde la web: LINKY_SECRET_BACKEND=vault usa la bóveda de la persona y sin su llave se rechaza", async () => {
    const answers = path.join(await tempDir("linky-contract-"), "respuestas.json");
    writeFileSync(answers, "{}");
    const base = { LINKY_DATA_DIR: await tempDir("linky-contract-"), LINKY_SECRET_ACTOR: "cli", LINKY_SECRET_BACKEND: "vault" };
    const [conLlave, sinLlave] = await Promise.all([
      runCli(["onboarding", "--answers", answers, "--mock"], 60_000, { env: { ...base, LINKY_VAULT_KEY: randomBytes(32).toString("base64") } }),
      runCli(["onboarding", "--answers", answers, "--mock"], 60_000, { env: base }),
    ]);
    expect(conLlave.stdout).not.toMatch(/secret-backend/);
    expect(JSON.parse(sinLlave.stdout).error).toMatch(/--secret-backend vault necesita LINKY_VAULT_KEY/);
  }, 90_000);

  it("entradas inválidas fallan antes de tocar servicios, con un mensaje que dice el formato", async () => {
    const [date, task] = await Promise.all([cli(["mail", "day", "--date", "pronto"]), cli(["azure", "task", "preview", "--mock"])]);
    expectError(date.json);
    expect(date.json.error).toMatch(/--date inválida: pronto \(formato YYYY-MM-DD\)/);
    expectError(task.json);
    expect(task.json.siguiente).toMatch(/^npm run linky -- azure task preview --parent/);
  }, 90_000);

  it("report hours: solo lectura, sin Azure conectado falla diciendo cómo conectarlo y la herramienta MCP pasa el sprint", async () => {
    const r = await cli(["report", "hours", "--sprint", "Sprint 12"]);
    expect(r.code).toBe(1);
    expectError(r.json);
    expect(r.json.error).toMatch(/azure connect --org/);
    const tool = TOOLS.find((t) => t.name === "report_hours")!;
    expect(tool.toArgs({ sprint: "Sprint 12", org: "https://dev.azure.com/EjemploOrg" })).toEqual(["report", "hours", "--sprint=Sprint 12", "--org=https://dev.azure.com/EjemploOrg"]);
    expect(tool.toArgs({})).toEqual(["report", "hours"]);
    expect(tool.required ?? []).toEqual([]);
  }, 90_000);

  it("report rules: cada regla del área con su estado sobre Azure simulado; sin Azure conectado dice cómo conectarlo; la herramienta MCP pasa el sprint", async () => {
    const [mock, real] = await Promise.all([cli(["report", "rules", "--mock", "--today", "2026-11-27"]), cli(["report", "rules"])]);
    expect(mock.code).toBe(0);
    const reglas = mock.json.reglas as Array<{ codigo: string; estado: string; arreglo?: string }>;
    expect(Object.fromEntries(reglas.map((r) => [r.codigo, r.estado]))).toEqual({
      E1: "no cumple",
      E2: "cumple",
      E5: "no cumple",
      E7: "no aplica",
      E8: "no cumple",
      E10: "cumple",
      A1: "cumple",
      A3: "no cumple",
      A4: "no cumple",
      A5: "cumple",
      A7: "no cumple",
      A8: "cumple",
      MISMO_DIA: "cumple",
      TARGET_SPRINT: "cumple",
      CECO: "cumple",
    });
    expect(reglas.filter((r) => r.estado === "no cumple").every((r) => (r.arreglo ?? "").length > 20)).toBe(true);
    expect(mock.json).toMatchObject({ modo: "mock", hoy: "2026-11-27", cumpleTodo: false, sprints: [{ proyecto: "Proyecto Demo", sprint: "Sprint 12", inicio: "2026-11-16", fin: "2026-12-04", tasks: 3 }] });
    expect(mock.json.siguiente).toMatch(/^Reglas por corregir: E1, E5, E8, A3, A4, A7\./);
    expect(real.code).toBe(1);
    expectError(real.json);
    expect(real.json.error).toMatch(/azure connect --org/);
    const tool = TOOLS.find((t) => t.name === "report_rules")!;
    expect(tool.toArgs({ sprint: "Sprint 12", org: "https://dev.azure.com/EjemploOrg" })).toEqual(["report", "rules", "--sprint=Sprint 12", "--org=https://dev.azure.com/EjemploOrg"]);
    expect(tool.toArgs({})).toEqual(["report", "rules"]);
    expect(tool.required ?? []).toEqual([]);
  }, 90_000);

  it("flujo del día por MCP: el JSON del día va en línea y apply usa el último preview", async () => {
    const day = TOOLS.find((t) => t.name === "azure_day_plan")!.toArgs({ day: { date: "2026-11-24", activities: [] } });
    expect(day).toEqual(["plan", '--day-json={"date":"2026-11-24","activities":[]}']);
    const [plan, apply, badDay] = await Promise.all([
      cli(day),
      cli(TOOLS.find((t) => t.name === "azure_day_apply")!.toArgs({ snapshot: "h", approved_by: "persona", approved: true })),
      cli(["plan", "--day-json", "[1,2]"]),
    ]);
    expectError(plan.json);
    expect(plan.json.siguiente).toMatch(/^npm run linky -- onboarding/);
    expectError(apply.json);
    expect(apply.json.error).toMatch(/No existe el archivo .*last-preview\.json/);
    expectError(badDay.json);
    expect(badDay.json.error).toMatch(/--day debe ser un objeto JSON/);
  }, 90_000);

  it("preview rechaza cerrar un work item (lo hace el líder) antes de cargar el perfil, con el comando que sigue", async () => {
    const r = await cli(["preview", "--day-json", '{"date":"2026-11-24","activities":[]}', "--intents", '{"a1":"cerrado","a2":"entregado"}']);
    expect(r.code).toBe(1);
    expectError(r.json);
    expect(r.json.error).toBe("Linky no cierra work items: el cierre lo hace el líder del equipo. Intent cerrado en: a1. Usa entregado, en_curso o planeado.");
    expect(r.json.siguiente).toBe(`npm run linky -- preview --day <json> --intents '{"a1":"entregado"}'`);
  }, 90_000);

  it("chat reconcile sin envíos inciertos responde sin abrir el navegador", async () => {
    const r = await cli(["chat", "reconcile"]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ ok: true, conciliados: [], inciertos: [], mensaje: "No hay envíos inciertos a Google Chat." });
  }, 90_000);

  it("uso en JSON; comando desconocido es error con el uso", async () => {
    const [help, unknown] = await Promise.all([cli(["--help"]), cli(["inexistente"])]);
    expect(help.code).toBe(0);
    expect(typeof help.json.uso).toBe("string");
    expect(unknown.code).toBe(1);
    expectError(unknown.json);
    expect(typeof unknown.json.uso).toBe("string");
  }, 90_000);

  it("el uso (--help) de cada grupo lista exactamente sus subcomandos", async () => {
    // `browser` no tiene uso propio: sus dos subcomandos están en el uso general.
    const groups = Object.entries(CLI_COMMANDS).filter(([g, subs]) => subs.length && g !== "browser");
    const results = await Promise.all(groups.map(async ([g, subs]) => ({ g, subs, r: await cli([g, "--help"]) })));
    for (const { g, subs, r } of results) {
      expect(r.code, g).toBe(0);
      const listed = /<([^>]+)>/.exec(String(r.json.uso))?.[1].split("|");
      expect(listed, g).toEqual(subs);
    }
  }, 180_000);

  it("errorOutput: comando explícito o el que cita el mensaje; sin credenciales", () => {
    expect(errorOutput(new LinkyError("Sin perfil.", "npm run linky -- onboarding --answers <json>"))).toEqual({
      ok: false,
      error: "Sin perfil.",
      siguiente: "npm run linky -- onboarding --answers <json>",
    });
    expect(errorOutput(new Error("No hay chat configurado. Ejecuta: npm run linky -- chat login")).siguiente).toBe("npm run linky -- chat login");
    expect(errorOutput(new Error("Falta PAT: ejecuta primero npm run linky -- azure connect --org <url>.")).siguiente).toBe("npm run linky -- azure connect --org <url>");
    expect(errorOutput(new Error("fallo\nAuthorization: Basic Zm9vOmJhcg==")).error).toBe("fallo");
  });
});

describe("documentación alineada con el CLI", () => {
  it("AGENTS.md, README, docs y skills solo citan comandos y herramientas que existen", () => {
    const root = path.resolve(__dirname, "..");
    const files = [
      "AGENTS.md",
      "README.md",
      "CONTRIBUTING.md",
      ...readdirSync(path.join(root, "docs")).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`),
      ...readdirSync(path.join(root, "skills")).map((d) => `skills/${d}/SKILL.md`),
    ];
    const tools = new Set(TOOLS.map((t) => t.name));
    const bad: string[] = [];
    for (const f of files) {
      const text = readFileSync(path.join(root, f), "utf8");
      for (const m of text.matchAll(/npm run linky -- ([a-z-]+)(?: ([a-z-]+))?/g)) {
        const [, cmd, sub] = m;
        if (!(cmd in CLI_COMMANDS)) bad.push(`${f}: ${m[0]}`);
        else if (CLI_COMMANDS[cmd].length && sub && !CLI_COMMANDS[cmd].includes(sub)) bad.push(`${f}: ${m[0]}`);
      }
      // Herramientas MCP citadas donde las lee la IA (docs/ también nombra roles de base de datos como linky_admin).
      if (f.startsWith("docs/")) continue;
      for (const m of text.matchAll(/`((?:linky|ripor|azure|calendar|mail|dev|chat|report)_[a-z_]+)`/g)) if (!tools.has(m[1])) bad.push(`${f}: ${m[1]}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("paridad CLI ↔ MCP", () => {
  /** Comando del CLI ("grupo sub" o "comando") que lanza una herramienta, con parámetros válidos según su esquema. */
  const toolCommand = (name: string) => {
    const t = TOOLS.find((x) => x.name === name)!;
    const sample: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(t.properties)) {
      sample[k] =
        k === "month" ? "2026-11"
        : p.enum ? p.enum[0]
        : p.pattern ? "2026-11-24"
        : p.type === "number" ? 1
        : p.type === "boolean" ? true
        : p.type === "array" ? (p.items?.type === "object" ? [{}] : ["x"])
        : p.type === "object" ? {}
        : "x";
    }
    const [cmd, sub] = t.toArgs(sample).filter((x) => !x.startsWith("--"));
    return CLI_COMMANDS[cmd]?.length ? `${cmd} ${sub}` : cmd;
  };

  it("cada herramienta llama a un comando que existe", () => {
    for (const t of TOOLS) {
      const [cmd, sub] = toolCommand(t.name).split(" ");
      expect(Object.keys(CLI_COMMANDS), t.name).toContain(cmd);
      if (sub) expect(CLI_COMMANDS[cmd], t.name).toContain(sub);
    }
  });

  it("cada comando tiene herramienta MCP o una razón escrita para no tenerla", () => {
    const covered = new Set(TOOLS.map((t) => toolCommand(t.name)));
    const missing: string[] = [];
    for (const [cmd, subs] of Object.entries(CLI_COMMANDS)) {
      const names = subs.length ? subs.map((s) => `${cmd} ${s}`) : [cmd];
      for (const n of names) if (!covered.has(n) && !CLI_ONLY[n] && !CLI_ONLY[cmd]) missing.push(n);
    }
    expect(missing).toEqual([]);
    // Solo login visible o configuración quedan sin herramienta, y nada está en los dos lados.
    for (const [n, reason] of Object.entries(CLI_ONLY)) {
      expect(reason, n).toMatch(/^(Login|Configuración): /);
      expect(covered.has(n), n).toBe(false);
    }
    for (const n of Object.keys(CLI_ONLY)) {
      const [cmd, sub] = n.split(" ");
      expect(CLI_COMMANDS[cmd], n).toBeDefined();
      if (sub) expect(CLI_COMMANDS[cmd], n).toContain(sub);
    }
  });

  it("esquemas estrictos: sin propiedades extra, requeridos declarados, enums y fechas con formato", () => {
    for (const t of TOOLS) {
      const s = jsonSchema(t);
      expect(s.additionalProperties, t.name).toBe(false);
      for (const r of s.required) expect(Object.keys(s.properties), t.name).toContain(r);
      for (const [k, p] of Object.entries(t.properties)) {
        expect(p.description.length, `${t.name}.${k}`).toBeGreaterThan(5);
        if (/(^|_)date$/.test(k)) expect(p.pattern, `${t.name}.${k}`).toBeDefined();
      }
      if (/_apply$|_send$/.test(t.name)) expect(s.required, t.name).toEqual(expect.arrayContaining(["snapshot", "approved"]));
    }
  });
});
