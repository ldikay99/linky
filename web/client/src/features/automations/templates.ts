/** Puntos de partida de un toque: se abren en el editor para revisarlos antes de guardar. */
import type { AutomationDraft } from "../../../../shared/work";
import type { IconName } from "../../ui/icons";
import { EXAMPLE_TASK_CRITERIA, exampleCriteria } from "../messages/criteria";

export type Template = { id: string; icon: IconName; title: string; text: string; leader?: boolean; ai?: boolean; draft: AutomationDraft };

const week = { tipo: "semanal", dias: [1, 2, 3, 4, 5], saltarFestivos: true } as const;

export const TEMPLATES: Template[] = [
  {
    id: "arrancar",
    icon: "play",
    title: "Arrancar mis Tasks del día",
    text: "Cada mañana pasa a En curso las que empiezan hoy.",
    draft: {
      nombre: "Arrancar mis Tasks del día",
      cuando: { ...week, dias: [1, 2, 3, 4, 5], hora: "08:30" },
      hacer: { tipo: "azure", que: { filtro: { tipo: "task", estado: "planeado", fecha: "inicia_hoy", persona: "yo" } }, cambios: { estado: "en_curso" } },
    },
  },
  {
    id: "entregar",
    icon: "check",
    title: "Recordarme entregar",
    text: "A las 17:00, para cerrar el día con las Tasks al día.",
    draft: { nombre: "Recordarme entregar", cuando: { ...week, dias: [1, 2, 3, 4, 5], hora: "17:00" }, hacer: { tipo: "recordar", texto: "Revisa las Tasks con entrega hoy: sube la evidencia y pásalas a Entregado." } },
  },
  {
    id: "registrar",
    icon: "bell",
    title: "Recordarme registrar el día",
    text: "Antes de salir, para dejar Ripor y Azure completos.",
    draft: { nombre: "Recordarme registrar el día", cuando: { ...week, dias: [1, 2, 3, 4, 5], hora: "17:30" }, hacer: { tipo: "recordar", texto: "Registra tu día en Ripor y deja Azure al día." } },
  },
  {
    id: "resumen",
    icon: "chat",
    title: "Resumen del sprint los lunes",
    text: "Linky te dice cómo va y qué tienes para la semana.",
    ai: true,
    draft: {
      nombre: "Resumen del sprint",
      cuando: { tipo: "semanal", dias: [1], hora: "08:00", saltarFestivos: true },
      hacer: { tipo: "pedido", texto: "Dime cómo va mi sprint: qué entregué, qué tengo en curso, qué está atrasado y qué me toca esta semana. Sin cambiar nada." },
    },
  },
  {
    id: "solicitudes",
    icon: "inbox",
    title: "Atender solicitudes de mi equipo",
    text: "Si la solicitud cumple tus criterios, Linky prepara o crea la HU o la Task.",
    leader: true,
    ai: true,
    draft: { nombre: "Atender solicitudes de mi equipo", cuando: { tipo: "solicitud" }, hacer: { tipo: "solicitud", criterios: exampleCriteria(), criteriosTask: EXAMPLE_TASK_CRITERIA, modo: "preparar" } },
  },
  {
    id: "revision",
    icon: "check",
    title: "Revisión Azure del equipo",
    text: "Cada mañana, el mensaje de cada persona y las listas para cerrar.",
    leader: true,
    draft: { nombre: "Revisión Azure del equipo", cuando: { ...week, dias: [1, 2, 3, 4, 5], hora: "08:00" }, hacer: { tipo: "revision" } },
  },
];
