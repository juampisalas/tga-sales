import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

type RpcMessage = {
  id?: number;
  result?: { isError?: boolean; content?: { text?: string }[] };
  error?: { message?: string };
};

type ToolCaller = (name: string, args: Record<string, unknown>) => Promise<RpcMessage>;

const regionPillSource = `() => [...document.querySelectorAll('.artdeco-pill[title], [aria-label*="filtro Región"]')].map((node) => node.outerHTML).join("\\n")`;

export function blankTabIndexes(list: string): number[] {
  const indexes: number[] = [];
  for (const line of list.split("\n")) {
    const match = line.match(/^- (\d+):.*\]\(about:blank\)/);
    if (match?.[1]) {
      indexes.push(Number(match[1]));
    }
  }
  return indexes;
}

/** Listing tabs makes Playwright open about:blank when it has no current page. Close it once Sales Navigator is there. */
export async function dismissBlankTabs(call: ToolCaller, list: string): Promise<void> {
  if (salesTabIndex(list) === null) {
    return;
  }
  for (const index of blankTabIndexes(list).sort((left, right) => right - left)) {
    await call("browser_tabs", { action: "close", index });
  }
}

/** Playwright only owns the tabs chosen at Allow. A blank tab is not a second Sales Navigator. */
export async function attachSalesTab(
  call: ToolCaller,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const listed = await call("browser_tabs", { action: "list" });
  const listError = toolFailure(listed, "Playwright no pudo ver las pestañas.");
  if (listError) {
    return { ok: false, reason: listError };
  }
  const list = messageText(listed);
  const index = salesTabIndex(list);
  if (index === null) {
    return { ok: false, reason: "Playwright no está en la pestaña de Sales Navigator." };
  }
  const selected = await call("browser_tabs", { action: "select", index });
  const selectError = toolFailure(selected, "Playwright no pudo usar la pestaña abierta.");
  if (selectError) {
    return { ok: false, reason: selectError };
  }
  await dismissBlankTabs(call, list);
  return { ok: true };
}

export function salesTabIndex(list: string): number | null {
  let found: number | null = null;
  for (const line of list.split("\n")) {
    const match = line.match(/^- (\d+):(.*)$/);
    if (!match?.[2] || !/\/sales\/search\/people/.test(match[2])) {
      continue;
    }
    const index = Number(match[1]);
    if (match[2].includes("(current)")) {
      return index;
    }
    found ??= index;
  }
  return found;
}

export async function readOpenTab(
  call: ToolCaller,
): Promise<{ ok: true; snapshot: string } | { ok: false; reason: string }> {
  const attached = await attachSalesTab(call);
  if (!attached.ok) {
    return attached;
  }
  const shot = snapshotOf(await call("browser_snapshot", {}));
  if (!shot.ok) {
    return shot;
  }
  const pills = await call("browser_evaluate", { function: regionPillSource });
  const pillText = toolFailure(pills, "") ? "" : messageText(pills);
  const snapshot = pillText.trim() ? `${shot.snapshot}\n${pillText}` : shot.snapshot;
  return { ok: true, snapshot };
}

/** A matching token makes the extension call connect with no tab, which turns the connect page into about:blank. */
export function playwrightCommandEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const childEnv = { ...env };
  delete childEnv.PLAYWRIGHT_MCP_EXTENSION_TOKEN;
  return childEnv;
}

const connectPicker = `on run argv
  set js to item 1 of argv
  tell application "Google Chrome"
    repeat with w in windows
      repeat with t in tabs of w
        if URL of t contains "mmlmfjhmonkocbjadbfplnigmagldckm/connect.html" then
          return execute t javascript js
        end if
      end repeat
    end repeat
  end tell
  return "no-tab"
end run`;

// Chrome ignores "execute javascript" until View > Developer > Allow JavaScript
// from Apple Events is on. The menu title follows the system language.
const enableAppleEvents = `tell application "System Events"
  if not (exists process "Google Chrome") then return "no-chrome"
  tell process "Google Chrome"
    set frontmost to true
    repeat with barItem in menu bar items of menu bar 1
      try
        repeat with itemRef in menu items of menu 1 of barItem
          try
            repeat with subRef in menu items of menu 1 of itemRef
              set itemName to name of subRef as text
              if itemName contains "Apple Events" or itemName contains "Eventos de Apple" then
                set marked to false
                try
                  set mark to value of attribute "AXMenuItemMarkChar" of subRef
                  if mark is not missing value then set marked to true
                end try
                if not marked then
                  click subRef
                  return "enabled"
                end if
                return "already"
              end if
            end repeat
          end try
        end repeat
      end try
    end repeat
  end tell
end tell
return "missing"`;

export function classifyOsascript(stdout: string, stderr: string): string {
  const text = stdout.trim();
  if (text) {
    return text;
  }
  if (/JavaScript|Apple Events|Eventos de Apple|AppleScript/i.test(stderr)) {
    return "apple-events-off";
  }
  return stderr.trim();
}

