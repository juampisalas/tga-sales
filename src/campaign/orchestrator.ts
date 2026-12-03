import { randomUUID } from "node:crypto";
import {
  COUNTRY_LABELS,
  cloneDefaults,
  type CountryLabel,
  type DefaultConfig,
} from "../config/defaults.ts";
import { fold, interpretDefault, interpretInstruction, splitRequests } from "../interpreter/prompt-interpreter.ts";
import { salesNavigatorQuery } from "../interpreter/sales-navigator.ts";
import { searchFitsCampaign, type SalesSearchRead } from "../navigator/search-snapshot.ts";
import { reduceCampaign } from "./machine.ts";
import { executionPlan } from "./plans.ts";
import { CampaignStore } from "./store.ts";
import { isTerminal, type Campaign, type CampaignEvent } from "./types.ts";

export type SavedSearchProfile = {
  countries: string[];
  industries: string[];
  roles: string[];
  minEmployees: number;
};

export type LiveSearch =
  | { ok: true; observation: SalesSearchRead }
  | { ok: false; reason: string };

export type BrowserGate = {
  canSearch(): Promise<{ ok: boolean; reason: string }>;
  readSearch?(): Promise<LiveSearch>;
  openSearch?(url: string): Promise<LiveSearch>;
  searchLink?(instruction: string, profile: SavedSearchProfile): Promise<{ url: string } | { error: string }>;
  prepareSearch?(roles: string[]): Promise<{ ok: true; detail: string; added?: boolean } | { ok: false; reason: string }>;
  nextPage?(): Promise<{ ok: true; turned: boolean } | { ok: false; reason: string }>;
};

export class Orchestrator {
  private readonly store: CampaignStore;
  private readonly gate: BrowserGate;

  constructor(store: CampaignStore, gate: BrowserGate) {
    this.store = store;
    this.gate = gate;
  }

  snapshot() {
    return {
      defaults: this.store.getDefaults(),
      campaigns: this.store.listCampaigns(),
      templates: this.store.listTemplates(),
      events: Object.fromEntries(
        this.store.listCampaigns().map((campaign) => [campaign.id, this.store.listEvents(campaign.id)]),
      ),
    };
  }

  updateDefaults(input: Partial<DefaultConfig>): DefaultConfig {
    const current = this.store.getDefaults();
    const countries = normalizeCountries(input.countries ?? current.countries);
    const requestedPriority = input.priorityCountry ?? current.priorityCountry;
    const priority = COUNTRY_LABELS.find((label) => fold(label) === fold(requestedPriority));
    const next = cloneDefaults({ ...current, ...input, countries, priorityCountry: priority ?? countries[0] ?? current.priorityCountry });
    if (!next.countries.includes(next.priorityCountry)) {
      const fallback = next.countries[0];
      if (!fallback) {
        throw new Error("La configuración necesita al menos un país.");
      }
      next.priorityCountry = fallback;
    }
    if (!Number.isInteger(next.minEmployees) || next.minEmployees < 1) {
      throw new Error("El tamaño mínimo tiene que ser un entero mayor a cero.");
    }
    if (!Number.isInteger(next.targetContacts) || next.targetContacts < 1) {
      throw new Error("La cantidad objetivo tiene que ser un entero mayor a cero.");
    }
    next.maxBatch = Math.min(25, Math.max(1, next.maxBatch));
    next.source = "LinkedIn Sales Navigator";
    next.importTool = "Surfe";
    next.crm = "HubSpot";
    return this.store.saveDefaults(next);
  }

