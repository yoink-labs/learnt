import { NativeEventEmitter, NativeModules } from 'react-native';
import type { SocketLike } from '@learnt/protocol';

let nextSocketId = 0;

export function openDeviceSocket(url: string, authorization: string): SocketLike {
  const native = NativeModules.LearntEventSocket;
  const events = new NativeEventEmitter(native);
  const id = nextSocketId++;
  const removeListeners = () => subscriptions.forEach((subscription) => subscription.remove());
  const socket: SocketLike = {
    onopen: null,
    onmessage: null,
    onclose: null,
    send: (data) => native.send(id, data),
    close: () => {
      removeListeners();
      native.close(id);
    },
  };
  const subscriptions = [
    events.addListener('learntSocketOpen', (event: { id: number }) => {
      if (event.id === id) socket.onopen?.(event);
    }),
    events.addListener('learntSocketMessage', (event: { id: number; data: string }) => {
      if (event.id === id) socket.onmessage?.(event);
    }),
    events.addListener('learntSocketClose', (event: { id: number; code: number }) => {
      if (event.id !== id) return;
      removeListeners();
      socket.onclose?.(event);
    }),
  ];
  native.connect(id, url, authorization);
  return socket;
}
