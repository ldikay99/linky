/** Diagramas de ejemplo con datos ficticios, los mismos para las pruebas de acomodo, de los archivos y de la interfaz. */
import type { DiagramIR } from "../shared/diagram/index.js";

const n = (id: string, texto: string, more: Record<string, unknown> = {}) => ({ id, texto, ...more });
const e = (de: string, a: string, texto?: string, more: Record<string, unknown> = {}) => ({ de, a, ...(texto ? { texto } : {}), ...more });
const d = (clase: DiagramIR["clase"], nodos: unknown[], enlaces: unknown[] = [], more: Partial<DiagramIR> = {}) => ({ clase, nodos, enlaces, grupos: [], ...more }) as DiagramIR;

export const SAMPLES: Record<string, DiagramIR> = {
  flujo: d(
    "flujo",
    [n("a", "Solicitud recibida", { forma: "inicio" }), n("b", "Revisar documentos del cliente"), n("c", "¿Está completa?", { forma: "decision" }), n("d", "Pedir lo que falta"), n("e", "¿Supera el monto que aprueba el líder?", { forma: "decision" }), n("f", "Aprobación de dirección"), n("g", "Aprobar"), n("h", "Guardar en el archivo", { forma: "base_de_datos" }), n("i", "Notificar al cliente", { forma: "documento" }), n("z", "Fin", { forma: "fin" })],
    [e("a", "b"), e("b", "c"), e("c", "d", "No"), e("d", "b", "Cuando responda"), e("c", "e", "Sí"), e("e", "f", "Sí"), e("e", "g", "No"), e("f", "g"), e("g", "h"), e("g", "i"), e("h", "z"), e("i", "z")],
    { titulo: "Aprobación de solicitudes" },
  ),
  lineal: d("flujo", [n("1", "Inicio", { forma: "inicio" }), n("2", "Registrar el pedido"), n("3", "Validar el pago"), n("4", "Despachar", { color: "2E8B57" }), n("5", "Fin", { forma: "fin" })], [e("1", "2"), e("2", "3"), e("3", "4"), e("4", "5")]),
  carriles: d(
    "carriles",
    [n("a", "Crear solicitud", { grupo: "Solicitante", forma: "inicio" }), n("b", "Revisar presupuesto", { grupo: "Compras" }), n("c", "¿Hay cupo?", { grupo: "Compras", forma: "decision" }), n("d", "Ajustar cantidades", { grupo: "Solicitante" }), n("e", "Aprobar compra", { grupo: "Dirección" }), n("f", "Emitir orden", { grupo: "Compras", forma: "documento" }), n("g", "Recibir producto", { grupo: "Solicitante", forma: "fin" })],
    [e("a", "b"), e("b", "c"), e("c", "d", "No"), e("d", "b"), e("c", "e", "Sí"), e("e", "f"), e("f", "g")],
  ),
  secuencia: d("secuencia", [n("u", "Persona", { forma: "persona" }), n("w", "Aplicación web"), n("s", "Servidor"), n("b", "Base de datos", { forma: "base_de_datos" })], [e("u", "w", "Escribe su usuario y su contraseña"), e("w", "s", "POST /login"), e("s", "b", "Busca la cuenta"), e("b", "s", "Cuenta", { punteada: true }), e("s", "s", "Compara la contraseña"), e("s", "w", "Sesión", { punteada: true }), e("w", "u", "Muestra el inicio", { punteada: true })]),
  entidades: d(
    "entidades",
    [n("c", "Cliente", { campos: ["id PK", "nombre", "correo"] }), n("p", "Pedido", { campos: ["id PK", "cliente_id FK", "fecha", "total"] }), n("l", "Línea de pedido", { campos: ["pedido_id FK", "producto_id FK", "cantidad"] }), n("r", "Producto", { campos: ["id PK", "nombre", "precio"] })],
    [e("c", "p", "hace", { deCard: "1", aCard: "N" }), e("p", "l", "", { deCard: "1", aCard: "N" }), e("r", "l", "aparece en", { deCard: "1", aCard: "N" })],
  ),
  organigrama: d(
    "organigrama",
    [n("d", "Laura Gómez", { detalle: "Dirección general" }), n("o", "Carlos Ruiz", { detalle: "Operaciones" }), n("t", "Ana Torres", { detalle: "Tecnología" }), n("f", "Luis Peña", { detalle: "Finanzas" }), ...["Soporte", "Logística", "Compras", "Calidad"].map((x, i) => n(`o${i}`, x)), n("t1", "Desarrollo"), n("t2", "Infraestructura")],
    [e("d", "o"), e("d", "t"), e("d", "f"), ...[0, 1, 2, 3].map((i) => e("o", `o${i}`)), e("t", "t1"), e("t", "t2")],
  ),
  linea: d("linea_de_tiempo", [n("1", "Arranque", { inicio: "2026-01-15", detalle: "Equipo y alcance definidos" }), n("2", "Prototipo", { inicio: "2026-02-20" }), n("3", "Piloto con tres áreas", { inicio: "2026-04-10", detalle: "Se miden tiempos y errores" }), n("4", "Ajustes", { inicio: "2026-05-05" }), n("5", "Salida general", { inicio: "2026-06-30", detalle: "Toda la empresa" })]),
  gantt: d(
    "gantt",
    [n("a", "Levantar requisitos", { grupo: "Análisis", inicio: "2026-01-12", fin: "2026-01-23", avance: 100 }), n("b", "Diseñar la solución", { grupo: "Análisis", inicio: "2026-01-26", fin: "2026-02-06", avance: 60 }), n("c", "Construir", { grupo: "Desarrollo", inicio: "2026-02-09", fin: "2026-03-13", avance: 10 }), n("d", "Probar con usuarios", { grupo: "Desarrollo", inicio: "2026-03-09", fin: "2026-03-20" }), n("e", "Entrega", { grupo: "Desarrollo", inicio: "2026-03-23", forma: "hito" })],
    [e("a", "b"), e("b", "c"), e("d", "e")],
  ),
  mapa: d(
    "mapa_mental",
    [n("r", "Plan de marketing"), n("a", "Canales"), n("a1", "Redes sociales"), n("a2", "Correo"), n("a3", "Ferias del sector"), n("b", "Público"), n("b1", "Empresas pequeñas"), n("b2", "Sector público"), n("c", "Presupuesto"), n("c1", "Pauta"), n("d", "Métricas"), n("d1", "Contactos nuevos"), n("d2", "Costo por contacto")],
    [e("r", "a"), e("a", "a1"), e("a", "a2"), e("a", "a3"), e("r", "b"), e("b", "b1"), e("b", "b2"), e("r", "c"), e("c", "c1"), e("r", "d"), e("d", "d1"), e("d", "d2")],
  ),
  arquitectura: d(
    "arquitectura",
    [n("u", "Navegador", { forma: "persona" }), n("w", "Interfaz web", { grupo: "Aplicación" }), n("s", "Servidor", { grupo: "Aplicación" }), n("j", "Tareas programadas", { grupo: "Aplicación" }), n("p", "PostgreSQL", { grupo: "Datos", forma: "base_de_datos" }), n("f", "Archivos cifrados", { grupo: "Datos", forma: "base_de_datos" }), n("x", "Servicio de correo", { forma: "nube" })],
    [e("u", "w", "HTTPS"), e("w", "s"), e("s", "p", "SQL"), e("s", "f"), e("j", "p"), e("j", "x", "SMTP", { punteada: true })],
  ),
};