// AppleScript can run in this page, but chrome.runtime is not there, so a
// message with the tab id never leaves. An empty Allow rewrites this tab to
// about:blank. Click the Sales Navigator row once and wait until it stays
// checked. A second click toggles it off, and Allow then opens about:blank.
export const connectSalesTab = `(() => {
  if (window.__tgaConnect === "ok" || window.__tgaConnect === "working") return window.__tgaConnect;
  const rows = [...document.querySelectorAll(".tab-item")];
  const row = rows.find((item) => /linkedin\\.com\\/sales\\/search\\/people/i.test(item.textContent || ""))
    || rows.find((item) => /linkedin\\.com\\/sales\\//i.test(item.textContent || ""))
    || rows.find((item) => /Sales Navigator/i.test(item.textContent || ""));
  if (!row) return "no-row";
  const box = row.querySelector("input");
  if (!box || !box.checked) {
    if (window.__tgaConnect === "clicked") return "retry";
    window.__tgaConnect = "clicked";
    row.click();
    return "retry";
  }
  const selected = [...document.querySelectorAll(".card-footer .muted")].some((node) => /tab selected/i.test(node.textContent || ""));
  if (!selected) return "retry";
  const button = [...document.querySelectorAll("button")].find((item) => (item.textContent || "").trim() === "Allow");
  if (!button) return "retry";
  window.__tgaConnect = "working";
  button.click();
  return "working";
})()`;

const resetConnectAttempt = `(() => { window.__tgaConnect = ""; return "cleared"; })()`;

const closeLeftoverBlank = `tell application "Google Chrome"
  set keptWindow to 0
  set keptIndex to 0
  try
    if URL of active tab of front window contains "linkedin.com/sales/search/people" then
      set keptWindow to id of front window
      set keptIndex to active tab index of front window
    end if
  end try
  if keptWindow is 0 then
    repeat with w in windows
      set i to 0
      repeat with t in tabs of w
        set i to i + 1
        if URL of t contains "linkedin.com/sales/search/people" then
          set keptWindow to id of w
          set keptIndex to i
          exit repeat
        end if
      end repeat
      if keptWindow is not 0 then exit repeat
    end repeat
  end if
  if keptWindow is 0 then return "kept"
  repeat with w in windows
    set doomed to {}
    set i to 0
    repeat with t in tabs of w
      set i to i + 1
      set tabUrl to URL of t
      if tabUrl is "about:blank" then set end of doomed to t
      if tabUrl contains "linkedin.com/sales/search/people" and (id of w is not keptWindow or i is not keptIndex) then set end of doomed to t
    end repeat
    repeat with t in doomed
      close t
    end repeat
  end repeat
  return "closed"
end tell`;

function chooseOpenSalesTab(): Promise<void> {
  return (async () => {
    let started = false;
    let enables = 0;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const status = await runConnectScript(connectSalesTab);
      if (status === "ok") {
        await runOsascript(closeLeftoverBlank);
        return;
      }
      if (status === "apple-events-off" && enables < 2) {
        enables += 1;
        await runOsascript(enableAppleEvents);
        continue;
      }
      if (status === "no-tab") {
        if (started) {
          await runOsascript(closeLeftoverBlank);
          return;
        }
      } else if (status === "working") {
        started = true;
      } else if (status === "no-row") {
        await runConnectScript(resetConnectAttempt);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  })().catch(() => undefined);
}

function runOsascript(source: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("osascript", ["-e", source], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const finish = () => resolve(classifyOsascript(stdout, stderr));
    child.on("error", finish);
    child.on("close", finish);
  });
}

function runConnectScript(js: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("osascript", ["-", js], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const finish = () => resolve(classifyOsascript(stdout, stderr));
    child.on("error", finish);
    child.on("close", finish);
    child.stdin.write(connectPicker);
    child.stdin.end();
  });
}

function messageText(message: RpcMessage): string {
  return message.result?.content?.map((part) => part.text ?? "").join("\n") ?? "";
}

export async function openConnectedTab(
  call: ToolCaller,
  url: string,
): Promise<{ ok: true; snapshot: string } | { ok: false; reason: string }> {
  const moved = await call("browser_navigate", { url });
  const moveError = toolFailure(moved, "Playwright no pudo abrir la búsqueda.");
  if (moveError) {
    return { ok: false, reason: moveError };
  }
  return snapshotOf(await call("browser_snapshot", {}));
}

function toolFailure(message: RpcMessage, fallback: string): string | null {
  if (message.error) {
    return message.error.message ?? fallback;
  }
  if (message.result?.isError) {
    const detail = message.result.content?.map((part) => part.text ?? "").join(" ").trim();
    return detail || fallback;
  }
  return null;
}

