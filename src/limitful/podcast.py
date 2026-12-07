"""Tell a podcast (or radio, or an audiobook) the wearer was listening to apart
from people actually talking.

The summariser is asked for a conversation's kind when it writes the title.
This module is the quick stand-in for conversations it never saw or did not
label: the ones summarised before the kind was asked for, and imported ones.
It looks for the things broadcasts say and people in a room do not ("This is
NPR", "Support for this podcast comes from", "wherever you get your podcasts"),
and for a title that already names a podcast.
"""

from __future__ import annotations

import re

KINDS = ("talk", "podcast", "mixed")

# Lines that, said aloud, almost always come out of a speaker.
_PHRASES = re.compile(
    r"|".join([
        r"\bthis is npr\b",
        r"\bsupport for (?:this|the) (?:podcast|show|program)\b",
        r"\bsupport for npr\b",
        r"\bthis message comes from\b",
        r"\bwherever you get (?:your )?podcasts\b",
        r"\bnpr\s?plus\b",
        r"\bplanet money plus\b",
        r"\bsponsor[- ]free\b",
        r"\b(?:this|today's|today’s|our) episode (?:was|is) (?:produced|brought|edited|engineered)\b",
        r"\b(?:this|today's|today’s) episode is (?:sponsored|supported)\b",
        r"\byou(?:'re|’re| are) listening to\b",
        r"\bwelcome (?:back )?to (?:the |this )?[\w' ]{0,40}(?:podcast|show|program)\b",
        r"\bi'?m your host\b",
        r"\bon (?:apple|spotify) podcasts\b",
        r"\bpromo code\b",
        r"\bfrom npr\b",
        r"\bnpr news\b",
        r"\bthe (?:npr politics|indicator|daily|up first|planet money) podcast\b",
        r"\b(?:i'?m|this is) [a-z]+ [a-z]+,? (?:and )?(?:this is|it's|you're listening to) (?:the )?[\w ]{0,30}(?:podcast|from npr)\b",
    ]),
    re.IGNORECASE,
)

# A title or summary the summariser already wrote that names a broadcast.
_NAMED = re.compile(
    r"\bpodcasts?\b|\bNPR\b|\bradio (?:show|segment|program|broadcast|station)\b|\bbroadcast\b|"
    r"\bPlanet Money\b|\bThe Indicator\b|\bRadio ?lab\b|\bRadio Atlantic\b|\bBBC Global News\b|"
    r"\baudiobook\b",
    re.IGNORECASE,
)

# A title that says there was more going on than the broadcast.
_ALSO = re.compile(r"\b(?:then|followed by|while|and then|before|after|interspersed|personal|"
                   r"conversation|discussion with|talks? with|chat(?:s|ting)? with|complains?)\b",
                   re.IGNORECASE)


def phrase_hits(lines: list[str]) -> int:
    """How many lines carry a broadcast phrase."""
    return sum(1 for text in lines if _PHRASES.search(text))


def guess(title: str | None, summary: list[str] | None, lines: list[str]) -> str:
    """'podcast', 'mixed' or 'talk', from what was said and what the summariser wrote.

    A title naming a podcast decides it; "then", "while" and the like in that
    title make it 'mixed'. Without one, two or more broadcast phrases make it a
    podcast when they are a good share of a short recording, otherwise 'mixed'.
    """
    about = " ".join([title or "", *(summary or [])])
    hits = phrase_hits(lines)
    if title and _NAMED.search(title):
        return "mixed" if _ALSO.search(title) else "podcast"
    if _NAMED.search(about):
        return "mixed" if hits < 2 else "podcast"
    if hits >= 2:
        return "podcast" if hits * 15 >= len(lines) else "mixed"
    if hits == 1 and len(lines) <= 15:
        return "mixed"
    return "talk"


def clean_kind(value: object) -> str | None:
    """A kind the summariser sent, if it is one we know."""
    if isinstance(value, str) and value.strip().lower() in KINDS:
        return value.strip().lower()
    return None


# --- podcast stretches inside a conversation --------------------------------------

# The name lines are given when they came out of a speaker rather than a person.
SPEAKER = "Podcast"
# SQL true for a line whose speaker (joined as `p`) is not the podcast.
NOT_PODCAST_SQL = "COALESCE(p.name, '') NOT LIKE 'podcast'"

# Asking a voice assistant to play something: what follows is likely the show.
_PLAY = re.compile(r"\b(?:siri|alexa|hey google|ok google)\b.*\bplay\b", re.IGNORECASE)

SUGGEST_MIN_MS = 30_000        # a stretch shorter than this is not worth asking about
QUIET_SUGGEST_MS = 2 * 60_000  # this long without the wearer's voice, and nobody named, looks like a broadcast


def is_podcast_name(name: str | None) -> bool:
    return bool(name) and name.strip().lower() == SPEAKER.lower()


def suggest(lines: list[dict], wearer_known: bool) -> list[dict]:
    """Stretches of a conversation that look like a podcast, for the person to confirm.

    Each line is a dict with id, start, end, text, and:
      podcast  already labelled as one
      refused  the person said a suggestion holding it was not a podcast
      wearer   said in the wearer's own (enrolled) voice
      named    said by someone given a real name (not the wearer, "Someone else" or Podcast)

    A stretch never holds a line already labelled or refused, the wearer's
    voice, or a request to a voice assistant to play something. It is suggested
    when it holds a broadcast phrase, or (once the wearer's voice is known) when
    it runs QUIET_SUGGEST_MS with nobody named in it. Without a known voice,
    a stretch with phrases is cut down to run from the first phrase to the last.
    Returns [{first, last, start, end, lines, why}].
    """
    runs: list[list[dict]] = [[]]
    for line in lines:
        if line.get("podcast") or line.get("refused") or (wearer_known and line.get("wearer")):
            runs.append([])
            continue
        if _PLAY.search(line["text"]):
            runs.append([])  # the request itself is the wearer; the show starts after it
            continue
        runs[-1].append(line)
    out = []
    for run in runs:
        if not run:
            continue
        hits = [n for n, line in enumerate(run) if _PHRASES.search(line["text"])]
        if not wearer_known:
            if len(hits) < 2:
                continue
            run = run[hits[0]:hits[-1] + 1]
            why = f"{len(hits)} lines sound like a broadcast"
        elif hits:
            why = f"“{run[hits[0]]['text'][:60]}” sounds like a broadcast"
        elif (run[-1]["end"] - run[0]["start"] >= QUIET_SUGGEST_MS
              and not any(line.get("named") for line in run)):
            why = "a long stretch without your voice"
        else:
            continue
        if run[-1]["end"] - run[0]["start"] < SUGGEST_MIN_MS:
            continue
        out.append({"first": run[0]["id"], "last": run[-1]["id"], "start": run[0]["start"],
                    "end": run[-1]["end"], "lines": len(run), "why": why})
    return out


def kind_from_lines(podcast_lines: int, total: int) -> str | None:
    """A conversation's kind from how many of its lines are labelled Podcast, or None if none are."""
    if not podcast_lines or not total:
        return None
    return "podcast" if podcast_lines >= 0.8 * total else "mixed"
