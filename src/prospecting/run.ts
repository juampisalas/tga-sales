import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Runs prospecting on its own. The campaign loop does not call this. */
export function runProspecting(hint = ""): Promise<string> {
  const venvPython = resolve(root, ".venv/bin/python");
  const python = existsSync(venvPython) ? venvPython : "python3";
  const args = ["-m", "steps.prospecting"];
  if (hint.trim()) {
    args.push(hint);
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(python, args, { cwd: root, env: process.env });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("La prospección tardó demasiado."));
    }, 120_000);
    child.stdout.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(safeError(err) || "La prospección no pudo arrancar."));
        return;
      }
      resolvePromise(out.trim());
    });
  });
}

function safeError(text: string): string {
  return text.replace(/sk-[A-Za-z0-9_-]+/g, "sk-…").trim().slice(0, 400);
}
