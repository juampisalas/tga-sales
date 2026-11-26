import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { chooseNewPeople, normalizeLinkedIn, parsePeople, searchHint, weekTab, type Person } from "../src/prospecting/people.ts";
import { saveToSheet, sheetFailureMessage } from "../src/prospecting/google-sheet.ts";
import { normalizeSpreadsheetXml, workbookSheetIo } from "../src/prospecting/xlsx-book.ts";

const { Workbook } = createRequire(import.meta.url)("exceljs") as typeof import("exceljs");

const ana: Person = {
  pais: "Chile",
  nombre: "Ana Ruiz",
  cargo: "Directora de L&D",
  empresa: "Acme",
  linkedin: "https://www.linkedin.com/in/ana-ruiz?utm_source=openai",
  senal: "Busca líder de L&D",
};

test("el mismo LinkedIn con seguimiento es la misma persona", () => {
  assert.equal(normalizeLinkedIn(ana.linkedin), "https://linkedin.com/in/ana-ruiz");
  assert.equal(normalizeLinkedIn("https://linkedin.com/in/ana-ruiz/"), "https://linkedin.com/in/ana-ruiz");
  assert.equal(normalizeLinkedIn("https://cl.linkedin.com/in/patricio-tobar-n?utm_source=openai"), "https://linkedin.com/in/patricio-tobar-n");
  assert.equal(normalizeLinkedIn("https://example.com/ana"), null);
});

test("cada pasada pide un país y no repite LinkedIn ya guardados", () => {
  const hint = searchHint("México", ["https://linkedin.com/in/ana-ruiz"]);
  assert.match(hint, /México/);
  assert.match(hint, /https:\/\/linkedin.com\/in\/ana-ruiz/);
});

test("la semana se nombra por el lunes de Chile", () => {
  assert.equal(weekTab(new Date("2026-11-18T15:00:00Z")), "Semana 2026-11-16");
  assert.equal(weekTab(new Date("2026-11-16T02:00:00Z")), "Semana 2026-11-09");
});

test("una fila sin LinkedIn citado no entra", () => {
  assert.deepEqual(parsePeople("No hay señal."), []);
  assert.deepEqual(parsePeople(JSON.stringify({ rows: [{ ...ana, linkedin: "https://example.com/no" }] })), []);
});

test("un excel abierto en Drive no se confunde con una hoja de Google", () => {
  assert.match(sheetFailureMessage({ error: { message: "This operation is not supported for this document. The document must not be an Office file." } }), /Excel/);
});

test("guarda solo LinkedIn nuevos y corta en 200", async () => {
  const tables = new Map<string, string[][]>([
    ["Base", [
      ["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"],
      ["Nota", "", "", "", "", "", ""],
      ["Chile", "Ya", "L&D", "Acme", "https://linkedin.com/in/ana-ruiz", "Señal", "2026-11-01"],
    ]],
    ["Semana 2026-11-16", [
      ["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"],
      ...Array.from({ length: 199 }, (_, index) => ["Chile", `P${index}`, "L&D", "Acme", `https://linkedin.com/in/p${index}`, "Señal", "2026-11-16"]),
    ]],
  ]);
  const io = {
    async column(tab: string, letter: string) {
      const index = letter === "A" ? 0 : 4;
      return (tables.get(tab) ?? []).map((row) => row[index] ?? "");
    },
    async tabs() {
      return [...tables.keys()];
    },
    async addTab(title: string) {
      tables.set(title, []);
    },
    async write(tab: string, startRow: number, rows: string[][]) {
      const table = tables.get(tab) ?? [];
      for (let offset = 0; offset < rows.length; offset += 1) {
        table[startRow - 1 + offset] = rows[offset] ?? [];
      }
      tables.set(tab, table);
    },
  };
  const fresh: Person = { ...ana, nombre: "Nueva", linkedin: "https://linkedin.com/in/nueva" };
  const extra: Person = { ...ana, nombre: "Otra", linkedin: "https://linkedin.com/in/otra" };
  const saved = await saveToSheet(io, [ana, fresh, extra], new Date("2026-11-18T15:00:00Z"));
  assert.equal(saved.added, 1);
  assert.equal(saved.weekCount, 200);
  assert.equal(saved.saved[0]?.linkedin, "https://linkedin.com/in/nueva");
  assert.equal(chooseNewPeople([fresh], ["https://linkedin.com/in/nueva"], 0).length, 0);
});

