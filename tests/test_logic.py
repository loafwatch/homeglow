import pytest
"""Unit tests for the pure picking/points/stats logic (no Home Assistant needed)."""

from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import random

spec = importlib.util.spec_from_file_location(
    "logic", Path(__file__).parents[1] / "custom_components/homeglow/logic.py"
)
logic = importlib.util.module_from_spec(spec)
spec.loader.exec_module(logic)

NOW = datetime(2026, 12, 4, 20, 0, tzinfo=timezone.utc)
ME = [{"id": "person.alex", "name": "Alex"}]


def seeded():
    data = logic.empty_data()
    logic.seed(data, NOW)
    return data


def test_board_starts_with_five_and_spreads_rooms():
    data = seeded()
    assert len(data["board"]) == 5
    rooms = [data["chores"][c]["room"] for c in data["board"]]
    # Nothing done yet, so a fresh board should be five different rooms.
    assert len(set(rooms)) == 5


def test_board_holds_until_round_cleared_then_refreshes():
    data = seeded()
    rng = random.Random(1)
    first = list(data["board"])
    for cid in first[:4]:
        logic.complete(data, cid, ME, NOW, rng)
    # Done chores stay on the board; nothing new is dealt mid-round.
    assert data["board"] == first
    assert not logic.round_done(data)
    with pytest.raises(ValueError):
        logic.refresh(data, NOW, rng)
    view = logic.board_view(data, NOW)
    assert [c["cleared"]["how"] for c in view["board"][:4]] == ["done"] * 4
    assert view["board"][4]["cleared"] is None and not view["round_done"]
    # Not required swaps the chore for a new one straight away, mid-round.
    logic.not_required(data, first[4], NOW, rng)
    assert first[4] not in data["board"] and len(data["board"]) == 5
    assert data["board"][:4] == first[:4] and not logic.round_done(data)
    swapped = data["board"][4]
    logic.complete(data, swapped, ME, NOW, rng)
    assert logic.round_done(data) and logic.board_view(data, NOW)["round_done"]
    logic.refresh(data, NOW, rng)
    assert len(data["board"]) == 5 and not (set(first) | {swapped}) & set(data["board"])
    assert data["cleared"] == {}
    assert len(data["history"]) == 5


def test_undo_puts_chore_back_in_round():
    data = seeded()
    a = data["board"][0]
    entry = logic.complete(data, a, ME, NOW)
    logic.undo(data, entry["id"], NOW)
    assert data["cleared"] == {} and a in data["board"]


def test_complete_many_records_each_and_clears_board_chores():
    data = seeded()
    on_board = data["board"][0]
    room = data["chores"][on_board]["room"]
    off_board = [cid for cid, c in data["chores"].items() if cid not in data["board"] and not c["adhoc"]][:2]
    ids = [on_board, *off_board, on_board]  # duplicates are ignored
    entries = logic.complete_many(data, ids, ME, NOW)
    assert [e["chore_id"] for e in entries] == [on_board, *off_board]
    assert len(data["history"]) == 3
    assert all(data["chores"][cid]["last_done"] == NOW.isoformat() for cid in ids)
    # Only the board chore is cleared for the round; nothing new is dealt.
    assert set(data["cleared"]) == {on_board}
    assert data["cleared"][on_board]["entry_id"] == entries[0]["id"]
    assert logic.leaderboard(data, NOW, "week")[0]["chores"] == 3
    assert logic.stats(data, NOW)["totals"]["chores"] == 3
    assert data["chores"][on_board]["room"] == room
    # One Undo takes the lot back.
    assert logic.undo_many(data, [e["id"] for e in entries], NOW) == 3
    assert data["history"] == [] and data["cleared"] == {}
    assert all(data["chores"][cid]["last_done"] is None for cid in ids)


def test_complete_many_can_finish_a_round():
    data = seeded()
    logic.complete_many(data, list(data["board"]), ME, NOW)
    assert logic.round_done(data)


def test_complete_many_is_all_or_nothing():
    data = seeded()
    good = data["board"][0]
    with pytest.raises(KeyError):
        logic.complete_many(data, [good, "nope"], ME, NOW)
    assert data["history"] == [] and data["cleared"] == {}
    with pytest.raises(ValueError):
        logic.complete_many(data, [], ME, NOW)
    with pytest.raises(ValueError):
        logic.complete_many(data, [good], [], NOW)


