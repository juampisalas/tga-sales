const REGIONS: { names: string[]; id: string; text: string }[] = [
  { names: ["chile"], id: "104621616", text: "Chile" },
  { names: ["mexico"], id: "103323778", text: "México" },
  { names: ["brasil", "brazil"], id: "106057199", text: "Brasil" },
  { names: ["usa", "eeuu", "estados unidos", "united states"], id: "103644278", text: "United States" },
  { names: ["argentina"], id: "100446943", text: "Argentina" },
  { names: ["colombia"], id: "100876405", text: "Colombia" },
];

const FUNCTIONS: { names: string[]; id: string; text: string }[] = [
  { names: ["1", "accounting", "contabilidad"], id: "1", text: "Accounting" },
  { names: ["2", "administrative", "administracion"], id: "2", text: "Administrative" },
  { names: ["3", "arts and design"], id: "3", text: "Arts and Design" },
  { names: ["4", "business development"], id: "4", text: "Business Development" },
  { names: ["5", "community and social services"], id: "5", text: "Community and Social Services" },
  { names: ["6", "consulting", "consultoria"], id: "6", text: "Consulting" },
  { names: ["7", "education", "educacion"], id: "7", text: "Education" },
  { names: ["8", "engineering", "ingenieria"], id: "8", text: "Engineering" },
  { names: ["9", "entrepreneurship"], id: "9", text: "Entrepreneurship" },
  { names: ["10", "finance", "finanzas"], id: "10", text: "Finance" },
  { names: ["11", "healthcare services", "salud"], id: "11", text: "Healthcare Services" },
  { names: ["12", "human resources", "recursos humanos", "rr. hh.", "rrhh", "rr hh"], id: "12", text: "Recursos humanos" },
  { names: ["13", "information technology"], id: "13", text: "Information Technology" },
  { names: ["14", "legal"], id: "14", text: "Legal" },
  { names: ["15", "marketing"], id: "15", text: "Marketing" },
  { names: ["16", "media and communication"], id: "16", text: "Media and Communication" },
  { names: ["17", "military and protective services"], id: "17", text: "Military and Protective Services" },
  { names: ["18", "operations", "operaciones"], id: "18", text: "Operations" },
  { names: ["19", "product management"], id: "19", text: "Product Management" },
  { names: ["20", "program and project management"], id: "20", text: "Program and Project Management" },
  { names: ["21", "purchasing"], id: "21", text: "Purchasing" },
  { names: ["22", "quality assurance"], id: "22", text: "Quality Assurance" },
  { names: ["23", "real estate"], id: "23", text: "Real Estate" },
  { names: ["24", "research"], id: "24", text: "Research" },
  { names: ["25", "sales", "ventas"], id: "25", text: "Sales" },
  { names: ["26", "customer success and support", "support"], id: "26", text: "Customer Success and Support" },
];

const INDUSTRIES: { names: string[]; id: string; text: string }[] = [
  { names: ["retail"], id: "27", text: "retail" },
  { names: ["logistica", "logística"], id: "116", text: "logística" },
  { names: ["salud"], id: "14", text: "salud" },
  { names: ["farmaceutica", "farmacéutica"], id: "15", text: "farmacéutica" },
];

const HEADCOUNT = [
  { id: "B", text: "1-10", min: 1 },
  { id: "C", text: "11-50", min: 11 },
  { id: "D", text: "51-200", min: 51 },
  { id: "E", text: "201-500", min: 201 },
  { id: "F", text: "501-1000", min: 501 },
  { id: "G", text: "1001-5000", min: 1001 },
  { id: "H", text: "5001-10000", min: 5001 },
  { id: "I", text: "10001+", min: 10001 },
] as const;

export type SearchFilterChoice = {
  countries?: string[];
  functions?: string[];
  titles?: string[];
  industries?: string[];
  minEmployees?: number | null;
};

export type SearchProfile = {
  countries: string[];
  industries: string[];
  roles: string[];
  minEmployees: number;
};

export function rememberProfile(choice: SearchFilterChoice, profile: SearchProfile): SearchFilterChoice {
  const namedJob = (choice.functions?.length ?? 0) > 0 || (choice.titles?.length ?? 0) > 0;
  const jobs = namedJob
    ? { functions: choice.functions ?? [], titles: choice.titles ?? [] }
    : splitRoles(profile.roles);
  return {
    countries: profile.countries,
    industries: profile.industries,
    functions: jobs.functions,
    titles: jobs.titles,
    minEmployees: profile.minEmployees,
  };
}

