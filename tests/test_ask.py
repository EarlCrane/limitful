"""The lookups behind Ask AI, and the endpoint, without calling Claude or a real Ollama."""

import json
from datetime import datetime

import pytest

from limitful import ask, config, digest
from limitful.store import Store

T0 = int(datetime(2026, 11, 8, 13, 0, 0).timestamp() * 1000)


@pytest.fixture
def lookup(tmp_path):
    store = Store(tmp_path)
    store.db.execute("INSERT INTO speakers (id, name, voice_sum, lines) VALUES (1, 'Joseph', x'', 0)")
    said = [
        (0, "We should confirm the hardware budget before Friday", 1, None, None),
        (5, "the budget is 100% fixed", None, "conv", "2"),
        (10, "what about lunch", None, None, None),
        (24 * 3600, "Joseph called about the hardware", None, None, None),
    ]
    for seconds, text, speaker, source, label in said:
        store.db.execute(
            "INSERT INTO utterances (segment, start_ms, end_ms, text, speaker_id, source, source_speaker) "
            "VALUES ('', ?, ?, ?, ?, ?, ?)",
            (T0 + seconds * 1000, T0 + seconds * 1000 + 900, text, speaker, source, label))
    store.db.execute("INSERT INTO conversations (id, start_ms, end_ms, status, title) "
                     "VALUES (7, ?, ?, 'done', 'Budget talk')", (T0, T0 + 11_000))
    store.db.execute("INSERT INTO sections (conversation_id, start_ms, level, title) VALUES (7, ?, 2, 'Money')", (T0,))
    store.db.execute("INSERT INTO conversations (id, start_ms, end_ms, status, title) "
                     "VALUES (8, ?, ?, 'done', 'Joseph rings')", (T0 + 25 * 3600_000, T0 + 25 * 3600_000 + 900))
    for cid, text, status, line in [(7, "Confirm the hardware budget", "accepted", 1), (7, "Book lunch", "dismissed", 3),
                                    (8, "Call Joseph back", "suggested", None), (8, "Order the hardware", "done", None)]:
        store.db.execute("INSERT INTO reminders (conversation_id, text, status, created_ms, utterance_id) "
                         "VALUES (?, ?, ?, ?, ?)", (cid, text, status, T0, line))
    store.db.commit()
    store.close()
    found = ask.Lookup(tmp_path)
    yield found
    found.close()


def test_search_ranks_lines_with_more_of_the_words_first(lookup):
    out = lookup.search("hardware budget").splitlines()
    assert out[0].startswith("3 lines contain at least one of: hardware, budget.")
    assert out[1] == '[L1] 2026-11-08 13:00 Joseph (conversation 7 "Budget talk"): We should confirm the hardware budget before Friday'
    assert out[2].startswith("[L4] 2026-11-09 13:00 Unknown (conversation untitled): Joseph called")  # newer of the rest
    assert out[3].startswith('[L2] 2026-11-08 13:00 Speaker 2 (conversation 7 "Budget talk")')


def test_search_dates_wildcards_and_misses(lookup):
    assert "[L4]" not in lookup.search("hardware", end_date="2026-11-08")
    assert "[L1]" not in lookup.search("hardware", start_date="2026-11-09")
    assert lookup.search("100%").count("[L") == 1  # "%" is a character, not a wildcard
    assert lookup.search("zebra") == "No line contains any of: zebra."
    assert lookup.search("  ") == "Give at least one word to search for."
    assert lookup.search("budget", start_date="yesterday").startswith("Dates must look like")


def test_listing_and_reading_conversations(lookup):
    assert lookup.conversations("2026-11-08", "2026-11-08").splitlines() == [
        "1 conversations:",
        "conversation 7 | 2026-11-08 13:00 to 13:00 | 3 lines | Budget talk | sections: Money"]
    assert lookup.conversations("2026-11-10") == "No titled conversations in that range."
    text = lookup.read(7).splitlines()
    assert text[0] == 'Conversation 7, "Budget talk", 2026-11-08 13:00, 3 lines.'
    assert text[1:] == ["[L1] 13:00 Joseph: We should confirm the hardware budget before Friday",
                        "[L2] 13:00 Speaker 2: the budget is 100% fixed", "[L3] 13:00 Unknown: what about lunch"]
    assert lookup.read(7, skip=2).splitlines()[0].endswith("Showing lines 3 to 3.")
    assert lookup.read(99) == "There is no conversation 99."
    assert lookup.coverage() == "The Lifelog holds 4 lines from 2026-11-08 to 2026-11-09."


