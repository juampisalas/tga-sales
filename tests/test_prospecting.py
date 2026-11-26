import json
import os
import unittest

os.environ.setdefault("OPENAI_API_KEY", "test-key-not-used")

from steps.prospecting.step import NO_SIGNAL, TASK, Prospecting

PROFILE = "https://www.linkedin.com/in/ana-ruiz"
CLEAN = "https://linkedin.com/in/ana-ruiz"


def response(text: str, output: list) -> object:
    class Response:
        output_text = text

    result = Response()
    result.output = output
    return result


def cited(url: str) -> list:
    return [
        {"type": "web_search_call", "status": "completed"},
        {
            "type": "message",
            "content": [{
                "type": "output_text",
                "annotations": [{"type": "url_citation", "url": url}],
            }],
        },
    ]


class ProspectingSearchTest(unittest.TestCase):
    def test_search_keeps_a_person_whose_linkedin_was_cited(self) -> None:
        calls: list[dict] = []

        class FakeResponses:
            def create(self, **kwargs):
                calls.append(kwargs)
                return response(
                    "Chile | Ana Ruiz | Directora de L&D | Acme | https://www.linkedin.com/in/ana-ruiz | Busca líder de L&D\n"
                    "Chile | Inventada | Cargo | Otra | https://www.linkedin.com/in/inventada | Capacitación",
                    cited(PROFILE + "?utm_source=openai"),
                )

        class FakeClient:
            responses = FakeResponses()

        text = Prospecting(FakeClient()).run(TASK)
        self.assertNotIn("Esta vez no hay evidencia", TASK)
        self.assertEqual(calls[0]["tools"][0]["type"], "web_search")
        body = json.loads(text)
        self.assertEqual(body["rows"], [{
            "pais": "Chile",
            "nombre": "Ana Ruiz",
            "cargo": "Directora de L&D",
            "empresa": "Acme",
            "linkedin": CLEAN,
            "senal": "Busca líder de L&D",
        }])

    def test_a_cited_linkedin_title_is_a_person(self) -> None:
        class FakeResponses:
            def create(self, **kwargs):
                return response("Encontré un perfil senior en Chile.", [{
                    "type": "message",
                    "content": [{
                        "type": "output_text",
                        "annotations": [{
                            "type": "url_citation",
                            "url": PROFILE,
                            "title": "Ana Ruiz - Directora de L&D - Acme | LinkedIn",
                        }],
                    }],
                }])

        class FakeClient:
            responses = FakeResponses()

        body = json.loads(Prospecting(FakeClient()).run(TASK))
        self.assertEqual(body["rows"][0]["nombre"], "Ana Ruiz")
        self.assertEqual(body["rows"][0]["linkedin"], CLEAN)
        self.assertEqual(body["rows"][0]["pais"], "")

    def test_a_linkedin_country_host_fills_the_country(self) -> None:
        class FakeResponses:
            def create(self, **kwargs):
                return response("Encontré un perfil.", [{
                    "type": "message",
                    "content": [{
                        "type": "output_text",
                        "annotations": [{
                            "type": "url_citation",
                            "url": "https://mx.linkedin.com/in/shania-hernandez",
                            "title": "Shania Hernández - Gerente de Capacitación - Grow | LinkedIn",
                        }],
                    }],
                }])

        class FakeClient:
            responses = FakeResponses()

        body = json.loads(Prospecting(FakeClient()).run(TASK))
        self.assertEqual(body["rows"][0]["pais"], "México")
        self.assertEqual(body["rows"][0]["linkedin"], "https://linkedin.com/in/shania-hernandez")

    def test_a_country_linkedin_host_counts_when_it_is_cited(self) -> None:
        class FakeResponses:
            def create(self, **kwargs):
                return response(
                    "Chile | Patricio Tobar | Jefe de Formación | RedSalud | https://cl.linkedin.com/in/patricio-tobar-n | Academia interna",
                    cited("https://cl.linkedin.com/in/patricio-tobar-n?utm_source=openai"),
                )

        class FakeClient:
            responses = FakeResponses()

        body = json.loads(Prospecting(FakeClient()).run(TASK))
        self.assertEqual(body["rows"][0]["linkedin"], "https://linkedin.com/in/patricio-tobar-n")

    def test_a_paragraph_does_not_become_a_person(self) -> None:
        class FakeResponses:
            def create(self, **kwargs):
                return response("Ana Ruiz busca un líder de L&D. " + PROFILE, cited(PROFILE))

        class FakeClient:
            responses = FakeResponses()

        self.assertEqual(Prospecting(FakeClient()).run(TASK), NO_SIGNAL)

    def test_a_reply_without_a_page_does_not_name_anyone(self) -> None:
        class FakeResponses:
            def create(self, **kwargs):
                return response("Empresa Inventada S.A. necesita capacitación.", [])

        class FakeClient:
            responses = FakeResponses()

        text = Prospecting(FakeClient()).run(TASK)
        self.assertEqual(text, NO_SIGNAL)
        self.assertNotIn("Inventada", text)


if __name__ == "__main__":
    unittest.main()
