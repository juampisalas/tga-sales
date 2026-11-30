import assert from "node:assert/strict";
import test from "node:test";
import { describePageAction, isNextPageControl, missingRoles, nextPageTurned, pageActionSource, surfeNotchSource, surfeNotchSpot } from "../src/navigator/page-actions.ts";

test("RR. HH. y capacitación faltan si la página solo muestra Brasil", () => {
  assert.deepEqual(missingRoles('title="Brasil"', ["capacitación", "RR. HH."]), ["capacitación", "RR. HH."]);
});

test("recursos humanos y capacitación ya presentes no se vuelven a pedir", () => {
  assert.deepEqual(missingRoles("Recursos humanos\ncapacitación", ["capacitación", "RR. HH."]), []);
});

test("la acción pulsa Add y no escribe filtros de Función", () => {
  const source = pageActionSource(["capacitación", "RR. HH."]);
  assert.match(source, /selected/);
  assert.match(source, /add \\d/);
  assert.doesNotMatch(source, /ampliar filtro de funcion/);
  assert.doesNotMatch(source, /anadir funciones/);
  assert.doesNotMatch(source, /browser_navigate/);
});

test("el resultado dice qué filtros cargó y que pulsó Surfe", () => {
  const text = describePageAction(JSON.stringify({
    added: ["capacitación", "RR. HH."],
    already: [],
    surfe: true,
    missing: [],
  }));
  assert.match(text, /capacitación/);
  assert.match(text, /RR\. HH\./);
  assert.match(text, /Marqué la selección y pulsé Add/);
});

test("el resultado envuelto por Playwright dice qué botón se pulsó", () => {
  const payload = JSON.stringify({
    added: [],
    already: ["capacitación", "RR. HH."],
    surfe: true,
    missing: [],
    label: "Add 25 to a list",
    panel: false,
  });
  const wrapped = `### Result\n${JSON.stringify(payload)}\n### Ran Playwright code\nawait page.evaluate("...");`;
  const text = describePageAction(wrapped);
  assert.match(text, /RR\. HH\./);
  assert.match(text, /Add 25 to a list/);
});

test("un panel de Surfe abierto sin botón se informa aparte", () => {
  const text = describePageAction(JSON.stringify({
    added: [],
    already: ["capacitación"],
    surfe: false,
    missing: [],
    label: "",
    panel: true,
  }));
  assert.match(text, /Surfe está abierto/);
  assert.match(text, /selected/);
});

test("si falta capacitación igual informa el Add que se pulsó", () => {
  const text = describePageAction(JSON.stringify({
    added: [],
    already: ["RR. HH."],
    surfe: true,
    missing: ["capacitación"],
    label: "Add 24",
    note: "No encontré Ampliar filtro de Función.",
  }));
  assert.match(text, /capacitación/);
  assert.match(text, /Add 24/);
  assert.match(text, /Función/);
});

test("el panel lateral de Surfe no se confunde con la página", () => {
  const text = describePageAction(JSON.stringify({
    added: [],
    already: ["RR. HH."],
    surfe: false,
    missing: ["capacitación"],
    panel: false,
    sidePanel: true,
    note: "Escribí capacitación y no apareció una opción para elegir.",
  }));
  assert.match(text, /panel lateral de Chrome/);
  assert.doesNotMatch(text, /No encontré el panel de Surfe/);
});

test("la pestaña de Surfe se abre solo si el panel está cerrado", () => {
  assert.match(surfeNotchSource(), /#surfe button\[data-state\]/);
  assert.deepEqual(surfeNotchSpot('{"found":true,"open":false,"x":1400,"y":500}'), { x: 1400, y: 500 });
  assert.equal(surfeNotchSpot('{"found":true,"open":true,"x":1400,"y":500}'), null);
  assert.equal(surfeNotchSpot('{"found":false}'), null);
});

test("Siguiente es el control de la página que sigue", () => {
  assert.equal(isNextPageControl("Siguiente siguiente"), true);
  assert.equal(isNextPageControl("Página 9"), false);
  assert.equal(nextPageTurned('{"turned":true}'), true);
  assert.equal(nextPageTurned('{"turned":false}'), false);
});