  async prepareInstruction(instruction: string): Promise<{ campaign: Campaign; queued: boolean }> {
    const requests = splitRequests(instruction);
    let first: { campaign: Campaign; queued: boolean } | null = null;
    for (let index = 0; index < requests.length; index += 1) {
      const part = requests[index] ?? instruction;
      const interpreted = interpretInstruction(part, this.store.getDefaults());
      if (addOnly(part)) {
        interpreted.config.countries = [];
        interpreted.config.roles = [];
        interpreted.config.industries = [];
        interpreted.config.warnings = [
          ...interpreted.config.warnings,
          "No busca por país ni cambia filtros. Solo pulsa Add en la pestaña abierta.",
        ];
        interpreted.config.salesNavigator = salesNavigatorQuery(interpreted.config);
      } else if (keepsOpenSearch(part)) {
        keepPreviousSearch(interpreted, this.store.listCampaigns());
        interpreted.config.warnings = [
          ...interpreted.config.warnings,
          "Sigue en la pestaña abierta. No abre otra página de Sales Navigator.",
        ];
      } else if (this.gate.searchLink) {
        const defaults = this.store.getDefaults();
        const namedIndustries = interpreted.config.explicitFields.includes("industries");
        const linked = await this.gate.searchLink(part, {
          countries: interpreted.config.countries,
          industries: namedIndustries ? interpreted.config.industries : defaults.industries,
          roles: interpreted.config.roles,
          minEmployees: interpreted.config.minEmployees,
        });
        if ("url" in linked) {
          interpreted.config.salesNavigator = {
            ...interpreted.config.salesNavigator,
            url: linked.url,
            notes: [...interpreted.config.salesNavigator.notes, "Este enlace usa el perfil guardado, incluido el tamaño de empresa, y lo que el pedido cambia."],
          };
        } else {
          interpreted.config.warnings = [...interpreted.config.warnings, linked.error];
        }
      }
      if (index > 0) {
        interpreted.queueAfterCurrent = true;
      }
      const inserted = await this.insertCampaign(part, interpreted);
      first ??= inserted;
    }
    if (!first) {
      throw new Error("La instrucción está vacía.");
    }
    return first;
  }

  async prepareDefault(): Promise<{ campaign: Campaign; queued: boolean }> {
    const interpreted = interpretDefault(this.store.getDefaults());
    return this.insertCampaign("Configuración predeterminada de TGA", interpreted);
  }

  updateFilters(id: string, patch: {
    countries?: string[];
    industries?: string[];
    roles?: string[];
    minEmployees?: number;
    targetContacts?: number;
    maxBatch?: number;
  }): Campaign {
    const campaign = this.require(id);
    if (campaign.status !== "filters_ready" && campaign.status !== "queued") {
      throw new Error("Los filtros solo se editan antes de iniciar.");
    }
    if (patch.countries) {
      campaign.config.countries = normalizeCountries(patch.countries);
    }
    if (patch.industries) {
      campaign.config.industries = patch.industries.map((item) => item.trim()).filter(Boolean);
    }
    if (patch.roles) {
      campaign.config.roles = patch.roles.map((item) => item.trim()).filter(Boolean);
    }
    if (patch.minEmployees !== undefined) {
      campaign.config.minEmployees = patch.minEmployees;
    }
    if (patch.targetContacts !== undefined) {
      campaign.config.targetContacts = patch.targetContacts;
    }
    if (patch.maxBatch !== undefined) {
      campaign.config.maxBatch = Math.min(25, Math.max(1, patch.maxBatch));
    }
    if (campaign.config.countries.length === 0) {
      throw new Error("La campaña necesita al menos un país.");
    }
    if (!campaign.config.countries.includes(campaign.config.priorityCountry)) {
      const fallback = campaign.config.countries[0];
      if (!fallback) {
        throw new Error("La campaña necesita al menos un país.");
      }
      campaign.config.priorityCountry = fallback;
    }
    campaign.config.salesNavigator = salesNavigatorQuery(campaign.config);
    this.persist(campaign);
    return campaign;
  }

