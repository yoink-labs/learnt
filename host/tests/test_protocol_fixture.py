"""The shared fixture (shared/fixtures/protocol.json) must parse with the Python models too."""

from __future__ import annotations

import json
from pathlib import Path

from learnt_host.protocol import (
    CommandReceipt,
    CreateLessonRequest,
    LessonSnapshot,
    bridge_outbound_adapter,
    bridge_request_adapter,
    client_frame_adapter,
    lesson_command_adapter,
    lesson_event_adapter,
    server_frame_adapter,
)

FIXTURE = json.loads((Path(__file__).resolve().parents[2] / "shared" / "fixtures" / "protocol.json").read_text())


def roundtrip(adapter, value):
    parsed = adapter.validate_python(value)
    assert adapter.dump_python(parsed, mode="json") == value
    return parsed


def test_commands_and_receipts():
    for command in FIXTURE["commands"]:
        roundtrip(lesson_command_adapter, command)
    assert CreateLessonRequest.model_validate(FIXTURE["createLesson"]).model_dump() == FIXTURE["createLesson"]
    for receipt in FIXTURE["receipts"]:
        assert CommandReceipt.model_validate(receipt).model_dump() == receipt


def test_events_and_snapshot():
    for event in FIXTURE["events"] + FIXTURE["extraEvents"]:
        roundtrip(lesson_event_adapter, event)
    snap = LessonSnapshot.model_validate(FIXTURE["snapshot"])
    assert snap.model_dump(mode="json") == FIXTURE["snapshot"]
    assert snap.latestSequence == FIXTURE["events"][-1]["sequence"]


def test_frames_and_bridge_messages():
    for frame in FIXTURE["clientFrames"]:
        roundtrip(client_frame_adapter, frame)
    for frame in FIXTURE["serverFrames"]:
        roundtrip(server_frame_adapter, frame)
    for req in FIXTURE["bridge"]["requests"]:
        roundtrip(bridge_request_adapter, req)
    for msg in FIXTURE["bridge"]["outbound"]:
        roundtrip(bridge_outbound_adapter, msg)
