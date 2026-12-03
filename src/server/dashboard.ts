import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DefaultConfig } from "../config/defaults.ts";
import { loadEnvFile, projectEnvPath, saveApiKeys } from "../config/load-env.ts";
import { probeCredentials, type CredentialLinks } from "../config/probe-credentials.ts";
import { stepFloor, idleProspecting, surfeHandoffLogPath, type StepPost } from "../dashboard/step-floor.ts";
import { runProspecting } from "../prospecting/run.ts";
import { exchangeGoogleCode, googleConnectUrl, googleProspectingSheet, rememberGoogleRefreshToken, type ProspectingSheet } from "../prospecting/google-sheet.ts";
import { armMailDrafts, type MailDraft } from "../mail/hubspot-mail.ts";
import { readMailChat, type MailOrder } from "../mail/order.ts";
import { parseMailRules, type MailRules } from "../mail/rules.ts";
import { formatSpend, readSpendFile, summarizeSpend } from "../mail/spend.ts";
import { parsePeople, SEARCH_COUNTRIES, searchHint, WEEKLY_CAP, type Person } from "../prospecting/people.ts";
import { Orchestrator, type BrowserGate } from "../campaign/orchestrator.ts";
import { CampaignStore } from "../campaign/store.ts";

const extensionPagePath = join(dirname(fileURLToPath(import.meta.url)), "..", "dashboard", "public", "extension.html");
const htmlPath = join(dirname(fileURLToPath(import.meta.url)), "..", "dashboard", "public", "index.html");
const rulesPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "mail-rules.md");
const spendPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "openai-spend.jsonl");

export type Dashboard = {
  server: Server;
  orchestrator: Orchestrator;
  store: CampaignStore;
};