def test_reminders_come_with_their_status_and_the_line_they_were_said_in(lookup):
    assert lookup.reminders().splitlines() == [
        "3 reminders (dismissed ones left out):",
        'suggested | 2026-11-09 14:00 | Call Joseph back | conversation 8 "Joseph rings" | line not known',
        'done | 2026-11-09 14:00 | Order the hardware | conversation 8 "Joseph rings" | line not known',
        'to do | 2026-11-08 13:00 | Confirm the hardware budget | conversation 7 "Budget talk" | '
        "said in [L1]: We should confirm the hardware budget before Friday"]
    assert lookup.reminders(status="dismissed").splitlines()[1].startswith("dismissed | 2026-11-08 13:00 | Book lunch")
    assert lookup.reminders(status="to do").startswith("1 to do reminders:")
    assert lookup.reminders(status="accepted").startswith("status must be one of: suggested, to do, done, dismissed")


def test_reminders_by_words_and_dates(lookup):
    # Most words matched first; the line a reminder came from is searched too.
    found = lookup.reminders("budget friday joseph").splitlines()
    assert found[0] == "2 reminders (dismissed ones left out) containing any of: budget, friday, joseph:"
    assert found[1].startswith("to do | 2026-11-08 13:00 | Confirm the hardware budget")
    assert lookup.reminders("lunch") == "No reminders (dismissed ones left out) containing any of: lunch."
    assert lookup.reminders(end_date="2026-11-08").startswith("1 reminders")
    assert lookup.reminders(start_date="2026-11-10") == "No reminders (dismissed ones left out)."
    assert lookup.reminders(start_date="soon").startswith("Dates must look like")
    assert lookup.reminders(limit=1).splitlines()[0].startswith("3 reminders (dismissed ones left out). Showing the first 1;")


def test_citations_become_places_to_go(lookup):
    cited = lookup.cited("You agreed to confirm it [L1], and Joseph called later [L4][L999]. [L1]")
    assert set(cited) == {"1", "4"}  # unknown ids are dropped
    assert cited["1"] == {"day": "2026-11-08", "start": T0, "conversation": 7,
                          "text": "We should confirm the hardware budget before Friday"}
    assert cited["4"]["conversation"] is None and cited["4"]["day"] == "2026-11-09"


def test_asking_needs_a_question():
    with pytest.raises(digest.DigestError):
        ask.answer("unused", [{"role": "assistant", "content": "hello"}])


