"""Pure Homeglow logic: picking chores, points and stats.

Nothing in here imports Home Assistant, so it can be unit tested on its own.
All datetimes are timezone-aware; ``now`` is always passed in.
"""

from __future__ import annotations

from datetime import datetime, timedelta
import random
from typing import Any
import uuid

DEFAULT_BOARD_SIZE = 5
DEFAULT_ROOMS = ["Kitchen", "Hallway", "Living Room", "Bedroom", "Bathroom", "Office"]

# Tuning knobs for the picker (all guesses, easy to tweak).
NEVER_DONE_RATIO = 1.5  # a chore that has never been done counts as 1.5x overdue
MAX_RATIO = 3.0  # cap so one very overdue chore can't hog the board forever
NOT_DUE_PENALTY = 1.0  # chores still "fresh" sink below anything that is due
SAME_ROOM_PENALTY = 0.6  # per chore from the same room already on the board
ROOM_NEGLECT_BONUS = 0.5  # max bonus for a room nobody has touched in a week
ROOM_NEGLECT_DAYS = 7.0
NOT_REQUIRED_MIN_HOURS = 24  # "Not required" pushes a chore back at least a day...
NOT_REQUIRED_SHARE = 0.5  # ...or half its longevity, whichever is longer
JITTER = 0.08  # small randomness so ties don't always resolve the same way
QUICK_MINUTES = 5  # a "quick win" chore
QUICK_WIN_BONUS = 0.4  # boost quick wins while the board has none
BIG_MINUTES = 30  # a "big job" by time...
BIG_EFFORT = 4  # ...or by effort
BIG_JOB_PENALTY = 1.0  # discourage a second big job on the board
OVERDUE_BONUS = 0.5  # +50% points for clearing an overdue chore


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def empty_data() -> dict[str, Any]:
    return {
        "chores": {},
        "history": [],
        "board": [],
        "cleared": {},
        "imported": [],
        "settings": {"board_size": DEFAULT_BOARD_SIZE, "rooms": list(DEFAULT_ROOMS)},
    }


def _parse(iso: str | None) -> datetime | None:
    return datetime.fromisoformat(iso) if iso else None


def days_since(iso: str | None, now: datetime) -> float | None:
    then = _parse(iso)
    if then is None:
        return None
    return max(0.0, (now - then).total_seconds() / 86400)


def points_for(chore: dict[str, Any]) -> int:
    """Longer and harder chores score more. 15 min at effort 3 = 6 points."""
    minutes = max(1, int(chore.get("minutes", 10)))
    effort = min(5, max(1, int(chore.get("effort", 2))))
    return max(1, round(minutes * (effort + 1) / 10))


def due_ratio(chore: dict[str, Any], now: datetime) -> float:
    """How far through its longevity a chore is. 1.0 = due today."""
    since = days_since(chore.get("last_done"), now)
    if since is None:
        return NEVER_DONE_RATIO
    longevity = max(0.25, float(chore.get("longevity_days", 7)))
    return min(MAX_RATIO, since / longevity)


def status_for(chore: dict[str, Any], now: datetime) -> str:
    if not chore.get("last_done"):
        return "new"
    ratio = due_ratio(chore, now)
    if ratio < 1:
        return "fresh"
    if ratio < 2:
        return "due"
    return "overdue"


def _room_last_done(data: dict[str, Any]) -> dict[str, str]:
    last: dict[str, str] = {}
    for chore in data["chores"].values():
        done = chore.get("last_done")
        room = chore.get("room") or "Anywhere"
        if done and (room not in last or done > last[room]):
            last[room] = done
    return last


def is_quick(chore: dict[str, Any]) -> bool:
    return int(chore.get("minutes", 10)) <= QUICK_MINUTES


def is_big(chore: dict[str, Any]) -> bool:
    return int(chore.get("minutes", 10)) >= BIG_MINUTES or int(chore.get("effort", 2)) >= BIG_EFFORT


