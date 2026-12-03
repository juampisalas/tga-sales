import { dropPlaywrightToken, loadEnvFile, projectEnvPath } from "./config/load-env.ts";
import { salesSearchLink } from "./interpreter/search-link.ts";
import { playwrightExtensionReady, findPlaywrightExtensionProfile, chromeUserDataDir } from "./navigator/extension-gate.ts";
import { ExtensionSearchReader } from "./navigator/extension-session.ts";
import { openChromeSalesUrl } from "./navigator/open-sales-url.ts";
import { describePageAction, nextPageSource, nextPageTurned, pageActionRecord, pageActionSource, surfeFollowUpSource, surfeNotchSource, surfeNotchSpot } from "./navigator/page-actions.ts";
import { clickExportedProfiles, clickScreenPoint, clickSurfeAdd, closeSurfeExport, exportListFinished, exportLoadState, exportPageSettled, exportWatchDecision, exportedProfilesPoint, readExportLines, readSurfeLines, surfeBatchBusy, surfeStillSelected } from "./navigator/surfe-screen.ts";
import { parseSalesSearch } from "./navigator/search-snapshot.ts";
import { placeholderDatabasePath } from "./persistence/sqlite.ts";
import { createDashboard } from "./server/dashboard.ts";
import { CampaignStore } from "./campaign/store.ts";

loadEnvFile(projectEnvPath);
dropPlaywrightToken(projectEnvPath);