  async start(id: string): Promise<Campaign> {
    const current = this.require(id);
    if (current.config.countries.length === 0 && !addOnly(current.instruction)) {
      throw new Error("La campaña no tiene países. Corregí los filtros antes de iniciar.");
    }
    await this.transition(id, { type: "start" });
    const lines = executionPlan(this.require(id).config);
    if (keepsOpenSearch(current.instruction) || addOnly(current.instruction)) {
      lines[0] = "Navigator: sigue en la pestaña abierta. No abre otra página de Sales Navigator.";
    }
    for (const line of lines) {
      this.store.addEvent(id, line, now());
    }
    const gate = await this.gate.canSearch();
    const haltedBeforeRead = this.halted(id);
    if (haltedBeforeRead) {
      return haltedBeforeRead;
    }
    if (!gate.ok || (!this.gate.openSearch && !this.gate.readSearch)) {
      return this.transition(id, { type: "navigator_blocked", reason: gate.reason });
    }
    const opened = await this.openPreparedSearch(id);
    if (opened) {
      return opened;
    }
    return this.recordOpenSearch(id);
  }

  private async openPreparedSearch(id: string): Promise<Campaign | null> {
    const campaign = this.require(id);
    if (!this.gate.openSearch || addOnly(campaign.instruction) || keepsOpenSearch(campaign.instruction)) {
      return null;
    }
    const opened = await this.gate.openSearch(campaign.config.salesNavigator.url);
    if (this.halted(id)) {
      return this.require(id);
    }
    if (!opened.ok) {
      return this.transition(id, { type: "navigator_blocked", reason: opened.reason });
    }
    return null;
  }

  continueAfterAdd(id: string): Promise<Campaign> {
    const current = this.require(id);
    if (current.status !== "running" || (current.step !== "select" && current.step !== "search")) {
      return Promise.resolve(current);
    }
    return this.recordOpenSearch(id);
  }

  private loadPage(url: string): Promise<LiveSearch | undefined> {
    if (this.gate.readSearch) {
      return this.gate.readSearch();
    }
    if (this.gate.openSearch) {
      return this.gate.openSearch(url);
    }
    return Promise.resolve(undefined);
  }

  private async recordOpenSearch(id: string): Promise<Campaign> {
    let seenPage: number | null = null;
    let pendingTurn = this.require(id).step === "select";
    for (;;) {
      if (this.halted(id)) {
        return this.require(id);
      }
      const campaign = this.require(id);
      if (campaign.step === "select") {
        if (!/pulsé/.test(campaign.report ?? "") && this.gate.prepareSearch) {
          const acted = await this.gate.prepareSearch(campaign.config.roles);
          if (this.halted(id)) {
            return this.require(id);
          }
          if (!acted.ok) {
            await this.transition(id, { type: "navigator_blocked", reason: acted.reason });
            return this.require(id);
          }
          const clicked = acted.added ?? /pulsé/.test(acted.detail);
          if (!clicked) {
            if (/sigue cargando/.test(acted.detail)) {
              continue;
            }
            return this.require(id);
          }
          const current = this.require(id);
          current.report = acted.detail;
          current.updatedAt = now();
          this.persist(current);
          this.store.addEvent(id, acted.detail, current.updatedAt);
          pendingTurn = true;
        }
        if (!pendingTurn || !this.gate.nextPage) {
          return campaign;
        }
        const turned = await this.turnPage(id);
        pendingTurn = false;
        if (!turned) {
          return this.require(id);
        }
        continue;
      }
      if (campaign.step !== "search") {
        return campaign;
      }
      const outcome = await this.readOnePage(id, seenPage);
      if (outcome === "stop") {
        return this.require(id);
      }
      if (outcome === "retry") {
        continue;
      }
      if (outcome === "again") {
        await this.transition(id, { type: "page_unchanged" });
        pendingTurn = true;
        continue;
      }
      seenPage = outcome.page;
      pendingTurn = outcome.added;
    }
    return this.require(id);
  }

  private async turnPage(id: string): Promise<boolean> {
    if (!this.gate.nextPage) {
      return false;
    }
    const result = await this.gate.nextPage();
    if (this.halted(id)) {
      return false;
    }
    if (!result.ok) {
      await this.transition(id, { type: "navigator_blocked", reason: result.reason });
      return false;
    }
    const next = await this.transition(id, { type: "page_turned", exhausted: !result.turned });
    if (!result.turned) {
      next.report = `No hay más páginas. Encontrados: ${next.found}. Importados verificados: ${next.imported}. Omitidos: ${next.skipped}.`;
      this.persist(next);
      return false;
    }
    return this.require(id).step === "search";
  }

