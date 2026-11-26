import { createRequire } from "node:module";
import type { Workbook } from "exceljs";
import type { SheetIo } from "./google-sheet.ts";

const JSZip = createRequire(import.meta.url)("jszip") as {
  loadAsync(data: Uint8Array): Promise<{
    files: Record<string, unknown>;
    file(name: string): { async(type: "string"): Promise<string> } | null;
    file(name: string, data: string): void;
    generateAsync(options: { type: "uint8array" }): Promise<Uint8Array>;
  }>;
};

export async function normalizeSpreadsheetXml(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  await Promise.all(Object.keys(zip.files).map(async (name) => {
    if (!name.endsWith(".xml") && !name.endsWith(".rels")) {
      return;
    }
    const file = zip.file(name);
    if (!file) {
      return;
    }
    const text = (await file.async("string"))
      .replace(/^\uFEFF/, "")
      .replace(/xmlns:x=/g, "xmlns=")
      .replace(/<\/x:/g, "</")
      .replace(/<x:/g, "<");
    zip.file(name, text);
  }));
  return zip.generateAsync({ type: "uint8array" });
}

export function workbookSheetIo(workbook: Workbook): SheetIo {
  return {
    async column(tab, letter) {
      const sheet = workbook.getWorksheet(tab);
      if (!sheet) {
        return [];
      }
      const index = letter.toUpperCase().charCodeAt(0) - 64;
      const values: string[] = [];
      for (let row = 1; row <= sheet.rowCount; row += 1) {
        values.push(cellText(sheet.getRow(row).getCell(index).value));
      }
      while (values.length > 0 && values[values.length - 1] === "") {
        values.pop();
      }
      return values;
    },
    async tabs() {
      return workbook.worksheets.map((sheet) => sheet.name);
    },
    async addTab(title) {
      workbook.addWorksheet(title);
    },
    async write(tab, startRow, rows) {
      const sheet = workbook.getWorksheet(tab);
      if (!sheet) {
        return;
      }
      rows.forEach((row, offset) => {
        const target = sheet.getRow(startRow + offset);
        row.forEach((value, column) => {
          target.getCell(column + 1).value = value;
        });
      });
    },
  };
}

function cellText(value: unknown): string {
  if (value == null) {
    return "";
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "object") {
    const record = value as { text?: unknown; hyperlink?: unknown; result?: unknown; richText?: { text?: string }[] };
    if (typeof record.text === "string") {
      return record.text;
    }
    if (typeof record.result === "string" || typeof record.result === "number") {
      return String(record.result);
    }
    if (typeof record.hyperlink === "string") {
      return record.hyperlink;
    }
    if (Array.isArray(record.richText)) {
      return record.richText.map((part) => part.text ?? "").join("");
    }
  }
  return "";
}