def test_anytime_completion_does_not_touch_round():
    data = seeded()
    extra = logic.add_chore(data, {"name": "Dishwasher", "room": "Kitchen", "adhoc": True}, NOW)
    logic.complete(data, extra["id"], ME, NOW)
    assert data["cleared"] == {}


def test_fresh_chores_rank_below_due_ones():
    data = logic.empty_data()
    a = logic.add_chore(data, {"name": "A", "room": "X", "longevity_days": 7}, NOW)
    b = logic.add_chore(data, {"name": "B", "room": "X", "longevity_days": 7}, NOW)
    data["settings"]["board_size"] = 1
    a["last_done"] = (NOW - timedelta(days=1)).isoformat()  # fresh
    b["last_done"] = (NOW - timedelta(days=10)).isoformat()  # due
    data["board"] = []
    logic.fill_board(data, NOW, random.Random(0))
    assert data["board"] == [b["id"]]


def test_board_still_fills_when_nothing_is_due():
    data = seeded()
    for c in data["chores"].values():
        c["last_done"] = NOW.isoformat()
    data["board"] = []
    logic.fill_board(data, NOW)
    assert len(data["board"]) == 5


def test_not_required_pushes_back_without_stats():
    data = seeded()
    cid = data["board"][0]
    logic.not_required(data, cid, NOW)
    assert cid not in data["board"] and len(data["board"]) == 5
    assert logic.chore_view(data["chores"][cid], NOW)["snoozed"]
    assert data["history"] == [] and logic.leaderboard(data, NOW, "all") == []
    # Weekly chore comes back after half a week, not before.
    data["chores"][cid]["longevity_days"] = 7
    logic.not_required(data, cid, NOW)
    assert logic.chore_view(data["chores"][cid], NOW + timedelta(days=3))["snoozed"]
    assert not logic.chore_view(data["chores"][cid], NOW + timedelta(days=4))["snoozed"]


def test_undo_restores_last_done_and_points():
    data = seeded()
    cid = data["board"][0]
    entry = logic.complete(data, cid, ME, NOW)
    assert data["chores"][cid]["last_done"] == NOW.isoformat()
    assert logic.undo(data, entry["id"], NOW)
    assert data["chores"][cid]["last_done"] is None
    assert data["history"] == []


def test_points_and_shared_split():
    assert logic.points_for({"minutes": 15, "effort": 3}) == 6
    assert logic.points_for({"minutes": 5, "effort": 1}) == 1
    data = seeded()
    cid = data["board"][0]
    pts = logic.points_for(data["chores"][cid])
    two = ME + [{"id": "person.sam", "name": "Sam"}]
    logic.complete(data, cid, two, NOW)
    board = logic.leaderboard(data, NOW, "week")
    assert {r["id"] for r in board} == {"person.alex", "person.sam"}
    assert all(r["points"] == round(pts / 2, 1) for r in board)


def test_leaderboard_periods_and_streak():
    data = seeded()
    ids = list(data["chores"])
    logic.complete(data, ids[0], ME, NOW - timedelta(days=40))
    logic.complete(data, ids[1], ME, NOW - timedelta(days=1))
    logic.complete(data, ids[2], ME, NOW)
    week = logic.leaderboard(data, NOW, "week")[0]
    allt = logic.leaderboard(data, NOW, "all")[0]
    assert allt["chores"] == 3
    assert week["chores"] == 2  # 4 Dec 2026 is a Friday, so yesterday counts
    assert week["streak"] == 2


def test_glow_and_stats_shape():
    data = seeded()
    assert logic.glow(data, NOW)["overall"] == 0  # nothing done yet
    for cid in list(data["chores"]):
        data["chores"][cid]["last_done"] = NOW.isoformat()
    assert logic.glow(data, NOW)["overall"] == 100
    s = logic.stats(data, NOW, "month")
    assert set(s) == {"period", "leaderboard", "glow", "totals", "recent"}


def test_archived_and_deleted_chores_leave_board():
    data = seeded()
    cid = data["board"][0]
    logic.update_chore(data, cid, {"archived": True}, NOW)
    assert cid not in data["board"]
    cid2 = data["board"][0]
    logic.delete_chore(data, cid2, NOW)
    assert cid2 not in data["board"] and len(data["board"]) == 5


