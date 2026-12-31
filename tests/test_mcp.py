"""The MCP server, driven the way an app drives it: started as a program, spoken to over its pipes."""

import asyncio
import json
import sys
from datetime import datetime

import pytest

from limitful import mcp_server
from limitful.protocol import FlashPage
from limitful.store import Store

from wire import mark_page

T0 = int(datetime(2026, 11, 13, 9, 0, 0).timestamp() * 1000)


@pytest.fixture
def lifelog(tmp_path):
    store = Store(tmp_path)
    db = store.db
    db.execute("INSERT INTO speakers (id, name, voice_sum, lines) VALUES (1, 'Karen', x'00', 1)")
    said = [(0, "we should keep the quarterly report under ten pages", 1),
            (5000, "and send the template to Joseph after lunch", None)]
    for offset, text, speaker in said:
        db.execute("INSERT INTO utterances (segment, start_ms, end_ms, text, speaker_id) VALUES ('x', ?, ?, ?, ?)",
                   (T0 + offset, T0 + offset + 4000, text, speaker))
    first, second = [row[0] for row in db.execute("SELECT id FROM utterances ORDER BY start_ms")]
    db.execute("INSERT INTO conversations (id, start_ms, end_ms, status, title, summary, notes) "
               "VALUES (7, ?, ?, 'done', 'Report and template', '[\"Old summary.\"]', ?)",
               (T0, T0 + 9000, json.dumps([{"text": "The report stays under ten pages.", "line": first}])))
    db.execute("INSERT INTO reminders (conversation_id, text, created_ms, utterance_id) VALUES (7, 'Send Joseph the template', ?, ?)",
               (T0, second))
    db.execute("INSERT INTO reminders (conversation_id, text, status, created_ms) VALUES (7, 'Book a room', 'dismissed', ?)", (T0,))
    db.execute("INSERT INTO day_recaps (day, headline, points, engine, signature, made_ms) "
               "VALUES ('2026-11-13', 'A short planning day', '[\"The report was scoped.\"]', 'x', 'x', 0)")
    db.commit()
    store.close()
    return tmp_path, first, second


def _talk(data_dir, calls, *more):
    """Start `limitful mcp` as an app would and make these tool calls; returns (tools, replies)."""
    from mcp import Client, StdioServerParameters

    async def run():
        program = StdioServerParameters(command=sys.executable, args=["-m", "limitful", "mcp", "--data-dir", str(data_dir), *more])
        async with Client(program) as client:
            tools = (await client.list_tools()).tools
            replies = []
            for name, arguments in calls:
                result = await client.call_tool(name, arguments)
                replies.append((result.is_error, "\n".join(block.text for block in result.content if block.type == "text")))
            return tools, replies

    return asyncio.run(run())


def test_an_app_can_read_the_lifelog_and_nothing_else(lifelog):
    data_dir, first, second = lifelog
    tools, replies = _talk(data_dir, [
        ("limitful_overview", {}),
        ("limitful_get_day", {"date": "2026-11-13"}),
        ("limitful_search_lines", {"query": "template"}),
        ("limitful_read_conversation", {"conversation_id": 7}),
        ("limitful_list_reminders", {}),
        ("limitful_list_reminders", {"status": "all"}),
        ("limitful_list_people", {}),
        ("limitful_search_meaning", {"query": "what the report should look like"}),
        ("limitful_get_day", {"date": "2026-01-01"}),
        ("limitful_read_conversation", {"conversation_id": 999}),
    ])
    assert sorted(tool.name for tool in tools) == [
        "limitful_get_day", "limitful_list_conversations", "limitful_list_people", "limitful_list_reminders",
        "limitful_list_stars", "limitful_list_task_candidates", "limitful_overview", "limitful_read_conversation", "limitful_search_lines", "limitful_search_meaning"]
    # Every tool says it only reads, and describes what it is for.
    assert all(tool.annotations.read_only_hint and not tool.annotations.destructive_hint and tool.description
               for tool in tools)
    assert not any(failed for failed, _text in replies)
    overview, day, found, read, owed, every, people, meaning, empty, missing = [text for _failed, text in replies]
    assert "2 lines" in overview and "not set up" in overview
    assert "Recap: A short planning day" in day and "conversation 7" in day and "Report and template" in day
    assert f"The report stays under ten pages. [L{first}]" in day and "Old summary" not in day  # notes, once written, replace the summary
    assert "reminder 1: Send Joseph the template (suggested; conversation 7" in day and "Book a room" not in day
    assert f"[L{second}]" in found and 'conversation 7 "Report and template"' in found
    assert f"[L{first}] 09:00 Karen: we should keep" in read
    assert "1 reminders" in owed and "Send Joseph the template" in owed and "Book a room" not in owed
    assert "2 reminders" in every and "reminder 2: Book a room (dismissed" in every
    assert "Karen: 1 lines, last heard 2026-11-13" in people
    assert "not set up" in meaning
    assert "Nothing was recorded on 2026-01-01" in empty
    assert "There is no conversation 999" in missing


def test_bad_input_is_refused_and_the_snippet_names_this_lifelog(lifelog):
    data_dir, _first, _second = lifelog
    _tools, replies = _talk(data_dir, [("limitful_get_day", {"date": "yesterday"}),
                                       ("limitful_list_reminders", {"limit": 5000})])
    assert all(failed for failed, _text in replies)  # told what is wrong, not answered with a guess
    entry = json.loads(mcp_server.describe(data_dir, ["/x/python", "-m", "limitful"]))["mcpServers"]["limitful"]
    assert entry == {"command": "/x/python", "args": ["-m", "limitful", "mcp", "--data-dir", str(data_dir)]}


