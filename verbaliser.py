"""LaTeX -> speakable words. Tiny, explicit, wrong-but-readable beats silent.

The raw LaTeX is always visible on the board, so a bad verbalisation is
correctable by eye. See DESIGN.md §Speaking math.
"""
from __future__ import annotations

import re

_FRAC_RE = re.compile(r"\\frac\{([^{}]*)\}\{([^{}]*)\}")
_SQRT_RE = re.compile(r"\\sqrt(?:\[([^\]]+)\])?\{([^{}]*)\}")
_SUP_RE = re.compile(r"\^\{([^{}]+)\}|\^([A-Za-z0-9])")
_SUB_RE = re.compile(r"_\{([^{}]+)\}|_([A-Za-z0-9])")

_GREEK = {
    "alpha": "alpha", "beta": "beta", "gamma": "gamma", "delta": "delta",
    "theta": "theta", "lambda": "lambda", "mu": "mu", "pi": "pi",
    "sigma": "sigma", "phi": "phi", "omega": "omega", "infinity": "infinity",
    "infty": "infinity",
}

_SIMPLE = [
    (r"\\times", " times "), (r"\\cdot", " times "), (r"\\div", " divided by "),
    (r"\\pm", " plus or minus "), (r"\\leq", " less than or equal to "),
    (r"\\geq", " greater than or equal to "), (r"\\neq", " not equal to "),
    (r"\\approx", " approximately "), (r"\\rightarrow", " goes to "),
    (r"\\left", " "), (r"\\right", " "), (r"\\!", " "),
    (r"\\,", " "), (r"\\;", " "), (r"\\:", " "),
]


def verbalise(latex: str) -> str:
    if not latex:
        return ""
    s = latex.strip()
    # \frac{a}{b} -> "a over b" (repeat for nested, bounded)
    for _ in range(3):
        s = _FRAC_RE.sub(lambda m: f" {m.group(1)} over {m.group(2)} ", s)
        s = _SQRT_RE.sub(lambda m: f" square root of {m.group(2)} " if not m.group(1)
                         else f" {m.group(1)}th root of {m.group(2)} ", s)
    # Powers / subscripts
    def _sup(m):
        p = m.group(1) or m.group(2)
        if p == "2":
            return " squared "
        if p == "3":
            return " cubed "
        return f" to the power {p} "
    s = _SUP_RE.sub(_sup, s)
    s = _SUB_RE.sub(lambda m: f" sub {m.group(1) or m.group(2)} ", s)
    for pat, rep in _SIMPLE:
        s = re.sub(pat, rep, s)
    # Remaining \command -> word (Greek names kept, others stripped)
    def _cmd(m):
        name = m.group(1)
        return f" {_GREEK.get(name, name)} "
    s = re.sub(r"\\([A-Za-z]+)", _cmd, s)
    s = s.replace("{", " ").replace("}", " ")
    s = s.replace("+", " plus ").replace("=", " equals ")
    s = re.sub(r"(?<!\d)-(?!\s)", " minus ", s)
    s = s.replace("*", " times ").replace("/", " over ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def estimate_seconds(text: str, rate: float = 1.0) -> int:
    """Rough speech duration, for the scrub-bar tooltip only. Labelled estimate."""
    words = len(text.split())
    if words == 0:
        return 0
    return max(1, round(words / 150 * 60 / max(0.5, rate)))
