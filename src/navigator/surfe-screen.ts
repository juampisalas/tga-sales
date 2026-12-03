import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const reader = join(dirname(fileURLToPath(import.meta.url)), "../../scripts/read-screen.swift");

export type Point = { x: number; y: number };
export type OcrLine = { text: string; x: number; y: number; w: number; h: number };
export type ScreenAction = { kind: "add" | "checkbox" | "function"; point: Point; label: string };

export function actionFromModel(lines: readonly OcrLine[], answer: string): ScreenAction | null {
  const checkbox = /"checkbox"\s*:\s*(\d+)/.exec(answer);
  if (checkbox) {
    const line = lines[Number(checkbox[1])];
    if (line && selectedCount(line.text) === 0) {
      return { kind: "checkbox", point: { x: line.x - 18, y: line.y + line.h / 2 }, label: "0 selected" };
    }
  }
  const click = /"click"\s*:\s*(\d+)/.exec(answer);
  if (!click) {
    return null;
  }
  const line = lines[Number(click[1])];
  if (!line || fold(line.text).includes("list")) {
    return null;
  }
  const partial = partialExportLabel(line.text);
  if (partial) {
    return { kind: "add", point: center(line), label: partial };
  }
  if (isAddButton(line.text)) {
    return { kind: "add", point: center(line), label: clean(line.text) };
  }
  return null;
}

export function chooseScreenAction(lines: readonly OcrLine[]): ScreenAction | null {
  const partial = lines.find((line) => partialExportLabel(line.text));
  if (partial) {
    return { kind: "add", point: center(partial), label: partialExportLabel(partial.text) ?? "Export the first" };
  }
  const add = lines.find((line) => isAddButton(line.text));
  if (add) {
    return { kind: "add", point: center(add), label: clean(add.text) };
  }
  const selected = lines.find((line) => selectedCount(line.text) === 0);
  if (selected) {
    return {
      kind: "checkbox",
      point: { x: selected.x - 18, y: selected.y + selected.h / 2 },
      label: "0 selected",
    };
  }
  return null;
}

export function surfePanelVisible(lines: readonly OcrLine[]): boolean {
  return lines.some((line) => {
    const text = fold(line.text);
    return /exports left/.test(text) || selectedCount(line.text) !== null || text.startsWith("searching contacts");
  });
}

export function surfePanelIdle(lines: readonly OcrLine[]): boolean {
  if (surfeBatchBusy(lines)) {
    return false;
  }
  const text = lines.map((line) => fold(line.text)).join("\n");
  return /(?:^|\s)add \d+\b/.test(text) || /\b0 selected\b/.test(text);
}

/** The export often finishes in the Sales Navigator panel and never opens a Surfe tab. */
export function exportWatchDecision(input: {
  exportLines: readonly OcrLine[] | null;
  panelLines: readonly OcrLine[] | null;
  sawBusy: boolean;
  attempt: number;
}): "done" | "busy" | "wait" {
  if (input.panelLines && surfeBatchBusy(input.panelLines)) {
    return "busy";
  }
  if (input.exportLines && exportPageSettled(input.exportLines)) {
    return "done";
  }
  return "wait";
}

export function enrichmentDoneAnswer(answer: string): boolean {
  return /"done"\s*:\s*true/.test(answer);
}

export function surfeBatchBusy(lines: readonly OcrLine[]): boolean {
  const text = lines.map((line) => fold(line.text)).join("\n");
  return /searching contacts|finding their contact details|export is already running|wait for the current export|not every exported profile is confirmed|not confirmed in your crm yet|(?:^|\n)loading(?:…|\.\.\.)?(?:\n|$)/.test(text);
}

export function exportedProfilesPoint(lines: readonly OcrLine[]): Point | null {
  const line = lines.find((line) => /^exported profiles\b/.test(fold(line.text)));
  return line ? center(line) : null;
}

function counterStillOpen(text: string, label: string): boolean {
  const match = new RegExp(`${label}\\s*\\(?\\s*(\\d+)\\s*/\\s*(\\d+)\\s*\\)?`).exec(text);
  return match !== null && Number(match[1]) < Number(match[2]);
}

export function exportLoadState(lines: readonly OcrLine[]): "done" | "loading" | "unknown" {
  const text = lines.map((line) => fold(line.text)).join("\n");
  if (/enrichment is in progress|enriching contacts|\benriching\b/.test(text) || counterStillOpen(text, "running") || counterStillOpen(text, "syncing to hubspot")) {
    return "loading";
  }
  if (/enrichment is done/.test(text) && /sync all to hubspot/.test(text)) {
    return "done";
  }
  return "unknown";
}

