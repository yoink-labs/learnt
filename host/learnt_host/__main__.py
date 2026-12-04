"""learnt launcher: start the host on loopback, mint a bootstrap link and open the browser."""

from __future__ import annotations

import argparse
import logging
import os
import webbrowser
from collections.abc import Callable
from pathlib import Path
from typing import Any

import uvicorn

from .app import create_app
from .config import Settings, default_data_dir

DEV_WEB_PORT = 5173


class _Server(uvicorn.Server):
    """Run the ready callback only after uvicorn has bound and started listening."""

    def __init__(self, config: uvicorn.Config, on_listening: Callable[[], None]) -> None:
        super().__init__(config)
        self._on_listening = on_listening

    async def startup(self, sockets: list[Any] | None = None) -> None:
        await super().startup(sockets=sockets)
        if self.started:
            self._on_listening()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="learnt", description="Run the learnt host on 127.0.0.1.")
    parser.add_argument("--port", type=int, default=int(os.environ.get("LEARNT_PORT", 8765)))
    parser.add_argument("--data-dir", type=Path, default=default_data_dir(), help="Library folder (default: %(default)s)")
    parser.add_argument("--adapter", choices=["demo", "daex"], default=os.environ.get("LEARNT_ADAPTER", "demo"))
    parser.add_argument("--no-open", action="store_true", help="Print the sign-in link instead of opening a browser")
    parser.add_argument(
        "--dev",
        action="store_true",
        help=f"Also accept the Vite dev server origin (127.0.0.1:{DEV_WEB_PORT}) and point the sign-in link at it",
    )
    parser.add_argument("--web-dist", type=Path, default=None, help="Built web UI folder (default: web/dist)")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    extra = [f"127.0.0.1:{DEV_WEB_PORT}", f"localhost:{DEV_WEB_PORT}"] if args.dev else []
    settings = Settings(data_dir=args.data_dir, port=args.port, adapter=args.adapter, extra_hosts=extra)
    if args.web_dist is not None:
        settings.web_dist = args.web_dist

    app = create_app(settings)
    token = app.state.auth.issue_bootstrap()
    origin = f"http://127.0.0.1:{DEV_WEB_PORT if args.dev else args.port}"
    link = f"{origin}/auth/bootstrap?token={token}"

    def ready() -> None:
        print(f"\n  learnt is running ({args.adapter} tutor). Library: {settings.data_dir}")
        print(f"  Sign-in link (single use, expires in {int(settings.bootstrap_ttl)}s):\n\n    {link}\n", flush=True)
        if not args.no_open:
            webbrowser.open(link)

    # Loopback only. Never bind a public interface.
    config = uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning")
    _Server(config, on_listening=ready).run()


if __name__ == "__main__":
    main()
