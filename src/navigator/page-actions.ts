import { fold } from "../interpreter/prompt-interpreter.ts";

const ROLE_WORDS: Record<string, string[]> = {
  "rr. hh.": ["rr. hh.", "rrhh", "rr hh", "recursos humanos"],
  capacitacion: ["capacitacion"],
};

export function missingRoles(pageText: string, roles: readonly string[]): string[] {
  const folded = fold(pageText);
  return roles.filter((role) => !roleWords(role).some((word) => folded.includes(word)));
}

export function pageActionSource(_roles: readonly string[]): string {
  return `async () => {
    const fold = (value) => value.normalize("NFD").replace(/\\p{M}/gu, "").toLowerCase();
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const added = [];
    const already = [];
    const missing = [];
    let note = "";
    const shortText = (el) => fold((el.innerText || "").replace(/\\s+/g, " ").trim());
    const ownText = (el) => {
      const bits = [el.getAttribute("aria-label") || "", el.getAttribute("title") || "", el.getAttribute("alt") || "", el.id || "", el.getAttribute("name") || "", (el.getAttribute("src") || "").slice(0, 180)];
      if (typeof el.className === "string") bits.push(el.className);
      for (const node of el.childNodes || []) {
        if (node.nodeType === 3 && node.textContent) bits.push(node.textContent);
      }
      return bits.join(" ");
    };
    const found = [];
    const hunt = (root) => {
      if (!root || !root.querySelectorAll) return;
      for (const el of root.querySelectorAll("*")) {
        found.push(el);
        if (el.shadowRoot) hunt(el.shadowRoot);
      }
    };
    hunt(document);
    let panel = false;
    for (const el of [...found]) {
      if (el.tagName !== "IFRAME" || !/surfe/.test(fold(ownText(el)))) continue;
      panel = true;
      try {
        if (el.contentDocument) hunt(el.contentDocument);
      } catch {
        panel = true;
      }
    }
    let label = "";
    let surfe = false;
    const notchButton = document.querySelector("#surfe button[data-state]");
    const sidePanel = Boolean(notchButton);
    let notch = null;
    if (notchButton) {
      const box = notchButton.getBoundingClientRect();
      notch = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), state: notchButton.getAttribute("data-state") || "" };
    }
    const selection = found.find((el) => visible(el) && /^\\d+ selected$/.test(shortText(el)));
    if (selection) {
      panel = true;
      const row = selection.parentElement;
      const labelBox = selection.getBoundingClientRect();
      const square = row && [...row.querySelectorAll("input, button, [role=checkbox], div, span")].find((el) => {
        if (el === selection || selection.contains(el) || el.contains(selection)) return false;
        const box = el.getBoundingClientRect();
        return box.width >= 8 && box.width <= 32 && box.height >= 8 && box.height <= 32 && box.right <= labelBox.left + 12;
      });
      if (square && square.getAttribute("aria-checked") !== "true") square.click();
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    hunt(document);
    const addButton = found.find((el) => visible(el) && /^add \\d+$/.test(shortText(el)));
    if (addButton) {
      addButton.click();
      surfe = true;
      label = shortText(addButton);
      panel = true;
    }
    return { added, already, surfe, missing, label, panel, sidePanel, notch, note };
  }`;
}

export function describePageAction(raw: string): string {
  const record = parseActionResult(raw);
  if (!("surfe" in record) && !("missing" in record)) {
    return "No pude leer la página para buscar el botón de Surfe.";
  }
  const added = record.added ?? [];
  const already = record.already ?? [];
  const missing = record.missing ?? [];
  const noRoleWork = added.length === 0 && already.length === 0 && missing.length === 0;
  const loaded = noRoleWork
    ? (record.note || "No pulsé Add.")
    : added.length > 0
      ? `Se cargaron los filtros ${added.join(" y ")}.`
      : already.length > 0
        ? `Los filtros ${already.join(" y ")} ya estaban.`
        : "No había cargos nuevos para cargar.";
  const missingLine = missing.length > 0
    ? `No pude agregar ${missing.join(" y ")}.${record.note ? " " + record.note : ""}`
    : loaded;
  if (record.surfe) {
    const prefix = noRoleWork ? "" : `${missingLine} `;
    return `${prefix}Marqué la selección y pulsé ${record.label || "Add"}.`.trim();
  }
  if (record.panel) {
    return `${missingLine} Surfe está abierto. No encontré el cuadrado junto a selected ni el botón Add.`;
  }
  if (record.sidePanel) {
    if (/pantalla/.test(record.note ?? "")) {
      return missingLine;
    }
    const opened = record.notch?.state === "open" ? "Abrí la pestaña de Surfe. " : "";
    return `${missingLine} ${opened}El botón Add está en el panel lateral de Chrome, fuera de la página.`;
  }
  return `${missingLine} No encontré el panel de Surfe.`;
}

export type PageActionRecord = {
  added?: string[];
  already?: string[];
  surfe?: boolean;
  missing?: string[];
  label?: string;
  panel?: boolean;
  sidePanel?: boolean;
  notch?: { x: number; y: number; state: string } | null;
  note?: string;
};

export function isNextPageControl(label: string): boolean {
  const folded = fold(label);
  return folded === "siguiente" || folded === "siguiente siguiente" || folded === "next" || folded === "next next";
}