export function exportPageSettled(lines: readonly OcrLine[]): boolean {
  return exportLoadState(lines) === "done";
}

export async function closeSurfeExport(): Promise<void> {
  await exec("osascript", ["-e", `tell application "Google Chrome"
    repeat with w in windows
      set n to count of tabs of w
      repeat with i from n to 1 by -1
        set t to tab i of w
        if URL of t contains "surfe.com" then
          close t
        end if
      end repeat
    end repeat
  end tell`]).catch(() => undefined);
}

export async function readSurfeLines(): Promise<OcrLine[] | null> {
  return capture("sales");
}

export async function readExportLines(): Promise<OcrLine[] | null> {
  return capture("surfe");
}

/** The list page is a screenshot, same as the Add button. "Enrichment is done" is the finished state. */
export async function exportListFinished(): Promise<boolean | null> {
  const read = await readScreen("surfe");
  if (!read.ok) {
    return null;
  }
  try {
    if (exportPageSettled(read.lines)) {
      return true;
    }
    const answer = await askScreen(read.png, read.lines, [
      "Mirá la captura de la lista de Surfe.",
      "Respondé solo JSON: {\"done\": true} solo si se ve Enrichment is done y el botón dice Sync all to HubSpot.",
      "Syncing to HubSpot (0/25), Syncing to HubSpot (22/25) o Enrichment is in progress es {\"done\": false}.",
      "Si el botón todavía dice Syncing, respondé {\"done\": false}.",
      "La fecha del título no importa. Que ya haya mails no alcanza.",
    ].join(" "));
    return answer ? enrichmentDoneAnswer(answer) : false;
  } finally {
    await rm(dirname(read.png), { recursive: true, force: true });
  }
}

export async function clickExportedProfiles(): Promise<boolean> {
  const lines = await readSurfeLines();
  const point = lines ? exportedProfilesPoint(lines) : null;
  if (!point) {
    return false;
  }
  await clickScreenPoint(point);
  return true;
}

export async function surfeStillSelected(): Promise<boolean | null> {
  const lines = await readSurfeLines();
  if (!lines) {
    return null;
  }
  return lines.some((line) => /^[1-9]\d* selected\b/i.test(fold(line.text)));
}

export async function clickSurfeAdd(): Promise<{ ok: true; label: string } | { ok: false; reason: string }> {
  let openedFunction = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const read = await readScreen();
    if (!read.ok) {
      return read;
    }
    const understood = await understandScreen(read.png, read.lines);
    await rm(dirname(read.png), { recursive: true, force: true });
    if (surfeBatchBusy(read.lines)) {
      return { ok: false, reason: "Surfe sigue cargando." };
    }
    const local = chooseScreenAction(read.lines);
    const action = local?.label.startsWith("Export the first") ? local : (understood ?? local);
    if (!action || (action.kind === "function" && openedFunction)) {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
      return { ok: false, reason: "La pantalla no mostraba el cuadrado de selected ni el botón Add." };
    }
    await clickScreenPoint(action.point);
    if (action.kind === "add") {
      return { ok: true, label: action.label };
    }
    openedFunction = openedFunction || action.kind === "function";
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return { ok: false, reason: "Leí la pantalla y no llegué al botón Add." };
}

function selectedCount(text: string): number | null {
  const folded = fold(text).replace(/^o(?=\s+selected\b)/, "0");
  const match = /^(\d+)\s+selected\b/.exec(folded);
  return match ? Number(match[1]) : null;
}

function partialExportLabel(text: string): string | null {
  const match = /^export the first(?: (\d+))?/.exec(fold(text));
  if (!match) {
    return null;
  }
  return match[1] ? `Export the first ${match[1]}` : "Export the first";
}

function isAddButton(text: string): boolean {
  const folded = fold(text);
  return /(?:^|\s)add \d+$/.test(folded) && !folded.includes("list");
}

function center(line: OcrLine): Point {
  return { x: line.x + line.w / 2, y: line.y + line.h / 2 };
}

