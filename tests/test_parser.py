import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from parser import parse, replay
from verbaliser import verbalise


def test_basic_write_and_narration():
    r = parse("Solve this.\n\n```latex\n2x + 5 = 15\n```\n")
    assert len(r["ops"]) == 1 and r["ops"][0]["latex"] == "2x + 5 = 15"
    assert r["ops"][0]["x"] == 120 and r["ops"][0]["y"] == 80
    assert [s["kind"] for s in r["segments"]] == ["narration", "latex"]
    assert not r["errors"]


def test_positioned_write_and_auto_stack():
    r = parse("```latex @300,400\nx = 5\n```\n\n```latex\ny = 6\n```\n")
    assert (r["ops"][0]["x"], r["ops"][0]["y"]) == (300, 400)
    assert (r["ops"][1]["x"], r["ops"][1]["y"]) == (120, 80)


def test_clear_then_write_replay():
    r = parse("```latex\na = 1\n```\n\n```latex\nb = 2\n```\n\n<!-- CLEAR -->\n\n```latex\nc = 3\n```\n")
    assert len(replay(r["ops"])) == 1
    assert replay(r["ops"], up_to=2) and len(replay(r["ops"], up_to=2)) == 2
    assert replay(r["ops"], up_to=3) == []


def test_malformed_latex_no_crash():
    r = parse("```latex\n\n```\n")
    assert r["ops"] == [] and r["errors"]
    r2 = parse("```latex\nx = 1\n")  # unclosed
    assert r2["ops"] == [] or r2["errors"]  # unclosed is an error, no silent write


def test_two_equations_one_block_only_first():
    r = parse("```latex\nx = 1\ny = 2\n```\n")
    assert len(r["ops"]) == 1 and r["ops"][0]["latex"] == "x = 1"
    assert r["errors"]


def test_empty_and_no_latex():
    assert parse("")["segments"] == []
    r = parse("Just words here.\n")
    assert r["ops"] == [] and len(r["segments"]) == 1


def test_progressive_reveal_ops_up_to():
    # Board only shows work up to the segment being spoken.
    r = parse("Intro.\n\n```latex\na = 1\n```\n\nMore.\n\n```latex\nb = 2\n```\n\n<!-- CLEAR -->\n\nAfter clear.\n")
    ups = [s["ops_up_to"] for s in r["segments"]]
    assert ups[0] == 0  # intro, before any write
    assert ups[1] == 1  # first equation
    assert ups[2] == 1  # narration after it, still 1 card
    assert ups[3] == 2
    assert ups[4] == 3  # after CLEAR: replay up to 3 ops = empty board
    assert replay(r["ops"], ups[1]) and len(replay(r["ops"], ups[1])) == 1
    assert replay(r["ops"], ups[4]) == []


def test_heading_and_sentence_split():
    r = parse("# Title\n\nFirst sentence. Second sentence.\n")
    kinds = [s["kind"] for s in r["segments"]]
    assert kinds == ["heading", "narration", "narration"]


def test_verbaliser():
    assert verbalise(r"2x + 5 = 15") == "2x plus 5 equals 15"
    assert verbalise(r"\frac{1}{2}") == "1 over 2"
    assert verbalise(r"\sqrt{144}") == "square root of 144"
    assert verbalise(r"x^2") == "x squared"
    assert verbalise(r"\theta") == "theta"


def test_note_on_fence():
    r = parse('```latex note="The equation to solve"\n2x + 5 = 15\n```\n')
    assert r["ops"][0]["note"] == "The equation to solve"
    assert r["segments"][0]["note"] == "The equation to solve"
    assert replay(r["ops"])[0]["note"] == "The equation to solve"
    r2 = parse('```latex @300,400 note="Isolate x"\nx = 5\n```\n')
    assert (r2["ops"][0]["x"], r2["ops"][0]["y"]) == (300, 400)
    assert r2["ops"][0]["note"] == "Isolate x"
    r3 = parse('```latex\nx = 5\n```\n')
    assert r3["ops"][0].get("note") is None


def test_note_too_long_truncated():
    r = parse('```latex note="' + "x" * 250 + '"\nx = 5\n```\n')
    assert len(r["ops"][0]["note"]) == 200
    assert r["errors"]
