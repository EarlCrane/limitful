"""The Lifelog page's script calls only functions it can see.

There is no browser in the test run, so a call to a function that was renamed,
removed, or only exists inside another function shows up only when someone
opens that page. This reads the inline script, blanks out comments, strings
and regular expressions, and checks every bare call such as `showKey()`
against the names defined where the call is. It is a name check, not a
JavaScript parser: scope is only "the whole script" or "one top-level
function", which is enough to catch a call into another function's locals.
"""

import re
from pathlib import Path

PAGE = Path(__file__).parents[1] / "src" / "limitful" / "web" / "index.html"

# Called but defined by the browser or the language, not by the page.
BROWSER = {
    "alert", "atob", "btoa", "cancelAnimationFrame", "clearInterval", "clearTimeout", "confirm",
    "decodeURIComponent", "encodeURIComponent", "fetch", "getComputedStyle", "isFinite", "isNaN",
    "matchMedia", "parseFloat", "parseInt", "queueMicrotask", "requestAnimationFrame", "scrollBy",
    "setInterval", "setTimeout", "structuredClone",
    # Constructors and conversions, called without `new`.
    "Array", "BigInt", "Boolean", "Date", "Error", "Number", "Object", "String", "Symbol",
}
KEYWORDS = {"async", "await", "catch", "for", "function", "if", "return", "super", "switch", "typeof",
            "while"}
NAME = r"[A-Za-z_$][\w$]*"


def blank(js: str) -> str:
    """Replace comments, strings and regex literals with spaces, keeping the code inside ${...}."""
    out, i, stack = [], 0, []  # stack: open braces, "`" while inside a template's ${...}
    while i < len(js):
        c, two = js[i], js[i:i + 2]
        if two == "//":
            i = js.find("\n", i) if "\n" in js[i:] else len(js)
        elif two == "/*":
            i = js.index("*/", i) + 2
        elif c in "'\"`" or (c == "}" and stack and stack[-1] == "`"):
            if c == "}":
                stack.pop()
            end, quote = i + 1, "`" if c in "`}" else c
            while js[end] != quote and not (quote == "`" and js.startswith("${", end)):
                end += 2 if js[end] == "\\" else 1
            if quote == "`" and js.startswith("${", end):
                stack.append("`")
                end += 1
            out.append(" ")
            i = end + 1
        elif c == "/" and re.search(r"(^|[(,=:\[!&|?{};]|return)\s*$", "".join(out[-20:])):
            end, in_class = i + 1, False
            while js[end] != "/" or in_class:
                in_class = (in_class or js[end] == "[") and js[end] != "]"
                end += 2 if js[end] == "\\" else 1
            out.append(" ")
            i = end + 1
        else:
            if c == "{":
                stack.append("{")
            elif c == "}" and stack:
                stack.pop()
            out.append(c)
            i += 1
    return "".join(out)


def top_level_function(js: str) -> list[int]:
    """For each position, the start of the top-level {...} it sits in, or -1 at the top level."""
    owner, depth, start = [], 0, -1
    for i, c in enumerate(js):
        if c == "{":
            depth += 1
            if depth == 1:
                start = i
        owner.append(start if depth else -1)
        if c == "}":
            depth -= 1
    return owner


def missing_calls(html: str) -> list[str]:
    js = blank("\n".join(re.findall(r"<script[^>]*>(.*?)</script>", html, re.S)))
    owner = top_level_function(js)
    defined: dict[str, set[int]] = {}  # name -> where it can be seen: -1 everywhere, else one function

    def define(names, at):
        for name in names:
            defined.setdefault(name, set()).add(owner[min(at, len(js) - 1)])

    for m in re.finditer(rf"\b(?:function\*?|const|let|var|class)\s+({NAME})", js):
        define([m.group(1)], m.start())
    for m in re.finditer(rf"\b({NAME})\s*=\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*=>|{NAME}\s*=>)", js):
        define([m.group(1)], m.start())  # `a = () => ...`, also the later names in `const x = 1, a = ...`
    for m in re.finditer(r"\b(?:const|let|var)\s*[{\[]([^=]*?)[}\]]\s*(?:=|of\b|in\b)", js):  # destructuring
        define(re.findall(rf"(?:^|[,{{\[:]\s*)(?:\.\.\.)?({NAME})\s*(?==|,|$)", m.group(1).strip()),
               m.start())
    # Parameters (not their defaults) of `(a, b) => ...`, `a => ...` and `name(a, b) {`, but not
    # `if (a) {`. A top-level function's parameters belong to its body, so they are placed there.
    for m in re.finditer(rf"(\w*)\s*\(([^()]*)\)\s*(=>|{{)", js):
        if m.group(1) not in {"if", "for", "while", "switch"}:
            define(re.findall(NAME, re.sub(r"=[^,]*", "", m.group(2))),
                   m.end() if m.group(3) == "{" else m.start())
    for m in re.finditer(rf"({NAME})\s*=>", js):
        define([m.group(1)], m.start())

    missing = set()
    for m in re.finditer(rf"(?<![\w$.])(?<!new )({NAME})\s*\(", js):  # `new Map()` is not a call to check
        name, depth, j = m.group(1), 1, m.end()
        while depth and j < len(js):
            depth += {"(": 1, ")": -1}.get(js[j], 0)
            j += 1
        if re.match(r"\s*\{", js[j:]) or name in BROWSER or name in KEYWORDS:
            continue  # `name(args) {` defines a method rather than calling one
        where = owner[m.start()]
        if not defined.get(name, set()) & {-1, where}:
            inside = re.findall(rf"function\s+({NAME})", js[:where + 1]) if where >= 0 else []
            missing.add(f"{name} (called in {inside[-1] if inside else 'the page'})")
    return sorted(missing)


def test_every_function_the_page_calls_is_defined():
    missing = missing_calls(PAGE.read_text())
    assert not missing, ("index.html calls functions that are not defined where they are called: "
                         + ", ".join(missing))
