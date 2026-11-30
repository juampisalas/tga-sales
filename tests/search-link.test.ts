import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSalesUrl, salesFilterUrl, salesSearchLink } from "../src/interpreter/search-link.ts";

test("acepta solo un enlace de búsqueda de personas", () => {
  const url = normalizeSalesUrl("https://linkedin.com/sales/search/people?query=(keywords:RRHH)");
  assert.equal(url, "https://www.linkedin.com/sales/search/people?query=(keywords:RRHH)");
  assert.equal(normalizeSalesUrl("https://evil.example/sales/search/people"), null);
  assert.equal(normalizeSalesUrl("https://www.linkedin.com/sales/home"), null);
});

test("país, función y cargo quedan en filtros y no en el buscador", () => {
  const url = salesFilterUrl({
    countries: ["Brasil"],
    functions: ["12"],
    titles: ["capacitación"],
    industries: [],
    minEmployees: null,
  });
  const query = decodeURIComponent(new URL(url ?? "").searchParams.get("query") ?? "");
  assert.match(query, /type:REGION/);
  assert.match(query, /id:106057199/);
  assert.match(query, /type:FUNCTION/);
  assert.match(query, /id:12/);
  assert.match(query, /type:CURRENT_TITLE/);
  assert.match(query, /capacitación/);
  assert.doesNotMatch(query, /keywords/);
});

test("el perfil guardado agrega tamaño y rubros aunque el pedido no los nombre", async () => {
  const linked = await salesSearchLink({
    instruction: "200 contactos de Brasil en recursos humanos y capacitación",
    apiKey: "sk-test",
    profile: {
      countries: ["Brasil"],
      industries: ["retail", "minería"],
      roles: ["L&D"],
      minEmployees: 200,
    },
    fetchImpl: async () => new Response(JSON.stringify({
      output_text: JSON.stringify({
        countries: ["Brasil"],
        functions: ["Human Resources"],
        titles: ["capacitación"],
        industries: [],
        minEmployees: null,
      }),
    })),
  });
  assert.equal("url" in linked, true);
  if (!("url" in linked)) {
    return;
  }
  const query = decodeURIComponent(new URL(linked.url).searchParams.get("query") ?? "");
  assert.match(query, /type:COMPANY_HEADCOUNT/);
  assert.match(query, /id:E/);
  assert.match(query, /type:INDUSTRY/);
  assert.match(query, /id:27/);
  assert.match(query, /type:FUNCTION/);
  assert.match(query, /id:12/);
  assert.doesNotMatch(query, /keywords/);
  assert.doesNotMatch(query, /minería/);
});

test("sin clave no llama a OpenAI", async () => {
  let called = false;
  const linked = await salesSearchLink({
    instruction: "Chile",
    apiKey: "  ",
    fetchImpl: async () => {
      called = true;
      return new Response("no");
    },
  });
  assert.equal(called, false);
  assert.equal("error" in linked, true);
});
