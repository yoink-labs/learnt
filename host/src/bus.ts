/** In-process fan-out of committed events and transient deltas to WebSocket connections. */
import type { LessonEvent, ServerFrame } from "@learnt/protocol";

export type Subscriber = (frame: ServerFrame) => void;

/** Publishing happens after the transaction that produced the events committed. */
export class EventBus {
  private subs = new Map<string, Set<Subscriber>>();

  subscribe(lessonId: string, subscriber: Subscriber): void {
    let set = this.subs.get(lessonId);
    if (!set) this.subs.set(lessonId, (set = new Set()));
    set.add(subscriber);
  }

  unsubscribe(lessonId: string, subscriber: Subscriber): void {
    const set = this.subs.get(lessonId);
    if (!set) return;
    set.delete(subscriber);
    if (!set.size) this.subs.delete(lessonId);
  }

  subscriberCount(lessonId: string): number {
    return this.subs.get(lessonId)?.size ?? 0;
  }

  publish(events: LessonEvent[]): void {
    for (const event of events) this.publishFrame(event.lessonId, { kind: "event", event });
  }

  publishFrame(lessonId: string, frame: ServerFrame): void {
    for (const subscriber of [...(this.subs.get(lessonId) ?? [])]) subscriber(frame);
  }
}
