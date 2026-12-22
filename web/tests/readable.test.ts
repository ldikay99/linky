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
  // Lo que no se pudo revisar no pasa como texto.
  expect(await r.clean(["La #77 «Algo secreto» no se puede."])).toEqual(["Azure no deja preparar eso con #77: no existe o no se puede leer."]);
  expect(await r.clean(["La #3 «Nómina reservada» está cerrada.", "#2 Tablero del área: En Curso → Cerrado"])).toEqual(["La #3 «(reservado)» está cerrada.", "#2 Tablero del área: En Curso → Cerrado"]);
});

it("sin Azure en Linky, si su lectura falla o si el mismo número es otra cosa en su organización, solo lo que tiene asignado", async () => {
  for (const asReader of [null, async () => Promise.reject(new Error("sin red")), async (ids: number[]) => ids.map((id) => ({ id, titulo: "Otra cosa" }))]) {
    const r = readableBy({ accounts: ["ana@empresa.co"], asReader, asLeader });
    expect(await r.clean(["#1 Reporte de tiempos", "#2 Tablero del área"])).toEqual(["#1 Reporte de tiempos", "#2 (reservado)"]);
  }
});
