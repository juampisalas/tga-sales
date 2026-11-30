import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Orchestrator } from "../src/campaign/orchestrator.ts";
import { CampaignStore } from "../src/campaign/store.ts";
import { parseSalesSearch } from "../src/navigator/search-snapshot.ts";

const PHARMA = "Necesito 200 contactos de empresas farmacéuticas de Chile, con más de 500 empleados, que trabajen en Recursos Humanos o Capacitación.";

function orchestrator(filename = ":memory:"): { orchestrator: Orchestrator; store: CampaignStore } {
  const store = CampaignStore.open(filename);
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: false, reason: "Sin extensión. Importados verificados: 0." }),
  });
  return { orchestrator: engine, store };
}

test("el enlace recibe el tamaño y los rubros guardados", async () => {
  const store = CampaignStore.open(":memory:");
  const seen: { minEmployees: number; industries: string[] }[] = [];
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: false, reason: "Sin extensión. Importados verificados: 0." }),
    searchLink: async (_instruction, profile) => {
      seen.push({ minEmployees: profile.minEmployees, industries: profile.industries });
      return { url: "https://www.linkedin.com/sales/search/people?query=(spellCorrectionEnabled:true)" };
    },
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Brasil.");
  assert.equal(seen[0]?.minEmployees, 200);
  assert.ok(seen[0]?.industries.includes("retail"));
  assert.equal(prepared.campaign.config.minEmployees, 200);
  store.close();
});

test("preparar no inicia y el arranque queda bloqueado sin importados", async () => {
  const { orchestrator: engine, store } = orchestrator();
  const prepared = await engine.prepareInstruction(PHARMA);
  assert.equal(prepared.campaign.status, "filters_ready");
  assert.equal(prepared.queued, false);
  const started = await engine.start(prepared.campaign.id);
  assert.equal(started.status, "blocked");
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /Importados verificados: 0/);
  const events = store.listEvents(started.id).map((event) => event.message).join("\n");
  assert.match(events, /Surfe/);
  assert.match(events, /abre el enlace/);
  store.close();
});

test("una instrucción durante la ejecución entra en la cola y después muestra filtros", async () => {
  const { orchestrator: engine, store } = orchestrator();
  const first = await engine.prepareInstruction(PHARMA);
  await engine.transition(first.campaign.id, { type: "start" });
  const second = await engine.prepareInstruction("Cuando termines los 200 de Chile, buscame otros 100 de Argentina, pero solamente del sector salud.");
  assert.equal(second.queued, true);
  assert.equal(second.campaign.status, "queued");
  assert.deepEqual(second.campaign.config.countries, ["Argentina"]);
  assert.equal(second.campaign.config.targetContacts, 100);
  await engine.stop(first.campaign.id);
  const promoted = store.getCampaign(second.campaign.id);
  assert.equal(promoted?.status, "filters_ready");
  assert.equal(promoted?.imported, 0);
  store.close();
});

test("una plantilla aprobada inicia la siguiente instrucción igual", async () => {
  const { orchestrator: engine, store } = orchestrator();
  const first = await engine.prepareInstruction(PHARMA);
  const template = engine.saveTemplate(first.campaign.id);
  engine.approveTemplate(template.id);
  const second = await engine.prepareInstruction(PHARMA);
  assert.equal(second.campaign.status, "blocked");
  assert.equal(second.campaign.imported, 0);
  assert.equal(second.campaign.config.targetContacts, 200);
  store.close();
});

test("el progreso se reabre desde SQLite", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tga-campaigns-"));
  const path = join(dir, "campaigns.sqlite");
  const first = orchestrator(path);
  const prepared = await first.orchestrator.prepareInstruction("Solo Chile");
  first.store.close();
  const second = orchestrator(path);
  const restored = second.store.getCampaign(prepared.campaign.id);
  assert.equal(restored?.status, "filters_ready");
  assert.deepEqual(restored?.config.countries, ["Chile"]);
  assert.equal(second.store.getDefaults().targetContacts, 500);
  second.store.close();
});

