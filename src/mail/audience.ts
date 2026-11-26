import { todayInSantiago } from "../prospecting/people.ts";

export type MailContact = {
  id: string;
  country: string;
};

export type CountryGroup = {
  country: string;
  ids: string[];
};

const COUNTRY_ALIASES: Record<string, string> = {
  chile: "Chile",
  mexico: "México",
  méxico: "México",
  brasil: "Brasil",
  brazil: "Brasil",
  argentina: "Argentina",
  colombia: "Colombia",
  "united states": "Estados Unidos",
  "united states of america": "Estados Unidos",
  usa: "Estados Unidos",
  us: "Estados Unidos",
  eeuu: "Estados Unidos",
  "ee.uu.": "Estados Unidos",
  "estados unidos": "Estados Unidos",
};

export function normalizeCountry(raw: string): string {
  const key = raw.trim().toLowerCase();
  if (!key) {
    return "";
  }
  return COUNTRY_ALIASES[key] ?? raw.trim();
}

export function chooseAudience(input: {
  surfe: MailContact[];
  fill: MailContact[];
  cap: number;
  countries: string[] | null;
}): { chosen: MailContact[]; byCountry: CountryGroup[]; withoutCountry: number } {
  const allowed = input.countries ? new Set(input.countries) : null;
  const seen = new Set<string>();
  const chosen: MailContact[] = [];
  for (const contact of [...input.surfe, ...input.fill]) {
    if (chosen.length >= input.cap) {
      break;
    }
    if (!/^\d+$/.test(contact.id) || seen.has(contact.id)) {
      continue;
    }
    const country = normalizeCountry(contact.country);
    if (allowed && !allowed.has(country)) {
      continue;
    }
    seen.add(contact.id);
    chosen.push({ id: contact.id, country });
  }
  const groups = new Map<string, string[]>();
  let withoutCountry = 0;
  for (const contact of chosen) {
    if (!contact.country) {
      withoutCountry += 1;
      continue;
    }
    const ids = groups.get(contact.country) ?? [];
    ids.push(contact.id);
    groups.set(contact.country, ids);
  }
  return {
    chosen,
    byCountry: [...groups.entries()].map(([country, ids]) => ({ country, ids })),
    withoutCountry,
  };
}

export function santiagoDayStart(now = new Date()): string {
  const day = todayInSantiago(now);
  const [year, month, date] = day.split("-").map((part) => Number(part));
  const guess = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1, 15, 0, 0));
  const hour = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(guess));
  const minute = Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Santiago",
    minute: "2-digit",
  }).format(guess));
  const offsetHours = hour + minute / 60 - 15;
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1) - offsetHours * 3_600_000).toISOString();
}

export function quietCutoff(now: Date, months: number): number {
  const copy = new Date(now.getTime());
  copy.setUTCMonth(copy.getUTCMonth() - months);
  return copy.getTime();
}