def test_ask_endpoint_streams_steps_then_the_answer(tmp_path, monkeypatch):
    import threading
    import urllib.error
    import urllib.request

    from limitful.web import make_server

    providers = []

    def fake_answer(data_dir, history, api_key=None, model=None, on_step=lambda s: None,
                    on_text=lambda t: None, **kwargs):
        providers.append((kwargs.get("provider"), kwargs.get("ollama_model"), kwargs.get("ollama_host")))
        on_text("Let me look.")
        on_text(None)
        on_step("Searching for “budget”")
        if history[-1]["content"] == "break":
            raise digest.DigestError("could not reach the Anthropic API")
        on_text("You asked: ")
        on_text("something")
        return {"answer": f"You asked: {history[-1]['content']} [L1]", "lines": {"1": {"day": "2026-11-08"}}}

    monkeypatch.setattr(ask, "answer", fake_answer)
    server = make_server(tmp_path, 0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/api/ask"

    def post(body, headers=None):
        req = urllib.request.Request(url, data=json.dumps(body).encode(),
                                     headers=headers or {"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req) as res:
                return res.status, [json.loads(line) for line in res.read().splitlines()]
        except urllib.error.HTTPError as err:
            return err.code, err.read().decode()

    def get(path):
        with urllib.request.urlopen(url.replace("/api/ask", path)) as res:
            return json.loads(res.read())

    question = {"question": "what about the budget?"}
    status, body = post(question)
    assert status == 400 and "Choose Claude or Ollama" in body  # nothing is sent until a model is chosen
    assert providers == []


    config.update(provider="claude")
    assert post(question) == (200, [
        {"text": "Let me look."}, {"text": None},
        {"step": "Searching for “budget”"},
        {"text": "You asked: "}, {"text": "something"},
        {"answer": "You asked: what about the budget? [L1]", "lines": {"1": {"day": "2026-11-08"}}, "chat": 1}])

    # The thread is saved, and a follow-up is answered with it as context.
    assert [(c["id"], c["title"], c["questions"]) for c in get("/api/chats")] == [(1, "what about the budget?", 1)]
    seen = []
    monkeypatch.setattr(ask, "answer", lambda d, history, *a, **k: seen.append(history) or {"answer": "Friday", "lines": {}})
    assert post({"question": "and when?", "chat": 1})[1][-1]["chat"] == 1
    assert [m["content"] for m in seen[0]] == ["what about the budget?", "You asked: what about the budget? [L1]", "and when?"]
    thread = get("/api/chats/1")
    assert [(m["role"], m["content"]) for m in thread] == [
        ("user", "what about the budget?"), ("assistant", "You asked: what about the budget? [L1]"),
        ("user", "and when?"), ("assistant", "Friday")]
    assert thread[1]["lines"] == {"1": {"day": "2026-11-08"}}
    assert get("/api/chats")[0]["questions"] == 2

    # A question that fails is not saved.
    monkeypatch.setattr(ask, "answer", fake_answer)
    assert post({"question": "break"})[1][-1] == {"error": "could not reach the Anthropic API"}
    assert len(get("/api/chats")) == 1

    assert post({"question": "  "})[0] == 400
    assert post({"question": "x", "chat": "one"})[0] == 400
    assert post(question, {"Content-Type": "text/plain"})[0] == 415
    assert post(question, {"Content-Type": "application/json", "Host": "evil.example"})[0] == 403

    req = urllib.request.Request(url.replace("/api/ask", "/api/chats/1/delete"), data=b"{}",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as res:
        assert json.loads(res.read()) == {"deleted": 1}
    assert get("/api/chats") == [] and get("/api/chats/1") == []

    # Ollama answers too, with the model and server chosen in Settings.
    providers.clear()
    config.update(provider="ollama", ollama_model="qwen3:8b", ollama_host="http://ollama-box:11434")
    assert post(question)[1][-1]["answer"].startswith("You asked:")
    assert providers == [("ollama", "qwen3:8b", "http://ollama-box:11434")]
    server.shutdown()
    server.server_close()


class FakeOllama:
    """An Ollama server that plays back scripted /api/chat turns and records what it was sent."""

    def __init__(self, turns, show=None, refuse_tools=False):
        import http.server
        import threading

        self.turns, self.sent, self.show = list(turns), [], show or {"parameters": "num_ctx 131072"}
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/api/show":
                    reply = json.dumps(outer.show).encode()
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(reply)
                    return
                outer.sent.append(body)
                if refuse_tools and "tools" in body:
                    self.send_response(400)
                    self.end_headers()
                    self.wfile.write(b'{"error":"registry.ollama.ai/library/tiny does not support tools"}')
                    return
                self.send_response(200)
                self.end_headers()
                for chunk in outer.turns.pop(0):
                    self.wfile.write(json.dumps(chunk).encode() + b"\n")

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.host = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def _said(text):
    return {"message": {"role": "assistant", "content": text}, "done": False}


@pytest.fixture
def lifelog(lookup, tmp_path):
    return tmp_path  # the lookup fixture filled the database


def test_ollama_looks_things_up_then_answers_with_citations(lifelog):
    fake = FakeOllama([
        [{"message": {"role": "assistant", "content": "", "thinking": "search first",
                      "tool_calls": [{"function": {"name": "search_lines", "arguments": {"query": "budget"}}},
                                     {"function": {"name": "list_reminders",
                                                   "arguments": {"query": "budget", "status": "to do"}}},
                                     {"function": {"name": "read_conversation",
                                                   "arguments": '{"conversation_id": 7}'}}]}, "done": False},
         {"done": True}],
        [_said("You agreed to confirm the budget "), _said("by Friday [L1]."), {"done": True}],
    ])
    steps, written = [], []
    try:
        result = ask.answer(lifelog, [{"role": "user", "content": "what about the budget?"}],
                            on_step=steps.append, on_text=written.append,
                            provider="ollama", ollama_model="qwen3:8b", ollama_host=fake.host + "/")
    finally:
        fake.close()
    assert result["answer"] == "You agreed to confirm the budget by Friday [L1]."
    assert set(result["lines"]) == {"1"}
    assert steps == ["Searching for “budget”", "Looking at to do reminders about “budget”", "Reading “Budget talk”"]
    assert "".join(w for w in written if w) == result["answer"]
    first, second = fake.sent
    assert first["model"] == "qwen3:8b" and "options" not in first  # the model's own num_ctx is kept
    assert {t["function"]["name"] for t in first["tools"]} == {
        "search_lines", "list_conversations", "read_conversation", "list_reminders"}
    assert first["messages"][0]["role"] == "system" and "[L123]" in first["messages"][0]["content"]
    # The model's turn goes back whole, then one result per lookup, in order.
    assert second["messages"][2]["thinking"] == "search first"
    tools = second["messages"][3:]
    assert [m["role"] for m in tools] == ["tool", "tool", "tool"]
    assert tools[0]["tool_name"] == "search_lines" and "[L1]" in tools[0]["content"]
    assert tools[1]["content"].startswith("1 to do reminders containing any of: budget:")
    assert tools[2]["content"].startswith('Conversation 7, "Budget talk"')


def test_ollama_without_a_context_setting_is_asked_for_more(lifelog):
    fake = FakeOllama([[_said("Nothing about that [L3]."), {"done": True}]],
                      show={"parameters": "", "model_info": {"llama.context_length": 131072}})
    try:
        ask.answer(lifelog, [{"role": "user", "content": "lunch?"}], provider="ollama",
                   ollama_model="llama3.1", ollama_host=fake.host)
    finally:
        fake.close()
    assert fake.sent[0]["options"] == {"num_ctx": ask.OLLAMA_MAX_CTX}


def test_a_model_without_tools_is_handed_the_search_hits(lifelog):
    fake = FakeOllama([[_said("Confirm the budget before Friday [L1]."), {"done": True}]], refuse_tools=True)
    try:
        result = ask.answer(lifelog, [{"role": "user", "content": "hardware budget"}], provider="ollama",
                            ollama_model="tiny", ollama_host=fake.host)
    finally:
        fake.close()
    assert result["answer"] == "Confirm the budget before Friday [L1]."
    assert "tools" not in fake.sent[-1]
    system = fake.sent[-1]["messages"][0]["content"]
    assert "cannot use the tools" in system and "[L1]" in system and "[L4]" in system
    assert "to do | 2026-11-08 13:00 | Confirm the hardware budget" in system and "Book lunch" not in system


def test_fitting_empties_the_oldest_lookups_first():
    messages = [{"role": "system", "content": "s" * 10}, {"role": "user", "content": "q"},
                {"role": "tool", "content": "a" * 100}, {"role": "tool", "content": "b" * 100}]
    ask._fit(messages, 150)
    assert messages[2]["content"] == "(dropped to save room)" and messages[3]["content"] == "b" * 100


def test_ollama_errors_are_plain(lifelog):
    with pytest.raises(digest.DigestError, match="could not reach Ollama at http://127.0.0.1:9"):
        ask.answer(lifelog, [{"role": "user", "content": "x"}], provider="ollama",
                   ollama_model="m", ollama_host="http://127.0.0.1:9")


def test_loose_citations_are_split_into_links():
    assert ask._tidy_citations("a [L1-L5] b [L7–9] c [L2, L4 and L6] d [L3]") == \
        "a [L1][L5] b [L7][L9] c [L2][L4][L6] d [L3]"