export function createDashboard(
  store: CampaignStore,
  gate: BrowserGate,
  checkAccess: BrowserGate["canSearch"] = () => gate.canSearch(),
  credentials: {
    path: string;
    env: NodeJS.ProcessEnv;
    probe?: (env: NodeJS.ProcessEnv) => Promise<CredentialLinks>;
    onChange?: () => void;
  } = { path: projectEnvPath, env: process.env },
  prospectingRun: (hint?: string) => Promise<string> = runProspecting,
  prospectingSheet: ProspectingSheet = googleProspectingSheet(credentials.env),
  armMail: (order: MailOrder, rules: MailRules) => Promise<{ ok: boolean; report: string; drafts: MailDraft[]; withoutCountry: number }> = (order, rules) => armMailDrafts({
    order,
    rules,
    token: credentials.env.HUBSPOT_ACCESS_TOKEN ?? "",
    openAiKey: credentials.env.OPENAI_API_KEY ?? "",
    spendPath,
  }),
): Dashboard {
  const probe = credentials.probe ?? ((env: NodeJS.ProcessEnv) => probeCredentials(env));
  let prospecting = idleProspecting();
  let prospectingReport = "";
  let prospectingRows: Person[] = [];
  let mailView: MailPanel = { state: "idle", reading: "", report: "", drafts: [], withoutCountry: 0 };
  let googleState = "";
  const orchestrator = new Orchestrator(store, gate);
  const clients = new Set<ServerResponse>();
  const notify = () => {
    const payload = `data: ${JSON.stringify({ type: "update" })}\n\n`;
    for (const client of clients) {
      client.write(payload);
    }
  };

  async function finishMail(order: MailOrder, rules: MailRules): Promise<void> {
    try {
      const result = await armMail(order, rules);
      mailView = {
        state: result.ok ? "done" : "stuck",
        reading: order.reading,
        report: result.report,
        drafts: result.drafts,
        withoutCountry: result.withoutCountry,
      };
    } catch (error) {
      mailView = {
        state: "stuck",
        reading: order.reading,
        report: error instanceof Error ? error.message : "El armado no terminó.",
        drafts: [],
        withoutCountry: 0,
      };
    }
    notify();
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const access = await checkAccess();
      res.setHeader("cache-control", "no-store");
      if (req.method === "GET" && url.pathname === "/api/extension") {
        return sendJson(res, 200, { ok: access.ok });
      }
      if (req.method === "GET" && url.pathname === "/api/credentials") {
        return sendJson(res, 200, await probe(credentials.env));
      }
      if (req.method === "POST" && url.pathname === "/api/credentials") {
        const posted = await readBody(req);
        saveApiKeys(credentials.path, {
          openaiApiKey: optionalSecret(posted, "openaiApiKey"),
          hubspotAccessToken: optionalSecret(posted, "hubspotAccessToken"),
        }, credentials.env);
        return sendJson(res, 200, await probe(credentials.env));
      }
      if (req.method === "GET" && url.pathname === "/api/google/callback") {
        if (!googleState || url.searchParams.get("state") !== googleState) {
          return sendJson(res, 400, { error: "La conexión con Google no coincide." });
        }
        googleState = "";
        const code = url.searchParams.get("code") ?? "";
        if (!code) {
          return sendJson(res, 400, { error: "Google no devolvió el permiso." });
        }
        const refreshToken = await exchangeGoogleCode(credentials.env, code);
        rememberGoogleRefreshToken(credentials.path, refreshToken, credentials.env);
        res.writeHead(302, { location: "/" });
        res.end();
        return;
      }
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(access.ok ? htmlPath : extensionPagePath));
        return;
      }
      if (!access.ok) {
        return sendJson(res, 403, { error: "Instalá la extensión de Playwright en Chrome para entrar.", code: "PLAYWRIGHT_EXTENSION_REQUIRED" });
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write("data: {\"type\":\"ready\"}\n\n");
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        return sendJson(res, 200, orchestrator.snapshot());
      }
      if (req.method === "GET" && url.pathname === "/api/steps") {
        let log = "";
        try {
          log = readFileSync(surfeHandoffLogPath, "utf8");
        } catch {
          log = "";
        }
        return sendJson(res, 200, { ...stepFloor(log), prospecting: await prospectingView(), mail: mailView, spend: spendPayload() });
      }
      if (req.method === "GET" && url.pathname === "/api/google/connect") {
        loadEnvFile(credentials.path, credentials.env);
        googleState = randomBytes(16).toString("hex");
        const authUrl = googleConnectUrl(credentials.env, googleState);
        if (!authUrl) {
          return sendJson(res, 400, { error: "Falta GOOGLE_SHEETS_CLIENT_ID en esta máquina." });
        }
        return sendJson(res, 200, { url: authUrl });
      }
      if (req.method === "GET" && url.pathname === "/api/prospecting/sheet") {
        const csv = await prospectingSheet.exportWeekCsv();
        if (!csv) {
          return sendJson(res, 404, { error: "Todavía no hay una planilla." });
        }
        res.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": "attachment; filename=\"semana.csv\"",
        });
        res.end(csv);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prospecting/start") {
        if (prospecting.state !== "working") {
          const snap = await prospectingSheet.snapshot();
          if (!snap.connected) {
            return sendJson(res, 409, { error: "Conectá Google para guardar en la planilla." });
          }
          if (snap.weekCount >= WEEKLY_CAP) {
            prospectingReport = `${snap.weekLabel} ya tiene 200 contactos.`;
            prospecting = { ...idleProspecting(), state: "done", doing: "Esta semana ya está llena." };
            return sendJson(res, 200, await prospectingView());
          }
          prospecting = { ...idleProspecting(), state: "working", doing: "Busca perfiles senior con LinkedIn público." };
          void finishProspecting();
        }
        return sendJson(res, 200, await prospectingView());
      }
      const body = await readBody(req);
      if (req.method === "POST" && url.pathname === "/api/mail/plan") {
        try {
          const order = readMailChat(stringField(body, "chat"), loadRules());
          mailView = { ...mailView, reading: order.reading };
          return sendJson(res, 200, order);
        } catch (error) {
          return sendJson(res, 400, { error: error instanceof Error ? error.message : "No pude leer las reglas." });
        }
      }
      if (req.method === "POST" && url.pathname === "/api/mail/start") {
        if (mailView.state === "working") {
          return sendJson(res, 200, mailView);
        }
        let order: MailOrder;
        let rules: MailRules;
        try {
          rules = loadRules();
          order = readMailChat(stringField(body, "chat"), rules);
        } catch (error) {
          return sendJson(res, 400, { error: error instanceof Error ? error.message : "No pude leer las reglas." });
        }
        loadEnvFile(credentials.path, credentials.env);
        mailView = { state: "working", reading: order.reading, report: order.reading, drafts: [], withoutCountry: 0 };
        void finishMail(order, rules);
        return sendJson(res, 200, mailView);
      }
      const campaignId = url.pathname.match(/^\/api\/campaigns\/([^/]+)\/(start|pause|resume|stop|filters|template)$/);
      if (req.method === "POST" && url.pathname === "/api/cancel") {
        const result = await orchestrator.cancelSearches();
        notify();
        return sendJson(res, 200, result);
      }
      if (req.method === "POST" && url.pathname === "/api/interpret") {
        const instruction = stringField(body, "instruction");
        const result = await orchestrator.prepareInstruction(instruction);
        notify();
        return sendJson(res, 200, result);
      }
      if (req.method === "POST" && url.pathname === "/api/default") {
        const result = await orchestrator.prepareDefault();
        notify();
        return sendJson(res, 200, result);
      }
      if (req.method === "POST" && url.pathname === "/api/defaults") {
        const saved = orchestrator.updateDefaults(body as Partial<DefaultConfig>);
        notify();
        return sendJson(res, 200, saved);
      }
      if (req.method === "POST" && campaignId?.[2] === "start") {
        const campaign = await orchestrator.start(decodeURIComponent(campaignId[1] ?? ""));
        notify();
        return sendJson(res, 200, campaign);
      }
      if (req.method === "POST" && campaignId?.[2] === "pause") {
        const campaign = await orchestrator.pause(decodeURIComponent(campaignId[1] ?? ""));
        notify();
        return sendJson(res, 200, campaign);
      }
      if (req.method === "POST" && campaignId?.[2] === "resume") {
        const campaign = await orchestrator.resume(decodeURIComponent(campaignId[1] ?? ""));
        notify();
        return sendJson(res, 200, campaign);
      }
      if (req.method === "POST" && campaignId?.[2] === "stop") {
        const campaign = await orchestrator.stop(decodeURIComponent(campaignId[1] ?? ""));
        notify();
        return sendJson(res, 200, campaign);
      }
      if (req.method === "POST" && campaignId?.[2] === "filters") {
        const campaign = orchestrator.updateFilters(decodeURIComponent(campaignId[1] ?? ""), {
          countries: arrayField(body, "countries"),
          industries: arrayField(body, "industries"),
          roles: arrayField(body, "roles"),
          minEmployees: numberField(body, "minEmployees"),
          targetContacts: numberField(body, "targetContacts"),
          maxBatch: numberField(body, "maxBatch"),
        });
        notify();
        return sendJson(res, 200, campaign);
      }
      if (req.method === "POST" && campaignId?.[2] === "template") {
        const template = orchestrator.saveTemplate(decodeURIComponent(campaignId[1] ?? ""));
        notify();
        return sendJson(res, 200, template);
      }
      const templateApprove = url.pathname.match(/^\/api\/templates\/([^/]+)\/approve$/);
      if (req.method === "POST" && templateApprove?.[1]) {
        orchestrator.approveTemplate(decodeURIComponent(templateApprove[1]));
        notify();
        return sendJson(res, 200, { ok: true });
      }
      sendJson(res, 404, { error: "Ruta no encontrada." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Error inesperado.";
      sendJson(res, 400, { error: message });
    }
  });
  async function finishProspecting(): Promise<void> {
    try {
      const snap = await prospectingSheet.snapshot();
      let weekCount = snap.weekCount;
      const known = new Set(await prospectingSheet.knownLinkedIns?.() ?? []);
      let misses = 0;
      let lastOutput = "";
      while (weekCount < WEEKLY_CAP && misses < SEARCH_COUNTRIES.length) {
        for (const country of SEARCH_COUNTRIES) {
          if (weekCount >= WEEKLY_CAP || misses >= SEARCH_COUNTRIES.length) {
            break;
          }
          prospectingReport = `Buscando en ${country}. Esta semana van ${weekCount} de 200.`;
          prospecting = { ...idleProspecting(), state: "working", doing: `Buscando en ${country}.` };
          notify();
          const output = (await prospectingRun(searchHint(country, [...known]))).trim();
          lastOutput = output;
          const people = parsePeople(output).filter((person) => !known.has(person.linkedin));
          if (people.length === 0) {
            misses += 1;
            continue;
          }
          try {
            const saved = await prospectingSheet.save(people);
            for (const person of saved.saved) {
              known.add(person.linkedin);
            }
            weekCount = saved.weekCount;
            if (saved.saved.length > 0) {
              prospectingRows = saved.saved;
            }
            misses = saved.added > 0 ? 0 : misses + 1;
          } catch (error) {
            const message = error instanceof Error ? error.message : "La planilla no dejó guardar.";
            prospectingRows = people;
            prospectingReport = message;
            prospecting = { ...idleProspecting(), state: "done", doing: "Encontró personas. La planilla no las guardó." };
            notify();
            return;
          }
        }
      }
      prospectingReport = weekCount > 0 ? `Esta semana van ${weekCount} de 200.` : (lastOutput || "No hay contactos nuevos.");
      prospecting = {
        ...idleProspecting(),
        state: "done",
        doing: weekCount >= WEEKLY_CAP ? "Esta semana ya está llena." : "Terminó esta búsqueda por su cuenta.",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "La búsqueda por su cuenta no respondió.";
      prospectingReport = "";
      prospectingRows = [];
      prospecting = { ...idleProspecting(), state: "stuck", doing: "No pudo arrancar.", stuckAt: message };
    }
    notify();
  }

  async function prospectingView(): Promise<StepPost & {
    report: string;
    sheet: boolean;
    offerSheet: boolean;
    googleConnected: boolean;
    weekLabel: string;
    weekCount: number;
    sheetUrl: string;
    sheetError: string;
  }> {
    let snap: Awaited<ReturnType<ProspectingSheet["snapshot"]>>;
    try {
      snap = await prospectingSheet.snapshot();
    } catch (error) {
      const message = error instanceof Error ? error.message : "La planilla no dejó guardar.";
      snap = { connected: false, weekLabel: "", weekCount: 0, sheetUrl: "", error: message };
    }
    return {
      ...prospecting,
      report: prospectingReport,
      offerSheet: prospectingRows.length > 0,
      sheet: snap.connected && (prospectingRows.length > 0 || snap.weekCount > 0),
      googleConnected: snap.connected,
      weekLabel: snap.weekLabel,
      weekCount: snap.weekCount,
      sheetUrl: snap.sheetUrl,
      sheetError: snap.error ?? "",
    };
  }

  return { server, orchestrator, store };
}

