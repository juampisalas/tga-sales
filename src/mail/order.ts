import type { MailRules } from "./rules.ts";

export type MailOrder = {
  cap: number;
  countries: string[] | null;
  topic: string;
  reading: string;
};

const COUNTRY_PATTERNS: [RegExp, string][] = [
  [/estados unidos|\bunited states\b|\busa\b|\bee\.?\s*uu\.?\b/i, "Estados Unidos"],
  [/m[eé]xico|\bmexico\b/i, "México"],
  [/\bbrasil\b|\bbrazil\b/i, "Brasil"],
  [/\bchile\b/i, "Chile"],
  [/\bargentina\b/i, "Argentina"],
  [/\bcolombia\b/i, "Colombia"],
];

export function readMailChat(text: string, rules: MailRules): MailOrder {
  const chat = text.trim();
  const cap = readCap(chat, rules.cap);
  const countries = readCountries(chat);
  const topic = readTopic(chat);
  const who = countries ? countries.join(", ") : "todos los países";
  const what = topic ? `borrador nuevo sobre ${topic}` : "clon del correo fijo";
  return {
    cap,
    countries,
    topic,
    reading: `${cap} contactos, ${who}, ${what}.`,
  };
}

function readCap(text: string, fallback: number): number {
  const withoutOld = text.replace(/en vez de mil/gi, " ");
  const target = withoutOld.match(/\b(?:para|son|a)\s+(\d{1,5})\b/i)
    ?? withoutOld.match(/\b(\d{1,5})\s*(?:personas|contactos|mails|correos)\b/i);
  if (!target?.[1]) {
    return fallback;
  }
  const cap = Number(target[1]);
  return cap > 0 ? cap : fallback;
}

function readCountries(text: string): string[] | null {
  if (/\btodos los pa[ií]ses\b/i.test(text)) {
    return null;
  }
  const found: string[] = [];
  for (const [pattern, name] of COUNTRY_PATTERNS) {
    if (pattern.test(text) && !found.includes(name)) {
      found.push(name);
    }
  }
  return found.length > 0 ? found : null;
}

function readTopic(text: string): string {
  const match = text.match(/\botra cosa[:,]?\s+(.+)$/i)
    ?? text.match(/\b(?:tema|asunto)\b(?:\s+es)?\s*:?\s+(.+)$/i)
    ?? text.match(/\bsobre\s+(.+)$/i);
  if (!match?.[1]) {
    return "";
  }
  return match[1].replace(/\s+y\s+para\s+\d+.*$/i, "").trim().replace(/[.\s]+$/, "");
}
