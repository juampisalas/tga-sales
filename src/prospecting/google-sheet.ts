import { createRequire } from "node:module";
import type { Workbook } from "exceljs";
import { saveEnvValues } from "../config/load-env.ts";
import {
  SHEET_HEADERS,
  WEEKLY_CAP,
  chooseNewPeople,
  normalizeLinkedIn,
  personCells,
  todayInSantiago,
  weekTab,
  type Person,
} from "./people.ts";
import { normalizeSpreadsheetXml, workbookSheetIo } from "./xlsx-book.ts";

const { Workbook: ExcelWorkbook } = createRequire(import.meta.url)("exceljs") as typeof import("exceljs");

export type SheetSnapshot = {
  connected: boolean;
  weekLabel: string;
  weekCount: number;
  sheetUrl: string;
  error?: string;
};

export function sheetFailureMessage(payload: unknown): string {
  const message = payload && typeof payload === "object" && "error" in payload
    ? String((payload as { error?: { message?: unknown } }).error?.message ?? "")
    : "";
  if (message.includes("Office file")) {
    return "La planilla es un Excel. En Drive, abrila y guardala como hoja de cálculo de Google.";
  }
  return "La planilla no dejó guardar.";
}

export type ProspectingSheet = {
  snapshot(): Promise<SheetSnapshot>;
  save(people: Person[]): Promise<{ added: number; weekCount: number; saved: Person[] }>;
  exportWeekCsv(): Promise<string | null>;
  knownLinkedIns?(): Promise<string[]>;
};

export type SheetIo = {
  column(tab: string, letter: string): Promise<string[]>;
  tabs(): Promise<string[]>;
  addTab(title: string): Promise<void>;
  write(tab: string, startRow: number, rows: string[][]): Promise<void>;
};

const GOOGLE_SCOPES = "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive";
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const GOOGLE_REDIRECT_URI = "http://127.0.0.1:8787/api/google/callback";

export function spreadsheetUrl(id: string): string {
  return `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`;
}

export function googleConnectUrl(env: NodeJS.ProcessEnv, state: string): string | null {
  const clientId = env.GOOGLE_SHEETS_CLIENT_ID?.trim();
  if (!clientId) {
    return null;
  }
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", GOOGLE_REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", state);
  return url.toString();
}

export async function exchangeGoogleCode(env: NodeJS.ProcessEnv, code: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_SHEETS_CLIENT_ID?.trim() ?? "",
      client_secret: env.GOOGLE_SHEETS_CLIENT_SECRET?.trim() ?? "",
      redirect_uri: GOOGLE_REDIRECT_URI,
      grant_type: "authorization_code",
    }),
  });
  if (!response.ok) {
    throw new Error("Google no aceptó la conexión.");
  }
  const body = await response.json() as { refresh_token?: string };
  if (!body.refresh_token) {
    throw new Error("Google no devolvió un permiso para volver a entrar.");
  }
  return body.refresh_token;
}

export function rememberGoogleRefreshToken(path: string, refreshToken: string, env: NodeJS.ProcessEnv = process.env): void {
  saveEnvValues(path, { GOOGLE_SHEETS_REFRESH_TOKEN: refreshToken }, env);
}

export async function saveToSheet(io: SheetIo, people: Person[], now = new Date()): Promise<{ added: number; weekCount: number; weekLabel: string; saved: Person[] }> {
  const weekLabel = weekTab(now);
  const base = (await io.column("Base", "E")).slice(1);
  const tabs = await io.tabs();
  const weekReady = tabs.includes(weekLabel);
  const weekUrls = weekReady ? (await io.column(weekLabel, "E")).slice(1) : [];
  const weekCount = weekUrls.filter((value) => normalizeLinkedIn(value)).length;
  const accepted = chooseNewPeople(people, [...base, ...weekUrls], weekCount);
  if (accepted.length === 0) {
    return { added: 0, weekCount, weekLabel, saved: [] };
  }
  if (!weekReady) {
    await io.addTab(weekLabel);
    await io.write(weekLabel, 1, [SHEET_HEADERS.slice()]);
  }
  const fecha = todayInSantiago(now);
  const rows = accepted.map((person) => personCells(person, fecha));
  const baseRow = Math.max(3, lastLinkedInRow(await io.column("Base", "E")) + 1);
  const weekRow = Math.max(2, lastLinkedInRow(await io.column(weekLabel, "E")) + 1);
  await io.write("Base", baseRow, rows);
  await io.write(weekLabel, weekRow, rows);
  return { added: accepted.length, weekCount: Math.min(WEEKLY_CAP, weekCount + accepted.length), weekLabel, saved: accepted };
}

