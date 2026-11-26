import { placeContactsInSegment } from "../hubspot/segment.ts";
import { chooseAudience, normalizeCountry, quietCutoff, santiagoDayStart, type MailContact } from "./audience.ts";
import { writeDraftCopy } from "./draft-copy.ts";
import type { MailOrder } from "./order.ts";
import { cloneName, segmentName, type MailRules } from "./rules.ts";

const HUBSPOT_API = "https://api.hubapi.com";

export type MailDraft = {
  name: string;
  url: string;
  count: number;
};

export type MailArmResult = {
  ok: boolean;
  report: string;
  drafts: MailDraft[];
  withoutCountry: number;
};

type LoadedContact = MailContact & {
  email: string;
  company: string;
  role: string;
  optout: boolean;
  quarantine: boolean;
  hardBounce: boolean;
  lastEmail: number | null;
};

export async function armMailDrafts(input: {
  order: MailOrder;
  rules: MailRules;
  token: string;
  openAiKey?: string;
  now?: Date;
  fetchImpl?: typeof fetch;
  spendPath: string;
  draftCopy?: (country: string) => Promise<{ subject: string; text: string }>;
}): Promise<MailArmResult> {
  if (!input.token.trim()) {
    return stopped("Falta HUBSPOT_ACCESS_TOKEN. No se consultó HubSpot.");
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? new Date();
  const loaded = await loadContacts({
    token: input.token,
    since: santiagoDayStart(now),
    cutoff: quietCutoff(now, input.rules.quietMonths),
    exclusions: input.rules.exclusions,
    fetchImpl,
  });
  if ("error" in loaded) {
    return stopped(loaded.error);
  }
  const audience = chooseAudience({
    surfe: loaded.surfe,
    fill: loaded.fill,
    cap: input.order.cap,
    countries: input.order.countries,
  });
  const fecha = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const drafts: MailDraft[] = [];
  const notes: string[] = [];
  if (audience.withoutCountry > 0) {
    notes.push(`${audience.withoutCountry} quedaron sin país.`);
  }
  for (const group of audience.byCountry) {
    const name = segmentName(input.rules, fecha, group.country);
    const label = cloneName(fecha, group.country);
    const existing = await findList(name, input.token, fetchImpl);
    if ("error" in existing) {
      return { ok: false, report: existing.error, drafts, withoutCountry: audience.withoutCountry };
    }
    if (existing.id) {
      notes.push(`${group.country} ya tenía el segmento de hoy.`);
      continue;
    }
    const segment = await placeContactsInSegment({
      segmentName: name,
      contactIds: group.ids,
      token: input.token,
      fetchImpl,
    });
    if (!segment.verified || !segment.segmentId) {
      return { ok: false, report: segment.evidence, drafts, withoutCountry: audience.withoutCountry };
    }
    const email = input.order.topic
      ? await createTopicEmail({
          rules: input.rules,
          country: group.country,
          label,
          topic: input.order.topic,
          token: input.token,
          openAiKey: input.openAiKey ?? "",
          spendPath: input.spendPath,
          fetchImpl,
          draftCopy: input.draftCopy,
        })
      : await cloneFixedEmail(input.rules.masterEmailId, label, input.token, fetchImpl);
    if ("error" in email) {
      return { ok: false, report: email.error, drafts, withoutCountry: audience.withoutCountry };
    }
    const assigned = await assignSegment(email.id, input.rules.masterEmailId, segment.segmentId, input.token, fetchImpl);
    if ("error" in assigned) {
      return { ok: false, report: assigned.error, drafts, withoutCountry: audience.withoutCountry };
    }
    drafts.push({
      name: label,
      url: `https://app.hubspot.com/email/${input.rules.portalId}/edit/${email.id}/content`,
      count: group.ids.length,
    });
  }
  const summary = drafts.length > 0
    ? `Quedaron ${drafts.length} borradores.`
    : "No quedó ningún borrador nuevo.";
  return {
    ok: true,
    report: [summary, ...notes].join(" "),
    drafts,
    withoutCountry: audience.withoutCountry,
  };
}

export function rejectMasterEdit(masterId: string, url: string): void {
  const target = /emails\/(?:2026-09\/)?(\d+)/.exec(url)?.[1];
  if (target === masterId && !url.endsWith("/clone")) {
    throw new Error("El correo original no se edita.");
  }
}

async function loadContacts(input: {
  token: string;
  since: string;
  cutoff: number;
  exclusions: string[];
  fetchImpl: typeof fetch;
}): Promise<{ surfe: MailContact[]; fill: MailContact[] } | { error: string }> {
  const surfe = await searchContacts(input.fetchImpl, input.token, {
    filterGroups: [{
      filters: [
        { propertyName: "hs_object_source_detail_1", operator: "EQ", value: "Surfe" },
        { propertyName: "lastmodifieddate", operator: "GTE", value: input.since },
      ],
    }],
  });
  if ("error" in surfe) {
    return surfe;
  }
  const fill = await searchContacts(input.fetchImpl, input.token, {
    filterGroups: [
      { filters: [{ propertyName: "email", operator: "HAS_PROPERTY" }, { propertyName: "hs_email_last_send_date", operator: "LT", value: input.cutoff }] },
      { filters: [{ propertyName: "email", operator: "HAS_PROPERTY" }, { propertyName: "hs_email_last_send_date", operator: "NOT_HAS_PROPERTY" }] },
    ],
  });
  if ("error" in fill) {
    return fill;
  }
  return {
    surfe: surfe.contacts.filter((contact) => keep(contact, input.exclusions, null)).map(plain),
    fill: fill.contacts.filter((contact) => keep(contact, input.exclusions, input.cutoff)).map(plain),
  };
}

function keep(contact: LoadedContact, exclusions: string[], cutoff: number | null): boolean {
  if (!contact.email || contact.optout || contact.quarantine || contact.hardBounce) {
    return false;
  }
  if (cutoff !== null && contact.lastEmail !== null && contact.lastEmail >= cutoff) {
    return false;
  }
  const haystack = `${contact.email} ${contact.country} ${contact.company} ${contact.role}`.toLowerCase();
  return !exclusions.some((line) => line.trim() && haystack.includes(line.trim().toLowerCase()));
}

function plain(contact: LoadedContact): MailContact {
  return { id: contact.id, country: contact.country };
}

async function searchContacts(
  fetchImpl: typeof fetch,
  token: string,
  query: { filterGroups: unknown[] },
): Promise<{ contacts: LoadedContact[] } | { error: string }> {
  const contacts: LoadedContact[] = [];
  let after = "";
  for (let page = 0; page < 30; page += 1) {
    const body: Record<string, unknown> = {
      ...query,
      properties: [
        "email",
        "country",
        "company",
        "jobtitle",
        "hs_email_optout",
        "hs_email_bad_address",
        "hs_email_hard_bounce_reason",
        "hs_email_quarantined",
        "hs_email_last_send_date",
      ],
      limit: 100,
    };
    if (after) {
      body.after = after;
    }
    const response = await fetchImpl(`${HUBSPOT_API}/crm/v3/objects/contacts/search`, {
      method: "POST",
      headers: headers(token),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      return { error: `HubSpot no dejó buscar contactos (${response.status}).` };
    }
    const data = await response.json() as {
      results?: { id?: unknown; properties?: Record<string, string | null> }[];
      paging?: { next?: { after?: unknown } };
    };
    for (const row of data.results ?? []) {
      if (typeof row.id !== "string" || !/^\d+$/.test(row.id)) {
        continue;
      }
      const properties = row.properties ?? {};
      const last = properties.hs_email_last_send_date;
      contacts.push({
        id: row.id,
        email: properties.email?.trim() ?? "",
        country: normalizeCountry(properties.country ?? ""),
        company: properties.company?.trim() ?? "",
        role: properties.jobtitle?.trim() ?? "",
        optout: flag(properties.hs_email_optout),
        quarantine: flag(properties.hs_email_quarantined),
        hardBounce: flag(properties.hs_email_bad_address) || Boolean(properties.hs_email_hard_bounce_reason?.trim()),
        lastEmail: last && /^\d+$/.test(last) ? Number(last) : null,
      });
    }
    const next = data.paging?.next?.after;
    if (typeof next !== "string" || next === "") {
      break;
    }
    after = next;
  }
  return { contacts };
}

async function findList(name: string, token: string, fetchImpl: typeof fetch): Promise<{ id: string | null } | { error: string }> {
  const response = await fetchImpl(`${HUBSPOT_API}/crm/v3/lists/search`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({ query: name, count: 20, offset: 0 }),
  });
  if (!response.ok) {
    return { error: `HubSpot no dejó buscar el segmento (${response.status}).` };
  }
  const data = await response.json() as { lists?: { name?: string; listId?: string | number }[] };
  const found = (data.lists ?? []).find((list) => list.name === name);
  if (!found) {
    return { id: null };
  }
  return { id: found.listId === undefined ? null : String(found.listId) };
}

async function cloneFixedEmail(
  masterId: string,
  label: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<{ id: string } | { error: string }> {
  const first = await fetchImpl(`${HUBSPOT_API}/marketing/v3/emails/clone`, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify({ id: masterId, cloneName: label }),
  });
  let response = first;
  if (response.status === 404) {
    const url = `${HUBSPOT_API}/marketing/emails/2026-09/${masterId}/clone`;
    rejectMasterEdit(masterId, url);
    response = await fetchImpl(url, {
      method: "POST",
      headers: headers(token),
      body: JSON.stringify({ cloneName: label }),
    });
  }
  if (!response.ok) {
    return { error: `HubSpot no clonó el correo (${response.status}).` };
  }
  return emailId(await response.json(), masterId);
}

async function createTopicEmail(input: {
  rules: MailRules;
  country: string;
  label: string;
  topic: string;
  token: string;
  openAiKey: string;
  spendPath: string;
  fetchImpl: typeof fetch;
  draftCopy?: (country: string) => Promise<{ subject: string; text: string }>;
}): Promise<{ id: string } | { error: string }> {
  const copy = input.draftCopy
    ? await input.draftCopy(input.country)
    : await writeDraftCopy({
        apiKey: input.openAiKey,
        rules: input.rules,
        country: input.country,
        topic: input.topic,
        spendPath: input.spendPath,
        fetchImpl: input.fetchImpl,
      });
  if ("error" in copy) {
    return copy;
  }
  const response = await input.fetchImpl(`${HUBSPOT_API}/marketing/emails/2026-09`, {
    method: "POST",
    headers: headers(input.token),
    body: JSON.stringify({
      name: input.label,
      subject: copy.subject,
      templatePath: "@hubspot/email/dnd/welcome.html",
    }),
  });
  if (!response.ok) {
    return { error: `HubSpot no creó el borrador (${response.status}).` };
  }
  return emailId(await response.json(), input.rules.masterEmailId);
}

async function assignSegment(
  emailId: string,
  masterId: string,
  listId: string,
  token: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true } | { error: string }> {
  const body = JSON.stringify({ to: { contactLists: { include: [Number(listId)], exclude: [] } } });
  for (const url of [
    `${HUBSPOT_API}/marketing/v3/emails/${emailId}`,
    `${HUBSPOT_API}/marketing/emails/2026-09/${emailId}`,
  ]) {
    rejectMasterEdit(masterId, url);
    const response = await fetchImpl(url, { method: "PATCH", headers: headers(token), body });
    if (response.ok) {
      return { ok: true };
    }
    if (response.status !== 404) {
      return { error: `HubSpot no asignó el segmento al borrador (${response.status}).` };
    }
  }
  return { error: "HubSpot no asignó el segmento al borrador." };
}

function emailId(body: unknown, masterId: string): { id: string } | { error: string } {
  const id = body && typeof body === "object" && "id" in body ? String(body.id) : "";
  if (!/^\d+$/.test(id)) {
    return { error: "HubSpot no devolvió el id del borrador." };
  }
  if (id === masterId) {
    return { error: "HubSpot devolvió el correo original. No se guardó nada encima." };
  }
  return { id };
}

function headers(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token.trim()}`, "Content-Type": "application/json" };
}

function flag(value: string | null | undefined): boolean {
  return value === "true" || value === "1";
}

function stopped(report: string): MailArmResult {
  return { ok: false, report, drafts: [], withoutCountry: 0 };
}