test("solo toca add no busca por país y no cambia filtros", async () => {
  const store = CampaignStore.open(":memory:");
  const roles: string[][] = [];
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({
      ok: true,
      observation: parseSalesSearch(`
- Page URL: https://www.linkedin.com/sales/search/people?page=11
- Page Title: Buscar | Sales Navigator
- generic: Ventas, Administración, Recursos humanos, Brasil
- generic: (4 filtros)
- checkbox "Añadir Ana Pérez a la selección"
- generic: Página 11 de 100
`),
    }),
    prepareSearch: async (asked) => {
      roles.push(asked);
      return { ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true };
    },
    nextPage: async () => ({ ok: true, turned: false }),
  });
  const prepared = await engine.prepareInstruction("entrá y solo toca add");
  assert.deepEqual(prepared.campaign.config.countries, []);
  assert.deepEqual(prepared.campaign.config.roles, []);
  const started = await engine.start(prepared.campaign.id);
  assert.notEqual(started.status, "blocked");
  assert.deepEqual(roles, [[]]);
  assert.equal(started.found, 1);
  assert.equal(started.imported, 0);
  store.close();
});

test("solo toca add sigue hasta la última página", async () => {
  const store = CampaignStore.open(":memory:");
  let reads = 0;
  let turns = 0;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => {
      const page = Math.min(reads + 1, 3);
      reads += 1;
      return {
        ok: true,
        observation: parseSalesSearch(`
- Page URL: https://www.linkedin.com/sales/search/people?page=${page}
- Page Title: Buscar | Sales Navigator
- generic: Ventas, Brasil
- generic: (2 filtros)
- checkbox "Añadir Ana Pérez a la selección"
- generic: Página ${page} de 3
`),
      };
    },
    prepareSearch: async () => ({ ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true }),
    nextPage: async () => {
      turns += 1;
      return { ok: true, turned: turns < 3 };
    },
  });
  const prepared = await engine.prepareInstruction("entrá y solo toca add");
  const campaign = store.getCampaign(prepared.campaign.id);
  if (!campaign) {
    throw new Error("falta la campaña");
  }
  campaign.config.targetContacts = 1;
  store.saveCampaign(campaign);
  const started = await engine.start(prepared.campaign.id);
  assert.equal(reads, 3);
  assert.equal(turns, 3);
  assert.equal(started.found, 3);
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /No hay más páginas/);
  store.close();
});

test("segui agregando no pide otro enlace ni abre otra página", async () => {
  const store = CampaignStore.open(":memory:");
  let links = 0;
  let opened = 0;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    searchLink: async () => {
      links += 1;
      return { url: "https://www.linkedin.com/sales/search/people?query=(spellCorrectionEnabled:true)" };
    },
    openSearch: async () => {
      opened += 1;
      return { ok: true, observation: parseSalesSearch(ARGENTINA_PAGE) };
    },
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(ARGENTINA_PAGE) }),
    prepareSearch: async () => ({ ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true }),
    nextPage: async () => ({ ok: true, turned: false }),
  });
  await engine.prepareInstruction("Necesito 10 contactos de Argentina.");
  const next = await engine.prepareInstruction("segui agregando");
  assert.match(next.campaign.config.warnings.join(" "), /No abre otra página/);
  const started = await engine.start(next.campaign.id);
  assert.equal(links, 1);
  assert.equal(opened, 0);
  assert.equal(started.found, 1);
  assert.equal(started.imported, 0);
  const events = store.listEvents(started.id).map((event) => event.message).join("\n");
  assert.match(events, /No abre otra página/);
  assert.match(events, /Add 25/);
  store.close();
});

test("segui sin cambiar nada conserva el país de la búsqueda abierta", async () => {
  const { orchestrator: engine, store } = orchestrator();
  await engine.prepareInstruction("necesito 1000 contactos de brasil con los filtros que ya estan puestos");
  const next = await engine.prepareInstruction("segui agregando contactos por surfe no cambies nada");
  assert.deepEqual(next.campaign.config.countries, ["Brasil"]);
  assert.deepEqual(next.campaign.config.roles, []);
  assert.equal(next.campaign.config.targetContacts, 1000);
  store.close();
});