def test_with_changes_allowed_an_app_can_set_a_reminder_and_rename_a_conversation(lifelog):
    data_dir, _first, _second = lifelog
    tools, replies = _talk(data_dir, [
        ("limitful_set_reminder", {"reminder_id": 1, "status": "accepted"}),
        ("limitful_set_reminder", {"reminder_id": 1, "status": "accepted"}),
        ("limitful_set_reminder", {"reminder_id": 99, "status": "done"}),
        ("limitful_rename_conversation", {"conversation_id": 7, "title": "  Scoping   the report "}),
        ("limitful_rename_conversation", {"conversation_id": 99, "title": "Nothing"}),
        ("limitful_get_day", {"date": "2026-11-13"}),
    ], "--allow-changes")
    acting = {tool.name: tool for tool in tools if not tool.annotations.read_only_hint}
    assert sorted(acting) == ["limitful_add_reminder", "limitful_link_reminder", "limitful_rename_conversation",
                              "limitful_set_reminder"] and len(tools) == 14
    assert not any(tool.annotations.destructive_hint for tool in tools)  # nothing here deletes
    assert not any(failed for failed, _text in replies)
    kept, again, missing, renamed, nowhere, day = [text for _failed, text in replies]
    assert kept == 'Reminder 1 "Send Joseph the template" is now accepted. It was suggested.'
    assert "already accepted" in again and "There is no reminder 99" in missing
    assert renamed == 'Conversation 7 is now "Scoping the report". It was "Report and template".'
    assert "There is no conversation 99" in nowhere
    assert "Scoping the report" in day and "Send Joseph the template (accepted" in day
    store = Store(data_dir)
    try:
        assert store.db.execute("SELECT status FROM reminders WHERE id = 1").fetchone()[0] == "accepted"
        assert store.db.execute("SELECT title FROM conversations WHERE id = 7").fetchone()[0] == "Scoping the report"
    finally:
        store.close()
    # A status outside the four is refused, and the snippet carries the switch only when asked for.
    _tools, refused = _talk(data_dir, [("limitful_set_reminder", {"reminder_id": 1, "status": "deleted"})], "--allow-changes")
    assert refused[0][0]
    entry = json.loads(mcp_server.describe(data_dir, ["/x/python", "-m", "limitful"], True))["mcpServers"]["limitful"]
    assert entry["args"][-1] == "--allow-changes"


def test_starred_moments_are_listed_and_marked(lifelog):
    data_dir, first, second = lifelog
    store = Store(data_dir)
    store.add_page(FlashPage(index=1, session=1, seq=0, data=mark_page(at=T0 + 500)))
    store.add_page(FlashPage(index=2, session=1, seq=0, data=mark_page(at=T0 + 3_600_000, count=6)))  # no words
    store.commit()
    store.close()
    _tools, replies = _talk(data_dir, [
        ("limitful_list_stars", {}),
        ("limitful_list_stars", {"start_date": "2026-11-13", "context": False}),
        ("limitful_get_day", {"date": "2026-11-13"}),
        ("limitful_list_conversations", {}),
        ("limitful_list_stars", {"end_date": "2026-11-12"}),
    ])
    assert not any(failed for failed, _text in replies)
    every, bare, day, talks, none = [text for _failed, text in replies]
    assert "2 starred moments" in every and "no words around it" in every
    assert every.index("10:00:00") < every.index("09:00:00")  # newest first
    assert f'conversation 7 "Report and template" | lines L{first}, L{second}' in every
    assert f"[L{first}] 09:00 Karen: we should keep" in every and "[L" not in bare
    assert "2 starred moments" in day and "Report and template | starred: 1" in day
    assert "| starred: 1" in talks and none == "No starred moments in that range."


def test_a_days_starred_moments_follow_its_headline(lifelog):
    data_dir, first, _second = lifelog
    ask = [("limitful_get_day", {"date": "2026-11-13"})]
    _tools, ((_error, plain),) = _talk(data_dir, ask)
    assert "Starred moments" not in plain

    store = Store(data_dir)
    store.db.execute("UPDATE day_recaps SET starred = ?", (json.dumps(
        [{"time": "09:00:01", "line_id": first, "gist": "Keep the report short.", "kind": "todo"}]),))
    store.db.commit()
    store.close()
    _tools, ((error, text),) = _talk(data_dir, ask)
    assert not error
    assert ("Recap: A short planning day\nStarred moments:\n"
            f"- 09:00:01 [todo] Keep the report short. [L{first}]\nThe day's threads:\n"
            "- The report was scoped.") in text


def test_an_app_can_add_list_and_link_tasks_when_allowed(lifelog):
    data_dir, first, _second = lifelog
    Store(data_dir).close()
    _tools, ((_e, added), (_e2, linked), (_e3, waiting), (_e4, other), (_e5, listed)) = _talk(data_dir, [
        ("limitful_add_reminder", {"text": "Call the plumber", "line_id": first}),
        ("limitful_link_reminder", {"reminder_id": 3, "system": "jira", "key": "PER-312"}),
        ("limitful_list_task_candidates", {"system": "jira"}),
        ("limitful_list_task_candidates", {"system": "google-tasks"}),
        ("limitful_list_reminders", {}),
    ], "--allow-changes")
    assert "limitful:reminder:3" in added and "PER-312 in jira" in linked
    assert json.loads(waiting)["items"] == []
    assert [i["idempotency_key"] for i in json.loads(other)["items"]] == ["limitful:reminder:3"]
    assert "Call the plumber" in listed and "in jira: PER-312" in listed

    tools, ((failed, _text),) = _talk(data_dir, [("limitful_add_reminder", {"text": "No"})])
    assert failed and "limitful_list_task_candidates" in [tool.name for tool in tools]
