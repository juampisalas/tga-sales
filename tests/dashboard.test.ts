import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDashboard } from "../src/server/dashboard.ts";
import { CampaignStore } from "../src/campaign/store.ts";
import type { ProspectingSheet } from "../src/prospecting/google-sheet.ts";
import type { Person } from "../src/prospecting/people.ts";

const PHARMA = "Necesito 200 contactos de empresas farmacéuticas de Chile, con más de 500 empleados, que trabajen en Recursos Humanos o Capacitación.";

function connectedSheet(weekCount = 0): ProspectingSheet {
  return {
    async snapshot() {
      return { connected: true, weekLabel: "Semana 2026-11-16", weekCount, sheetUrl: "https://docs.google.com/spreadsheets/d/test/edit" };
    },
    async save(people: Person[]) {
      return { added: people.length, weekCount: people.length, saved: people };
    },
    async exportWeekCsv() {
      return null;
    },
  };
}

async function startServer(
  installed = true,
  envPath = join(mkdtempSync(join(tmpdir(), "tga-dash-")), ".env"),
  prospectingRun: (hint?: string) => Promise<string> = async () => "No hay señal todavía.",
  prospectingSheet: ProspectingSheet = connectedSheet(),
) {
  const store = CampaignStore.open(":memory:");
  const env: NodeJS.ProcessEnv = {};
  const dashboard = createDashboard(store, {
    canSearch: async () => ({ ok: false, reason: "Sin extensión. Importados verificados: 0." }),
  }, async () => ({ ok: installed, reason: "" }), {
    path: envPath,
    env,
    probe: async (current) => ({
      openai: { saved: Boolean(current.OPENAI_API_KEY?.trim()), connected: current.OPENAI_API_KEY === "sk-pagina-openai" },
      hubspot: { saved: Boolean(current.HUBSPOT_ACCESS_TOKEN?.trim()), connected: current.HUBSPOT_ACCESS_TOKEN === "pat-pagina-hubspot" },
    }),
  }, prospectingRun, prospectingSheet);
  await new Promise<void>((resolve) => dashboard.server.listen(0, "127.0.0.1", () => resolve()));
  const address = dashboard.server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${address.port}`,
    envPath,
    close: async () => {
      await new Promise<void>((resolve, reject) => dashboard.server.close((error) => error ? reject(error) : resolve()));
      store.close();
    },
  };
}

test("el panel muestra el chat y los controles", async () => {
  const server = await startServer();
  try {
    const response = await fetch(`${server.base}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /TGA AI Sales Commander/);
    assert.match(html, /Preparar esta búsqueda/);
    assert.match(html, /Seguir en esta página/);
    assert.match(html, /Usar configuración predeterminada/);
    assert.match(html, /Iniciar búsqueda/);
    assert.match(html, /Pausar/);
    assert.match(html, /Reanudar/);
    assert.match(html, /Detener/);
    assert.match(html, /Cancelar búsqueda/);
    assert.match(html, /Guardar plantilla/);
    assert.match(html, /id="keys"/);
    assert.match(html, /Guardar claves/);
    assert.match(html, /id="openai-connected"/);
    assert.match(html, /Conectada/);
    assert.match(html, /id="step-floor"/);
    assert.match(html, /<h2>Pasos<\/h2>/);
    assert.doesNotMatch(html, /supervisor/i);
    assert.match(html, /Por su cuenta/);
    assert.match(html, /id="start-prospecting"/);
    assert.match(html, /Arrancar prospección/);
    assert.match(html, /id="download-sheet"/);
    assert.match(html, /¿Descargar la planilla\?/);
    assert.match(html, /id="skip-sheet"/);
    assert.match(html, /Abrir planilla/);
    assert.match(html, /id="connect-google"/);
    assert.match(html, /id="mail-chat"/);
    assert.match(html, /id="arm-drafts"/);
    assert.match(html, /id="spend"/);
    const steps = await fetch(`${server.base}/api/steps`);
    const floor = await steps.json() as { steps: { id: string }[]; prospecting: { id: string }; spend: { line: string } };
    assert.equal(steps.status, 200);
    assert.equal(floor.prospecting.id, "prospecting");
    assert.equal(JSON.stringify(floor).includes("supervisor"), false);
    assert.equal(typeof floor.spend.line, "string");
    assert.deepEqual(floor.steps.map((step) => step.id), [
      "navigator",
      "selection",
      "surfe",
      "hubspot",
      "qualification",
    ]);
  } finally {
    await server.close();
  }
});

