import assert from "node:assert/strict";
import test from "node:test";
import { blankTabIndexes, classifyOsascript, connectSalesTab, dismissBlankTabs, openConnectedTab, playwrightCommandEnv, readOpenTab } from "../src/navigator/extension-session.ts";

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

test("leer la pestaña cierra el about:blank que abre Playwright", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const list = "- 0: (current) [about:blank](about:blank)\n- 1: [Buscar | Sales Navigator](https://www.linkedin.com/sales/search/people?query=1)";
  assert.deepEqual(blankTabIndexes(list), [0]);
  const result = await readOpenTab(async (name, args) => {
    calls.push({ name, args });
    if (name === "browser_tabs" && args.action === "list") {
      return { result: { content: [{ text: list }] } };
    }
    if (name === "browser_snapshot") {
      return { result: { content: [{ text: "- Page URL: https://www.linkedin.com/sales/search/people?query=1" }] } };
    }
    return { result: { content: [{ text: "" }] } };
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map((call) => call.args.action ?? call.name), ["list", "select", "close", "browser_snapshot", "browser_evaluate"]);
  assert.deepEqual(calls[2]?.args, { action: "close", index: 0 });
});

test("si Playwright solo tiene about:blank no abre otra búsqueda", async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const result = await readOpenTab(async (name, args) => {
    calls.push({ name, args });
    if (name === "browser_tabs" && args.action === "list") {
      return { result: { content: [{ text: "- 0: (current) [about:blank](about:blank)" }] } };
    }
    return { result: { content: [{ text: "" }] } };
  });
  assert.equal(result.ok, false);
  assert.equal(calls.some((call) => call.name === "browser_navigate"), false);
  assert.equal(calls.some((call) => call.name === "browser_tabs" && call.args.action === "new"), false);
});

test("sin la búsqueda no cierra la única pestaña en blanco", async () => {
  const calls: string[] = [];
  await dismissBlankTabs(async (name) => {
    calls.push(name);
    return { result: { content: [{ text: "" }] } };
  }, "- 0: (current) [about:blank](about:blank)");
  assert.deepEqual(calls, []);
});

test("la conexión no manda el token que deja la pestaña en blanco", () => {
  const env = playwrightCommandEnv({
    PATH: "/usr/bin",
    PLAYWRIGHT_MCP_EXTENSION_TOKEN: "token-de-esta-mac",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.PLAYWRIGHT_MCP_EXTENSION_TOKEN, undefined);
});

test("la conexión marca la búsqueda antes de pulsar Allow", () => {
  const clickAt = connectSalesTab.indexOf("row.click()");
  const allowAt = connectSalesTab.indexOf("Allow");
  assert.ok(clickAt > 0 && allowAt > clickAt);
  assert.ok(connectSalesTab.indexOf('return "retry"') < allowAt);
  assert.match(connectSalesTab, /__tgaConnect = "clicked"/);
  assert.match(connectSalesTab, /sales\\\/search\\\/people/);
  assert.match(connectSalesTab, /Sales Navigator/);
  assert.match(connectSalesTab, /tab selected/);
  assert.doesNotMatch(connectSalesTab, /chrome\.tabs/);
  assert.equal(classifyOsascript("", "Executing JavaScript through AppleScript is turned off."), "apple-events-off");
  assert.equal(classifyOsascript("working", ""), "working");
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
