/** Arma mensajes, automatizaciones y avisos sobre el mismo almacén y registra sus rutas. */
import type { FastifyInstance } from "fastify";
import type { Tenancy } from "../../shared/roles.js";
import type { Store } from "../store/db.js";
import { createAutomations, type AutomationDeps, type Automations } from "./automations.js";
import { createLive, type Live } from "./live.js";
import { createNotices, type Notices } from "./notices.js";
import { createPeople, type People } from "./people.js";
import { createTemplates, type Templates } from "./templates.js";

export type Work = {
  live: Live;
  notices: Notices;
  people: People;
  automations: Automations;
  templates: Templates;
  /** El turno lo lanzó una automatización: no crea, cambia ni corre otras. */
  scheduled?: boolean;
};

export function createWork(deps: { store: Store; tenancy: Tenancy } & Omit<AutomationDeps, "store" | "live" | "notices" | "people">): Work {
  const { store, tenancy, ...rest } = deps;
  const live = createLive();
  const notices = createNotices(store, live);
  const people = createPeople({ store, live, notices, tenancy });
  const automations = createAutomations({ store, live, notices, people, ...rest });
  return { live, notices, people, automations, templates: createTemplates({ store, automations, live, ai: rest.ai, tenancy, now: rest.now, area: rest.area }) };
}

export function registerWorkRoutes(app: FastifyInstance, work: Work) {
  work.live.register(app);
  work.notices.register(app);
  work.people.register(app);
  work.automations.register(app);
  work.templates.register(app);
}