type MailPanel = {
  state: "idle" | "working" | "done" | "stuck";
  reading: string;
  report: string;
  drafts: MailDraft[];
  withoutCountry: number;
};

function loadRules(): MailRules {
  return parseMailRules(readFileSync(rulesPath, "utf8"));
}

function spendPayload(): { line: string } {
  const prices = { priceInputPerMillion: 2, priceOutputPerMillion: 8, priceWebSearch: 0.025 };
  try {
    const rules = loadRules();
    prices.priceInputPerMillion = rules.priceInputPerMillion;
    prices.priceOutputPerMillion = rules.priceOutputPerMillion;
    prices.priceWebSearch = rules.priceWebSearch;
  } catch {
    // The counter still shows tokens when the rules file cannot be read.
  }
  return { line: formatSpend(summarizeSpend(readSpendFile(spendPath), prices)) };
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) {
    return {};
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("El cuerpo tiene que ser un objeto JSON.");
  }
  return parsed as Record<string, unknown>;
}

function optionalSecret(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`${key} tiene que ser texto.`);
  }
  return value;
}

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Falta ${key}.`);
  }
  return value;
}

function arrayField(body: Record<string, unknown>, key: string): string[] | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${key} tiene que ser una lista de textos.`);
  }
  return value;
}

function numberField(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${key} tiene que ser un entero.`);
  }
  return value;
}
