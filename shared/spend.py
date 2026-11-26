import json
from datetime import datetime, timezone
from pathlib import Path


def record_response(response: object, path: Path | None = None) -> None:
    usage = getattr(response, "usage", None)
    searches = _search_count(response)
    if usage is None and searches == 0:
        return
    target = path or Path(__file__).resolve().parent.parent / "data" / "openai-spend.jsonl"
    event = {
        "inputTokens": int(getattr(usage, "input_tokens", 0) or 0),
        "outputTokens": int(getattr(usage, "output_tokens", 0) or 0),
        "webSearches": searches,
        "at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(event) + "\n")
    except OSError:
        return


def _search_count(response: object) -> int:
    count = 0
    for item in getattr(response, "output", []) or []:
        if getattr(item, "type", "") == "web_search_call":
            count += 1
    return count
