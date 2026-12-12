"""Homeglow: a light, fair household chores panel for Home Assistant."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from . import websocket
from .const import DOMAIN, PANEL_URL, STATIC_URL, VERSION
from .store import HomeglowStore

_REGISTERED = f"{DOMAIN}_registered"


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    store = HomeglowStore(hass)
    await store.async_load(starter=entry.data.get("seed", True))
    hass.data[DOMAIN] = store

    # Websocket commands and static files can only be registered once per run.
    if not hass.data.get(_REGISTERED):
        websocket.async_register(hass)
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_URL, str(Path(__file__).parent / "frontend"), False)]
        )
        # The dashboard card (custom:homeglow-card) loads on every dashboard,
        # so nobody has to add it as a resource.
        frontend.add_extra_js_url(hass, f"{STATIC_URL}/homeglow-card.js?v={VERSION}")
        hass.data[_REGISTERED] = True

    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL,
        webcomponent_name="homeglow-panel",
        sidebar_title="Homeglow",
        sidebar_icon="mdi:shimmer",
        module_url=f"{STATIC_URL}/homeglow-panel.js?v={VERSION}",
        embed_iframe=False,
        require_admin=False,
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    frontend.async_remove_panel(hass, PANEL_URL, warn_if_unknown=False)
    hass.data.pop(DOMAIN, None)
    return True