export function nextPageSource(): string {
  return `async () => {
    const fold = (value) => value.normalize("NFD").replace(/\\p{M}/gu, "").toLowerCase().replace(/\\s+/g, " ").trim();
    const next = [...document.querySelectorAll("button")].find((el) => {
      const label = fold((el.getAttribute("aria-label") || "") + " " + (el.innerText || ""));
      return label === "siguiente" || label === "siguiente siguiente" || label === "next" || label === "next next";
    });
    if (!next) return { turned: false };
    const disabled = Boolean(next.disabled) || next.getAttribute("aria-disabled") === "true";
    if (disabled) return { turned: false };
    next.scrollIntoView({ block: "center", inline: "center" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const rect = next.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return { turned: false };
    const chromeTop = window.outerHeight - window.innerHeight;
    return {
      turned: true,
      x: Math.round(window.screenX + rect.x + rect.width / 2),
      y: Math.round(window.screenY + chromeTop + rect.y + rect.height / 2),
    };
  }`;
}

export function surfeNotchSource(): string {
  return `() => {
    const button = document.querySelector("#surfe button[data-state]");
    if (!button) return { found: false };
    const rect = button.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return { found: false };
    const chromeTop = window.outerHeight - window.innerHeight;
    return {
      found: true,
      open: button.getAttribute("data-state") === "open",
      x: Math.round(window.screenX + rect.x + rect.width / 2),
      y: Math.round(window.screenY + chromeTop + rect.y + rect.height / 2),
    };
  }`;
}

export function surfeNotchSpot(raw: string): { x: number; y: number } | null {
  const value = parseLoose(raw) as { found?: boolean; open?: boolean; x?: number; y?: number } | null;
  if (!value || value.found !== true || value.open === true) {
    return null;
  }
  if (typeof value.x !== "number" || typeof value.y !== "number") {
    return null;
  }
  return { x: value.x, y: value.y };
}

export function nextPageTurned(raw: string): boolean {
  const value = parseLoose(raw);
  return value?.turned === true;
}

export function nextPageSpot(raw: string): { x: number; y: number } | null {
  const value = parseLoose(raw);
  if (!value || value.turned !== true || typeof value.x !== "number" || typeof value.y !== "number") {
    return null;
  }
  return { x: value.x, y: value.y };
}

export function pageActionRecord(raw: string): PageActionRecord {
  return parseActionResult(raw);
}

export function surfeFollowUpSource(): string {
  return `async () => {
    const fold = (value) => value.normalize("NFD").replace(/\\p{M}/gu, "").toLowerCase();
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const shortText = (el) => fold((el.innerText || "").replace(/\\s+/g, " ").trim());
    const found = [];
    const hunt = (root) => {
      if (!root || !root.querySelectorAll) return;
      for (const el of root.querySelectorAll("*")) {
        found.push(el);
        if (el.shadowRoot) hunt(el.shadowRoot);
      }
    };
    hunt(document);
    let panel = false;
    let label = "";
    let surfe = false;
    const selection = found.find((el) => visible(el) && /^\\d+ selected$/.test(shortText(el)));
    if (selection) {
      panel = true;
      const row = selection.parentElement;
      const labelBox = selection.getBoundingClientRect();
      const square = row && [...row.querySelectorAll("input, button, [role=checkbox], div, span")].find((el) => {
        if (el === selection || selection.contains(el) || el.contains(selection)) return false;
        const box = el.getBoundingClientRect();
        return box.width >= 8 && box.width <= 32 && box.height >= 8 && box.height <= 32 && box.right <= labelBox.left + 12;
      });
      if (square && square.getAttribute("aria-checked") !== "true") square.click();
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    hunt(document);
    const addButton = found.find((el) => visible(el) && /^add \\d+$/.test(shortText(el)));
    if (addButton) {
      addButton.click();
      surfe = true;
      label = shortText(addButton);
      panel = true;
    }
    const notchButton = document.querySelector("#surfe button[data-state]");
    const box = notchButton ? notchButton.getBoundingClientRect() : null;
    return {
      surfe,
      label,
      panel,
      sidePanel: Boolean(notchButton),
      notch: notchButton && box ? { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), state: notchButton.getAttribute("data-state") || "" } : null,
    };
  }`;
}

function parseLoose(raw: string): { turned?: boolean; x?: number; y?: number; surfe?: boolean; missing?: string[] } | null {
  const chunks = [raw.trim()];
  const block = raw.split("### ").find((part) => part.startsWith("Result"));
  if (block) {
    chunks.unshift(block.replace(/^Result\s*/, "").split(/\n### /)[0]?.trim() ?? "");
  }
  for (const chunk of chunks) {
    let value: unknown = chunk;
    for (let attempt = 0; attempt < 3 && typeof value === "string"; attempt += 1) {
      const text = value.trim();
      if (!text) {
        break;
      }
      try {
        value = JSON.parse(text);
      } catch {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start >= 0 && end > start) {
          try {
            value = JSON.parse(text.slice(start, end + 1));
          } catch {
            break;
          }
        } else {
          break;
        }
      }
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as { turned?: boolean; x?: number; y?: number; surfe?: boolean; missing?: string[] };
    }
  }
  return null;
}

function parseActionResult(raw: string): PageActionRecord {
  const value = parseLoose(raw);
  if (value && ("surfe" in value || "missing" in value)) {
    return value as PageActionRecord;
  }
  return {};
}

function roleWords(role: string): string[] {
  return ROLE_WORDS[fold(role)] ?? [fold(role)];
}
