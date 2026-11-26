/**
 * Punta a punta: registro de un día completo en Azure DevOps y Ripor desde el chat de la web.
 *
 * Todo es real salvo los extremos: la persona entra con su cuenta (modo multi), conecta Azure con su PAT por la API
 * de conectores (queda en su bóveda cifrada), escribe en el chat y aprueba con los mismos pedidos HTTP que hace la
 * interfaz; el servidor corre el motor del chat, las herramientas y el CLI de Linky en su propio proceso. Los extremos:
 * - El modelo es simulado y determinista: decide el siguiente paso leyendo lo que las herramientas le devolvieron
 *   (consulta el día → propone horas por Task → pide aprobarlas → preview de Ripor → pide aprobarlo → confirma).
 * - Azure DevOps y Ripor son servidores HTTP simulados (tests/e2e/fakes.ts). El CLI llega a ellos por
 *   tests/e2e/net-guard.mjs, que además bloquea cualquier otro destino y el navegador (Calendar, Gmail): nunca se
 *   toca Azure, Ripor ni Google reales.
 * Se verifica que cada escritura llega exactamente una vez con los datos correctos, que sin aprobación no se escribe
 * nada, que rechazar o cancelar no escribe, y que los totales cumplen la jornada (lunes a jueves 8,5 h, viernes 8 h).
 * La misma prueba desde el navegador está en ui-e2e.test.ts.
 */
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { ApprovalPart } from "../shared/protocol.js";
import { cli } from "../server/linky/workspace.js";
import { SESSION_COOKIE } from "../server/security/auth.js";
import {
  approvalIn,
  askToRegister,
  assertNoRealNetwork,
  cleanup,
  expectAzureWrites,
  expectRiporWrite,
  registerWholeDay,
  report,
  runCleanup,
  send,
  textOf,
  updates,
  walk,
  world,
} from "./e2e/day.js";
import { ME } from "./e2e/fakes.js";
import { HOST, ORIGIN } from "./harness.js";
import { closeTestStores, dropTestSchemas } from "./stores.js";

const TIMEOUT = 240_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(async () => {
  await runCleanup();
  await closeTestStores();
});
afterAll(dropTestSchemas);

