import assert from "node:assert/strict";
import test from "node:test";
import { actionFromModel, chooseScreenAction, enrichmentDoneAnswer, exportPageSettled, exportWatchDecision, exportedProfilesPoint, surfeBatchBusy, surfePanelVisible, type OcrLine } from "../src/navigator/surfe-screen.ts";

const add = (text: string, x: number, y: number): OcrLine => ({ text, x, y, w: 80, h: 20 });

test("pulsa Add 25 y no Add 25 to a List", () => {
  const action = chooseScreenAction([
    add("8 Add 25", 1400, 240),
    add("Add 25 to a List", 1560, 240),
    add("25 selected • 509 exports left", 1390, 360),
  ]);
  assert.equal(action?.kind, "add");
  assert.equal(action?.label, "Add 25");
  assert.ok((action?.point.x ?? 0) < 1500);
});

test("si no alcanzan los exports pulsa Export the first y no Got it", () => {
  const lines = [
    add("Not enough exports left", 800, 200),
    add("22 of 1000 exports left · Resets tomorrow", 800, 240),
    add("Got it", 800, 320),
    add("Export the first 22", 800, 380),
    add("Add 25", 1400, 200),
  ];
  const action = chooseScreenAction(lines);
  assert.equal(action?.kind, "add");
  assert.equal(action?.label, "Export the first 22");
  assert.equal(action?.point.y, 390);
  assert.equal(actionFromModel(lines, "{\"click\": 3}")?.label, "Export the first 22");
  assert.equal(actionFromModel(lines, "{\"click\": 2}"), null);
});

test("si no hay nadie seleccionado pulsa el cuadrado de 0 selected", () => {
  const action = chooseScreenAction([
    add("Add", 1400, 240),
    add("0 selected • 658 exports left", 1390, 360),
  ]);
  assert.equal(action?.kind, "checkbox");
  assert.ok((action?.point.x ?? 0) < 1390);
});

test("la lectura del modelo elige Add 25 y descarta la lista", () => {
  const lines = [
    add("0 selected", 1390, 360),
    add("8 Add 25", 1400, 240),
    add("Add 25 to a List", 1560, 240),
  ];
  const chosen = actionFromModel(lines, "{\"click\": 1}");
  assert.equal(chosen?.kind, "add");
  assert.equal(chosen?.label, "Add 25");
  assert.equal(actionFromModel(lines, "{\"click\": 2}"), null);
  assert.equal(actionFromModel(lines, "{\"checkbox\": 0}")?.kind, "checkbox");
});

test("una O leída en vez de 0 igual marca el cuadrado y no pulsa el Add apagado", () => {
  const action = chooseScreenAction([
    add("Add", 1400, 240),
    add("Add to a List", 1560, 240),
    add("O selected • 241 exports left", 1390, 360),
  ]);
  assert.equal(action?.kind, "checkbox");
  assert.ok((action?.point.x ?? 0) < 1390);
  const lines = [add("O selected • 241 exports left", 1390, 360)];
  assert.equal(actionFromModel(lines, "{\"checkbox\": 0}")?.kind, "checkbox");
});

test("el panel abierto y quieto ya se puede volver a agregar", () => {
  const idle = [
    add("Add", 1450, 240),
    add("Emails and mobiles will be found automatically", 1450, 280),
    add("O selected • 241 exports left", 1450, 360),
  ];
  assert.equal(surfePanelVisible(idle), true);
  assert.equal(surfeBatchBusy(idle), false);
});

test("Exported profiles es el link que hay que abrir después de Add", () => {
  const lines = [
    add("Add 24", 1450, 220),
    add("Exported profiles C", 1480, 300),
    add("0 selected • 217 exports left", 1450, 360),
  ];
  const point = exportedProfilesPoint(lines);
  assert.equal(point?.x, 1480 + 40);
  assert.equal(point?.y, 300 + 10);
  assert.equal(exportPageSettled(lines), false);
});

test("la lista termina cuando Enrichment is done y Syncing to HubSpot llegó al total", () => {
  const loading = [
    add("List Export", 80, 40),
    add("Enrichment is done", 220, 80),
    add("Syncing to HubSpot (22/25)", 1100, 160),
    add("karina@alchetron.com", 700, 280),
    add("Email not found", 700, 320),
  ];
  assert.equal(exportPageSettled(loading), false);
  assert.equal(exportPageSettled([
    add("Enrichment is done", 220, 40),
    add("Syncing to HubSpot (0/25)", 1100, 160),
  ]), false);
  assert.equal(exportPageSettled([
    add("Enrichment is done", 220, 40),
    add("Running (24/25)", 1400, 160),
  ]), false);
  assert.equal(exportPageSettled([
    add("List Export", 80, 40),
    add("Enrichment is done", 220, 40),
    add("Sync all to HubSpot", 1100, 160),
    add("25 Profiles", 80, 200),
    add("Email not found", 700, 280),
  ]), true);
  assert.equal(exportPageSettled([
    add("Enrichment is done", 220, 40),
    add("25 Profiles", 80, 200),
  ]), false);
  assert.equal(exportPageSettled([
    add("ana@empresa.com", 700, 240),
    add("No email found", 700, 280),
  ]), false);
  assert.equal(exportPageSettled([
    add("Enriching contacts", 220, 40),
  ]), false);
});

test("Add 25 en LinkedIn no es la lista terminada", () => {
  const searching = [
    add("Searching contacts...", 1450, 300),
    add("We're finding their contact details.", 1450, 340),
  ];
  const ready = [
    add("Add 25", 1450, 220),
    add("25 selected • 950 exports left", 1450, 300),
  ];
  const list = [add("Enrichment is done", 220, 40), add("Sync all to HubSpot", 1100, 160), add("25 Profiles", 80, 200)];
  assert.equal(exportWatchDecision({ exportLines: null, panelLines: searching, sawBusy: false, attempt: 2 }), "busy");
  assert.equal(exportWatchDecision({ exportLines: null, panelLines: ready, sawBusy: true, attempt: 4 }), "wait");
  assert.equal(exportWatchDecision({ exportLines: list, panelLines: ready, sawBusy: false, attempt: 0 }), "done");
  assert.equal(enrichmentDoneAnswer('{"done": true}'), true);
  assert.equal(enrichmentDoneAnswer('{"done": false}'), false);
});

test("mientras Surfe busca contactos no vuelve a pulsar Add", () => {
  const loading = [
    add("Searching contacts...", 1450, 300),
    add("We're finding their contact details. They'll reach your CRM in a few minutes.", 1450, 340),
    add("0 selected • 217 exports left", 1450, 360),
  ];
  assert.equal(surfePanelVisible(loading), true);
  assert.equal(surfeBatchBusy(loading), true);
  assert.equal(surfeBatchBusy([add("An export is already running. Wait for it to finish or stop it.", 1450, 300)]), true);
  assert.equal(surfeBatchBusy([add("Loading…", 1450, 300)]), true);
});

test("si Surfe no ofrece Add no toca los filtros de la búsqueda", () => {
  const action = chooseScreenAction([
    add("Ampliar filtro de Función", 80, 400),
  ]);
  assert.equal(action, null);
});
