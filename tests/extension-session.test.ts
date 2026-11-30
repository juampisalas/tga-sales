import assert from "node:assert/strict";
import test from "node:test";
import { connectSalesTab, openConnectedTab, readOpenTab } from "../src/navigator/extension-session.ts";

test("abrir la búsqueda navega a la url y después lee la pestaña", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const result = await openConnectedTab(async (name, args) => {
    calls.push({ name, args });
    if (name === "browser_navigate") {
      return { result: { content: [{ text: "navigated" }] } };
    }
    return { result: { content: [{ text: "- Page URL: https://www.linkedin.com/sales/search/people\nBrasil" }] } };
  }, "https://www.linkedin.com/sales/search/people?query=brasil");
  assert.deepEqual(calls.map((call) => call.name), ["browser_navigate", "browser_snapshot"]);
  assert.equal(calls[0]?.args.url, "https://www.linkedin.com/sales/search/people?query=brasil");
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.match(result.snapshot, /Brasil/);
  }
});

test("leer la pestaña abierta no abre otra y toma la pastilla de región", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const result = await readOpenTab(async (name, args) => {
    calls.push({ name, args });
    if (name === "browser_tabs" && args.action === "list") {
      return { result: { content: [{ text: "- 0: (current) [Welcome](chrome://welcome)\n- 1: [Buscar | Sales Navigator](https://www.linkedin.com/sales/search/people?query=1)" }] } };
    }
    if (name === "browser_snapshot") {
      return { result: { content: [{ text: "- Page URL: https://www.linkedin.com/sales/search/people?query=1\n- Page Title: Buscar | Sales Navigator" }] } };
    }
    if (name === "browser_evaluate") {
      return { result: { content: [{ text: '<div class="artdeco-pill" title="Brasil"></div>' }] } };
    }
    return { result: { content: [{ text: "ok" }] } };
  });
  assert.equal(calls.some((call) => call.name === "browser_navigate"), false);
  assert.deepEqual(calls.find((call) => call.name === "browser_tabs" && call.args.action === "select")?.args, { action: "select", index: 1 });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.match(result.snapshot, /title="Brasil"/);
  }
});

test("la conexión elige la búsqueda y no pulsa Allow vacío", () => {
  assert.match(connectSalesTab, /selection: \{ tabIds: \[sales\.id\] \}/);
  assert.match(connectSalesTab, /about:blank/);
  assert.doesNotMatch(connectSalesTab, /Allow/);
});

test("si la navegación falla, no lee la pestaña anterior", async () => {
  const calls: string[] = [];
  const result = await openConnectedTab(async (name) => {
    calls.push(name);
    return { result: { isError: true, content: [{ text: "Playwright no pudo abrir la búsqueda." }] } };
  }, "https://www.linkedin.com/sales/search/people?query=brasil");
  assert.deepEqual(calls, ["browser_navigate"]);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.reason, /no pudo abrir la búsqueda/);
  }
});
