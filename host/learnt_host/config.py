from __future__ import annotations

import os
import sys
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def default_data_dir() -> Path:
    env = os.environ.get("LEARNT_DATA_DIR")
    if env:
        return Path(env).expanduser()
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "learnt"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "learnt"


@dataclass
class Settings:
    data_dir: Path = field(default_factory=default_data_dir)
    port: int = 8765
    adapter: str = "demo"
    #: Extra Host values (host:port) allowed in addition to the loopback origin, e.g. the Vite dev server.
    extra_hosts: list[str] = field(default_factory=list)
    web_dist: Path | None = field(default_factory=lambda: REPO_ROOT / "web" / "dist")
    bootstrap_ttl: float = 120.0
    session_ttl: float = 30 * 24 * 3600.0
    #: Called once the server is up (the launcher opens the browser here).
    on_ready: Callable[[], None] | None = None

    @property
    def db_path(self) -> Path:
        return self.data_dir / "library.sqlite3"
