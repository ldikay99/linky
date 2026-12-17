/** Una presentación ficticia que usa todos los diseños de lámina, para las pruebas y para mirarla dibujada. */
import { SAMPLES } from "./diagramas-ejemplos.js";

export const PHOTO = "00000000-0000-4000-8000-000000000001";
const { clase, nodos, enlaces } = SAMPLES.mapa;

type Slide = Record<string, unknown> & { diseno?: string; titulo: string };
export const DECK: Slide[] = [
  { diseno: "portada", titulo: "Plan comercial del segundo trimestre", subtitulo: "Qué aprendimos en el primero y hacia dónde vamos" },
  { diseno: "agenda", titulo: "Lo que veremos", puntos: ["Cómo cerró el trimestre", "Qué cambió en el equipo", "La propuesta", "Los próximos pasos"] },
  {
    titulo: "Marzo explica casi toda la subida",
    grafica: { grafica: "columnas", categorias: ["Enero", "Febrero", "Marzo"], series: [{ nombre: "Ventas", valores: [38, 39, 47] }], etiquetas: "valor", ejeY: "Millones", fuente: "Datos de ejemplo" },
    conclusion: "Marzo concentra la subida: la campaña de renovación duplicó los pedidos.",
    notas: "Detenerse en el salto de marzo.\nPreguntar si el efecto se repite en abril.",
  },
  { diseno: "seccion", titulo: "El equipo", subtitulo: "Lo que cambió por dentro" },
  { diseno: "cifra", titulo: "El trimestre en tres cifras", cifras: [{ valor: "38 %", texto: "de los clientes renovó", nota: "Diez puntos más que el año pasado" }, { valor: "$47 M", texto: "en ventas de marzo" }, { valor: "2,4 días", texto: "para responder una solicitud" }] },
  { diseno: "comparacion", titulo: "La atención pasó de correo a un solo canal", columnas: [{ titulo: "Antes", puntos: ["Solicitudes por correo", "Cinco personas respondían", "Nadie sabía qué faltaba"] }, { titulo: "Ahora", puntos: ["Un solo formulario", "Turnos por semana", "Cada caso tiene dueño y fecha"] }] },
  { diseno: "dos_columnas", titulo: "Qué haremos y qué dejamos", columnas: [{ titulo: "Haremos", texto: "Tres cosas, en este orden.", puntos: ["Renovaciones", "Ferias del sector", "Precios por volumen"] }, { titulo: "Dejamos", puntos: ["Pauta en medios impresos", "Descuentos de fin de mes"] }] },
  { titulo: "El norte crece; el oriente cae por inventario", puntos: ["El norte subió **18 %**", "El sur crece más rápido que todos", "El oriente perdió *dos* clientes grandes"], tabla: { columnas: [{ titulo: "Región" }, { titulo: "Marzo", formato: "moneda", decimales: 0 }, { titulo: "Cambio", formato: "porcentaje" }], filas: [["Norte", 14800000, 0.184], ["Sur", 12100000, 0.235], ["Oriente", 6900000, -0.092]], fuente: "Datos de ejemplo" } },
  { titulo: "La campaña toca cuatro frentes", diagrama: { clase, nodos, enlaces } },
  { diseno: "cita", titulo: "Lo que dijo el equipo", cita: { texto: "Medir antes de cambiar nos ahorró dos meses de trabajo.", autor: "Equipo de operaciones" } },
  { diseno: "imagen", titulo: "La visita a la planta", subtitulo: "Abril", imagen: { archivo: PHOTO } },
  { titulo: "En campo", puntos: ["Tres visitas por semana", "Un informe por visita"], imagen: { archivo: PHOTO, pie: "Visita de marzo", recorte: "4:3" } },
  { diseno: "cierre", titulo: "Gracias", subtitulo: "Preguntas y comentarios", puntos: ["Próxima reunión: primera semana de abril"] },
];