  private async readOnePage(id: string, seenPage: number | null): Promise<"stop" | "retry" | "again" | { page: number | null; added: boolean }> {
    const campaign = this.require(id);
    let read = await this.loadPage(campaign.config.salesNavigator.url);
    for (let attempt = 0; attempt < 10 && read?.ok && pageIsLoading(read.observation); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (this.halted(id)) {
        return "stop";
      }
      read = await this.loadPage(campaign.config.salesNavigator.url);
    }
    if (read?.ok && pageIsLoading(read.observation)) {
      return "retry";
    }
    const haltedAfterRead = this.halted(id);
    if (haltedAfterRead) {
      return "stop";
    }
    if (!read) {
      await this.transition(id, { type: "navigator_blocked", reason: "No hay una pestaña de Sales Navigator para leer." });
      return "stop";
    }
    if (!read.ok) {
      await this.transition(id, { type: "navigator_blocked", reason: read.reason });
      return "stop";
    }
    if (seenPage !== null && read.observation.page !== null && read.observation.page === seenPage) {
      return "again";
    }
    const decision = searchFitsCampaign(
      read.observation,
      addOnly(campaign.instruction) ? read.observation.pageCountries : campaign.config.countries,
    );
    if (read.observation.kind === "security" || read.observation.kind === "login") {
      const blocked = await this.transition(id, { type: "security" });
      blocked.report = `${decision.text} Encontrados: ${blocked.found}. Importados verificados: ${blocked.imported}. Omitidos: ${blocked.skipped}.`;
      this.persist(blocked);
      return "stop";
    }
    if (addOnly(campaign.instruction)) {
      if (read.observation.kind !== "search") {
        await this.transition(id, { type: "navigator_blocked", reason: decision.text });
        return "stop";
      }
    } else if (!decision.fits) {
      await this.transition(id, { type: "navigator_blocked", reason: decision.text });
      return "stop";
    }
    let actionDetail = "";
    let added = false;
    if (this.gate.prepareSearch) {
      const acted = await this.gate.prepareSearch(campaign.config.roles);
      const haltedAfterAction = this.halted(id);
      if (haltedAfterAction) {
        return "stop";
      }
      if (!acted.ok) {
        await this.transition(id, { type: "navigator_blocked", reason: acted.reason });
        return "stop";
      }
      actionDetail = acted.detail;
      added = acted.added ?? /pulsé/.test(acted.detail);
      if (!added && /sigue cargando/.test(acted.detail)) {
        return "retry";
      }
    }
    const haltedBeforePage = this.halted(id);
    if (haltedBeforePage) {
      return "stop";
    }
    const seen = await this.transition(id, {
      type: "search_page",
      foundOnPage: read.observation.visibleLeads,
      exhausted: pageIsLastEmpty(read.observation),
    });
    if (seen.status === "running") {
      const reading = actionDetail
        ? decision.text.replace(/Surfe está visible\. No se pulsó\.|Surfe no aparece en la página\./, actionDetail)
        : decision.text;
      seen.report = `${reading} Encontrados: ${seen.found}. Importados verificados: ${seen.imported}. Omitidos: ${seen.skipped}.`;
      this.persist(seen);
      this.store.addEvent(id, seen.report, now());
    }
    if (seen.status !== "running" || !added) {
      return "stop";
    }
    return { page: read.observation.page, added: true };
  }

  pause(id: string): Promise<Campaign> {
    return this.transition(id, { type: "pause" });
  }

  resume(id: string): Promise<Campaign> {
    return this.transition(id, { type: "resume" });
  }

  stop(id: string): Promise<Campaign> {
    return this.transition(id, { type: "stop" });
  }

  private halted(id: string): Campaign | null {
    const current = this.require(id);
    return isTerminal(current.status) ? current : null;
  }

