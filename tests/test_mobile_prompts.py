"""The phone writes summaries and answers questions with the computer's own instructions to the model.

They live in Python; mobile/src/prompts.json is a copy the app is built with. After changing them, rewrite it with

    LIMITFUL_WRITE_VECTORS=1 uv run pytest tests/test_mobile_prompts.py
"""

import json
import os
from pathlib import Path

from limitful import ask, config, digest

PROMPTS = Path(__file__).parent.parent / "mobile" / "src" / "prompts.json"


def build() -> dict:
    return {
        "model": config.DEFAULT_CLAUDE_MODEL,
        "talk": {"system": digest.SYSTEM, "schema": digest.SCHEMA},
        "day": {"system": digest.DAY_SYSTEM, "schema": digest.DAY_SCHEMA},
        # The phone has no search by meaning, and reads a whole reply before using it.
        "ask": {"system": ask.system_prompt(meaning=False),
                "tools": [{k: v for k, v in tool.items() if k != "eager_input_streaming"} for tool in ask.TOOLS]},
    }


def test_the_phone_gives_the_model_the_same_instructions():
    wanted = json.dumps(build(), indent=1, ensure_ascii=False) + "\n"
    if os.environ.get("LIMITFUL_WRITE_VECTORS"):
        PROMPTS.write_text(wanted, encoding="utf-8")
    assert PROMPTS.read_text(encoding="utf-8") == wanted
