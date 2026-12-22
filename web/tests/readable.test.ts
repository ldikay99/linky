/** Lo que se lee en Azure con la credencial del líder no le llega a quien no lo puede leer (server/work/readable.ts). */
import { expect, it } from "vitest";
import { readableBy } from "../server/work/readable.js";

const ALL = [
  { id: 1, titulo: "Reporte de tiempos", correo: "ana@empresa.co" },
  { id: 2, titulo: "Tablero del área" },
  { id: 3, titulo: "Nómina reservada" },
];
const asLeader = async (ids: number[]) => ALL.filter((r) => ids.includes(r.id));

it("lo suyo y lo que su Azure le deja leer, sí; lo demás, ni en los textos que arma Azure", async () => {
  const r = readableBy({ accounts: ["ANA@empresa.co"], asReader: async (ids) => ALL.filter((x) => ids.includes(x.id) && x.id === 2), asLeader });
  await r.check(ALL);
  expect([1, 2, 3].map(r.can)).toEqual([true, true, false]);
  const no = (id: number) => `#${id}: no existe o es algo que la persona no puede ver.`;
  expect(await r.clean(["#2 Tablero del área: En Curso → Cerrado", "Crear HU «Otro reporte»"])).toEqual(["#2 Tablero del área: En Curso → Cerrado", "Crear HU «Otro reporte»"]);
  // Reservado o que no se pudo revisar: solo el número. Tampoco pasa su título cortado o cambiado en una línea sin número.
  expect(await r.clean(["La #3 «Nómina res…» está cerrada.", "La #77 «Algo secreto» no se puede.", "Nueva HU «HU_002_Nómina (copia)»", "Falta el sprint."])).toEqual([no(3), no(77), "Nueva HU «(reservado)»", "Falta el sprint."]);
});

it("sin Azure en Linky, si su lectura falla o si el mismo número es otra cosa en su organización, solo lo que tiene asignado", async () => {
  for (const asReader of [null, async () => Promise.reject(new Error("sin red")), async (ids: number[]) => ids.map((id) => ({ id, titulo: "Otra cosa" }))]) {
    const r = readableBy({ accounts: ["ana@empresa.co"], asReader, asLeader });
    expect(await r.clean(["#1 Reporte de tiempos", "#2 Tablero del área"])).toEqual(["#1 Reporte de tiempos", "#2: no existe o es algo que la persona no puede ver."]);
  }
});
