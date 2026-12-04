import { NativeEventEmitter, NativeModules } from 'react-native';
import type { PacketSocket, SocketLike } from '@learnt/protocol';

let nextSocketId = 0;

export function openDeviceSocket(url: string, authorization: string): SocketLike {
  return openNativeSocket(url, { authorization });
}

export function openRemoteSocket(url: string, protocols: string[]): PacketSocket {
  return openNativeSocket(url, { protocols });
}

function openNativeSocket(url: string, auth: { authorization: string } | { protocols: string[] }): PacketSocket {
  const native = NativeModules.LearntEventSocket;
  const events = new NativeEventEmitter(native);
  const id = nextSocketId++;
  const removeListeners = () => subscriptions.forEach((subscription) => subscription.remove());
  const socket: PacketSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    send: (data) => "protocols" in auth ? native.sendRemote(id, data) : native.send(id, data),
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
  if ("protocols" in auth) native.connectRemote(id, url, auth.protocols);
  else native.connect(id, url, auth.authorization);
  return socket;
}
