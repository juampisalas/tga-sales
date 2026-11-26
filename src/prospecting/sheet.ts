import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type ProspectingRow = {
  pais: string;
  nombre: string;
  senal: string;
  url: string;
};

const projectRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");

export function prospectingDirectory(root = projectRoot): string {
  return join(root, "data", "prospecting");
}

export function latestProspectingSheet(root = projectRoot): string | null {
  let names: string[];
  try {
    names = readdirSync(prospectingDirectory(root)).filter((name) => /^[\w.-]+\.csv$/.test(name));
  } catch {
    return null;
  }
  names.sort();
  const name = names.at(-1);
  return name ? join(prospectingDirectory(root), name) : null;
}

export function readProspectingRows(root = projectRoot): ProspectingRow[] {
  const file = latestProspectingSheet(root);
  if (!file) {
    return [];
  }
  const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  return text.split(/\r?\n/).slice(1).flatMap((line) => {
    const cols = parseCsvLine(line);
    if (cols.length < 4 || cols.every((col) => col === "")) {
      return [];
    }
    return [{ pais: cols[0] ?? "", nombre: cols[1] ?? "", senal: cols[2] ?? "", url: cols[3] ?? "" }];
  });
}

function parseCsvLine(line: string): string[] {
  const cols: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted && char === "\"" && line[i + 1] === "\"") {
      current += "\"";
      i += 1;
    } else if (char === "\"") {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cols.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cols.push(current);
  return cols;
}
