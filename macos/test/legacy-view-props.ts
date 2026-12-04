import type { NativeClassroomProps } from '../src/LessonView';

// Checked by make mac-typecheck. RCTViewManager forwards pointerEvents to a
// UIKit selector an AppKit NSView does not implement.
declare const props: NativeClassroomProps;

// @ts-expect-error The React Native View around the AppKit view owns this prop.
export const direct = { ...props, pointerEvents: 'none' } satisfies NativeClassroomProps;

// @ts-expect-error A style on the legacy view must not carry it either.
export const style = { ...props, style: { pointerEvents: 'none' } } satisfies NativeClassroomProps;
