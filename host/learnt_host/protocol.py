"""Pydantic mirror of shared/src/host.ts and shared/src/bridge.ts.

Field names are camelCase on purpose so they match the wire format and the
TypeScript types one-to-one. shared/fixtures/protocol.json is validated against
these models in tests/test_protocol_fixture.py.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, field_validator

SCHEMA_VERSION = 1
BRIDGE_PROTOCOL_VERSION = 1

TurnStatus = Literal["streaming", "completed", "interrupted", "failed"]


class Wire(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---------------------------------------------------------------- records


class Lesson(Wire):
    id: str
    title: str
    createdAt: str
    updatedAt: str
    latestSequence: int


class Turn(Wire):
    id: str
    lessonId: str
    status: TurnStatus
    learnerMessageId: str
    adapter: str
    model: str | None
    createdAt: str
    completedAt: str | None


class Message(Wire):
    id: str
    lessonId: str
    turnId: str
    author: Literal["learner", "tutor"]
    text: str
    createdAt: str


class LessonSnapshot(Wire):
    schemaVersion: Literal[1]
    lesson: Lesson
    latestSequence: int
    turns: list[Turn]
    messages: list[Message]


# ---------------------------------------------------------------- commands

CommandId = Annotated[str, Field(min_length=1, max_length=128)]


class SendMessageCommand(Wire):
    commandId: CommandId
    kind: Literal["message.send"]
    text: Annotated[str, Field(min_length=1, max_length=20_000)]

    @field_validator("text")
    @classmethod
    def _non_blank_text(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Message text must not be blank")
        return v


class CancelTurnCommand(Wire):
    commandId: CommandId
    kind: Literal["turn.cancel"]
    turnId: str


LessonCommand = Annotated[SendMessageCommand | CancelTurnCommand, Field(discriminator="kind")]
lesson_command_adapter: TypeAdapter[SendMessageCommand | CancelTurnCommand] = TypeAdapter(LessonCommand)


class CreateLessonRequest(Wire):
    commandId: CommandId
    title: Annotated[str, Field(min_length=1, max_length=200)]

    @field_validator("title")
    @classmethod
    def _non_blank_title(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Lesson title must not be blank")
        return v


class CommandReceipt(Wire):
    commandId: str
    lessonId: str
    sequence: int
    result: dict[str, Any]


# ---------------------------------------------------------------- events


class _EventBase(Wire):
    schemaVersion: Literal[1]
    sequence: int = Field(gt=0)
    lessonId: str
    commandId: str | None


class LessonCreatedResult(Wire):
    lesson: Lesson


class MessageCommittedResult(Wire):
    message: Message


class TurnStartedResult(Wire):
    turn: Turn


class TurnCompletedResult(Wire):
    turn: Turn
    message: Message


class TurnInterruptedResult(Wire):
    turn: Turn
    reason: str


RecoveryAction = Literal["retry", "choose_model", "sign_in", "install", "wait_for_turn", "none"]


class ErrorBody(Wire):
    code: str
    message: str
    recoverable: bool
    # Optional hint for the learner; omitted from the wire when unknown.
    recovery: RecoveryAction | None = Field(default=None, exclude_if=lambda v: v is None)


class TurnFailedResult(Wire):
    turn: Turn
    error: ErrorBody


class LessonCreatedEvent(_EventBase):
    type: Literal["lesson.created"]
    result: LessonCreatedResult


class MessageCommittedEvent(_EventBase):
    type: Literal["message.committed"]
    result: MessageCommittedResult


class TurnStartedEvent(_EventBase):
    type: Literal["turn.started"]
    result: TurnStartedResult


class TurnCompletedEvent(_EventBase):
    type: Literal["turn.completed"]
    result: TurnCompletedResult


class TurnInterruptedEvent(_EventBase):
    type: Literal["turn.interrupted"]
    result: TurnInterruptedResult


class TurnFailedEvent(_EventBase):
    type: Literal["turn.failed"]
    result: TurnFailedResult


LessonEvent = Annotated[
    LessonCreatedEvent
    | MessageCommittedEvent
    | TurnStartedEvent
    | TurnCompletedEvent
    | TurnInterruptedEvent
    | TurnFailedEvent,
    Field(discriminator="type"),
]
lesson_event_adapter: TypeAdapter[Any] = TypeAdapter(LessonEvent)

# ---------------------------------------------------------------- websocket frames


class SubscribeFrame(Wire):
    kind: Literal["subscribe"]
    lessonId: str
    afterSequence: int = Field(ge=0)


class UnsubscribeFrame(Wire):
    kind: Literal["unsubscribe"]
    lessonId: str


ClientFrame = Annotated[SubscribeFrame | UnsubscribeFrame, Field(discriminator="kind")]
client_frame_adapter: TypeAdapter[SubscribeFrame | UnsubscribeFrame] = TypeAdapter(ClientFrame)


class EventFrame(Wire):
    kind: Literal["event"]
    event: LessonEvent


class DeltaFrame(Wire):
    kind: Literal["delta"]
    lessonId: str
    turnId: str
    index: int
    text: str


class SubscribedFrame(Wire):
    kind: Literal["subscribed"]
    lessonId: str
    latestSequence: int


class ResetFrame(Wire):
    kind: Literal["reset"]
    lessonId: str
    reason: str


class ErrorFrame(Wire):
    kind: Literal["error"]
    code: str
    message: str


ServerFrame = Annotated[
    EventFrame | DeltaFrame | SubscribedFrame | ResetFrame | ErrorFrame, Field(discriminator="kind")
]
server_frame_adapter: TypeAdapter[Any] = TypeAdapter(ServerFrame)

# ---------------------------------------------------------------- bridge (stdio JSON lines)


class HistoryEntry(Wire):
    author: Literal["learner", "tutor"]
    text: str


class _Req(Wire):
    type: Literal["request"]
    id: int


class CatalogRequest(_Req):
    method: Literal["catalog"]
    params: dict[str, Any]


class ReadinessRequest(_Req):
    method: Literal["readiness"]
    params: dict[str, Any]


class ThreadOpenParams(Wire):
    lessonId: str
    model: str | None
    history: list[HistoryEntry]


class ThreadOpenRequest(_Req):
    method: Literal["thread.open"]
    params: ThreadOpenParams


class ThreadSendParams(Wire):
    threadId: str
    turnId: str
    text: str


class ThreadSendRequest(_Req):
    method: Literal["thread.send"]
    params: ThreadSendParams


class ThreadCancelParams(Wire):
    threadId: str
    turnId: str


class ThreadCancelRequest(_Req):
    method: Literal["thread.cancel"]
    params: ThreadCancelParams


BridgeRequest = Annotated[
    CatalogRequest | ReadinessRequest | ThreadOpenRequest | ThreadSendRequest | ThreadCancelRequest,
    Field(discriminator="method"),
]
bridge_request_adapter: TypeAdapter[Any] = TypeAdapter(BridgeRequest)


class BridgeOk(Wire):
    type: Literal["response"]
    id: int
    ok: Literal[True]
    result: Any


class BridgeErr(Wire):
    type: Literal["response"]
    id: int
    ok: Literal[False]
    error: ErrorBody


class BridgeReady(Wire):
    type: Literal["ready"]
    protocolVersion: Literal[1]
    adapter: str


class BridgeDelta(Wire):
    type: Literal["turn.delta"]
    threadId: str
    turnId: str
    index: int
    text: str


class BridgeCompleted(Wire):
    type: Literal["turn.completed"]
    threadId: str
    turnId: str
    text: str
    model: str


class BridgeCancelled(Wire):
    type: Literal["turn.cancelled"]
    threadId: str
    turnId: str


class BridgeTurnError(Wire):
    type: Literal["turn.error"]
    threadId: str
    turnId: str
    error: ErrorBody


BridgeOutbound = (
    BridgeOk | BridgeErr | BridgeReady | BridgeDelta | BridgeCompleted | BridgeCancelled | BridgeTurnError
)
bridge_outbound_adapter: TypeAdapter[Any] = TypeAdapter(BridgeOutbound)