def test_validation():
    data = logic.empty_data()
    try:
        logic.add_chore(data, {"name": "  "}, NOW)
    except ValueError:
        pass
    else:
        raise AssertionError("blank name accepted")
    c = logic.add_chore(data, {"name": "X", "effort": 99, "minutes": 0}, NOW)
    assert c["effort"] == 5 and c["minutes"] == 1


def test_add_same_chore_to_several_rooms():
    data = logic.empty_data()
    made = logic.add_chores(data, {"name": "Hoover carpet"}, ["Living Room", "Landing"], NOW)
    assert [c["room"] for c in made] == ["Living Room", "Landing"]
    assert logic.all_rooms(data)[:2] == ["Kitchen", "Hallway"]


def test_adhoc_chores_never_surface_but_score():
    data = seeded()
    adhoc = [c for c in data["chores"].values() if c.get("adhoc")]
    assert adhoc and not {c["id"] for c in adhoc} & set(data["board"])
    view = logic.board_view(data, NOW)
    assert {c["id"] for c in view["anytime"]} == {c["id"] for c in adhoc}
    before = list(data["board"])
    logic.complete(data, adhoc[0]["id"], ME, NOW)
    assert data["board"] == before  # board untouched
    assert logic.leaderboard(data, NOW, "week")[0]["chores"] == 1
    # Ad-hoc chores don't drag the house glow down.
    assert all(r["room"] != "Outside" for r in logic.glow(data, NOW)["rooms"])


def test_board_mix_quick_win_and_one_big_job():
    for seed_ in range(20):
        data = seeded()
        data["board"] = []
        logic.fill_board(data, NOW, random.Random(seed_))
        board = [data["chores"][c] for c in data["board"]]
        assert any(logic.is_quick(c) for c in board)
        assert sum(logic.is_big(c) for c in board) <= 1


def test_overdue_bonus():
    data = seeded()
    cid = data["board"][0]
    chore = data["chores"][cid]
    chore["last_done"] = (NOW - timedelta(days=chore["longevity_days"] * 3)).isoformat()
    entry = logic.complete(data, cid, ME, NOW)
    assert entry["bonus"] == round(logic.points_for(chore) * 0.5)


def test_import_once_flags_review_and_archive():
    kitchen = logic.SEED_CHORES
    data = logic.empty_data()
    added = logic.import_chores(data, kitchen, NOW)
    assert len(added) == len(kitchen) and all(c["review"] for c in added)
    assert sum(c["adhoc"] for c in added) == 3
    assert len(data["board"]) == 5
    # Re-import is a no-op; a deleted chore doesn't come back.
    victim = added[0]["id"]
    logic.delete_chore(data, victim, NOW)
    assert logic.import_chores(data, kitchen, NOW) == []
    assert victim not in data["chores"]
    # Editing clears the review flag; archiving takes it off the board.
    cid = data["board"][0]
    logic.update_chore(data, cid, {"longevity_days": 10}, NOW)
    assert data["chores"][cid]["review"] is False
    logic.update_chore(data, cid, {"archived": True}, NOW)
    assert cid not in data["board"] and len(data["board"]) == 5


def test_migrate_paused_to_archived():
    data = logic.empty_data()
    data["chores"]["x"] = {"id": "x", "name": "X", "paused": True}
    logic.migrate(data)
    assert data["chores"]["x"]["archived"] is True and "paused" not in data["chores"]["x"]


def test_versions_match():
    import json
    import re
    from pathlib import Path

    root = Path(__file__).resolve().parent.parent / "custom_components" / "homeglow"
    manifest = json.loads((root / "manifest.json").read_text())["version"]
    const = re.search(r'VERSION = "([^"]+)"', (root / "const.py").read_text()).group(1)
    js = re.search(r'const VERSION = "([^"]+)"', (root / "frontend" / "homeglow-panel.js").read_text()).group(1)
    assert manifest == const == js


def _house(*specs):
    data = logic.empty_data()
    for name, days, minutes, extra in specs:
        logic.add_chore(data, {"name": name, "room": "Kitchen", "minutes": minutes,
                               "effort": 2, "longevity_days": days, **extra}, NOW, fill=False)
    return data


