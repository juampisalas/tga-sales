import { spawn } from "node:child_process";

const script = `on run argv
  set targetUrl to item 1 of argv
  tell application "Google Chrome"
    if (count of windows) is 0 then
      make new window
    end if
    repeat with w in windows
      set tabIndex to 0
      repeat with t in tabs of w
        set tabIndex to tabIndex + 1
        if URL of t contains "linkedin.com/sales" then
          set URL of t to targetUrl
          set active tab index of w to tabIndex
          set index of w to 1
          activate
          set kept to t
          repeat with extraWindow in windows
            set extras to {}
            repeat with extraTab in tabs of extraWindow
              if URL of extraTab contains "linkedin.com/sales" and extraTab is not kept then set end of extras to extraTab
            end repeat
            repeat with extraTab in extras
              close extraTab
            end repeat
          end repeat
          return "ok"
        end if
      end repeat
    end repeat
    tell front window
      make new tab with properties {URL:targetUrl}
    end tell
    activate
    return "ok"
  end tell
end run`;

export function openChromeSalesUrl(url: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    const child = spawn("osascript", ["-", url], { stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", () => resolve({ ok: false, reason: "No pude abrir Chrome." }));
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      resolve({ ok: false, reason: stderr.trim() || "Chrome no abrió el enlace de la búsqueda." });
    });
    child.stdin.write(script);
    child.stdin.end();
  });
}