  async cancelSearches(): Promise<{ stopped: number }> {
    let stopped = 0;
    for (;;) {
      const open = this.store.listCampaigns().find((campaign) =>
        campaign.status === "running" || campaign.status === "paused" || campaign.status === "queued" || campaign.status === "filters_ready"
      );
      if (!open || stopped > 40) {
        break;
      }
      await this.stop(open.id);
      stopped += 1;
    }
    return { stopped };
  }

  async transition(id: string, event: CampaignEvent): Promise<Campaign> {
    const campaign = this.require(id);
    const next = reduceCampaign(campaign, event);
    next.updatedAt = now();
    this.persist(next);
    this.store.addEvent(id, eventMessage(event, next), next.updatedAt);
    if (isTerminal(next.status)) {
      await this.promoteQueue();
    }
    return this.require(id);
  }

  saveTemplate(campaignId: string): { id: string; name: string; instruction: string; approved: boolean } {
    const campaign = this.require(campaignId);
    const template = {
      id: randomUUID(),
      name: campaign.instruction.slice(0, 80),
      instruction: campaign.instruction,
      approved: false,
      createdAt: now(),
    };
    this.store.saveTemplate(template);
    return template;
  }

  approveTemplate(id: string): void {
    this.store.approveTemplate(id);
  }

