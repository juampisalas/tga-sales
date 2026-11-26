import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";
import { chooseAudience } from "../src/mail/audience.ts";
import { armMailDrafts, rejectMasterEdit } from "../src/mail/hubspot-mail.ts";
import { readMailChat } from "../src/mail/order.ts";
import { parseMailRules } from "../src/mail/rules.ts";
import { appendSpend, formatSpend, readSpendFile, summarizeSpend } from "../src/mail/spend.ts";

const rules = parseMailRules(readFileSync(new URL("../mail-rules.md", import.meta.url), "utf8"));

test("el chat baja el cupo a 300 y deja el clon", () => {
  const order = readMailChat("che este mail es para 300 en vez de mil", rules);
  assert.equal(order.cap, 300);
  assert.equal(order.topic, "");
  assert.equal(order.countries, null);
  assert.equal(order.reading, "300 contactos, todos los países, clon del correo fijo.");
});

test("el chat puede pedir un país y otro tema", () => {
  const order = readMailChat("solo méxico, el tema es el curso de liderazgo", rules);
  assert.deepEqual(order.countries, ["México"]);
  assert.equal(order.topic, "el curso de liderazgo");
  assert.match(order.reading, /borrador nuevo sobre el curso de liderazgo/);
});

test("Surfe entra primero y el cupo corta en 3", () => {
  const audience = chooseAudience({
    surfe: [{ id: "1", country: "Chile" }, { id: "2", country: "Chile" }],
    fill: [{ id: "9", country: "Argentina" }, { id: "1", country: "Chile" }],
    cap: 3,
    countries: null,
  });
  assert.deepEqual(audience.chosen.map((contact) => contact.id), ["1", "2", "9"]);
});

test("un contacto sin país no entra a un clon", () => {
  const audience = chooseAudience({
    surfe: [{ id: "1", country: "" }],
    fill: [{ id: "2", country: "Mexico" }],
    cap: 10,
    countries: null,
  });
  assert.equal(audience.withoutCountry, 1);
  assert.deepEqual(audience.byCountry.map((group) => group.country), ["México"]);
});

test("el gasto suma tokens y búsquedas con los precios del archivo", () => {
  const summary = summarizeSpend([
    { inputTokens: 1_000_000, outputTokens: 0, webSearches: 0 },
    { inputTokens: 0, outputTokens: 500_000, webSearches: 2 },
  ], rules);
  assert.equal(summary.inputTokens, 1_000_000);
  assert.equal(summary.outputTokens, 500_000);
  assert.equal(summary.usd, 2 + 4 + 0.05);
  assert.match(formatSpend(summary), /USD 6\.0500/);
});

test("el correo fijo se clona y el segmento queda en el clon", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const result = await armMailDrafts({
    order: readMailChat("", rules),
    rules,
    token: "pat-test",
    now: new Date("2026-11-26T15:00:00.000Z"),
    spendPath: join(mkdtempSync(join(tmpdir(), "tga-mail-")), "spend.jsonl"),
    fetchImpl: fakeHubSpot(calls),
  });
  assert.equal(result.ok, true);
  assert.equal(result.drafts.length, 2);
  assert.equal(result.withoutCountry, 1);
  assert.equal(calls.some((call) => call.url.endsWith("/emails/clone") && (call.body as { id: string }).id === "226504031355"), true);
  const patches = calls.filter((call) => call.method === "PATCH");
  assert.equal(patches.length, 2);
  assert.equal(patches.every((call) => call.url.endsWith("/emails/999")), true);
  assert.equal(patches.some((call) => call.url.includes("226504031355")), false);
});

test("otro tema crea un borrador nuevo y no clona el fijo", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const result = await armMailDrafts({
    order: readMailChat("el tema es una invitación", rules),
    rules,
    token: "pat-test",
    now: new Date("2026-11-26T15:00:00.000Z"),
    spendPath: join(mkdtempSync(join(tmpdir(), "tga-mail-")), "spend.jsonl"),
    draftCopy: async () => ({ subject: "Invitación", text: "Hola" }),
    fetchImpl: fakeHubSpot(calls),
  });
  assert.equal(result.ok, true);
  assert.equal(calls.some((call) => call.url.includes("/clone")), false);
  assert.equal(calls.some((call) => call.url.endsWith("/marketing/emails/2026-09") && call.method === "POST"), true);
  assert.equal(calls.some((call) => call.method === "PATCH" && call.url.includes("226504031355")), false);
});

test("un segmento que ya existe hoy no se vuelve a clonar", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const result = await armMailDrafts({
    order: readMailChat("solo chile", rules),
    rules,
    token: "pat-test",
    now: new Date("2026-11-26T15:00:00.000Z"),
    spendPath: join(mkdtempSync(join(tmpdir(), "tga-mail-")), "spend.jsonl"),
    fetchImpl: fakeHubSpot(calls, true),
  });
  assert.equal(result.drafts.length, 0);
  assert.match(result.report, /ya tenía el segmento/);
  assert.equal(calls.some((call) => call.url.includes("/clone")), false);
});

test("el original no acepta una edición directa", () => {
  assert.throws(() => rejectMasterEdit("226504031355", "https://api.hubapi.com/marketing/v3/emails/226504031355"), /no se edita/);
  rejectMasterEdit("226504031355", "https://api.hubapi.com/marketing/emails/2026-09/226504031355/clone");
});

test("el registro de gasto se puede leer después", () => {
  const path = join(mkdtempSync(join(tmpdir(), "tga-spend-")), "openai-spend.jsonl");
  appendSpend(path, { inputTokens: 12, outputTokens: 4, webSearches: 1 });
  assert.deepEqual(readSpendFile(path), [{ inputTokens: 12, outputTokens: 4, webSearches: 1 }]);
});

function fakeHubSpot(calls: { url: string; method: string; body: unknown }[], listExists = false): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> & { query?: string } : {};
    calls.push({ url: href, method: init?.method ?? "GET", body });
    if (href.endsWith("/contacts/search")) {
      const surfe = JSON.stringify(body).includes("Surfe");
      const results = surfe
        ? [contact("1", "Chile", "ana@empresa.com"), contact("2", "", "sin-pais@empresa.com")]
        : [contact("3", "Mexico", "luis@empresa.com"), contact("1", "Chile", "ana@empresa.com")];
      return json({ results });
    }
    if (href.endsWith("/lists/search")) {
      if (listExists && body.query === "2026-11-26 Chile") {
        return json({ lists: [{ name: "2026-11-26 Chile", listId: "7" }] });
      }
      return json({ lists: [] });
    }
    if (href.endsWith("/crm/v3/lists")) {
      return json({ listId: "55" });
    }
    if (href.includes("/memberships/add")) {
      return json({ recordIdsAdded: body, recordIdsMissing: [] });
    }
    if (href.endsWith("/emails/clone")) {
      return json({ id: "999" });
    }
    if (href.endsWith("/marketing/emails/2026-09") && init?.method === "POST") {
      return json({ id: "888" });
    }
    if (href.endsWith("/emails/999") || href.endsWith("/emails/888") || href.includes("/2026-09/888") || href.includes("/2026-09/999")) {
      return json({});
    }
    return json({}, 404);
  }) as typeof fetch;
}

function contact(id: string, country: string, email: string) {
  return { id, properties: { email, country, company: "TGA", jobtitle: "L&D" } };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