def test_insights_need_leaves_out_anytime_and_archived():
    data = _house(
        ("Weekly", 7, 14, {}), ("Monthly", 30, 30, {}),
        ("Laundry", 7, 10, {"adhoc": True}), ("Old", 7, 10, {"archived": True}),
    )
    ins = logic.insights(data, NOW)
    assert ins["need"]["board_chores"] == 2
    assert ins["need"]["chores"] == round(1 / 7 + 1 / 30, 2)
    assert ins["need"]["minutes"] == round(14 / 7 + 30 / 30, 1)
    assert ins["anytime"]["count"] == 1
    assert ins["pace"]["chores"] is None  # nothing done yet
    assert ins["backlog"]["chores"] == 2 and ins["backlog"]["new"] == 2
    assert [t["days"] for t in ins["tiers"]] == [7, 30]


def test_insights_pace_counts_board_chores_only():
    data = _house(("Weekly", 7, 10, {}), ("Laundry", 7, 10, {"adhoc": True}))
    weekly, laundry = list(data["chores"])
    logic.complete(data, weekly, ME, NOW - timedelta(days=1))
    logic.complete(data, weekly, ME, NOW)
    logic.complete(data, laundry, ME, NOW)
    ins = logic.insights(data, NOW)
    assert ins["pace"]["days"] == 2
    assert ins["pace"]["chores"] == 1.0
    assert ins["pace"]["daily"][-1] == {"date": NOW.date().isoformat(), "chores": 1, "minutes": 10, "anytime": 1}
    assert len(ins["pace"]["daily"]) == logic.PACE_DAYS


def test_insights_plan_stretches_shortest_repeats_until_target():
    data = _house(*[(f"W{i}", 7, 10, {}) for i in range(56)])  # 8 a day
    data["settings"]["daily_target"] = 5
    ins = logic.insights(data, NOW)
    assert ins["need"]["chores"] == 8
    assert ins["stretch_at_target"] == 1.6
    assert ins["plan"][0]["from_days"] == 7 and ins["plan"][0]["to_days"] == 14
    assert ins["plan"][0]["per_day_after"] == 4
    assert ins["backlog"]["days_at_target"] is None  # can't catch up at 5 a day
    assert ins["contributors"][0]["next_days"] == 14


def test_insights_behind_lists_overdue_most_late_first():
    data = _house(("A", 7, 10, {}), ("B", 30, 10, {}), ("C", 7, 10, {}))
    a, b, c = list(data["chores"])
    data["chores"][a]["last_done"] = (NOW - timedelta(days=15)).isoformat()
    data["chores"][b]["last_done"] = (NOW - timedelta(days=90)).isoformat()
    data["chores"][c]["last_done"] = NOW.isoformat()
    ins = logic.insights(data, NOW)
    assert [x["name"] for x in ins["behind"]] == ["B", "A"]
    assert ins["rooms"][0]["behind"] == 2 and ins["rooms"][0]["fresh"] == 1


def test_board_view_says_who_did_it_last():
    data = seeded()
    cid = data["board"][0]
    other = data["board"][1]
    sam = [{"id": "person.sam", "name": "Sam"}]
    logic.complete(data, cid, ME, NOW - timedelta(days=3))
    second = logic.complete(data, cid, sam, NOW - timedelta(days=1))
    view = logic.board_view(data, NOW)
    card = next(c for c in view["board"] if c["id"] == cid)
    assert card["last_by"] == sam and round(card["days_since"]) == 1
    assert next(c for c in view["chores"] if c["id"] == cid)["last_by"] == sam
    assert next(c for c in view["board"] if c["id"] == other)["last_by"] == []
    # Undo goes back to the previous person.
    logic.undo(data, second["id"], NOW)
    card = next(c for c in logic.board_view(data, NOW)["chores"] if c["id"] == cid)
    assert card["last_by"] == ME
    # A date set by hand (no logged completion) has nobody against it.
    data["chores"][cid]["last_done"] = (NOW - timedelta(days=2)).isoformat()
    card = next(c for c in logic.board_view(data, NOW)["chores"] if c["id"] == cid)
    assert card["last_by"] == []