test("México y después Chile quedan en ese orden", async () => {
  const { orchestrator: engine, store } = orchestrator();
  const prepared = await engine.prepareInstruction("Necesito 300 contactos de México y después 200 de Chile");
  assert.deepEqual(prepared.campaign.config.countries, ["México"]);
  assert.equal(prepared.campaign.config.targetContacts, 300);
  assert.equal(prepared.queued, false);
  const campaigns = store.listCampaigns();
  assert.equal(campaigns.length, 2);
  assert.equal(campaigns[1]?.status, "queued");
  assert.deepEqual(campaigns[1]?.config.countries, ["Chile"]);
  assert.equal(campaigns[1]?.config.targetContacts, 200);
  const started = await engine.start(prepared.campaign.id);
  const events = store.listEvents(started.id).map((event) => event.message).join("\n");
  assert.match(events, /Add 25 to a list/);
  assert.match(events, /Create a new list/);
  assert.match(events, /México/);
  assert.match(events, /abre el enlace/);
  assert.doesNotMatch(events, /\d{2}\/\d{2}\/2026/);
  store.close();
});

const ARGENTINA_PAGE = `
- Page URL: https://www.linkedin.com/sales/search/people?page=1
- Page Title: Buscar | Sales Navigator
- generic: Recursos humanos, Argentina
- generic: (2 filtros)
- checkbox "Añadir Ana Pérez a la selección"
- generic: Página 1 de 100
`;

test("detener durante la lectura no la vuelve a dejar en curso", async () => {
  const store = CampaignStore.open(":memory:");
  let release: (value: { ok: true; observation: ReturnType<typeof parseSalesSearch> }) => void = () => {};
  const pending = new Promise<{ ok: true; observation: ReturnType<typeof parseSalesSearch> }>((resolve) => {
    release = resolve;
  });
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: () => pending,
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Argentina.");
  const starting = engine.start(prepared.campaign.id);
  for (let attempt = 0; attempt < 50 && store.getCampaign(prepared.campaign.id)?.status !== "running"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await engine.stop(prepared.campaign.id);
  release({ ok: true, observation: parseSalesSearch(ARGENTINA_PAGE) });
  const finished = await starting;
  assert.equal(finished.status, "stopped");
  assert.equal(store.getCampaign(prepared.campaign.id)?.status, "stopped");
  assert.equal(store.getCampaign(prepared.campaign.id)?.found, 0);
  store.close();
});

function argentinaPage(page: number, leads = true): string {
  return `
- Page URL: https://www.linkedin.com/sales/search/people?page=${page}
- Page Title: Buscar | Sales Navigator
- generic: Recursos humanos, Argentina
- generic: (2 filtros)
${leads ? '- checkbox "Añadir Ana Pérez a la selección"' : ""}
- generic: Página ${page} de 3
`;
}

test("después de pulsar Add lee la página siguiente y no cuenta importados", async () => {
  const store = CampaignStore.open(":memory:");
  const snapshots = [argentinaPage(1), argentinaPage(2)];
  let reads = 0;
  let turns = 0;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(snapshots[Math.min(reads++, snapshots.length - 1)] ?? argentinaPage(2)) }),
    prepareSearch: async () => ({ ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true }),
    nextPage: async () => {
      turns += 1;
      return { ok: true, turned: turns === 1 };
    },
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Argentina.");
  const started = await engine.start(prepared.campaign.id);
  assert.equal(reads, 2);
  assert.equal(turns, 2);
  assert.equal(started.found, 2);
  assert.equal(started.imported, 0);
  assert.equal(started.status, "partial");
  store.close();
});

test("si Add ya se pulsó, el siguiente paso cambia de página", async () => {
  const store = CampaignStore.open(":memory:");
  let reads = 0;
  let turns = 0;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(argentinaPage(turns === 0 ? 8 : 9)) }),
    prepareSearch: async () => {
      reads += 1;
      return { ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true };
    },
    nextPage: async () => {
      turns += 1;
      return { ok: true, turned: turns === 1 };
    },
  });
  const prepared = await engine.prepareInstruction("Necesito 80 contactos de Argentina.");
  await engine.transition(prepared.campaign.id, { type: "start" });
  await engine.transition(prepared.campaign.id, { type: "search_page", foundOnPage: 25, exhausted: false });
  const continued = await engine.continueAfterAdd(prepared.campaign.id);
  assert.equal(turns >= 1, true);
  assert.equal(continued.imported, 0);
  assert.ok(reads >= 1);
  store.close();
});

