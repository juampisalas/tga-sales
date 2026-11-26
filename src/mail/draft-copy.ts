import { appendSpend } from "./spend.ts";
import type { MailRules } from "./rules.ts";

export async function writeDraftCopy(input: {
  apiKey: string;
  rules: MailRules;
  country: string;
  topic: string;
  spendPath: string;
  fetchImpl?: typeof fetch;
}): Promise<{ subject: string; text: string } | { error: string }> {
  if (!input.apiKey.trim()) {
    return { error: "Falta OPENAI_API_KEY para redactar el borrador nuevo." };
  }
  const language = input.rules.languages[input.country] || "español";
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey.trim()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4.1",
      instructions: [
        "Escribís un correo de marketing para TGA.",
        `Idioma: ${language}. País del destinatario: ${input.country}.`,
        `Tono: ${input.rules.tone}`,
        `Firma:\n${input.rules.signature}`,
        `Llamado a la acción: ${input.rules.cta}`,
        `Enlace: ${input.rules.link}`,
        input.rules.exclusions.length ? `Evitá: ${input.rules.exclusions.join(", ")}.` : "",
        "Respondé con dos partes y nada más:",
        "ASUNTO: una línea",
        "CUERPO:",
        "el texto del correo",
      ].filter(Boolean).join("\n"),
      input: input.topic,
    }),
  });
  if (!response.ok) {
    return { error: `OpenAI no redactó el correo (${response.status}).` };
  }
  const data = await response.json() as {
    output_text?: string;
    output?: { content?: { text?: string }[] }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  appendSpend(input.spendPath, {
    inputTokens: data.usage?.input_tokens ?? 0,
    outputTokens: data.usage?.output_tokens ?? 0,
    webSearches: 0,
  });
  const text = data.output_text || (data.output ?? []).flatMap((item) => item.content ?? []).map((part) => part.text ?? "").join("\n");
  const subject = /^ASUNTO:\s*(.+)$/im.exec(text)?.[1]?.trim() ?? "";
  const body = text.split(/CUERPO:\s*/i)[1]?.trim() ?? "";
  if (!subject || !body) {
    return { error: "La redacción no trajo asunto y cuerpo." };
  }
  return { subject, text: body };
}