function lastLinkedInRow(values: string[]): number {
  let last = 0;
  values.forEach((value, index) => {
    if (normalizeLinkedIn(value)) {
      last = index + 1;
    }
  });
  return last;
}

export function googleProspectingSheet(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): ProspectingSheet {
  const id = env.GOOGLE_SPREADSHEET_ID?.trim() ?? "";
  const sheetUrl = id ? spreadsheetUrl(id) : "";
  let access: { token: string; until: number } | null = null;
  let cached: { at: number; snapshot: SheetSnapshot } | null = null;

  async function token(force = false): Promise<string> {
    if (!force && access && access.until > Date.now() + 30_000) {
      return access.token;
    }
    access = null;
    const response = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.GOOGLE_SHEETS_CLIENT_ID?.trim() ?? "",
        client_secret: env.GOOGLE_SHEETS_CLIENT_SECRET?.trim() ?? "",
        refresh_token: env.GOOGLE_SHEETS_REFRESH_TOKEN?.trim() ?? "",
        grant_type: "refresh_token",
      }),
    });
    if (!response.ok) {
      throw new Error("Google no aceptó la conexión.");
    }
    const body = await response.json() as { access_token?: string; expires_in?: number };
    if (!body.access_token) {
      throw new Error("Google no aceptó la conexión.");
    }
    access = { token: body.access_token, until: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }

  async function sheets(path: string, init: RequestInit = {}): Promise<Response> {
    const bearer = await token();
    const response = await fetchImpl(`https://sheets.googleapis.com/v4/spreadsheets/${id}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", ...init.headers },
    });
    if (response.status === 404) {
      throw new Error("No encuentro la planilla.");
    }
    if (!response.ok) {
      let payload: unknown = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }
      throw new Error(sheetFailureMessage(payload));
    }
    return response;
  }

  const io: SheetIo = {
    async column(tab, letter) {
      const response = await sheets(`/values/${encodeURIComponent(a1(tab, `${letter}:${letter}`))}`);
      const body = await response.json() as { values?: string[][] };
      return (body.values ?? []).map((row) => row[0] ?? "");
    },
    async tabs() {
      const response = await sheets("?fields=sheets.properties.title");
      const body = await response.json() as { sheets?: { properties?: { title?: string } }[] };
      return (body.sheets ?? []).map((sheet) => sheet.properties?.title ?? "").filter(Boolean);
    },
    async addTab(title) {
      await sheets(":batchUpdate", { method: "POST", body: JSON.stringify({ requests: [{ addSheet: { properties: { title } } }] }) });
    },
    async write(tab, startRow, rows) {
      await sheets(`/values/${encodeURIComponent(a1(tab, `A${startRow}`))}?valueInputOption=USER_ENTERED`, {
        method: "PUT",
        body: JSON.stringify({ values: rows }),
      });
    },
  };

  function blank(): SheetSnapshot {
    return { connected: Boolean(env.GOOGLE_SHEETS_REFRESH_TOKEN?.trim() && id), weekLabel: weekTab(), weekCount: 0, sheetUrl };
  }

  async function drive(method: "GET" | "PATCH", body?: Uint8Array): Promise<Response> {
    const url = method === "GET"
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`
      : `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`;
    const request = async (force: boolean) => fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${await token(force)}`,
        ...(body ? { "content-type": XLSX_TYPE } : {}),
      },
      body: body ? new Blob([body as BlobPart]) : undefined,
    });
    let response = await request(false);
    if (response.status === 403) {
      response = await request(true);
    }
    if (response.status === 403) {
      throw new Error("Conectá Google de nuevo para guardar en tu Excel.");
    }
    if (!response.ok) {
      throw new Error("La planilla no dejó guardar.");
    }
    return response;
  }

  async function loadWorkbook(): Promise<Workbook> {
    const response = await drive("GET");
    const workbook = new ExcelWorkbook();
    const normalized = await normalizeSpreadsheetXml(new Uint8Array(await response.arrayBuffer()));
    await workbook.xlsx.load(Buffer.from(normalized) as never);
    return workbook;
  }

  async function weekSnapshot(book: SheetIo): Promise<SheetSnapshot> {
    const tabs = await book.tabs();
    const weekLabel = weekTab();
    const weekUrls = tabs.includes(weekLabel) ? await book.column(weekLabel, "E") : [];
    return { connected: true, weekLabel, weekCount: weekUrls.filter((value) => normalizeLinkedIn(value)).length, sheetUrl };
  }

  return {
    async snapshot() {
      const current = blank();
      if (!current.connected) {
        return { ...current, connected: false };
      }
      if (cached && Date.now() - cached.at < 15_000) {
        return cached.snapshot;
      }
      try {
        const snapshot = await weekSnapshot(io);
        cached = { at: Date.now(), snapshot };
        return snapshot;
      } catch (error) {
        if (!isExcel(error)) {
          const message = error instanceof Error ? error.message : "La planilla no dejó guardar.";
          return { ...current, error: message };
        }
        try {
          const snapshot = await weekSnapshot(workbookSheetIo(await loadWorkbook()));
          cached = { at: Date.now(), snapshot };
          return snapshot;
        } catch (xlsxError) {
          const message = xlsxError instanceof Error ? xlsxError.message : "La planilla no dejó guardar.";
          return { ...current, error: message };
        }
      }
    },
    async knownLinkedIns() {
      const urls = async (book: SheetIo) => (await book.column("Base", "E")).flatMap((value) => {
        const linkedin = normalizeLinkedIn(value);
        return linkedin ? [linkedin] : [];
      });
      try {
        return await urls(io);
      } catch (error) {
        if (!isExcel(error)) {
          return [];
        }
        return urls(workbookSheetIo(await loadWorkbook()));
      }
    },
    async save(people) {
      try {
        const saved = await saveToSheet(io, people);
        cached = null;
        return { added: saved.added, weekCount: saved.weekCount, saved: saved.saved };
      } catch (error) {
        if (!isExcel(error)) {
          throw error;
        }
        const workbook = await loadWorkbook();
        const saved = await saveToSheet(workbookSheetIo(workbook), people);
        await drive("PATCH", new Uint8Array(await workbook.xlsx.writeBuffer()));
        cached = null;
        return { added: saved.added, weekCount: saved.weekCount, saved: saved.saved };
      }
    },
    async exportWeekCsv() {
      const snap = await this.snapshot();
      if (!snap.connected || snap.weekCount === 0 || snap.error) {
        return null;
      }
      try {
        const response = await sheets(`/values/${encodeURIComponent(a1(snap.weekLabel, "A:G"))}`);
        const body = await response.json() as { values?: string[][] };
        return (body.values ?? []).map((row) => row.map(csvCell).join(",")).join("\n");
      } catch (error) {
        if (!isExcel(error)) {
          throw error;
        }
        const book = workbookSheetIo(await loadWorkbook());
        const columns = await Promise.all(["A", "B", "C", "D", "E", "F", "G"].map((letter) => book.column(snap.weekLabel, letter)));
        const height = Math.max(0, ...columns.map((column) => column.length));
        const rows = Array.from({ length: height }, (_, index) => columns.map((column) => column[index] ?? ""));
        return rows.map((row) => row.map(csvCell).join(",")).join("\n");
      }
    },
  };
}

function isExcel(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Excel");
}

function a1(tab: string, cells: string): string {
  return `'${tab.replaceAll("'", "''")}'!${cells}`;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value;
}
