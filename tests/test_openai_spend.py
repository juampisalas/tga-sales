import json
import tempfile
import unittest
from pathlib import Path

from shared.spend import record_response


class SpendTest(unittest.TestCase):
    def test_records_tokens_and_web_searches(self) -> None:
        folder = Path(tempfile.mkdtemp())
        target = folder / "openai-spend.jsonl"

        class Usage:
            input_tokens = 11
            output_tokens = 7

        class Search:
            type = "web_search_call"

        class Response:
            usage = Usage()
            output = [Search(), Search()]

        record_response(Response(), target)
        saved = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(saved["inputTokens"], 11)
        self.assertEqual(saved["outputTokens"], 7)
        self.assertEqual(saved["webSearches"], 2)


if __name__ == "__main__":
    unittest.main()