def score(
    chore: dict[str, Any],
    now: datetime,
    board_rooms: list[str],
    room_last: dict[str, str],
    rng: random.Random,
    board: list[dict[str, Any]] | None = None,
) -> float:
    ratio = due_ratio(chore, now)
    value = ratio
    if ratio < 1:
        value -= NOT_DUE_PENALTY
    room = chore.get("room") or "Anywhere"
    value -= SAME_ROOM_PENALTY * board_rooms.count(room)
    room_days = days_since(room_last.get(room), now)
    neglect = ROOM_NEGLECT_DAYS if room_days is None else room_days
    value += ROOM_NEGLECT_BONUS * min(1.0, neglect / ROOM_NEGLECT_DAYS)
    board = board or []
    if is_quick(chore) and not any(is_quick(c) for c in board):
        value += QUICK_WIN_BONUS
    if is_big(chore) and any(is_big(c) for c in board):
        value -= BIG_JOB_PENALTY
    value += rng.uniform(0, JITTER)
    return value


def _is_snoozed(chore: dict[str, Any], now: datetime) -> bool:
    until = _parse(chore.get("skip_until"))
    return until is not None and until > now


def _surfaces(chore: dict[str, Any]) -> bool:
    """Ad-hoc ("anytime") and archived chores never go on the board."""
    return not chore.get("archived") and not chore.get("adhoc")


def fill_board(
    data: dict[str, Any], now: datetime, rng: random.Random | None = None, force: bool = False
) -> list[str]:
    """Drop missing chores from the board and, if the round hasn't started, top it up.

    The board works in rounds: chores stay on it once done (or marked not required)
    until every one is cleared, then a refresh deals the next round. That way nobody
    can dodge a chore by doing the others. Before anyone has cleared anything the
    board is topped up freely (first set-up, new chores, archived ones).

    Returns the ids that were added.
    """
    rng = rng or random.Random()
    chores = data["chores"]
    size = int(data["settings"].get("board_size", DEFAULT_BOARD_SIZE))
    board = [cid for cid in data["board"] if cid in chores and _surfaces(chores[cid])]
    cleared = data.setdefault("cleared", {})
    for cid in list(cleared):
        if cid not in board:
            del cleared[cid]
    added: list[str] = []
    if cleared and not force:
        data["board"] = board
        return added
    room_last = _room_last_done(data)

    def candidates(allow_snoozed: bool) -> list[dict[str, Any]]:
        return [
            c
            for cid, c in chores.items()
            if cid not in board
            and _surfaces(c)
            and (allow_snoozed or not _is_snoozed(c, now))
        ]

    while len(board) < size:
        pool = candidates(False) or candidates(True)
        if not pool:
            break
        on_board = [chores[cid] for cid in board]
        rooms = [c.get("room") or "Anywhere" for c in on_board]
        best = max(pool, key=lambda c: score(c, now, rooms, room_last, rng, on_board))
        board.append(best["id"])
        added.append(best["id"])
    data["board"] = board[:size] if len(board) > size else board
    return added


def complete(
    data: dict[str, Any],
    chore_id: str,
    people: list[dict[str, str]],
    now: datetime,
    rng: random.Random | None = None,
) -> dict[str, Any]:
    """Record a chore as done by one or more people and refill the board."""
    chore = data["chores"].get(chore_id)
    if chore is None:
        raise KeyError(chore_id)
    if not people:
        raise ValueError("at least one person is needed")
    base = points_for(chore)
    bonus = round(base * OVERDUE_BONUS) if status_for(chore, now) == "overdue" else 0
    total = base + bonus
    share = round(total / len(people), 1)
    entry = {
        "id": new_id(),
        "chore_id": chore_id,
        "chore_name": chore["name"],
        "room": chore.get("room") or "Anywhere",
        "people": [{"id": p["id"], "name": p.get("name", p["id"])} for p in people],
        "points": total,
        "bonus": bonus,
        "share": share,
        "minutes": chore.get("minutes", 0),
        "ts": now.isoformat(),
        "prev_last_done": chore.get("last_done"),
    }
    data["history"].append(entry)
    chore["last_done"] = now.isoformat()
    chore.pop("skip_until", None)
    if chore_id in data["board"]:
        data.setdefault("cleared", {})[chore_id] = {
            "how": "done", "entry_id": entry["id"], "people": entry["people"], "ts": entry["ts"],
        }
    return entry


