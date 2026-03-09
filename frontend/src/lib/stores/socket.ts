import { io, type Socket } from 'socket.io-client';
import {
  photos, revealedPositions, pingPositions, captureRequest,
  gameResult, gameState, screen, showToast, photoDeadline,
  currentPlayer
} from './game.js';
import { get } from 'svelte/store';

let socket: Socket | null = null;

export function connectSocket() {
  if (socket?.connected) return socket;

  socket = io({
    path: '/socket.io',
    withCredentials: true,
    transports: ['websocket', 'polling'],
  });

  socket.on('connect', () => {
    console.log('Socket connected');
  });

  // Game events
  socket.on('game:started', (data) => {
    screen.set('game');
    showToast('Spiel gestartet!');
  });

  socket.on('game:finished', (data) => {
    gameResult.set(data);
    screen.set('finished');
  });

  // Photo events
  socket.on('photo:round_start', (data) => {
    photoDeadline.set(data.deadline);
  });

  socket.on('photo:upload_now', (data) => {
    photoDeadline.set(data.deadline);
    showToast(`Foto-Runde ${data.round_number}! Du hast ${data.window_s} Sekunden.`, 5000);
  });

  socket.on('photo:new', (data) => {
    photos.update(p => [data, ...p]);
    showToast(`Neues Foto von ${data.player_name}!`);
  });

  socket.on('photo:teammate', (data) => {
    showToast(`${data.player_name} hat Foto geschickt`);
  });

  socket.on('photo:missed_reveal', (data) => {
    revealedPositions.set(data.players);
    showToast(`Position enthüllt! ${data.players.map((p: any) => p.player_name).join(', ')} hat kein Foto geschickt!`, 5000);
    setTimeout(() => revealedPositions.set([]), data.duration_s * 1000);
  });

  socket.on('photo:missed_warning', (data) => {
    const me = get(currentPlayer);
    if (me && data.player_id === me.id) {
      showToast('Du hast kein Foto geschickt! Deine Position wurde enthüllt!', 5000);
    }
  });

  // Ping events
  socket.on('ping:result', (data) => {
    pingPositions.set(data.positions);
    showToast('PING! Positionen der Gejagten sichtbar!', 5000);
    setTimeout(() => pingPositions.set([]), data.duration_s * 1000);
  });

  socket.on('ping:alert', (data) => {
    pingPositions.set(data.positions);
    showToast(data.message, 5000);
    setTimeout(() => pingPositions.set([]), data.duration_s * 1000);
  });

  socket.on('ping:denied', (data) => {
    showToast(data.reason);
  });

  // Capture events
  socket.on('capture:incoming', (data) => {
    captureRequest.set(data);
  });

  socket.on('capture:confirmed', (data) => {
    showToast(`${data.hunted_name} wurde gefangen!`, 5000);
  });

  // Player events
  socket.on('player:hp_update', (data) => {
    const me = get(currentPlayer);
    if (me && data.player_id === me.id) {
      currentPlayer.update(p => p ? { ...p, hp: data.hp } : p);
    }
  });

  socket.on('player:eliminated', (data) => {
    const me = get(currentPlayer);
    if (me && data.player_id === me.id) {
      showToast('Du wurdest durch die Zone eliminiert!', 5000);
      currentPlayer.update(p => p ? { ...p, is_captured: true } : p);
    }
  });

  socket.on('zone:outside', () => {
    showToast('Außerhalb der Zone! Du verlierst HP!');
  });

  return socket;
}

export function getSocket(): Socket | null {
  return socket;
}

export function emitLocation(lat: number, lng: number) {
  socket?.emit('location:update', { lat, lng });
}

export function emitCaptureRequest(huntedId: string) {
  socket?.emit('capture:request', { hunted_id: huntedId });
}

export function emitCaptureConfirm(captureId: string) {
  socket?.emit('capture:confirm', { capture_id: captureId });
}

export function emitCaptureDeny(captureId: string) {
  socket?.emit('capture:deny', { capture_id: captureId });
}

export function emitPing() {
  socket?.emit('ping:use');
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