test("el chat del mail entiende 300 sin tocar HubSpot", async () => {
  const server = await startServer();
  try {
    const response = await fetch(`${server.base}/api/mail/plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat: "che este mail es para 300 en vez de mil" }),
    });
    const body = await response.json() as { reading: string; cap: number };
    assert.equal(response.status, 200);
    assert.equal(body.cap, 300);
    assert.equal(body.reading, "300 contactos, todos los países, clon del correo fijo.");
  } finally {
    await server.close();
  }
});

test("arrancar prospección no mezcla su resultado con la lista diaria", async () => {
  const server = await startServer();
  try {
    const started = await fetch(`${server.base}/api/prospecting/start`, { method: "POST" });
    const body = await started.json() as { id: string; state: string };
    assert.equal(started.status, 200);
    assert.equal(body.id, "prospecting");
    assert.ok(body.state === "working" || body.state === "done");
    let report = "";
    let state = "working";
    for (let attempt = 0; attempt < 20 && state === "working"; attempt += 1) {
      const floor = await (await fetch(`${server.base}/api/steps`)).json() as { steps: { id: string }[]; prospecting: { report: string; state: string } };
      report = floor.prospecting.report;
      state = floor.prospecting.state;
      assert.equal(floor.steps.some((step) => step.id === "prospecting"), false);
      if (state === "working") {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    assert.equal(state, "done");
    assert.equal(report, "No hay señal todavía.");
  } finally {
    await server.close();
  }
});

test("un clic sigue con el país siguiente cuando todavía faltan contactos", async () => {
  const found = new Set<string>();
  let calls = 0;
  const server = await startServer(true, join(mkdtempSync(join(tmpdir(), "tga-dash-")), ".env"), async () => {
    calls += 1;
    if (calls > 1) {
      return "No hay señal.";
    }
    return JSON.stringify({ rows: [{ pais: "México", nombre: "Nueva", cargo: "L&D", empresa: "Acme", linkedin: "https://linkedin.com/in/nueva", senal: "Academia" }] });
  }, {
    async snapshot() {
      return { connected: true, weekLabel: "Semana 2026-11-16", weekCount: found.size, sheetUrl: "https://example.com/sheet" };
    },
    async save(people) {
      for (const person of people) {
        found.add(person.linkedin);
      }
      return { added: people.length, weekCount: found.size, saved: people };
    },
    async exportWeekCsv() {
      return null;
    },
  });
  try {
    const started = await fetch(`${server.base}/api/prospecting/start`, { method: "POST" });
    assert.equal(started.status, 200);
    let state = "working";
    for (let attempt = 0; attempt < 30 && state === "working"; attempt += 1) {
      const floor = await (await fetch(`${server.base}/api/steps`)).json() as { prospecting: { state: string; weekCount: number } };
      state = floor.prospecting.state;
      if (state === "working") {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    assert.equal(state, "done");
    assert.equal(found.size, 1);
    assert.ok(calls > 1);
  } finally {
    await server.close();
  }
});

test("sin Google la prospección no arranca", async () => {
  let ran = false;
  const server = await startServer(true, join(mkdtempSync(join(tmpdir(), "tga-dash-")), ".env"), async () => {
    ran = true;
    return "No hay señal todavía.";
  }, {
    async snapshot() {
      return { connected: false, weekLabel: "Semana 2026-11-16", weekCount: 0, sheetUrl: "" };
    },
    async save() {
      throw new Error("no");
    },
    async exportWeekCsv() {
      return null;
    },
  });
  try {
    const started = await fetch(`${server.base}/api/prospecting/start`, { method: "POST" });
    const body = await started.json() as { error: string };
    assert.equal(started.status, 409);
    assert.match(body.error, /Conectá Google/);
    assert.equal(ran, false);
  } finally {
    await server.close();
  }
});

test("preparar e iniciar desde el panel no declara una importación", async () => {
  const server = await startServer();
  try {
    const prepared = await fetch(`${server.base}/api/interpret`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: PHARMA }),
    });
    const preparedBody = await prepared.json() as { campaign: { id: string; status: string; config: { targetContacts: number } } };
    assert.equal(prepared.status, 200);
    assert.equal(preparedBody.campaign.status, "filters_ready");
    assert.equal(preparedBody.campaign.config.targetContacts, 200);
    const started = await fetch(`${server.base}/api/campaigns/${preparedBody.campaign.id}/start`, { method: "POST" });
    const startedBody = await started.json() as { status: string; imported: number; report: string };
    assert.equal(started.status, 200);
    assert.equal(startedBody.status, "blocked");
    assert.equal(startedBody.imported, 0);
    assert.match(startedBody.report, /Importados verificados: 0/);
    const paused = await fetch(`${server.base}/api/campaigns/${preparedBody.campaign.id}/pause`, { method: "POST" });
    assert.equal(paused.status, 400);
  } finally {
    await server.close();
  }
});

test("la configuración de la página guarda la clave y no la muestra", async () => {
  const server = await startServer();
  try {
    const page = await fetch(`${server.base}/`);
    const html = await page.text();
    assert.match(html, /id="openai-key"/);
    assert.match(html, /id="hubspot-key"/);
    assert.equal(html.includes("playwright-token"), false);
    assert.equal(html.includes("Guardar token"), false);
    const saved = await fetch(`${server.base}/api/credentials`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ openaiApiKey: "sk-pagina-openai", hubspotAccessToken: "pat-pagina-hubspot" }),
    });
    const body = await saved.json() as { openai: { saved: boolean; connected: boolean }; hubspot: { saved: boolean; connected: boolean } };
    assert.equal(saved.status, 200);
    assert.deepEqual(body, {
      openai: { saved: true, connected: true },
      hubspot: { saved: true, connected: true },
    });
    assert.equal(JSON.stringify(body).includes("sk-pagina-openai"), false);
    const stored = readFileSync(server.envPath, "utf8");
    assert.match(stored, /OPENAI_API_KEY=sk-pagina-openai/);
    const again = await fetch(`${server.base}/api/credentials`);
    const againBody = await again.json() as { openai: { connected: boolean }; hubspot: { connected: boolean } };
    assert.deepEqual(againBody, {
      openai: { saved: true, connected: true },
      hubspot: { saved: true, connected: true },
    });
    assert.equal(JSON.stringify(againBody).includes("sk-pagina-openai"), false);
    assert.equal(readFileSync(server.envPath, "utf8").includes("PLAYWRIGHT_MCP_EXTENSION_TOKEN"), false);
  } finally {
    await server.close();
  }
});

test("sin extensión bloquea el panel y la API", async () => {
  const server = await startServer(false);
  try {
    const response = await fetch(server.base + "/");
    const html = await response.text();
    assert.match(html, /Instalá Playwright para entrar/);
    assert.match(html, /chromewebstore.google.com/);
    assert.doesNotMatch(html, /id="step-floor"/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const status = await fetch(server.base + "/api/extension");
    assert.deepEqual(await status.json(), { ok: false });
    for (const path of ["/api/state", "/api/steps", "/api/events", "/api/prospecting/sheet", "/api/interpret"]) {
      const blocked = await fetch(server.base + path, { method: path === "/api/interpret" ? "POST" : "GET" });
      assert.equal(blocked.status, 403);
      assert.equal((await blocked.json()).code, "PLAYWRIGHT_EXTENSION_REQUIRED");
    }
  } finally { await server.close(); }
});
