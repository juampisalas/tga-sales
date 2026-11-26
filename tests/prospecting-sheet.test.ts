import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { latestProspectingSheet, readProspectingRows } from "../src/prospecting/sheet.ts";

test("la planilla más nueva es la que se descarga", () => {
  const root = mkdtempSync(join(tmpdir(), "tga-sheet-"));
  const folder = join(root, "data", "prospecting");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "2026-11-16T100000.csv"), "país,nombre\n", { encoding: "utf8" });
  writeFileSync(join(folder, "2026-11-16T110000.csv"), "país,nombre\nChile,Acme\n", { encoding: "utf8" });
  writeFileSync(join(folder, "notas.txt"), "no", { encoding: "utf8" });
  assert.equal(latestProspectingSheet(root), join(folder, "2026-11-16T110000.csv"));
});

test("la página lee las filas y deja la descarga para después", () => {
  const root = mkdtempSync(join(tmpdir(), "tga-sheet-rows-"));
  const folder = join(root, "data", "prospecting");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "2026-11-16T120000.csv"), "país,nombre,señal,url\nChile,\"Acme, SpA\",L&D,https://example.com/ld-job\n", { encoding: "utf8" });
  assert.deepEqual(readProspectingRows(root), [
    { pais: "Chile", nombre: "Acme, SpA", senal: "L&D", url: "https://example.com/ld-job" },
  ]);
});

test("sin carpeta no hay planilla", () => {
  const root = mkdtempSync(join(tmpdir(), "tga-sheet-empty-"));
  assert.equal(latestProspectingSheet(root), null);
});
