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
