import type { Viewport } from "@learnt/protocol";

export interface CanvasPosition {
  viewport: Viewport;
  selectedObjectId: string | null;
}

export type TutorFollow =
  | { mode: "idle" }
  | { mode: "following"; origin: CanvasPosition; viewport: Viewport }
  | { mode: "paused"; origin: CanvasPosition };

export function followTutor(follow: TutorFollow, position: CanvasPosition, destination: Viewport): TutorFollow {
  if (follow.mode === "paused") return follow;
  return { mode: "following", origin: follow.mode === "following" ? follow.origin : position, viewport: destination };
}

export function pauseFollowing(follow: TutorFollow): TutorFollow {
  return follow.mode === "following" ? { mode: "paused", origin: follow.origin } : follow;
}

export function returnPosition(follow: TutorFollow): CanvasPosition | null {
  return follow.mode === "idle" ? null : follow.origin;
}
