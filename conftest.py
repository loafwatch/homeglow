"""Make Home Assistant's test harness load this repo's custom_components."""

from pathlib import Path

import pytest

HERE = str(Path(__file__).parent / "custom_components")


@pytest.fixture(autouse=True)
def _homeglow_on_path():
    try:
        import custom_components
    except ImportError:
        yield
        return
    if HERE not in custom_components.__path__:
        custom_components.__path__.append(HERE)
    yield
