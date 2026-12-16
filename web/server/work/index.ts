/** Arma mensajes, automatizaciones y avisos sobre el mismo almacén y registra sus rutas. */
import type { FastifyInstance } from "fastify";
import type { Tenancy } from "../../shared/roles.js";
import type { Store } from "../store/db.js";
import { createAutomations, type AutomationDeps, type Automations } from "./automations.js";
import { createLive, type Live } from "./live.js";
import { createNotices, type Notices } from "./notices.js";
import { createPeople, type People } from "./people.js";

export type Work = {
  live: Live;
  notices: Notices;
  people: People;
  automations: Automations;
  /** El turno lo lanzó una automatización: no crea, cambia ni corre otras. */
  scheduled?: boolean;
};

export function createWork(deps: { store: Store; tenancy: Tenancy } & Omit<AutomationDeps, "store" | "live" | "notices" | "people">): Work {
  const { store, tenancy, ...rest } = deps;
  const live = createLive();
  const notices = createNotices(store, live);
  const people = createPeople({ store, live, notices, tenancy });
  return { live, notices, people, automations: createAutomations({ store, live, notices, people, ...rest }) };
}

export function registerWorkRoutes(app: FastifyInstance, work: Work) {
  work.live.register(app);
  work.notices.register(app);
  work.people.register(app);
  work.automations.register(app);
}