describe("registro de un día completo desde el chat (Azure DevOps + Ripor simulados)", () => {
  it(
    "miércoles: propone, aprueba y escribe una sola vez en cada sistema; los totales suman 8,5 h y los secretos no quedan en claro",
    async () => {
      const w = await world("2026-11-25", "2026-11-24");
      const { conversationId, azureApproval, riporApproval, prop } = await registerWholeDay(w);
      report("miércoles", w);

      expect(prop.jornada).toBe(8.5);
      expect(prop.tareas.map((t) => [t.id, t.propuesta])).toEqual([
        [501, 5.75],
        [502, 2.75],
      ]);
      expectAzureWrites(w, prop);
      expectRiporWrite(w, 8.5);
      expect(w.azure.hoursOn(w.day)).toBe(8.5);
      expect(w.ripor.hoursOn(w.day)).toBe(8.5);

      // Repetir una aprobación (doble clic, reintento del navegador) no vuelve a escribir.
      const writesBefore = w.azure.writes().length;
      for (const approvalId of [azureApproval.id, riporApproval.id]) {
        const again = await w.person.req("POST", "/api/chat", { kind: "approval", conversationId, approvalId, approve: true });
        expect(again.events).toContainEqual({ type: "error", message: expect.stringMatching(/ya se resolvió/) });
      }
      expect(w.azure.writes()).toHaveLength(writesBefore);
      expect(w.ripor.posts).toHaveLength(1);

      // El PAT y la sesión de Ripor no quedan en claro en ningún archivo (base, bóveda, journals, previews, temporales).
      const files = walk(w.a.t.dir);
      expect(files.length).toBeGreaterThan(3);
      for (const f of files) {
        const bytes = readFileSync(f);
        expect(bytes.includes(w.pat), f).toBe(false);
        expect(bytes.includes(w.cookie), f).toBe(false);
      }
      expect(assertNoRealNetwork(w).length).toBeGreaterThan(0); // Calendar/Gmail intentaron abrir el navegador: bloqueado
    },
    TIMEOUT,
  );

  it(
    "viernes: la jornada es de 8 h en Azure y en Ripor",
    async () => {
      const w = await world("2026-11-20", "2026-11-19");
      const { prop } = await registerWholeDay(w);
      report("viernes", w);
      expect(prop.jornada).toBe(8);
      expect(prop.tareas.reduce((s, t) => s + t.propuesta, 0)).toBe(8);
      expectAzureWrites(w, prop);
      expectRiporWrite(w, 8);
      expect(w.azure.hoursOn(w.day)).toBe(8);
      expect(w.ripor.hoursOn(w.day)).toBe(8);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "rechazar la propuesta de horas no escribe nada en Azure ni en Ripor, y no se puede aprobar después",
    async () => {
      const w = await world("2026-11-25", "2026-11-24");
      const t1 = await askToRegister(w);
      const t2 = await send(w, { kind: "approval", conversationId: t1.conversationId, approvalId: t1.approval.id, approve: false });
      expect(updates(t2, t1.approval.id)[0]).toMatchObject({ status: "rejected" });
      expect(textOf(t2)).toBe("Entendido: no registro nada.");
      expect(approvalIn(t2)).toEqual([]);
      const late = await w.person.req("POST", "/api/chat", { kind: "approval", conversationId: t1.conversationId, approvalId: t1.approval.id, approve: true });
      expect(late.events).toContainEqual({ type: "error", message: expect.stringMatching(/ya se resolvió/) });
      report("rechazo", w);
      expect(w.azure.writes()).toEqual([]);
      expect(w.ripor.posts).toEqual([]);
      expect(w.azure.hoursOn(w.day)).toBe(0);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "cancelar con Ripor pendiente (borrar la conversación) deja Azure aplicado una vez y Ripor sin escribir",
    async () => {
      const w = await world("2026-11-25", "2026-11-24");
      const t1 = await askToRegister(w);
      const t2 = await send(w, { kind: "approval", conversationId: t1.conversationId, approvalId: t1.approval.id, approve: true });
      const [riporApproval] = approvalIn(t2);
      expect(riporApproval).toMatchObject({ toolName: "ripor_apply", status: "pending" });
      expect((await w.person.req("DELETE", `/api/conversations/${t1.conversationId}`)).status).toBe(200);
      const late = await w.person.req("POST", "/api/chat", { kind: "approval", conversationId: t1.conversationId, approvalId: riporApproval.id, approve: true });
      expect(late.status).toBe(404);
      report("cancelación", w);
      expect(w.azure.writes()).toHaveLength(2);
      expect(w.azure.hoursOn(w.day)).toBe(8.5);
      expect(w.ripor.posts).toEqual([]);
      expect(w.ripor.hoursOn(w.day)).toBe(0);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );

  it(
    "cerrar la pestaña mientras se aplica en Ripor no corta la escritura aprobada: queda hecha una vez y sin incertidumbre",
    async () => {
      const w = await world("2026-11-25", "2026-11-24");
      const t1 = await askToRegister(w);
      const t2 = await send(w, { kind: "approval", conversationId: t1.conversationId, approvalId: t1.approval.id, approve: true });
      const [riporApproval] = approvalIn(t2);
      expect(riporApproval).toMatchObject({ toolName: "ripor_apply", status: "pending" });

      // Ripor recibe la escritura y tarda en responder; mientras tanto la persona cierra la pestaña (se corta la conexión).
      let release!: () => void;
      let arrived!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const reached = new Promise<void>((r) => (arrived = r));
      w.ripor.beforeWrite = async () => {
        arrived();
        await gate;
      };
      await w.a.app.listen({ port: 0, host: "127.0.0.1" });
      cleanup.push(() => w.a.app.close());
      const { port } = w.a.app.server.address() as AddressInfo;
      const body = JSON.stringify({ kind: "approval", conversationId: t1.conversationId, approvalId: riporApproval.id, approve: true });
      const req = request({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/api/chat",
        headers: { host: HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${w.person.sid}`, "x-linky-csrf": w.person.csrf, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      });
      req.on("error", () => undefined);
      req.end(body);
      await reached;
      req.destroy();
      await sleep(1_500); // el servidor ya vio el corte
      release();

      // La aprobación termina igual (el servidor sigue aunque nadie mire) y queda como aplicada.
      const userId = (await w.a.store.userByEmail(ME.mail))!.id;
      let status = "pending";
      for (let i = 0; i < 120 && status === "pending"; i++) {
        await sleep(500);
        const c = await w.a.store.conversation(userId, t1.conversationId);
        const part = c?.transcript.flatMap((m) => m.parts ?? []).find((p) => p.type === "approval" && p.id === riporApproval.id) as ApprovalPart | undefined;
        status = part?.status ?? "pending";
      }
      report("pestaña cerrada", w);
      expect(status).toBe("approved");
      expect(w.ripor.posts).toHaveLength(1);
      expect(w.ripor.hoursOn(w.day)).toBe(8.5);
      // Sin escrituras inciertas que conciliar: el journal de Ripor quedó cerrado.
      const ws = w.a.workspaces.forUser((await w.a.store.userById(userId))!);
      const journal = await cli(ws, ["ripor", "reconcile"]);
      expect(journal.ok, journal.text).toBe(true);
      expect((journal.json as { open: unknown[] }).open).toEqual([]);
      assertNoRealNetwork(w);
    },
    TIMEOUT,
  );
});