def complete_many(
    data: dict[str, Any],
    chore_ids: list[str],
    people: list[dict[str, str]],
    now: datetime,
    rng: random.Random | None = None,
) -> list[dict[str, Any]]:
    """Record several chores as done at once (e.g. a whole room cleaned in one go).

    Each chore gets its own history entry, so stats, points and longevity work
    exactly as if they'd been ticked one by one. Chores on the board are
    cleared for this round. Nothing is saved unless every chore exists.
    """
    ids = list(dict.fromkeys(chore_ids))
    if not ids:
        raise ValueError("pick at least one chore")
    if not people:
        raise ValueError("at least one person is needed")
    missing = [cid for cid in ids if cid not in data["chores"]]
    if missing:
        raise KeyError(missing[0])
    return [complete(data, cid, people, now, rng) for cid in ids]


def undo_many(data: dict[str, Any], entry_ids: list[str], now: datetime) -> int:
    """Undo several history entries (the Undo after a bulk "Mark done")."""
    return sum(1 for eid in dict.fromkeys(entry_ids) if undo(data, eid, now))


def undo(data: dict[str, Any], entry_id: str, now: datetime) -> bool:
    """Remove a history entry, restoring the chore's previous last_done."""
    for idx, entry in enumerate(data["history"]):
        if entry["id"] == entry_id:
            break
    else:
        return False
    data["history"].pop(idx)
    chore = data["chores"].get(entry["chore_id"])
    if chore is not None:
        # Latest remaining record wins; fall back to what it was before.
        candidates = [e["ts"] for e in data["history"] if e["chore_id"] == entry["chore_id"]]
        if entry["prev_last_done"]:
            candidates.append(entry["prev_last_done"])
        chore["last_done"] = max(candidates) if candidates else None
    cleared = data.setdefault("cleared", {})
    if cleared.get(entry["chore_id"], {}).get("entry_id") == entry_id:
        del cleared[entry["chore_id"]]
    return True


def not_required(
    data: dict[str, Any], chore_id: str, now: datetime, rng: random.Random | None = None
) -> None:
    """"Not required": it doesn't need doing yet, so swap it for another chore
    straight away (even mid-round) and hold it back for a while. No points,
    nothing in stats.
    """
    chore = data["chores"].get(chore_id)
    if chore is None:
        raise KeyError(chore_id)
    hours = max(
        NOT_REQUIRED_MIN_HOURS,
        float(chore.get("longevity_days", 7)) * 24 * NOT_REQUIRED_SHARE,
    )
    chore["skip_until"] = (now + timedelta(hours=hours)).isoformat()
    if chore_id in data["board"]:
        data["board"] = [cid for cid in data["board"] if cid != chore_id]
        data.setdefault("cleared", {}).pop(chore_id, None)
        fill_board(data, now, rng, force=True)


def unclear(data: dict[str, Any], chore_id: str, now: datetime) -> None:
    """Put a "not required" chore back as still to do this round."""
    info = data.setdefault("cleared", {}).get(chore_id)
    if info is None:
        raise KeyError(chore_id)
    if info["how"] != "not_required":
        raise ValueError("use undo for chores that were done")
    del data["cleared"][chore_id]
    data["chores"][chore_id].pop("skip_until", None)


def round_done(data: dict[str, Any]) -> bool:
    cleared = data.get("cleared", {})
    return all(cid in cleared for cid in data["board"])


def refresh(data: dict[str, Any], now: datetime, rng: random.Random | None = None) -> list[str]:
    """Deal the next round once every chore on the board is cleared."""
    if not round_done(data):
        raise ValueError("finish the chores on the board first")
    data["board"] = []
    data["cleared"] = {}
    return fill_board(data, now, rng)


