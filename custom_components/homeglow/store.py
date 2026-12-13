"""Persistent Homeglow state, saved in .storage/homeglow.data."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from . import logic
from .const import SIGNAL_UPDATED, STORAGE_KEY, STORAGE_VERSION, VERSION


class HomeglowStore:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self.data: dict[str, Any] = logic.empty_data()
        self._lock = asyncio.Lock()

    async def async_load(self, starter: bool) -> None:
        stored = await self._store.async_load()
        self.data = logic.migrate({**logic.empty_data(), **(stored or {})})
        # Your own chore lists live outside the integration, in <config>/homeglow/*.json,
        # so updates never overwrite them. New chores in them are picked up on each start.
        chores = await self.hass.async_add_executor_job(
            _read_house_lists, Path(self.hass.config.path("homeglow"))
        )
        if not chores and starter and stored is None:
            chores = logic.SEED_CHORES
        if chores:
            logic.import_chores(self.data, chores, dt_util.utcnow())
        logic.fill_board(self.data, dt_util.utcnow())
        await self._store.async_save(self.data)

    def _changed(self) -> None:
        self._store.async_delay_save(lambda: self.data, 1)
        async_dispatcher_send(self.hass, SIGNAL_UPDATED)

    async def mutate(self, func, *args) -> Any:
        """Run a logic function against the data under a lock, then save."""
        async with self._lock:
            result = func(self.data, *args)
            self._changed()
            return result

    def board(self) -> dict[str, Any]:
        if logic.fill_board(self.data, dt_util.utcnow()):
            self._store.async_delay_save(lambda: self.data, 1)
        return {**logic.board_view(self.data, dt_util.now()), "version": VERSION}

    def stats(self, period: str) -> dict[str, Any]:
        return logic.stats(self.data, dt_util.now(), period)

    def insights(self) -> dict[str, Any]:
        return logic.insights(self.data, dt_util.now())


def _read_house_lists(folder: Path) -> list[dict[str, Any]]:
    chores: list[dict[str, Any]] = []
    for path in sorted(folder.glob("*.json")):
        chores.extend(json.loads(path.read_text(encoding="utf-8")))
    return chores