function clean(text: string): string {
  return text.replace(/^\d+\s+/, "").replace(/\s+/g, " ").trim();
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

async function capture(focus: "sales" | "surfe"): Promise<OcrLine[] | null> {
  const read = await readScreen(focus);
  if (!read.ok) {
    return null;
  }
  await rm(dirname(read.png), { recursive: true, force: true });
  return read.lines;
}

async function readScreen(focus: "sales" | "surfe" = "sales"): Promise<{ ok: true; png: string; lines: OcrLine[] } | { ok: false; reason: string }> {
  const directory = await mkdtemp(join(tmpdir(), "tga-surfe-"));
  const png = join(directory, "screen.png");
  try {
    if (focus === "surfe") {
      const opened = await focusSurfeExport();
      if (!opened) {
        await rm(directory, { recursive: true, force: true });
        return { ok: false, reason: "No está abierta la página de perfiles exportados." };
      }
    } else {
      await focusSalesTab();
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    await exec("screencapture", ["-x", png]);
    const { stdout } = await exec("swift", [reader, png], { maxBuffer: 4_000_000 });
    const parsed = JSON.parse(stdout) as OcrLine[];
    return { ok: true, png, lines: parsed.filter((line) => typeof line.text === "string") };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    const message = error instanceof Error ? error.message : "No pude leer la pantalla.";
    return { ok: false, reason: message };
  }
}

async function understandScreen(png: string, lines: readonly OcrLine[]): Promise<ScreenAction | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key || lines.length === 0) {
    return null;
  }
  const jpeg = png.replace(/\.png$/, ".jpg");
  try {
    await exec("sips", ["-Z", "1400", png, "--out", jpeg, "-s", "format", "jpeg", "-s", "formatOptions", "60"]);
    const answer = await askScreen(png, lines, [
      "Mirá la captura y la lista de textos leídos en pantalla.",
      "Elegí el próximo control del flujo de Surfe en LinkedIn Sales Navigator.",
      "Si aparece el aviso Not enough exports left, elegí el botón Export the first seguido de un número. No elijas Got it.",
      "Si hay un botón cuyo texto es Add seguido de un número, elegí ese. Nunca elijas Add N to a List.",
      "Si el texto dice 0 selected, el próximo control es el cuadrado vacío a la izquierda de esa línea.",
      "No elijas filtros de Sales Navigator. La búsqueda ya está abierta.",
      "Respondé solo JSON: {\"click\": indice} o {\"checkbox\": indice}. El indice sale de la lista.",
    ].join(" "));
    return answer ? actionFromModel(lines, answer) : null;
  } catch {
    return null;
  }
}

async function askScreen(png: string, lines: readonly OcrLine[], instructions: string): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key || lines.length === 0) {
    return null;
  }
  const jpeg = png.replace(/\.png$/, ".jpg");
  const image = await readFile(jpeg, "base64").catch(async () => {
    await exec("sips", ["-Z", "1400", png, "--out", jpeg, "-s", "format", "jpeg", "-s", "formatOptions", "60"]);
    return readFile(jpeg, "base64");
  });
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "gpt-4.1-mini",
      instructions,
      input: [{
        role: "user",
        content: [
          { type: "input_text", text: lines.map((line, index) => `${index}: ${line.text}`).join("\n") },
          { type: "input_image", image_url: `data:image/jpeg;base64,${image}` },
        ],
      }],
    }),
  });
  if (!response.ok) {
    return null;
  }
  const data = await response.json() as { output_text?: string; output?: { content?: { text?: string }[] }[] };
  return data.output_text || (data.output ?? []).flatMap((item) => item.content ?? []).map((part) => part.text ?? "").join("\n");
}

async function focusSurfeExport(): Promise<boolean> {
  const { stdout } = await exec("osascript", ["-e", `tell application "Google Chrome"
    set chosen to ""
    repeat with w in windows
      set tabIndex to 0
      repeat with t in tabs of w
        set tabIndex to tabIndex + 1
        if URL of t contains "surfe.com" then
          set active tab index of w to tabIndex
          set index of w to 1
          set chosen to "ok"
        end if
      end repeat
    end repeat
    if chosen is "ok" then
      activate
      return "ok"
    end if
    return "no-tab"
  end tell`]);
  return stdout.includes("ok");
}

async function focusSalesTab(): Promise<void> {
  await exec("osascript", ["-e", `tell application "Google Chrome"
    repeat with w in windows
      set tabIndex to 0
      repeat with t in tabs of w
        set tabIndex to tabIndex + 1
        if URL of t contains "linkedin.com/sales/search/people" then
          set active tab index of w to tabIndex
          set index of w to 1
          activate
          return
        end if
      end repeat
    end repeat
    activate
  end tell`]);
}

export async function clickScreenPoint(point: Point): Promise<void> {
  const source = `import CoreGraphics\nlet point = CGPoint(x: ${point.x}, y: ${point.y})\nlet source = CGEventSource(stateID: .hidSystemState)\nif let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left), let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) {\n  down.post(tap: .cghidEventTap)\n  usleep(50000)\n  up.post(tap: .cghidEventTap)\n}\n`;
  await exec("swift", ["-e", source]);
}
