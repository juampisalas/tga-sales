export type MailRules = {
  masterEmailId: string;
  portalId: string;
  cap: number;
  quietMonths: number;
  segmentPattern: string;
  tone: string;
  signature: string;
  cta: string;
  link: string;
  exclusions: string[];
  languages: Record<string, string>;
  priceInputPerMillion: number;
  priceOutputPerMillion: number;
  priceWebSearch: number;
};

const KEYS: Record<string, keyof MailRules> = {
  correo_original: "masterEmailId",
  portal: "portalId",
  cupo: "cap",
  meses_sin_mail: "quietMonths",
  segmento: "segmentPattern",
  precio_entrada_por_millon: "priceInputPerMillion",
  precio_salida_por_millon: "priceOutputPerMillion",
  precio_busqueda_web: "priceWebSearch",
};

export function parseMailRules(text: string): MailRules {
  const rules: MailRules = {
    masterEmailId: "",
    portalId: "",
    cap: 1000,
    quietMonths: 2,
    segmentPattern: "{fecha} {pais}",
    tone: "",
    signature: "",
    cta: "",
    link: "",
    exclusions: [],
    languages: {},
    priceInputPerMillion: 2,
    priceOutputPerMillion: 8,
    priceWebSearch: 0.025,
  };
  let section = "";
  const sectionLines: Record<string, string[]> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      section = heading[1].toLowerCase();
      sectionLines[section] = [];
      continue;
    }
    if (section) {
      if (line) {
        sectionLines[section]?.push(line);
      }
      continue;
    }
    const split = line.indexOf(":");
    if (split === -1) {
      continue;
    }
    const key = KEYS[line.slice(0, split).trim()];
    const value = line.slice(split + 1).trim();
    if (!key) {
      continue;
    }
    if (key === "cap" || key === "quietMonths") {
      rules[key] = Number(value);
    } else if (key === "priceInputPerMillion" || key === "priceOutputPerMillion" || key === "priceWebSearch") {
      rules[key] = Number(value);
    } else if (key === "masterEmailId" || key === "portalId" || key === "segmentPattern") {
      rules[key] = value;
    }
  }
  rules.tone = (sectionLines.tono ?? []).join("\n");
  rules.signature = (sectionLines.firma ?? []).join("\n");
  rules.cta = (sectionLines.llamado ?? []).join("\n");
  rules.link = (sectionLines.enlace ?? []).join("\n");
  rules.exclusions = (sectionLines.exclusiones ?? []).map((line) => line.replace(/^[-*]\s+/, "")).filter(Boolean);
  for (const line of sectionLines.idioma ?? []) {
    const split = line.indexOf(":");
    if (split === -1) {
      continue;
    }
    rules.languages[line.slice(0, split).trim()] = line.slice(split + 1).trim();
  }
  if (!/^\d+$/.test(rules.masterEmailId)) {
    throw new Error("mail-rules.md necesita correo_original con el id del correo fijo.");
  }
  return rules;
}

export function segmentName(rules: MailRules, fecha: string, pais: string): string {
  return rules.segmentPattern.replaceAll("{fecha}", fecha).replaceAll("{pais}", pais);
}

export function cloneName(fecha: string, pais: string): string {
  return `${fecha} ${pais}`;
}
