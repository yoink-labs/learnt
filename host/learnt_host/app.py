"""FastAPI app: versioned API, event WebSocket, bootstrap exchange and the built web UI, all on one origin."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from pydantic import ValidationError

from . import SCHEMA_VERSION
from .auth import SESSION_COOKIE, AuthManager, HostOriginGuard, loopback_hosts
from .bridge import Bridge, BridgeError, BridgeProcess, default_bridge_command
from .bus import EventBus
from .config import Settings
from .db import Database
from .protocol import (
    CancelTurnCommand,
    CreateLessonRequest,
    SendMessageCommand,
    SubscribeFrame,
    client_frame_adapter,
    lesson_command_adapter,
)
from .store import CommandRejected, Store
from .turns import TurnService

log = logging.getLogger("learnt.host")

API = "/api/v1"


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def create_app(settings: Settings, bridge: Bridge | None = None) -> FastAPI:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    db = Database(settings.db_path)
    db.migrate()
    store = Store(db, adapter=settings.adapter)
    # A turn left streaming by a previous process can never finish: mark it interrupted.
    restarted = store.interrupt_incomplete_turns()
    if restarted:
        log.info("marked %d incomplete turn(s) interrupted after restart", len(restarted))
    auth = AuthManager(db, settings.bootstrap_ttl, settings.session_ttl)
    bus = EventBus()
    bridge = bridge or BridgeProcess(
        default_bridge_command(settings.adapter),
        settings.adapter,
        # The daex adapter keeps its SDK state and provider workspace beside the library.
        env={"LEARNT_DATA_DIR": str(settings.data_dir)},
    )
    turns = TurnService(store, bus, bridge)
    if isinstance(bridge, BridgeProcess):
        bridge.on_exit = turns.bridge_exited

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        try:
            await bridge.start()
        except BridgeError as exc:
            log.warning("model bridge unavailable at startup: %s", exc.message)
        try:
            yield
        finally:
            await bridge.close()
            await turns.drain()
            db.close()

    app = FastAPI(title="learnt host", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings
    app.state.db = db
    app.state.store = store
    app.state.auth = auth
    app.state.bus = bus
    app.state.turns = turns
    app.state.bridge = bridge
    app.add_middleware(HostOriginGuard, allowed_hosts=loopback_hosts(settings.port, settings.extra_hosts))

    @app.exception_handler(CommandRejected)
    async def _rejected(_req: Request, exc: CommandRejected) -> JSONResponse:
        return _error(exc.status, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def _invalid(_req: Request, exc: RequestValidationError) -> JSONResponse:
        return _error(400, "bad_request", str(exc.errors()[:3]))

    def require_session(request: Request) -> None:
        if not auth.valid_session(request.cookies.get(SESSION_COOKIE)):
            raise CommandRejected("unauthorized", "Open learnt from its launcher to sign in.", 401)

    # ------------------------------------------------------------ bootstrap

    @app.get("/auth/bootstrap", include_in_schema=False)
    async def bootstrap(token: str | None = None) -> Response:
        session = auth.redeem_bootstrap(token)
        if session is None:
            return HTMLResponse(
                "<!doctype html><title>learnt</title><p>This sign-in link has expired or was already used. "
                "Restart learnt to get a new one.</p>",
                status_code=401,
            )
        response = RedirectResponse("/", status_code=303)
        response.set_cookie(
            SESSION_COOKIE,
            session,
            max_age=int(settings.session_ttl),
            httponly=True,
            samesite="strict",
            path="/",
        )
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    # ------------------------------------------------------------ API

    @app.get(f"{API}/health")
    async def health() -> dict[str, Any]:
        return {"ok": True, "schemaVersion": SCHEMA_VERSION}

    @app.get(f"{API}/session")
    async def session(request: Request) -> dict[str, Any]:
        require_session(request)
        return {"authenticated": True, "schemaVersion": SCHEMA_VERSION, "adapter": settings.adapter, "demo": settings.adapter == "demo"}

    @app.get(f"{API}/tutor")
    async def tutor(request: Request) -> dict[str, Any]:
        require_session(request)
        try:
            readiness = await bridge.request("readiness", {}, timeout=5)
            catalog = await bridge.request("catalog", {}, timeout=5)
        except BridgeError as exc:
            return {"adapter": settings.adapter, "readiness": {"ready": False, "adapter": settings.adapter, "provider": None, "detail": exc.message}, "models": []}
        return {"adapter": settings.adapter, "readiness": readiness, "models": catalog.get("models", [])}

    @app.get(f"{API}/lessons")
    async def list_lessons(request: Request) -> dict[str, Any]:
        require_session(request)
        return {"lessons": store.list_lessons()}

    @app.post(f"{API}/lessons", status_code=201)
    async def create_lesson(request: Request, body: CreateLessonRequest, response: Response) -> dict[str, Any]:
        require_session(request)
        outcome = store.create_lesson(body.commandId, body.title.strip())
        bus.publish(outcome.events)
        if not outcome.fresh:
            response.status_code = 200
        return outcome.receipt

    @app.get(f"{API}/lessons/{{lesson_id}}/snapshot")
    async def snapshot(request: Request, lesson_id: str) -> dict[str, Any]:
        require_session(request)
        return store.snapshot(lesson_id)

    @app.post(f"{API}/lessons/{{lesson_id}}/commands")
    async def command(request: Request, lesson_id: str, body: dict[str, Any] = Body(...)) -> dict[str, Any]:
        require_session(request)
        try:
            cmd = lesson_command_adapter.validate_python(body)
        except ValidationError as exc:
            raise CommandRejected("bad_request", str(exc.errors()[:3]), 400) from exc
        if isinstance(cmd, SendMessageCommand):
            outcome = store.send_message(lesson_id, cmd)
            bus.publish(outcome.events)  # after commit
            if outcome.fresh:
                turns.start_turn(lesson_id, outcome.receipt["result"]["turnId"], cmd.text)
        else:
            assert isinstance(cmd, CancelTurnCommand)
            outcome = store.cancel_turn(lesson_id, cmd)
            bus.publish(outcome.events)
            if outcome.fresh and outcome.events:
                turns.cancel_turn(cmd.turnId)
        return outcome.receipt

    # ------------------------------------------------------------ events

    @app.websocket(f"{API}/events")
    async def events(ws: WebSocket) -> None:
        if not auth.valid_session(ws.cookies.get(SESSION_COOKIE)):
            await ws.close(code=4401, reason="unauthorized")
            return
        await ws.accept()
        outbox: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
        subscribed: set[str] = set()  # lessons registered on bus (always unsubscribed in finally)
        sent: dict[str, int] = {}  # lesson -> last sequence delivered on this connection

        async def receive() -> None:
            try:
                while True:
                    await outbox.put(("client", await ws.receive_text()))
            except WebSocketDisconnect:
                await outbox.put(("closed", None))

        async def subscribe(frame: SubscribeFrame) -> None:
            lid = frame.lessonId
            latest = store.latest_sequence(lid)
            if latest is None:
                await ws.send_json({"kind": "error", "code": "not_found", "message": f"Unknown lesson {lid}"})
                return
            if frame.afterSequence > latest:
                await ws.send_json({"kind": "reset", "lessonId": lid, "reason": "ahead_of_host"})
                return
            # Register before reading history: anything committed meanwhile is queued and de-duplicated below.
            subscribed.add(lid)
            bus.subscribe(lid, outbox)
            last = frame.afterSequence
            for event in store.events_after(lid, frame.afterSequence):
                await ws.send_json({"kind": "event", "event": event})
                last = event["sequence"]
            sent[lid] = last
            await ws.send_json({"kind": "subscribed", "lessonId": lid, "latestSequence": last})
            for delta in turns.provisional_frames(lid):
                await ws.send_json(delta)

        reader = asyncio.create_task(receive())
        try:
            while True:
                kind, item = await outbox.get()
                if kind == "closed":
                    break
                if kind == "client":
                    try:
                        frame = client_frame_adapter.validate_json(item)
                    except ValidationError:
                        await ws.send_json({"kind": "error", "code": "bad_frame", "message": "Unrecognized frame"})
                        continue
                    if isinstance(frame, SubscribeFrame):
                        await subscribe(frame)
                    else:
                        subscribed.discard(frame.lessonId)
                        bus.unsubscribe(frame.lessonId, outbox)
                        sent.pop(frame.lessonId, None)
                    continue
                frame_out: dict[str, Any] = item
                lid = frame_out.get("lessonId") or frame_out["event"]["lessonId"]
                if lid not in sent:
                    continue
                if frame_out["kind"] == "event":
                    seq = frame_out["event"]["sequence"]
                    if seq <= sent[lid]:
                        continue  # already delivered during replay
                    sent[lid] = seq
                await ws.send_json(frame_out)
        except WebSocketDisconnect:
            pass
        finally:
            for lid in list(subscribed):
                bus.unsubscribe(lid, outbox)
            reader.cancel()
            with suppress(asyncio.CancelledError):
                await reader

    # ------------------------------------------------------------ web UI (same origin)

    dist = settings.web_dist
    if dist is not None and (dist / "index.html").is_file():
        root = dist.resolve()

        @app.get("/{path:path}", include_in_schema=False)
        async def web(path: str) -> Response:
            if path.startswith("api/"):
                return _error(404, "not_found", "No such endpoint")
            candidate = (root / path).resolve()
            if path and candidate.is_file() and candidate.is_relative_to(root):
                return FileResponse(candidate)
            return FileResponse(root / "index.html", headers={"Cache-Control": "no-cache"})
    else:

        @app.get("/", include_in_schema=False)
        async def no_web() -> HTMLResponse:
            return HTMLResponse(
                "<!doctype html><title>learnt</title><p>The web UI is not built. Run <code>make build</code>, "
                "or use <code>make dev</code> for the Vite dev server.</p>"
            )

    return app


def web_dist_exists(path: Path | None) -> bool:
    return path is not None and (path / "index.html").is_file()
