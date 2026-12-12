"""End-to-end test inside a real Home Assistant (needs pytest-homeassistant-custom-component)."""

import pytest

pytest.importorskip("pytest_homeassistant_custom_component")

from pytest_homeassistant_custom_component.common import MockConfigEntry  # noqa: E402

from homeassistant.setup import async_setup_component  # noqa: E402


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    yield


async def test_setup_and_websocket_flow(hass, hass_ws_client):
    assert await async_setup_component(hass, "http", {})
    entry = MockConfigEntry(domain="homeglow", data={"seed": True})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert "homeglow" in hass.data["frontend_panels"]

    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": "homeglow/subscribe"})
    assert (await ws.receive_json())["success"]

    await ws.send_json({"id": 2, "type": "homeglow/board"})
    board = (await ws.receive_json())["result"]
    assert len(board["board"]) == 5 and board["anytime"]
    from custom_components.homeglow.const import VERSION
    assert board["version"] == VERSION

    first = board["board"][0]["id"]
    await ws.send_json({"id": 3, "type": "homeglow/complete", "chore_id": first,
                        "people": [{"id": "person.test", "name": "Test"}]})
    msgs = [await ws.receive_json(), await ws.receive_json()]
    result = next(m for m in msgs if m.get("id") == 3 and m["type"] == "result")
    assert result["success"] and result["result"]["points"] >= 1
    assert any(m.get("type") == "event" and m["id"] == 1 for m in msgs)

    await ws.send_json({"id": 4, "type": "homeglow/chore/add", "name": "Hoover carpet",
                        "rooms": ["Landing", "Office"], "minutes": 10})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert msg["success"] and len(msg["result"]) == 2

    await ws.send_json({"id": 5, "type": "homeglow/not_required", "chore_id": board["board"][1]["id"]})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert msg["success"]

    await ws.send_json({"id": 6, "type": "homeglow/stats", "period": "week"})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert msg["result"]["leaderboard"][0]["chores"] == 1

    # One done, one swapped out as not required: no refresh yet.
    await ws.send_json({"id": 7, "type": "homeglow/refresh"})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert not msg["success"] and msg["error"]["code"] == "invalid"
    await ws.send_json({"id": 70, "type": "homeglow/board"})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    now_board = msg["result"]
    ids = [c["id"] for c in now_board["board"]]
    assert len(ids) == 5 and board["board"][1]["id"] not in ids and ids[0] == board["board"][0]["id"]
    assert sum(1 for c in now_board["board"] if c["cleared"]) == 1 and not now_board["round_done"]

    await ws.send_json({"id": 80, "type": "homeglow/settings", "hidden_people": ["person.tablet"]})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert msg["result"]["hidden_people"] == ["person.tablet"]

    await ws.send_json({"id": 90, "type": "homeglow/chore/update", "chore_id": "nope", "name": "x"})
    msg = await ws.receive_json()
    assert not msg["success"] and msg["error"]["code"] == "not_found"

    # Bulk "Mark done" from the Chores tab, then one Undo for the lot.
    picked = [c["id"] for c in now_board["chores"] if not c["adhoc"]][:3]
    await ws.send_json({"id": 100, "type": "homeglow/complete_many", "chore_ids": picked,
                        "people": [{"id": "person.test", "name": "Test"}]})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert msg["success"] and [e["chore_id"] for e in msg["result"]] == picked
    await ws.send_json({"id": 101, "type": "homeglow/undo_many",
                        "entry_ids": [e["id"] for e in msg["result"]]})
    msg = await ws.receive_json()
    while msg.get("type") == "event":
        msg = await ws.receive_json()
    assert msg["success"] and msg["result"] == 3

    assert await hass.config_entries.async_unload(entry.entry_id)
    assert "homeglow" not in hass.data["frontend_panels"]


async def test_house_lists_from_config_folder(hass, hass_ws_client):
    """Chore lists in <config>/homeglow/*.json are imported instead of the starter set."""
    import json
    from pathlib import Path

    folder = Path(hass.config.path("homeglow"))
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "test.json").write_text(json.dumps(
        [{"name": f"Job {i}", "room": f"Room {i}", "minutes": 5} for i in range(6)]
    ))
    try:
        assert await async_setup_component(hass, "http", {})
        entry = MockConfigEntry(domain="homeglow", data={"seed": True})
        entry.add_to_hass(hass)
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()
        ws = await hass_ws_client(hass)
        await ws.send_json({"id": 1, "type": "homeglow/board"})
        board = (await ws.receive_json())["result"]
        names = {c["name"] for c in board["chores"]}
        assert names == {f"Job {i}" for i in range(6)}
        assert all(c["review"] for c in board["chores"])
    finally:
        for f in folder.glob("*.json"):
            f.unlink()
        folder.rmdir()
