// La política de contenido no permite eval: zod valida sin compilar y no prueba Function. Se importa antes que
// cualquier módulo que defina esquemas, porque zod hace esa prueba al crearlos.
import { config } from "zod";

config({ jitless: true });
