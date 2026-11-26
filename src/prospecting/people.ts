export type Person = {
  pais: string;
  nombre: string;
  cargo: string;
  empresa: string;
  linkedin: string;
  senal: string;
};

export const WEEKLY_CAP = 200;
export const SEARCH_COUNTRIES = ["Chile", "México", "Brasil", "Estados Unidos", "Argentina", "Colombia"] as const;

export function searchHint(country: string, known: string[]): string {
  const skip = known.slice(-80).join(" ");
  const avoid = skip ? ` No repitas estos LinkedIn: ${skip}.` : "";
  return `Esta pasada buscá solo en ${country}. Necesito personas nuevas con LinkedIn público.${avoid}`;
}
export const SHEET_HEADERS = ["país", "nombre", "cargo", "empresa", "linkedin", "señal", "fecha"] as const;

const TIME_ZONE = "America/Santiago";

export function normalizeLinkedIn(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) {
    return null;
  }
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part).toLowerCase());
  if ((parts[0] !== "in" && parts[0] !== "pub") || !parts[1]) {
    return null;
  }
  const path = parts[0] === "in" ? `/in/${parts[1]}` : `/pub/${parts.slice(1, 4).join("/")}`;
  return `https://linkedin.com${path}`.replace(/\/$/, "");
}

export function weekTab(now = new Date()): string {
  return `Semana ${mondayInSantiago(now)}`;
}

export function todayInSantiago(now = new Date()): string {
  return dateParts(now).iso;
}

export function parsePeople(output: string): Person[] {
  const trimmed = output.trim();
  if (!trimmed.startsWith("{")) {
    return [];
  }
  let parsed: { rows?: unknown };
  try {
    parsed = JSON.parse(trimmed) as { rows?: unknown };
  } catch {
    return [];
  }
  if (!Array.isArray(parsed.rows)) {
    return [];
  }
  const people: Person[] = [];
  const seen = new Set<string>();
  for (const row of parsed.rows) {
    if (!row || typeof row !== "object") {
      continue;
    }
    const record = row as Record<string, unknown>;
    const linkedin = normalizeLinkedIn(text(record.linkedin));
    if (!linkedin || seen.has(linkedin)) {
      continue;
    }
    const nombre = text(record.nombre);
    if (!nombre) {
      continue;
    }
    seen.add(linkedin);
    people.push({
      pais: text(record.pais),
      nombre,
      cargo: text(record.cargo),
      empresa: text(record.empresa),
      linkedin,
      senal: text(record.senal),
    });
  }
  return people;
}

export function chooseNewPeople(found: Person[], already: string[], weekCount: number): Person[] {
  const seen = new Set(already.map((url) => normalizeLinkedIn(url)).filter((url): url is string => Boolean(url)));
  const accepted: Person[] = [];
  let room = WEEKLY_CAP - weekCount;
  for (const person of found) {
    if (room <= 0) {
      break;
    }
    const linkedin = normalizeLinkedIn(person.linkedin);
    if (!linkedin || seen.has(linkedin)) {
      continue;
    }
    seen.add(linkedin);
    accepted.push({ ...person, linkedin });
    room -= 1;
  }
  return accepted;
}

export function personCells(person: Person, fecha: string): string[] {
  return [person.pais, person.nombre, person.cargo, person.empresa, person.linkedin, person.senal, fecha];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function mondayInSantiago(now: Date): string {
  const { year, month, day } = dateParts(now);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const weekday = utc.getUTCDay();
  utc.setUTCDate(utc.getUTCDate() - (weekday === 0 ? 6 : weekday - 1));
  return utc.toISOString().slice(0, 10);
}

function dateParts(now: Date): { year: number; month: number; day: number; iso: string } {
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [year, month, day] = iso.split("-").map((part) => Number(part));
  return { year: year ?? 0, month: month ?? 0, day: day ?? 0, iso };
}
