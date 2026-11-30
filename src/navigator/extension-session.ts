import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

type RpcMessage = {
  id?: number;
  result?: { isError?: boolean; content?: { text?: string }[] };
  error?: { message?: string };
};

type ToolCaller = (name: string, args: Record<string, unknown>) => Promise<RpcMessage>;

const regionPillSource = `() => [...document.querySelectorAll('.artdeco-pill[title], [aria-label*="filtro Región"]')].map((node) => node.outerHTML).join("\\n")`;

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
  const listed = await call("browser_tabs", { action: "list" });
  const listError = toolFailure(listed, "Playwright no pudo ver las pestañas.");
  if (listError) {
    return { ok: false, reason: listError };
  }
  const index = salesTabIndex(messageText(listed));
  if (index !== null) {
    const selected = await call("browser_tabs", { action: "select", index });
    const selectError = toolFailure(selected, "Playwright no pudo usar la pestaña abierta.");
    if (selectError) {
      return { ok: false, reason: selectError };
    }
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

// The Allow button sends whatever React has selected. Clicking the checkbox
// only flips the DOM, so Allow runs with an empty selection and the extension
// turns that tab into about:blank. Ask the extension for the Sales tab by id.
export const connectSalesTab = `(() => {
  if (window.__tgaConnect === "ok" || window.__tgaConnect === "working") return window.__tgaConnect;
  window.__tgaConnect = "working";
  const params = new URLSearchParams(location.search);
  let clientName = "unknown";
  try {
    clientName = JSON.parse(params.get("client") || "{}").name || clientName;
  } catch (error) {}
  const options = {
    clientName,
    tabGroup: params.get("tabGroup") === "false" ? undefined : {
      title: params.get("tabGroupTitle") || undefined,
      color: params.get("tabGroupColor") || undefined
    },
    background: params.get("background") === "true"
  };
  chrome.tabs.query({}).then((tabs) => {
    const sales = tabs.find((tab) => /linkedin\\.com\\/sales\\/search\\/people/i.test(tab.url || ""));
    if (!sales || sales.id == null) {
      window.__tgaConnect = "no-row";
      return;
    }
    const blanks = tabs.filter((tab) => tab.url === "about:blank");
    return Promise.all(blanks.map((tab) => chrome.tabs.remove(tab.id).catch(() => undefined))).then(() => chrome.runtime.sendMessage({
      type: "connect",
      options,
      selection: { tabIds: [sales.id] }
    }));
  }).then((response) => {
    if (!response) return;
    window.__tgaConnect = response.success ? "ok" : "retry";
  }).catch(() => {
    window.__tgaConnect = "retry";
  });
  return "working";
})()`;

const resetConnectAttempt = `(() => { window.__tgaConnect = ""; return "cleared"; })()`;

function chooseOpenSalesTab(): Promise<void> {
  return (async () => {
    let started = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const status = await runConnectScript(connectSalesTab);
      if (status === "ok") {
        return;
      }
      if (status === "no-tab") {
        if (started) {
          return;
        }
      } else if (status === "working") {
        started = true;
      } else if (status === "no-row" || status === "retry") {
        await runConnectScript(resetConnectAttempt);
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  })().catch(() => undefined);
}

function runConnectScript(js: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("osascript", ["-", js], { stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    const finish = () => resolve(output.trim());
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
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
    const listed = await this.tool("browser_tabs", { action: "list" });
    const listError = toolFailure(listed, "Playwright no pudo ver las pestañas.");
    if (listError) {
      return { ok: false, reason: listError };
    }
    const index = salesTabIndex(messageText(listed));
    if (index === null) {
      return { ok: true };
    }
    const selected = await this.tool("browser_tabs", { action: "select", index });
    const selectError = toolFailure(selected, "Playwright no pudo usar la pestaña abierta.");
    if (selectError) {
      return { ok: false, reason: selectError };
    }
    return { ok: true };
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
