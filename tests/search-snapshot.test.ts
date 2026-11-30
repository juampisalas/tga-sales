import assert from "node:assert/strict";
import test from "node:test";
import { Orchestrator } from "../src/campaign/orchestrator.ts";
import { CampaignStore } from "../src/campaign/store.ts";
import { parseSalesSearch, searchFitsCampaign, type SalesSearchRead } from "../src/navigator/search-snapshot.ts";

const SNAPSHOT = `
- Page URL: https://www.linkedin.com/sales/search/people?page=4
- Page Title: Buscar | Sales Navigator
- generic: 201-500, Recursos humanos, Argentina
- generic: (3 filtros)
- checkbox "Añadir Ana Pérez a la selección"
- generic: Añadir Ana Pérez a la selección
- checkbox "Añadir Luis Díaz a la selección"
- generic: Seleccionar todo
- generic: 416 resultados, fijado
- generic: 3 mil+ resultados, fijado
- generic: Página 4 de 100
- generic: 17 mil+ resultados
`;

test("la búsqueda abierta se lee sin contar el total de LinkedIn como encontrados", () => {
  const read = parseSalesSearch(SNAPSHOT);
  assert.equal(read.kind, "search");
  assert.equal(read.page, 4);
  assert.equal(read.pageCount, 100);
  assert.equal(read.visibleLeads, 2);
  assert.equal(read.resultLabel, "17 mil+");
  assert.deepEqual(read.pageCountries, ["Argentina"]);
  assert.equal(read.hasSelectAll, true);
  assert.equal(read.surfeVisible, false);
  const fit = searchFitsCampaign(read, ["Argentina", "Chile"]);
  assert.equal(fit.fits, true);
  assert.match(fit.text, /2 contactos visibles/);
  assert.match(fit.text, /No se seleccionó a nadie/);
});

test("estados unidos se lee como USA", () => {
  const read = parseSalesSearch(SNAPSHOT.replace("Argentina", "Estados Unidos"));
  assert.deepEqual(read.pageCountries, ["USA"]);
});

const REGION_PILL = `
<div class="artdeco-pill artdeco-pill--selected" title="Brasil">
  <span class="nowrap-ellipsis _pill-text_16hazu">
    Brasil
  </span>
  <button aria-label="Eliminar filtro Región: «Brasil»" title="Eliminar filtro Región: «Brasil»" type="button"></button>
</div>
- Page URL: https://www.linkedin.com/sales/search/people?query=Brasil
- Page Title: Buscar | Sales Navigator
`;

test("el país se lee de la pastilla de región cuando no hay una línea de filtros", () => {
  const read = parseSalesSearch(REGION_PILL);
  assert.deepEqual(read.pageCountries, ["Brasil"]);
  assert.match(read.filterSummary, /Brasil/);
  const fit = searchFitsCampaign(read, ["Brasil"]);
  assert.equal(fit.fits, true);
  const urlOnly = parseSalesSearch("- Page URL: https://www.linkedin.com/sales/search/people?query=Brasil\n- Page Title: Buscar | Sales Navigator");
  assert.deepEqual(urlOnly.pageCountries, []);
});

test("un país distinto no se cuenta para la campaña", () => {
  const read = parseSalesSearch(SNAPSHOT);
  const fit = searchFitsCampaign(read, ["Chile"]);
  assert.equal(fit.fits, false);
  assert.match(fit.text, /Argentina/);
});

test("un inicio de sesión o un desafío no parecen una búsqueda", () => {
  const login = parseSalesSearch("- Page URL: https://www.linkedin.com/login\n- Page Title: Iniciar sesión");
  assert.equal(login.kind, "login");
  const security = parseSalesSearch("- Page URL: https://www.linkedin.com/checkpoint/challenge\n- Page Title: Verificación");
  assert.equal(security.kind, "security");
  const biography = parseSalesSearch(`${SNAPSHOT}\n- generic: adaptable to new challenges`);
  assert.equal(biography.kind, "search");
});

test("al iniciar cuenta solo los contactos visibles de una búsqueda compatible", async () => {
  const store = CampaignStore.open(":memory:");
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(SNAPSHOT) }),
  });
  const argentina = await engine.prepareInstruction("Necesito 10 contactos de Argentina.");
  const started = await engine.start(argentina.campaign.id);
  assert.equal(started.status, "running");
  assert.equal(started.step, "select");
  assert.equal(started.found, 2);
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /Importados verificados: 0/);
  assert.match(started.report ?? "", /Surfe no aparece/);
  await engine.stop(started.id);

  const chile = await engine.prepareInstruction("Solo Chile, 10 contactos.");
  const blocked = await engine.start(chile.campaign.id);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.found, 0);
  assert.equal(blocked.imported, 0);
  store.close();
});

test("al iniciar abre el enlace de la búsqueda y después lee esa pestaña", async () => {
  const store = CampaignStore.open(":memory:");
  const opened: string[] = [];
  const openTab = `${REGION_PILL}\n- checkbox "Añadir Ana Pérez a la selección"`;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    searchLink: async () => ({ url: "https://www.linkedin.com/sales/search/people?query=(keywords:Brasil)" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(openTab) }),
    openSearch: async (url) => {
      opened.push(url);
      return { ok: true, observation: parseSalesSearch(SNAPSHOT) };
    },
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Brasil.");
  assert.equal(prepared.campaign.config.salesNavigator.url, "https://www.linkedin.com/sales/search/people?query=(keywords:Brasil)");
  const started = await engine.start(prepared.campaign.id);
  assert.deepEqual(opened, ["https://www.linkedin.com/sales/search/people?query=(keywords:Brasil)"]);
  assert.equal(started.status, "running");
  assert.equal(started.found, 1);
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /Brasil/);
  store.close();
});

test("al iniciar carga RR. HH. y capacitación y pulsa Surfe sin contar una importación", async () => {
  const store = CampaignStore.open(":memory:");
  const asked: string[][] = [];
  const openTab = `${REGION_PILL}\n- checkbox "Añadir Ana Pérez a la selección"`;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(openTab) }),
    prepareSearch: async (roles) => {
      asked.push(roles);
      return { ok: true, detail: "Se cargaron los filtros capacitación y RR. HH. Se pulsó Surfe." };
    },
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Brasil de RRHH y capacitacion.");
  const started = await engine.start(prepared.campaign.id);
  assert.equal(asked.length, 1);
  assert.ok(asked[0]?.includes("capacitación"));
  assert.ok(asked[0]?.includes("RR. HH."));
  assert.equal(started.status, "running");
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /Se pulsó Surfe/);
  assert.doesNotMatch(started.report ?? "", /No se pulsó/);
  store.close();
});

test("si Playwright no puede abrir la búsqueda, no cuenta contactos", async () => {
  const store = CampaignStore.open(":memory:");
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    openSearch: async () => ({ ok: false, reason: "Playwright no pudo abrir la búsqueda." }),
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Brasil.");
  const started = await engine.start(prepared.campaign.id);
  assert.equal(started.status, "blocked");
  assert.equal(started.found, 0);
  assert.match(started.report ?? "", /no pudo abrir la búsqueda/);
  store.close();
});

test("el tipo de lectura acepta una búsqueda ya interpretada", () => {
  const read: SalesSearchRead = parseSalesSearch(SNAPSHOT);
  assert.equal(read.title, "Buscar | Sales Navigator");
});
