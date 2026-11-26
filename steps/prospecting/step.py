import json
import re
from urllib.parse import unquote

from shared.openai_client import client
from shared.spend import record_response

from steps.base import Step

NO_SIGNAL = "No hay señal. La búsqueda no dejó una página que nombre una empresa o una persona."
MAX_ROWS = 12

TASK = (
    "Buscá ahora en la web pública personas senior para TGA. "
    "Países: Chile, México, Brasil, Estados Unidos, Argentina y Colombia. "
    "Cargos: dirección de capacitación, L&D, desarrollo organizacional o diseño instruccional. "
    "En Chile, también RR. HH., HSE o compliance. "
    "La señal es una empresa que necesita capacitarse: academia interna, búsqueda de L&D, onboarding, compliance o capacitación. "
    "Respondé solo con filas, como máximo 12, sin títulos ni comentarios. "
    "Cada fila tiene esta forma: País | Nombre | Cargo | Empresa | LinkedIn | Señal corta. "
    "El LinkedIn tiene que ser un perfil público que encontraste. "
    "Si la búsqueda no deja un LinkedIn, respondé una sola línea: No hay señal."
)


class Prospecting(Step):
    name = "prospecting"
    instructions = (
        "Trabajás por tu cuenta, aparte de la lista diaria de Sales Navigator. "
        "Buscás en la web pública señales de empresas que necesitan capacitarse: academias internas, "
        "búsquedas de L&D, onboarding, compliance o capacitación. "
        "También marcás perfiles muy senior para TGA: dirección de capacitación, L&D, desarrollo organizacional "
        "o diseño instruccional. En Chile, además, RR. HH., HSE o compliance. "
        "Cada fila es una persona y lleva su LinkedIn público. "
        "Solo podés nombrarla si ese LinkedIn apareció en una página que la búsqueda encontró. "
        "La señal cabe en pocas palabras. No escribas introducciones, resúmenes ni ofertas de seguir buscando. "
        "Si no hay un LinkedIn, respondé solo: No hay señal. "
        "No inicies sesión, no mandes mensajes y no esperes a Surfe ni a HubSpot."
    )

    def run(self, task: str) -> str:
        response = self.client.responses.create(
            model=self.model,
            instructions=self.instructions,
            input=task,
            tools=[{
                "type": "web_search",
                "user_location": {"type": "approximate"},
            }],
            include=["web_search_call.action.sources"],
        )
        record_response(response)
        urls = citation_urls(response)
        text = str(getattr(response, "output_text", "") or "")
        rows = findings(text, urls)
        seen = {row["linkedin"] for row in rows}
        for person in people_from_citations(response):
            if person["linkedin"] in seen:
                continue
            seen.add(person["linkedin"])
            rows.append(person)
            if len(rows) == MAX_ROWS:
                break
        if not rows:
            return NO_SIGNAL
        return json.dumps({"rows": rows}, ensure_ascii=False)


def findings(text: str, urls: list[str]) -> list[dict[str, str]]:
    allowed = {profile for url in urls if (profile := linkedin_profile(url))}
    rows: list[dict[str, str]] = []
    seen: set[str] = set()
    for line in text.splitlines():
        parts = [part.strip(" *-") for part in line.split("|")]
        parts = [part for part in parts if part]
        if len(parts) < 6:
            continue
        country, name, role, company, raw_url, signal = parts[:6]
        country = country or country_from_linkedin(raw_url)
        linkedin = linkedin_profile(raw_url)
        if not name or not linkedin or linkedin in seen or linkedin not in allowed:
            continue
        seen.add(linkedin)
        rows.append({
            "pais": country,
            "nombre": name,
            "cargo": role,
            "empresa": company,
            "linkedin": linkedin,
            "senal": signal,
        })
        if len(rows) == MAX_ROWS:
            break
    return rows


def people_from_citations(response: object) -> list[dict[str, str]]:
    people: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in _field(response, "output", []) or []:
        for part in _field(item, "content", []) or []:
            for note in _field(part, "annotations", []) or []:
                if _field(note, "type") not in (None, "url_citation"):
                    continue
                linkedin = linkedin_profile(str(_field(note, "url") or ""))
                if not linkedin or linkedin in seen:
                    continue
                raw_url = str(_field(note, "url") or "")
                person = person_from_title(str(_field(note, "title") or ""), linkedin, raw_url)
                if not person:
                    continue
                seen.add(linkedin)
                people.append(person)
    return people


def country_from_linkedin(raw: str) -> str:
    match = re.search(r"https?://([a-z]{2})\.linkedin\.com/", raw, re.IGNORECASE)
    if not match:
        return ""
    return {
        "ar": "Argentina",
        "br": "Brasil",
        "cl": "Chile",
        "co": "Colombia",
        "mx": "México",
        "us": "Estados Unidos",
    }.get(match.group(1).lower(), "")


def person_from_title(title: str, linkedin: str, raw_url: str = "") -> dict[str, str] | None:
    clean = re.sub(r"\s*\|\s*LinkedIn\s*$", "", title, flags=re.IGNORECASE).strip(" -|")
    parts = [part.strip() for part in re.split(r"\s+-\s+", clean) if part.strip()]
    if not parts or len(parts[0]) < 3 or parts[0].lower() == "linkedin":
        return None
    return {
        "pais": country_from_linkedin(raw_url),
        "nombre": parts[0],
        "cargo": parts[1] if len(parts) > 1 else "",
        "empresa": parts[2] if len(parts) > 2 else "",
        "linkedin": linkedin,
        "senal": clean,
    }


def citation_urls(response: object) -> list[str]:
    found: list[str] = []
    for item in _field(response, "output", []) or []:
        if _field(item, "type") == "web_search_call":
            action = _field(item, "action") or {}
            for source in _field(action, "sources", []) or []:
                _add(found, _field(source, "url"))
        for part in _field(item, "content", []) or []:
            for note in _field(part, "annotations", []) or []:
                if _field(note, "type") in (None, "url_citation"):
                    _add(found, _field(note, "url"))
    return found


def linkedin_profile(raw: str) -> str:
    url = raw.strip().strip("<>()").rstrip(".,)")
    match = re.search(r"https?://(?:[a-z0-9-]+\.)?linkedin\.com/(in|pub)/([^/?#]+)", url, re.IGNORECASE)
    if not match:
        return ""
    kind, slug = match.group(1).lower(), unquote(match.group(2)).lower().strip("/")
    if not slug:
        return ""
    return f"https://linkedin.com/{kind}/{slug}"


def _add(found: list[str], url: object) -> None:
    if isinstance(url, str) and url.startswith("http") and url not in found:
        found.append(url)


def _field(item: object, key: str, default: object = None) -> object:
    if isinstance(item, dict):
        return item.get(key, default)
    return getattr(item, key, default)


prospecting = Prospecting(client)