test("si Surfe sigue cargando no corta y vuelve a agregar", async () => {
  const store = CampaignStore.open(":memory:");
  let adds = 0;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(argentinaPage(4)) }),
    prepareSearch: async () => {
      adds += 1;
      if (adds === 1) {
        return { ok: true, detail: "Surfe sigue cargando. No volví a pulsar Add.", added: false };
      }
      return { ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true };
    },
    nextPage: async () => ({ ok: true, turned: false }),
  });
  const prepared = await engine.prepareInstruction("entrá y solo toca add");
  const started = await engine.start(prepared.campaign.id);
  assert.ok(adds >= 2);
  assert.equal(started.found, 1);
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /No hay más páginas/);
  store.close();
});

test("una página que todavía está cargando no cierra la campaña", async () => {
  const store = CampaignStore.open(":memory:");
  let reads = 0;
  const loading = `
- Page URL: https://www.linkedin.com/sales/search/people?page=17
- Page Title: Buscar | Sales Navigator
- generic: Cargando
`;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({
      ok: true,
      observation: parseSalesSearch(reads++ < 2 ? loading : argentinaPage(17).replace("de 3", "de 100")),
    }),
    prepareSearch: async () => ({ ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true }),
    nextPage: async () => ({ ok: true, turned: false }),
  });
  const prepared = await engine.prepareInstruction("entrá y solo toca add");
  const started = await engine.start(prepared.campaign.id);
  assert.ok(reads >= 3);
  assert.equal(started.found, 1);
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /No hay más páginas/);
  store.close();
});

test("una página que todavía no muestra contactos no cierra la campaña", async () => {
  const store = CampaignStore.open(":memory:");
  let reads = 0;
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({
      ok: true,
      observation: parseSalesSearch(reads++ === 0 ? argentinaPage(2, false) : argentinaPage(2)),
    }),
    prepareSearch: async () => ({ ok: true, detail: "Marqué la selección y pulsé Add 25.", added: true }),
    nextPage: async () => ({ ok: true, turned: false }),
  });
  const prepared = await engine.prepareInstruction("Necesito 10 contactos de Argentina.");
  const started = await engine.start(prepared.campaign.id);
  assert.ok(reads >= 2);
  assert.equal(started.found, 1);
  assert.equal(started.imported, 0);
  assert.match(started.report ?? "", /No hay más páginas/);
  store.close();
});

test("cancelar suelta la búsqueda en curso y las que quedaron en cola", async () => {
  const store = CampaignStore.open(":memory:");
  const engine = new Orchestrator(store, {
    canSearch: async () => ({ ok: true, reason: "extensión lista" }),
    readSearch: async () => ({ ok: true, observation: parseSalesSearch(ARGENTINA_PAGE) }),
  });
  const first = await engine.prepareInstruction("Necesito 10 contactos de Argentina.");
  const started = await engine.start(first.campaign.id);
  assert.equal(started.status, "running");
  const second = await engine.prepareInstruction("Necesito 10 contactos de Chile.");
  assert.equal(second.queued, true);
  const result = await engine.cancelSearches();
  assert.equal(result.stopped, 2);
  assert.ok(store.listCampaigns().every((campaign) => campaign.status === "stopped"));
  store.close();
});

test("la configuración editada queda guardada", () => {
  const { orchestrator: engine, store } = orchestrator();
  const saved = engine.updateDefaults({ targetContacts: 80, countries: ["Chile"], priorityCountry: "Chile" });
  assert.equal(saved.targetContacts, 80);
  assert.deepEqual(saved.countries, ["Chile"]);
  assert.equal(store.getDefaults().targetContacts, 80);
  store.close();
});