const store = CampaignStore.open(placeholderDatabasePath());
const reader = new ExtensionSearchReader();
let exportPending = false;
const dashboard = createDashboard(store, {
  canSearch: () => playwrightExtensionReady(),
  readSearch: async () => {
    const profile = await findPlaywrightExtensionProfile(chromeUserDataDir());
    if (!profile) {
      return { ok: false, reason: "La extensión de Playwright no está instalada en Chrome." };
    }
    const read = await reader.read(profile);
    if (!read.ok) {
      return read;
    }
    return { ok: true, observation: parseSalesSearch(read.snapshot) };
  },
  searchLink: (instruction, profile) => salesSearchLink({
    instruction,
    profile,
    apiKey: process.env.OPENAI_API_KEY ?? "",
  }),
  openSearch: async (url) => {
    const opened = await openChromeSalesUrl(url);
    if (!opened.ok) {
      return opened;
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const profile = await findPlaywrightExtensionProfile(chromeUserDataDir());
    if (!profile) {
      return { ok: false, reason: "La extensión de Playwright no está instalada en Chrome." };
    }
    const read = await reader.read(profile);
    if (!read.ok) {
      return read;
    }
    return { ok: true, observation: parseSalesSearch(read.snapshot) };
  },
  prepareSearch: async (roles) => {
    const openExport = await readExportLines();
    if (openExport && exportPageSettled(openExport)) {
      await closeSurfeExport();
    } else if (openExport) {
      exportPending = true;
    }
    const profile = await findPlaywrightExtensionProfile(chromeUserDataDir());
    if (!profile) {
      return { ok: false, reason: "La extensión de Playwright no está instalada en Chrome." };
    }
    const result = await reader.evaluate(profile, pageActionSource(roles));
    if (!result.ok) {
      return result;
    }
    let record = pageActionRecord(result.text);
    const notch = record.notch;
    if (!record.surfe && notch && notch.state !== "open") {
      const clicked = await reader.click(profile, notch.x, notch.y);
      if (clicked.ok) {
        await new Promise((resolve) => setTimeout(resolve, 900));
        const followUp = await reader.evaluate(profile, surfeFollowUpSource());
        if (followUp.ok) {
          const second = pageActionRecord(followUp.text);
          record = {
            ...record,
            surfe: second.surfe ?? record.surfe,
            label: second.label || record.label,
            panel: second.panel ?? record.panel,
            sidePanel: second.sidePanel ?? record.sidePanel,
            notch: second.notch ?? record.notch,
          };
        }
      }
    }
    if (!record.surfe && !exportPending) {
      const screen = await clickSurfeAdd();
      if (screen.ok) {
        exportPending = true;
        record = { ...record, surfe: true, label: screen.label };
      } else if (/sigue cargando/.test(screen.reason)) {
        return { ok: true, detail: "Surfe sigue cargando. No volví a pulsar Add.", added: false };
      } else {
        record = { ...record, note: [record.note, screen.reason].filter(Boolean).join(" ") };
      }
    }
    if (record.surfe) {
      exportPending = true;
    }
    if (exportPending) {
      const settled = await waitForExportedProfiles(profile);
      if (settled === "stopped") {
        exportPending = false;
        return { ok: true, detail: "Campaña detenida.", added: false };
      }
      if (settled !== "done") {
        return { ok: true, detail: "Surfe sigue cargando. No volví a pulsar Add.", added: false };
      }
      exportPending = false;
      record = { ...record, surfe: true, label: record.label || "Add" };
    }
    return { ok: true, detail: describePageAction(JSON.stringify(record)), added: record.surfe === true };
  },
  nextPage: async () => {
    for (;;) {
      if (!store.listCampaigns().some((campaign) => campaign.status === "running")) {
        return { ok: true, turned: false };
      }
      const pending = await surfeStillSelected();
      if (pending !== true) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    const profile = await findPlaywrightExtensionProfile(chromeUserDataDir());
    if (!profile) {
      return { ok: false, reason: "La extensión de Playwright no está instalada en Chrome." };
    }
    const looked = await reader.evaluate(profile, nextPageSource());
    if (!looked.ok) {
      return looked;
    }
    if (!nextPageTurned(looked.text)) {
      return { ok: true, turned: false };
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return { ok: true, turned: true };
  },
}, undefined, {
  path: projectEnvPath,
  env: process.env,
  onChange: () => reader.stop(),
});
async function waitForExportedProfiles(profile: string): Promise<"done" | "stopped" | "loading"> {
  let steady = 0;
  let sawBusy = false;
  let opened = await openExportedProfiles(profile);
  for (let attempt = 0; ; attempt += 1) {
    if (!store.listCampaigns().some((campaign) => campaign.status === "running")) {
      return "stopped";
    }
    const lines = opened ? await readExportLines() : null;
    const panel = await readSurfeLines();
    const state = lines ? exportLoadState(lines) : "unknown";
    const seen = state === "done" ? true : state === "loading" ? false : opened ? await exportListFinished() : false;
    let decision = exportWatchDecision({ exportLines: lines, panelLines: panel, sawBusy, attempt });
    if (panel && surfeBatchBusy(panel)) {
      sawBusy = true;
    }
    if (seen) {
      decision = "done";
    }
    if (decision === "done") {
      steady += 1;
      if (steady >= 2) {
        await closeSurfeExport();
        await readSurfeLines();
        return "done";
      }
    } else {
      steady = 0;
      if (!lines && attempt % 3 === 0) {
        opened = await openExportedProfiles(profile);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function openExportedProfiles(profile: string): Promise<boolean> {
  let lines = await readSurfeLines();
  if (!lines || !exportedProfilesPoint(lines)) {
    const looked = await reader.evaluate(profile, surfeNotchSource());
    const spot = looked.ok ? surfeNotchSpot(looked.text) : null;
    if (spot) {
      await clickScreenPoint(spot);
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
  }
  const clicked = await clickExportedProfiles();
  if (clicked) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return clicked;
}

const port = Number(process.env.PORT ?? 8787);
dashboard.server.listen(port, "0.0.0.0", () => {
  console.log(`TGA AI Sales Commander en http://127.0.0.1:${port}`);
  console.log(`En el celular, con la misma red Wi-Fi, abrí http://<IP de esta Mac>:${port}`);
  const open = store.listCampaigns().find((campaign) => campaign.status === "running" && (campaign.step === "select" || campaign.step === "search"));
  if (open) {
    void dashboard.orchestrator.continueAfterAdd(open.id);
  }
});