CHORE_FIELDS = (
    "name", "room", "minutes", "effort", "longevity_days", "icon", "notes", "archived", "adhoc", "review",
)


def clean_chore(fields: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key in CHORE_FIELDS:
        if key in fields and fields[key] is not None:
            out[key] = fields[key]
    if "name" in out:
        out["name"] = str(out["name"]).strip()[:80]
        if not out["name"]:
            raise ValueError("name is required")
    if "room" in out:
        out["room"] = str(out["room"]).strip()[:40] or "Anywhere"
    if "minutes" in out:
        out["minutes"] = min(600, max(1, int(out["minutes"])))
    if "effort" in out:
        out["effort"] = min(5, max(1, int(out["effort"])))
    if "longevity_days" in out:
        out["longevity_days"] = min(730, max(0.25, float(out["longevity_days"])))
    for flag in ("archived", "adhoc", "review"):
        if flag in out:
            out[flag] = bool(out[flag])
    return out


def add_chore(
    data: dict[str, Any], fields: dict[str, Any], now: datetime, fill: bool = True
) -> dict[str, Any]:
    chore = {
        "id": new_id(),
        "room": "Anywhere",
        "minutes": 10,
        "effort": 2,
        "longevity_days": 7,
        "icon": "",
        "notes": "",
        "archived": False,
        "adhoc": False,
        "review": False,
        "last_done": None,
        "created": now.isoformat(),
    }
    chore.update(clean_chore(fields))
    if not chore.get("name"):
        raise ValueError("name is required")
    data["chores"][chore["id"]] = chore
    if fill:
        fill_board(data, now)
    return chore


def add_chores(
    data: dict[str, Any], fields: dict[str, Any], rooms: list[str], now: datetime
) -> list[dict[str, Any]]:
    """Create the same chore once per room (e.g. "Hoover carpet" upstairs and down)."""
    rooms = [r for r in dict.fromkeys(rooms or [fields.get("room") or "Anywhere"]) if r]
    made = [add_chore(data, {**fields, "room": room}, now, fill=False) for room in rooms]
    fill_board(data, now)
    return made


def update_chore(
    data: dict[str, Any], chore_id: str, fields: dict[str, Any], now: datetime
) -> dict[str, Any]:
    chore = data["chores"].get(chore_id)
    if chore is None:
        raise KeyError(chore_id)
    chore.update(clean_chore(fields))
    if "review" not in fields:
        chore["review"] = False  # any edit counts as "checked"
    fill_board(data, now)
    return chore


def chore_key(room: str, name: str) -> str:
    return f"{(room or 'Anywhere').strip().lower()}|{name.strip().lower()}"


def import_chores(
    data: dict[str, Any], chores: list[dict[str, Any]], now: datetime
) -> list[dict[str, Any]]:
    """Add chores from a house list, once each.

    A chore is only ever imported once (by room + name), so deleting or renaming
    it in the app sticks, and re-running the import never makes duplicates.
    Imported chores are flagged for review because their details are guesses.
    """
    seen = set(data.setdefault("imported", []))
    existing = {chore_key(c.get("room"), c["name"]) for c in data["chores"].values()}
    added = []
    for fields in chores:
        key = chore_key(fields.get("room"), fields["name"])
        if key in seen:
            continue
        seen.add(key)
        data["imported"].append(key)
        if key in existing:
            continue
        added.append(add_chore(data, {"review": True, **fields}, now, fill=False))
    for chore in added:
        room = chore["room"]
        if room not in data["settings"].setdefault("rooms", []):
            data["settings"]["rooms"].append(room)
    fill_board(data, now)
    return added


def migrate(data: dict[str, Any]) -> dict[str, Any]:
    """Bring stored data up to date with the current shape."""
    for chore in data["chores"].values():
        if "paused" in chore:
            chore["archived"] = bool(chore.pop("paused"))
    data.setdefault("imported", [])
    data.setdefault("cleared", {})
    return data


def delete_chore(data: dict[str, Any], chore_id: str, now: datetime) -> None:
    data["chores"].pop(chore_id, None)
    fill_board(data, now)


# ---------------------------------------------------------------- views


def chore_view(
    chore: dict[str, Any], now: datetime, last_by: list[dict[str, str]] | None = None
) -> dict[str, Any]:
    return {
        **{k: v for k, v in chore.items() if k != "skip_until"},
        "points": points_for(chore),
        "status": status_for(chore, now),
        "days_since": days_since(chore.get("last_done"), now),
        "snoozed": _is_snoozed(chore, now),
        "last_by": last_by or [],
    }


def last_done_by(data: dict[str, Any]) -> dict[str, list[dict[str, str]]]:
    """Who did each chore last: the people on the history entry that set its last_done.

    Chores whose last_done didn't come from a logged completion (imported or
    edited by hand) have no entry here.
    """
    chores = data["chores"]
    out: dict[str, list[dict[str, str]]] = {}
    for entry in data["history"]:
        chore = chores.get(entry.get("chore_id"))
        if chore and chore.get("last_done") == entry.get("ts"):
            out[entry["chore_id"]] = entry.get("people") or []
    return out


def glow(data: dict[str, Any], now: datetime) -> dict[str, Any]:
    """House 'glow': share of active chores still within their longevity."""
    rooms: dict[str, list[int]] = {}
    for chore in data["chores"].values():
        if not _surfaces(chore):
            continue
        room = chore.get("room") or "Anywhere"
        fresh = 1 if status_for(chore, now) == "fresh" else 0
        rooms.setdefault(room, []).append(fresh)
    total = sum(len(v) for v in rooms.values())
    fresh_total = sum(sum(v) for v in rooms.values())
    return {
        "overall": round(100 * fresh_total / total) if total else 0,
        "rooms": sorted(
            (
                {"room": r, "percent": round(100 * sum(v) / len(v)), "chores": len(v)}
                for r, v in rooms.items()
            ),
            key=lambda x: x["percent"],
        ),
    }


def period_start(period: str, now: datetime) -> datetime | None:
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if period == "today":
        return midnight
    if period == "week":
        return midnight - timedelta(days=now.weekday())  # Monday
    if period == "month":
        return midnight.replace(day=1)
    return None


def _streak(days: set[str], now: datetime) -> int:
    """Consecutive days (ending today or yesterday) with at least one chore."""
    day = now.date()
    if day.isoformat() not in days:
        day -= timedelta(days=1)
    count = 0
    while day.isoformat() in days:
        count += 1
        day -= timedelta(days=1)
    return count


def leaderboard(data: dict[str, Any], now: datetime, period: str) -> list[dict[str, Any]]:
    start = period_start(period, now)
    people: dict[str, dict[str, Any]] = {}
    active_days: dict[str, set[str]] = {}
    tz = now.tzinfo
    for entry in data["history"]:
        ts = datetime.fromisoformat(entry["ts"]).astimezone(tz)
        for person in entry["people"]:
            active_days.setdefault(person["id"], set()).add(ts.date().isoformat())
            if start is not None and ts < start:
                continue
            row = people.setdefault(
                person["id"],
                {"id": person["id"], "name": person["name"], "points": 0.0,
                 "chores": 0, "minutes": 0, "rooms": {}},
            )
            row["name"] = person["name"]
            row["points"] += entry["share"]
            row["chores"] += 1
            row["minutes"] += round(entry.get("minutes", 0) / len(entry["people"]))
            row["rooms"][entry["room"]] = row["rooms"].get(entry["room"], 0) + 1
    rows = []
    for row in people.values():
        top_room = max(row["rooms"].items(), key=lambda kv: kv[1])[0] if row["rooms"] else None
        rows.append({
            **{k: v for k, v in row.items() if k != "rooms"},
            "points": round(row["points"], 1),
            "top_room": top_room,
            "streak": _streak(active_days.get(row["id"], set()), now),
        })
    rows.sort(key=lambda r: (-r["points"], -r["chores"], r["name"]))
    return rows


def stats(data: dict[str, Any], now: datetime, period: str = "week") -> dict[str, Any]:
    start = period_start(period, now)
    in_period = [
        e for e in data["history"]
        if start is None or datetime.fromisoformat(e["ts"]) >= start
    ]
    return {
        "period": period,
        "leaderboard": leaderboard(data, now, period),
        "glow": glow(data, now),
        "totals": {
            "chores": len(in_period),
            "points": sum(e["points"] for e in in_period),
            "minutes": sum(e.get("minutes", 0) for e in in_period),
        },
        "recent": list(reversed(data["history"][-20:])),
    }


REPEAT_STEPS = (7, 14, 30, 90, 180, 365)  # the repeat choices the app offers
PACE_DAYS = 14  # how far back "your pace" looks


def _next_step(days: float) -> int | None:
    return next((s for s in REPEAT_STEPS if s > days + 0.01), None)


def daily_target(data: dict[str, Any]) -> int:
    settings = data["settings"]
    return int(settings.get("daily_target") or settings.get("board_size") or DEFAULT_BOARD_SIZE)


def insights(data: dict[str, Any], now: datetime) -> dict[str, Any]:
    """Workload maths: what the chore list asks for each day versus what gets done.

    A chore that repeats every L days and takes M minutes needs 1/L chores and
    M/L minutes a day to keep on top of. Anytime and archived chores are left out
    of the "needs" side because they never go on the board.
    """
    chores = data["chores"]
    board = [c for c in chores.values() if _surfaces(c)]
    anytime = [c for c in chores.values() if c.get("adhoc") and not c.get("archived")]

    def life(c: dict[str, Any]) -> float:
        return max(0.25, float(c.get("longevity_days", 7)))

    def load(c: dict[str, Any]) -> tuple[float, float]:
        return 1 / life(c), int(c.get("minutes", 0)) / life(c)

    need = sum(load(c)[0] for c in board)
    need_min = sum(load(c)[1] for c in board)
    target = daily_target(data)

    # ---- pace: board chores actually done per day lately
    tz = now.tzinfo
    today = now.astimezone(tz).date()
    first = min((datetime.fromisoformat(e["ts"]) for e in data["history"]), default=None)
    window = PACE_DAYS
    if first is not None:
        window = max(1, min(PACE_DAYS, (today - first.astimezone(tz).date()).days + 1))
    days = [(today - timedelta(days=i)).isoformat() for i in range(PACE_DAYS - 1, -1, -1)]
    per_day = {d: {"chores": 0, "minutes": 0, "anytime": 0} for d in days}
    for entry in data["history"]:
        day = datetime.fromisoformat(entry["ts"]).astimezone(tz).date().isoformat()
        if day not in per_day:
            continue
        chore = chores.get(entry["chore_id"])
        if chore is not None and chore.get("adhoc"):
            per_day[day]["anytime"] += 1
        else:
            per_day[day]["chores"] += 1
            per_day[day]["minutes"] += int(entry.get("minutes", 0))
    recent = days[-window:]
    done = sum(per_day[d]["chores"] for d in recent)
    done_min = sum(per_day[d]["minutes"] for d in recent)
    pace = done / window if first is not None else None

    # ---- breakdowns
    tiers: dict[float, dict[str, Any]] = {}
    rooms: dict[str, dict[str, Any]] = {}
    behind: list[dict[str, Any]] = []
    backlog = {"chores": 0, "minutes": 0, "new": 0}
    for c in board:
        per, per_min = load(c)
        tier = tiers.setdefault(float(c.get("longevity_days", 7)), {
            "days": float(c.get("longevity_days", 7)), "chores": 0, "per_day": 0.0, "minutes_per_day": 0.0,
        })
        tier["chores"] += 1
        tier["per_day"] += per
        tier["minutes_per_day"] += per_min
        room = c.get("room") or "Anywhere"
        r = rooms.setdefault(room, {
            "room": room, "chores": 0, "per_day": 0.0, "minutes_per_day": 0.0, "behind": 0, "fresh": 0,
        })
        r["chores"] += 1
        r["per_day"] += per
        r["minutes_per_day"] += per_min
        status = status_for(c, now)
        if status == "fresh":
            r["fresh"] += 1
        else:
            r["behind"] += 1
            backlog["chores"] += 1
            backlog["minutes"] += int(c.get("minutes", 0))
            if status == "new":
                backlog["new"] += 1
        if status == "overdue":
            since = days_since(c.get("last_done"), now) or 0
            behind.append({
                "id": c["id"], "name": c["name"], "room": room, "longevity_days": c.get("longevity_days", 7),
                "days_since": since, "days_late": since - life(c), "minutes": c.get("minutes", 0),
                "snoozed": _is_snoozed(c, now),
            })
    behind.sort(key=lambda b: -b["days_since"] / max(0.25, float(b["longevity_days"])))

    # ---- suggestions: stretch whole repeat groups, shortest first, until the target is met
    plan = []
    running = need
    for tier in sorted(tiers.values(), key=lambda t: t["days"]):
        nxt = _next_step(tier["days"])
        if nxt is None or running <= target + 1e-9:
            continue
        saves = tier["per_day"] - tier["per_day"] * tier["days"] / nxt
        running -= saves
        plan.append({
            "from_days": tier["days"], "to_days": nxt, "chores": tier["chores"],
            "saves_per_day": round(saves, 2), "per_day_after": round(running, 2),
        })

    # ---- biggest contributors, with what one step longer would save
    contributors = []
    for c in board:
        per, per_min = load(c)
        nxt = _next_step(life(c))
        contributors.append({
            "id": c["id"], "name": c["name"], "room": c.get("room") or "Anywhere",
            "longevity_days": c.get("longevity_days", 7), "minutes": c.get("minutes", 0),
            "per_day": round(per, 3), "minutes_per_day": round(per_min, 2),
            "next_days": nxt, "saves_per_day": round(per - 1 / nxt, 3) if nxt else 0,
        })
    contributors.sort(key=lambda x: (-x["minutes_per_day"], -x["per_day"], x["name"]))

    spare = target - need
    return {
        "need": {"chores": round(need, 2), "minutes": round(need_min, 1), "board_chores": len(board)},
        "anytime": {
            "chores": round(sum(load(c)[0] for c in anytime), 2),
            "minutes": round(sum(load(c)[1] for c in anytime), 1),
            "count": len(anytime),
        },
        "target": target,
        "pace": {
            "days": window if first is not None else 0,
            "chores": round(pace, 2) if pace is not None else None,
            "minutes": round(done_min / window, 1) if first is not None else None,
            "daily": [{"date": d, **per_day[d]} for d in days],
        },
        # >1 means chores come round slower than their repeat time says
        "stretch_at_target": round(need / target, 2) if target else None,
        "stretch_at_pace": round(need / pace, 2) if pace else None,
        "backlog": {
            **backlog,
            "days_at_target": round(backlog["chores"] / spare, 1) if spare > 0 and backlog["chores"] else None,
        },
        "tiers": sorted(
            ({**t, "per_day": round(t["per_day"], 2), "minutes_per_day": round(t["minutes_per_day"], 1)}
             for t in tiers.values()),
            key=lambda t: t["days"],
        ),
        "rooms": sorted(
            ({**r, "per_day": round(r["per_day"], 2), "minutes_per_day": round(r["minutes_per_day"], 1)}
             for r in rooms.values()),
            key=lambda r: -r["per_day"],
        ),
        "behind": behind[:10],
        "behind_total": len(behind),
        "plan": plan,
        "contributors": contributors[:12],
    }


def all_rooms(data: dict[str, Any]) -> list[str]:
    """Configured rooms first, in their order, then any extra ones chores use."""
    rooms = list(data["settings"].get("rooms") or [])
    extra = sorted({c.get("room") or "Anywhere" for c in data["chores"].values()} - set(rooms))
    return rooms + extra


def board_view(data: dict[str, Any], now: datetime) -> dict[str, Any]:
    chores = data["chores"]
    by = last_done_by(data)
    return {
        "board": [
            {**chore_view(chores[cid], now, by.get(cid)), "cleared": data.get("cleared", {}).get(cid)}
            for cid in data["board"] if cid in chores
        ],
        "round_done": round_done(data),
        "chores": sorted(
            (chore_view(c, now, by.get(c["id"])) for c in chores.values()),
            key=lambda c: (c.get("room") or "", c["name"].lower()),
        ),
        "anytime": sorted(
            (chore_view(c, now, by.get(c["id"])) for c in chores.values() if c.get("adhoc") and not c.get("archived")),
            key=lambda c: c["name"].lower(),
        ),
        "rooms": all_rooms(data),
        "glow": glow(data, now),
        "last": data["history"][-1] if data["history"] else None,
        "settings": data["settings"],
    }


SEED_CHORES = [
    # Generic starter chores, used only when there is no house list in
    # <config>/homeglow/*.json. Everything can be edited in the app.
    {"name": "Wipe worktops", "room": "Kitchen", "minutes": 5, "effort": 1, "longevity_days": 7, "icon": "mdi:spray-bottle"},
    {"name": "Clean the hob", "room": "Kitchen", "minutes": 10, "effort": 2, "longevity_days": 14, "icon": "mdi:stove"},
    {"name": "Clean the microwave", "room": "Kitchen", "minutes": 10, "effort": 2, "longevity_days": 14, "icon": "mdi:microwave"},
    {"name": "Clean the oven", "room": "Kitchen", "minutes": 45, "effort": 5, "longevity_days": 90, "icon": "mdi:stove"},
    {"name": "Mop the floor", "room": "Hallway", "minutes": 10, "effort": 2, "longevity_days": 7, "icon": "mdi:broom"},
    {"name": "Tidy shoes and coats", "room": "Hallway", "minutes": 5, "effort": 1, "longevity_days": 7, "icon": "mdi:hanger"},
    {"name": "Hoover carpet", "room": "Living Room", "minutes": 15, "effort": 2, "longevity_days": 7, "icon": "mdi:vacuum"},
    {"name": "Dust shelves", "room": "Living Room", "minutes": 10, "effort": 1, "longevity_days": 30, "icon": "mdi:feather"},
    {"name": "Change bed sheets", "room": "Bedroom", "minutes": 15, "effort": 3, "longevity_days": 7, "icon": "mdi:bed"},
    {"name": "Hoover under the bed", "room": "Bedroom", "minutes": 10, "effort": 2, "longevity_days": 30, "icon": "mdi:vacuum"},
    {"name": "Clean the toilet", "room": "Bathroom", "minutes": 10, "effort": 3, "longevity_days": 7, "icon": "mdi:toilet"},
    {"name": "Scrub the shower", "room": "Bathroom", "minutes": 20, "effort": 4, "longevity_days": 7, "icon": "mdi:shower-head"},
    {"name": "Clear the desk", "room": "Office", "minutes": 10, "effort": 1, "longevity_days": 7, "icon": "mdi:desk"},
    {"name": "Wipe skirting boards", "room": "Office", "minutes": 10, "effort": 2, "longevity_days": 90, "icon": "mdi:spray-bottle"},
    # Anytime: everyday jobs you can log for points, never put on the board.
    {"name": "Empty the dishwasher", "room": "Kitchen", "minutes": 5, "effort": 1, "longevity_days": 7, "icon": "mdi:dishwasher", "adhoc": True},
    {"name": "Take the bins out", "room": "Kitchen", "minutes": 5, "effort": 1, "longevity_days": 7, "icon": "mdi:trash-can", "adhoc": True},
    {"name": "Hang up the washing", "room": "Anywhere", "minutes": 10, "effort": 1, "longevity_days": 7, "icon": "mdi:hanger", "adhoc": True},
]


def seed(data: dict[str, Any], now: datetime) -> None:
    for fields in SEED_CHORES:
        add_chore(data, fields, now, fill=False)
    fill_board(data, now)