export async function salesSearchLink(input: {
  instruction: string;
  apiKey: string;
  profile?: SearchProfile;
  fetchImpl?: typeof fetch;
}): Promise<{ url: string } | { error: string }> {
  if (!input.apiKey.trim()) {
    return { error: "Falta OPENAI_API_KEY para armar el enlace de Sales Navigator." };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.apiKey.trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4.1",
        instructions: [
          "Leé el pedido y elegí filtros de LinkedIn Sales Navigator.",
          "Respondé solo JSON: {\"countries\":[],\"functions\":[],\"titles\":[],\"industries\":[],\"minEmployees\":null}.",
          "countries: Chile, México, Brasil, USA, Argentina, Colombia.",
          "functions: solo un id del 1 al 26. Recursos humanos es 12. Capacitación no es una función.",
          "titles: cargos que no son una función, como capacitación o director de RR. HH. Van al filtro de cargo actual, no al buscador.",
          "industries: retail, logística, salud, farmacéutica, si el pedido nombra un rubro.",
          "minEmployees: el mínimo de empleados de la empresa, o null si no lo pidió.",
          "No armes una URL. No uses el buscador de keywords.",
        ].join(" "),
        input: input.instruction,
      }),
    });
  } catch {
    return { error: "OpenAI no respondió al armar el enlace." };
  }
  if (!response.ok) {
    return { error: `OpenAI no armó el enlace (${response.status}).` };
  }
  const data = await response.json() as {
    output_text?: string;
    output?: { content?: { text?: string }[] }[];
  };
  const text = data.output_text || (data.output ?? []).flatMap((item) => item.content ?? []).map((part) => part.text ?? "").join("\n");
  const choice = readChoice(text);
  if (!choice) {
    return { error: "OpenAI no devolvió los filtros de la búsqueda." };
  }
  const url = salesFilterUrl(input.profile ? rememberProfile(choice, input.profile) : choice);
  if (!url) {
    return { error: "El pedido no tiene un filtro de Sales Navigator para abrir." };
  }
  return { url };
}

export function salesFilterUrl(choice: SearchFilterChoice): string | null {
  const filters: string[] = [];
  const regions = unique(choice.countries ?? []).flatMap((name) => {
    const region = REGIONS.find((item) => item.names.includes(fold(name)));
    return region ? [region] : [];
  });
  if (regions.length > 0) {
    filters.push(filter("REGION", regions.map((region) => value(region.id, region.text))));
  }
  const functions = unique(choice.functions ?? []).flatMap((name) => {
    const job = FUNCTIONS.find((item) => item.names.includes(fold(name)));
    return job ? [job] : [];
  });
  if (functions.length > 0) {
    filters.push(filter("FUNCTION", functions.map((job) => value(job.id, job.text))));
  }
  const titles = unique(choice.titles ?? []).map(plain).filter(Boolean);
  if (titles.length > 0) {
    filters.push(filter("CURRENT_TITLE", titles.map((title) => value(null, title))));
  }
  const industries = unique(choice.industries ?? []).flatMap((name) => {
    const industry = INDUSTRIES.find((item) => item.names.includes(fold(name)));
    return industry ? [industry] : [];
  });
  if (industries.length > 0) {
    filters.push(filter("INDUSTRY", industries.map((industry) => value(industry.id, industry.text))));
  }
  if (typeof choice.minEmployees === "number" && choice.minEmployees > 0) {
    const buckets = HEADCOUNT.filter((bucket) => bucket.min >= choice.minEmployees!);
    if (buckets.length > 0) {
      filters.push(filter("COMPANY_HEADCOUNT", buckets.map((bucket) => value(bucket.id, bucket.text))));
    }
  }
  if (filters.length === 0) {
    return null;
  }
  const query = `(spellCorrectionEnabled:true,filters:List(${filters.join(",")}))`;
  return `https://www.linkedin.com/sales/search/people?query=${encodeURIComponent(query)}`;
}

export function normalizeSalesUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/[.,;]+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (url.protocol !== "https:" || host !== "linkedin.com" || !url.pathname.startsWith("/sales/search/people")) {
    return null;
  }
  url.protocol = "https:";
  url.hostname = "www.linkedin.com";
  return url.toString();
}

function splitRoles(roles: string[]): { functions: string[]; titles: string[] } {
  const functions: string[] = [];
  const titles: string[] = [];
  for (const role of roles) {
    const job = FUNCTIONS.find((item) => item.names.includes(fold(role)));
    if (job) {
      functions.push(job.id);
    } else if (plain(role)) {
      titles.push(role);
    }
  }
  return { functions, titles };
}

function readChoice(text: string): SearchFilterChoice | null {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) {
    return null;
  }
  try {
    const parsed = JSON.parse(json) as SearchFilterChoice;
    return {
      countries: strings(parsed.countries),
      functions: strings(parsed.functions),
      titles: strings(parsed.titles),
      industries: strings(parsed.industries),
      minEmployees: typeof parsed.minEmployees === "number" ? parsed.minEmployees : null,
    };
  } catch {
    return null;
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function filter(type: string, values: string[]): string {
  return `(type:${type},values:List(${values.join(",")}))`;
}

function value(id: string | null, text: string): string {
  const label = plain(text);
  return id ? `(id:${id},text:${label},selectionType:INCLUDED)` : `(text:${label},selectionType:INCLUDED)`;
}

function plain(text: string): string {
  return text.replace(/[(),:]/g, " ").replace(/\s+/g, " ").trim();
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const key = fold(value);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(value);
  }
  return result;
}

function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}