test("un excel guarda la persona nueva en Base y en la semana", async () => {
  const workbook = new Workbook();
  const base = workbook.addWorksheet("Base");
  base.addRow(["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"]);
  base.addRow(["Nota"]);
  const week = workbook.addWorksheet("Semana 2026-11-16");
  week.addRow(["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"]);
  const person: Person = { ...ana, nombre: "Nueva", linkedin: "https://linkedin.com/in/nueva" };
  const saved = await saveToSheet(workbookSheetIo(workbook), [person], new Date("2026-11-18T15:00:00Z"));
  assert.equal(saved.added, 1);
  assert.equal(base.getRow(3).getCell(2).value, "Nueva");
  assert.equal(week.getRow(2).getCell(5).value, "https://linkedin.com/in/nueva");
});

test("una persona sin país no hace que la siguiente la tape", async () => {
  const tables = new Map<string, string[][]>([
    ["Base", [
      ["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"],
      ["Nota"],
      ["", "Sin País", "L&D", "Acme", "https://linkedin.com/in/sin-pais", "Señal", "2026-11-16"],
    ]],
    ["Semana 2026-11-16", [
      ["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"],
      ["", "Sin País", "L&D", "Acme", "https://linkedin.com/in/sin-pais", "Señal", "2026-11-16"],
    ]],
  ]);
  const io = {
    async column(tab: string, letter: string) {
      const index = letter === "A" ? 0 : 4;
      return (tables.get(tab) ?? []).map((row) => row[index] ?? "");
    },
    async tabs() {
      return [...tables.keys()];
    },
    async addTab(title: string) {
      tables.set(title, []);
    },
    async write(tab: string, startRow: number, rows: string[][]) {
      const table = tables.get(tab) ?? [];
      for (let offset = 0; offset < rows.length; offset += 1) {
        table[startRow - 1 + offset] = rows[offset] ?? [];
      }
      tables.set(tab, table);
    },
  };
  const fresh: Person = { ...ana, nombre: "Nueva", linkedin: "https://linkedin.com/in/nueva" };
  const saved = await saveToSheet(io, [fresh], new Date("2026-11-18T15:00:00Z"));
  assert.equal(saved.added, 1);
  assert.equal(saved.weekCount, 2);
  assert.equal(tables.get("Semana 2026-11-16")?.[1]?.[1], "Sin País");
  assert.equal(tables.get("Semana 2026-11-16")?.[2]?.[1], "Nueva");
});

test("un excel de Drive con prefijo se puede leer", async () => {
  const JSZip = createRequire(import.meta.url)("jszip") as {
    new (): { file(name: string, data: string): void; generateAsync(options: { type: "uint8array" }): Promise<Uint8Array> };
    loadAsync(data: Uint8Array): Promise<{ file(name: string): { async(type: "string"): Promise<string> } | null }>;
  };
  const zip = new JSZip();
  zip.file("xl/workbook.xml", "<?xml version=\"1.0\"?><x:workbook xmlns:x=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><x:sheets/></x:workbook>");
  const normalized = await normalizeSpreadsheetXml(await zip.generateAsync({ type: "uint8array" }));
  const out = await JSZip.loadAsync(normalized);
  const text = await out.file("xl/workbook.xml")?.async("string");
  assert.match(text ?? "", /<workbook /);
  assert.doesNotMatch(text ?? "", /<x:/);
});
