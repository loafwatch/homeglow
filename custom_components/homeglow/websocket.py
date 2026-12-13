"""Websocket commands used by the Homeglow panel."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util

from . import logic
from .const import DOMAIN, SIGNAL_UPDATED
from .store import HomeglowStore

CHORE_SCHEMA = {
    vol.Optional("name"): str,
    vol.Optional("room"): str,
    vol.Optional("minutes"): vol.Coerce(int),
    vol.Optional("effort"): vol.Coerce(int),
    vol.Optional("longevity_days"): vol.Coerce(float),
    vol.Optional("icon"): str,
    vol.Optional("notes"): str,
    vol.Optional("archived"): bool,
    vol.Optional("adhoc"): bool,
    vol.Optional("review"): bool,
}


def _store(hass: HomeAssistant) -> HomeglowStore:
    return hass.data[DOMAIN]


async def _run(connection, msg, coro) -> None:
    try:
        result = await coro
    except KeyError:
        connection.send_error(msg["id"], "not_found", "Chore not found")
        return
    except ValueError as err:
        connection.send_error(msg["id"], "invalid", str(err))
        return
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command({vol.Required("type"): "homeglow/board"})
@callback
def ws_board(hass, connection, msg) -> None:
    connection.send_result(msg["id"], _store(hass).board())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homeglow/stats",
        vol.Optional("period", default="week"): vol.In(["today", "week", "month", "all"]),
    }
)
@callback
def ws_stats(hass, connection, msg) -> None:
    connection.send_result(msg["id"], _store(hass).stats(msg["period"]))


@websocket_api.websocket_command({vol.Required("type"): "homeglow/insights"})
@callback
def ws_insights(hass, connection, msg) -> None:
    connection.send_result(msg["id"], _store(hass).insights())


@websocket_api.websocket_command({vol.Required("type"): "homeglow/subscribe"})
@callback
def ws_subscribe(hass, connection, msg) -> None:
    """Push a ping whenever anything changes, so every screen stays in sync."""

    @callback
    def forward() -> None:
        connection.send_message(websocket_api.event_message(msg["id"], {"changed": True}))

    connection.subscriptions[msg["id"]] = async_dispatcher_connect(hass, SIGNAL_UPDATED, forward)
    connection.send_result(msg["id"])


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homeglow/complete",
        vol.Required("chore_id"): str,
        vol.Required("people"): [{vol.Required("id"): str, vol.Optional("name"): str}],
    }
)
@websocket_api.async_response
async def ws_complete(hass, connection, msg) -> None:
    await _run(
        connection,
        msg,
        _store(hass).mutate(logic.complete, msg["chore_id"], msg["people"], dt_util.utcnow()),
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homeglow/complete_many",
        vol.Required("chore_ids"): vol.All([str], vol.Length(min=1, max=500)),
        vol.Required("people"): [{vol.Required("id"): str, vol.Optional("name"): str}],
    }
)
@websocket_api.async_response
async def ws_complete_many(hass, connection, msg) -> None:
    await _run(
        connection,
        msg,
        _store(hass).mutate(logic.complete_many, msg["chore_ids"], msg["people"], dt_util.utcnow()),
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homeglow/undo_many", vol.Required("entry_ids"): [str]}
)
@websocket_api.async_response
async def ws_undo_many(hass, connection, msg) -> None:
    await _run(connection, msg, _store(hass).mutate(logic.undo_many, msg["entry_ids"], dt_util.utcnow()))


@websocket_api.websocket_command(
    {vol.Required("type"): "homeglow/undo", vol.Required("entry_id"): str}
)
@websocket_api.async_response
async def ws_undo(hass, connection, msg) -> None:
    await _run(connection, msg, _store(hass).mutate(logic.undo, msg["entry_id"], dt_util.utcnow()))


@websocket_api.websocket_command(
    {vol.Required("type"): "homeglow/not_required", vol.Required("chore_id"): str}
)
@websocket_api.async_response
async def ws_not_required(hass, connection, msg) -> None:
    await _run(connection, msg, _store(hass).mutate(logic.not_required, msg["chore_id"], dt_util.utcnow()))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homeglow/chore/add",
        vol.Required("name"): str,
        vol.Optional("rooms", default=[]): [str],
        **{k: v for k, v in CHORE_SCHEMA.items() if str(k) != "name"},
    }
)
@websocket_api.async_response
async def ws_add(hass, connection, msg) -> None:
    fields = {k: v for k, v in msg.items() if k not in ("id", "type", "rooms")}
    await _run(
        connection,
        msg,
        _store(hass).mutate(logic.add_chores, fields, msg["rooms"], dt_util.utcnow()),
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homeglow/chore/update", vol.Required("chore_id"): str, **CHORE_SCHEMA}
)
@websocket_api.async_response
async def ws_update(hass, connection, msg) -> None:
    fields = {k: v for k, v in msg.items() if k not in ("id", "type", "chore_id")}
    await _run(
        connection,
        msg,
        _store(hass).mutate(logic.update_chore, msg["chore_id"], fields, dt_util.utcnow()),
    )


@websocket_api.websocket_command(
    {vol.Required("type"): "homeglow/chore/delete", vol.Required("chore_id"): str}
)
@websocket_api.async_response
async def ws_delete(hass, connection, msg) -> None:
    await _run(
        connection, msg, _store(hass).mutate(logic.delete_chore, msg["chore_id"], dt_util.utcnow())
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): "homeglow/settings",
        vol.Optional("board_size"): vol.All(vol.Coerce(int), vol.Range(min=1, max=12)),
        vol.Optional("rooms"): [vol.All(str, vol.Length(min=1, max=40))],
        vol.Optional("hidden_people"): [str],
        vol.Optional("daily_target"): vol.All(vol.Coerce(int), vol.Range(min=1, max=50)),
    }
)
@websocket_api.async_response
async def ws_settings(hass, connection, msg) -> None:
    def apply(data: dict[str, Any], now) -> dict[str, Any]:
        if "board_size" in msg:
            data["settings"]["board_size"] = msg["board_size"]
        if "daily_target" in msg:
            data["settings"]["daily_target"] = msg["daily_target"]
        if "hidden_people" in msg:
            data["settings"]["hidden_people"] = list(dict.fromkeys(msg["hidden_people"]))
        if "rooms" in msg:
            data["settings"]["rooms"] = list(dict.fromkeys(r.strip() for r in msg["rooms"]))
        logic.fill_board(data, now)
        return data["settings"]

    await _run(connection, msg, _store(hass).mutate(apply, dt_util.utcnow()))


@websocket_api.websocket_command({vol.Required("type"): "homeglow/refresh"})
@websocket_api.async_response
async def ws_refresh(hass, connection, msg) -> None:
    await _run(connection, msg, _store(hass).mutate(logic.refresh, dt_util.utcnow()))


@websocket_api.websocket_command(
    {vol.Required("type"): "homeglow/unclear", vol.Required("chore_id"): str}
)
@websocket_api.async_response
async def ws_unclear(hass, connection, msg) -> None:
    await _run(connection, msg, _store(hass).mutate(logic.unclear, msg["chore_id"], dt_util.utcnow()))


COMMANDS = (
    ws_board, ws_stats, ws_insights, ws_subscribe, ws_complete, ws_complete_many, ws_undo, ws_undo_many, ws_not_required,
    ws_add, ws_update, ws_delete, ws_settings, ws_refresh, ws_unclear,
)


@callback
def async_register(hass: HomeAssistant) -> None:
    for command in COMMANDS:
        websocket_api.async_register_command(hass, command)