  private async insertCampaign(instruction: string, interpreted: ReturnType<typeof interpretInstruction>): Promise<{ campaign: Campaign; queued: boolean }> {
    const approved = this.store.listTemplates().some((template) => template.approved && fold(template.instruction) === fold(instruction));
    const wait = this.shouldQueue(interpreted.queueAfterCurrent);
    const timestamp = now();
    const campaign: Campaign = {
      id: randomUUID(),
      instruction,
      mode: interpreted.mode,
      status: wait ? "queued" : "filters_ready",
      step: "await_start",
      config: interpreted.config,
      found: 0,
      imported: 0,
      skipped: 0,
      pendingImport: 0,
      errors: [],
      schedule: interpreted.schedule,
      queueAfterCurrent: interpreted.queueAfterCurrent,
      report: null,
      blockedReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.persist(campaign);
    this.store.addEvent(campaign.id, wait
      ? "Quedó en la cola. Los filtros se confirman cuando la campaña anterior termina, salvo que la plantilla ya esté aprobada."
      : "Filtros listos. La búsqueda no empieza hasta Iniciar.", timestamp);
    if (!wait && approved) {
      this.store.addEvent(campaign.id, "La plantilla está aprobada: la ejecución empieza sin otro clic.", now());
      return { campaign: await this.start(campaign.id), queued: false };
    }
    return { campaign: this.require(campaign.id), queued: wait };
  }

  private shouldQueue(queueAfterCurrent: boolean): boolean {
    const campaigns = this.store.listCampaigns();
    const active = campaigns.some((campaign) => campaign.status === "running" || campaign.status === "paused");
    if (active) {
      return true;
    }
    if (!queueAfterCurrent) {
      return false;
    }
    return campaigns.some((campaign) => !isTerminal(campaign.status));
  }

  private async promoteQueue(): Promise<void> {
    const campaigns = this.store.listCampaigns();
    if (campaigns.some((campaign) => campaign.status === "running" || campaign.status === "paused" || campaign.status === "filters_ready")) {
      return;
    }
    const next = campaigns.find((campaign) => campaign.status === "queued");
    if (!next) {
      return;
    }
    const approved = this.store.listTemplates().some((template) => template.approved && fold(template.instruction) === fold(next.instruction));
    next.status = "filters_ready";
    next.updatedAt = now();
    this.persist(next);
    this.store.addEvent(next.id, "La campaña anterior terminó. Estos son los filtros.", next.updatedAt);
    if (approved) {
      this.store.addEvent(next.id, "La plantilla está aprobada: la ejecución empieza sin otro clic.", now());
      await this.start(next.id);
    }
  }

  private persist(campaign: Campaign): void {
    this.store.saveCampaign(campaign);
  }

  private require(id: string): Campaign {
    const campaign = this.store.getCampaign(id);
    if (!campaign) {
      throw new Error("No existe esa campaña.");
    }
    return campaign;
  }
}

function normalizeCountries(values: string[]): CountryLabel[] {
  const labels: CountryLabel[] = [];
  for (const value of values) {
    const found = COUNTRY_LABELS.find((label) => fold(label) === fold(value));
    if (!found) {
      throw new Error(`País no disponible en la configuración: ${value}`);
    }
    if (!labels.includes(found)) {
      labels.push(found);
    }
  }
  return labels;
}

function addOnly(instruction: string): boolean {
  const folded = fold(instruction);
  return /\bsolo (?:toca |tocalo |agrega |agregar |pulsa |hace )?add\b/.test(folded)
    || /\bsin buscar\b/.test(folded)
    || /\bno busques\b/.test(folded);
}

function keepsOpenSearch(instruction: string): boolean {
  const folded = fold(instruction);
  return /\b(segui|seguir|continua|continuar|no cambies|sin cambiar)\b/.test(folded);
}

function keepPreviousSearch(interpreted: ReturnType<typeof interpretInstruction>, campaigns: Campaign[]): void {
  const previous = [...campaigns].reverse().find((campaign) => campaign.config.countries.length > 0 && !keepsOpenSearch(campaign.instruction));
  if (!previous) {
    return;
  }
  interpreted.config.countries = [...previous.config.countries];
  interpreted.config.priorityCountry = previous.config.priorityCountry;
  interpreted.config.roles = [];
  interpreted.config.industries = [];
  interpreted.config.minEmployees = previous.config.minEmployees;
  interpreted.config.targetContacts = previous.config.targetContacts;
  interpreted.config.salesNavigator = salesNavigatorQuery(interpreted.config);
}

function pageIsLoading(read: { visibleLeads: number; page: number | null; pageCount: number | null }): boolean {
  return read.visibleLeads === 0 && !pageIsLastEmpty(read);
}

function pageIsLastEmpty(read: { visibleLeads: number; page: number | null; pageCount: number | null }): boolean {
  return read.visibleLeads === 0 && read.page !== null && read.pageCount !== null && read.page >= read.pageCount;
}

function now(): string {
  return new Date().toISOString();
}

function eventMessage(event: CampaignEvent, campaign: Campaign): string {
  switch (event.type) {
    case "start":
      return "Ejecución iniciada. Todavía no hay importaciones.";
    case "pause":
      return "Campaña en pausa.";
    case "resume":
      return "Campaña reanudada.";
    case "stop":
      return campaign.report ?? "Campaña detenida.";
    case "security":
      return campaign.blockedReason ?? "Detenida por una verificación de seguridad.";
    case "navigator_blocked":
      return event.reason;
    case "search_page":
      return `Página registrada: ${event.foundOnPage} encontrados.`;
    case "batch_selected":
      return `Lote seleccionado: ${event.count}. Surfe todavía no se pulsó.`;
    case "surfe_loaded":
      return event.done
        ? `Surfe terminó de cargar ${event.loaded}. ${event.evidence}`
        : event.evidence;
    case "import_observation":
      return event.evidence
        ? `Surfe reportó ${event.outcome} con evidencia. Pendiente de HubSpot: ${event.count}.`
        : "Observación de Surfe sin evidencia. No se avanzó.";
    case "hubspot_check":
      return event.evidence
        ? `HubSpot verificó ${event.created} nuevos y ${event.duplicates} duplicados.`
        : "HubSpot sin evidencia. No se avanzó.";
    case "duplicate_seen":
      return `${event.count} duplicados omitidos. No se contaron como nuevos.`;
    case "next_page":
      return event.exhausted ? "No hay más páginas." : "Siguiente página.";
    case "page_turned":
      return event.exhausted ? "No hay más páginas." : "Siguiente página.";
    case "page_unchanged":
      return "La página no cambió. Vuelvo a pasar.";
    default:
      return "Evento registrado.";
  }
}