function snapshotOf(message: RpcMessage): { ok: true; snapshot: string } | { ok: false; reason: string } {
  const failed = toolFailure(message, "Playwright no pudo leer la pestaña.");
  if (failed) {
    return { ok: false, reason: failed };
  }
  const snapshot = message.result?.content?.map((part) => part.text ?? "").join("\n") ?? "";
  if (!snapshot.trim()) {
    return { ok: false, reason: "La pestaña conectada no devolvió contenido." };
  }
  return { ok: true, snapshot };
}

export class ExtensionSearchReader {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (message: RpcMessage) => void; reject: (error: Error) => void }>();
  private starting: Promise<void> | null = null;

  async click(profileDirName: string, x: number, y: number): Promise<{ ok: true } | { ok: false; reason: string }> {
    return this.withSession(profileDirName, async () => {
      const selected = await this.useSalesTab();
      if (!selected.ok) {
        return selected;
      }
      const result = await this.tool("browser_mouse_click_xy", { x, y });
      const failed = toolFailure(result, "Playwright no pudo pulsar Surfe.");
      if (failed) {
        return { ok: false, reason: failed };
      }
      return { ok: true };
    });
  }

  async evaluate(profileDirName: string, source: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
    return this.withSession(profileDirName, async () => {
      const selected = await this.useSalesTab();
      if (!selected.ok) {
        return selected;
      }
      const result = await this.tool("browser_evaluate", { function: source });
      const failed = toolFailure(result, "Playwright no pudo leer la página.");
      if (failed) {
        return { ok: false, reason: failed };
      }
      const text = messageText(result).trim();
      if (!text) {
        return { ok: false, reason: "La pestaña conectada no devolvió contenido." };
      }
      return { ok: true, text };
    });
  }

  async read(profileDirName: string): Promise<{ ok: true; snapshot: string } | { ok: false; reason: string }> {
    return this.withSession(profileDirName, () => readOpenTab((name, args) => this.tool(name, args)));
  }

  async open(profileDirName: string, url: string): Promise<{ ok: true; snapshot: string } | { ok: false; reason: string }> {
    return this.withSession(profileDirName, () => openConnectedTab((name, args) => this.tool(name, args), url));
  }

  private async useSalesTab(): Promise<{ ok: true } | { ok: false; reason: string }> {
    return attachSalesTab((name, args) => this.tool(name, args));
  }

  private async withSession<T extends { ok: true } | { ok: false; reason: string }>(
    profileDirName: string,
    action: () => Promise<T>,
  ): Promise<T | { ok: false; reason: string }> {
    try {
      await this.ensure(profileDirName);
      return await action();
    } catch (error) {
      this.stop();
      const message = error instanceof Error ? error.message : "No se pudo leer Sales Navigator.";
      return { ok: false, reason: message };
    }
  }

  private tool(name: string, args: Record<string, unknown>): Promise<RpcMessage> {
    return this.request("tools/call", { name, arguments: args }, 45000);
  }

  stop(): void {
    this.starting = null;
    const child = this.child;
    this.child = null;
    for (const waiter of this.pending.values()) {
      waiter.reject(new Error("Se cerró la conexión con Playwright."));
    }
    this.pending.clear();
    child?.kill("SIGTERM");
  }

  private async ensure(profileDirName: string): Promise<void> {
    if (this.child && this.child.exitCode === null && this.starting) {
      await this.starting;
      return;
    }
    this.stop();
    this.starting = this.start(profileDirName);
    await this.starting;
  }

  private start(profileDirName: string): Promise<void> {
    const child = spawn("npx", ["--yes", "@playwright/mcp@latest", "--extension", "--profile-dir-name", profileDirName], {
      env: playwrightCommandEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    void chooseOpenSalesTab();
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-2000);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString();
      let index = this.buffer.indexOf("\n");
      while (index !== -1) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        index = this.buffer.indexOf("\n");
        if (!line) {
          continue;
        }
        try {
          this.receive(JSON.parse(line) as RpcMessage);
        } catch {
          // Playwright may write a non-JSON line before the handshake.
        }
      }
    });
    child.on("exit", () => {
      if (this.child === child) {
        this.child = null;
        this.starting = null;
      }
    });
    return this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "tga-sales-commander", version: "0.1.0" },
    }, 20000).then((message) => {
      if (message.error) {
        throw new Error(message.error.message ?? (stderr || "Playwright no inició."));
      }
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    });
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<RpcMessage> {
    const child = this.child;
    if (!child) {
      return Promise.reject(new Error("No hay una conexión con Playwright."));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Playwright sigue en la página Welcome. En esa pestaña, clic en Allow & select y elegí Buscar | Sales Navigator."));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (message) => {
          clearTimeout(timer);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  private receive(message: RpcMessage): void {
    if (message.id === undefined) {
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) {
      return;
    }
    this.pending.delete(message.id);
    waiter.resolve(message);
  }
}
