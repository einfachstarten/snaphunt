import { io, type Socket } from 'socket.io-client';
import {
  photos, revealedPositions, pingPositions, captureRequest,
  gameResult, gameState, screen, showToast, photoDeadline,
  currentPlayer, inZone, teammatePositions,
  currentZone, zonePhase, zoneConfig
} from './game.js';
import { get } from 'svelte/store';

let socket: Socket | null = null;

/** U-Boot Sonar Ping sound via Web Audio API */
function playSonarPing() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    // Classic sonar ping: sine wave sweep from 1500Hz down to 800Hz
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1500, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(800, ctx.currentTime + 0.15);

    // Sharp attack, long decay
    gain.gain.setValueAtTime(0.4, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 1.2);

    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 1.2);
    osc.onended = () => ctx.close();
  } catch { /* audio not available */ }
}

export function connectSocket() {
  if (socket?.connected) return socket;

  socket = io({
    path: '/socket.io',
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
    timeout: 10000,
  });

  socket.on('connect', () => {
    console.log('Socket connected');
  });

  socket.on('reconnect', () => {
    console.log('Socket reconnected — refreshing state');
    // Trigger full state refresh after reconnect (e.g. after screen unlock)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('snaphunt:reconnected'));
    }
  });

  // Game events
  socket.on('game:starting', () => {
    screen.set('starting');
    showToast('Spiel beginnt! Gehe zu deinem Startpunkt.');
    // Trigger start position load via custom event
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('snaphunt:starting'));
  });

  socket.on('game:started', (data) => {
    screen.set('game');
    showToast('Spiel gestartet!');
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('snaphunt:started'));
  });

  socket.on('game:finished', (data) => {
    // endGame() sends partial payload via socket; full results (with tracks, photos) loaded via REST
    gameResult.set({
      winner_role: data.winner_role,
      game: data.game || data,
      play_area: null,
      area_center: null,
      players: data.players || [],
      captures: data.captures || [],
      photos: [],
    });
    screen.set('finished');
    // Reset shrinking-zone state so a stale zone can't leak into the next game
    currentZone.set(null);
    zonePhase.set(null);
    zoneConfig.set(null);
    // Trigger results load via custom event (for photos gallery)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('snaphunt:finished'));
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
    // Dispatch event for fullscreen photo flash (handled by page component)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('snaphunt:photo-incoming', { detail: data }));
    }
  });

  socket.on('photo:teammate', (data) => {
    showToast(`${data.player_name} hat Foto geschickt`);
  });

  socket.on('photo:missed_reveal', (data) => {
    revealedPositions.set(data.players);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('snaphunt:reveal', {
        detail: { type: 'missed', players: data.players },
      }));
    }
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
    playSonarPing();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('snaphunt:reveal', {
        detail: { type: 'ping', players: data.positions },
      }));
    }
    setTimeout(() => pingPositions.set([]), data.duration_s * 1000);
  });

  socket.on('ping:alert', (data) => {
    pingPositions.set(data.positions);
    playSonarPing();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('snaphunt:reveal', {
        detail: { type: 'ping-alert', players: data.positions },
      }));
    }
    setTimeout(() => pingPositions.set([]), data.duration_s * 1000);
  });

  socket.on('ping:remaining', (data) => {
    currentPlayer.update(p => p ? { ...p, pings_remaining: data.pings_remaining } : p);
  });

  socket.on('ping:denied', (data) => {
    showToast(data.reason);
  });

  // Capture events — only react if I'm the hunted target
  socket.on('capture:incoming', (data) => {
    const me = get(currentPlayer);
    if (me && data.hunted_id === me.id) {
      captureRequest.set(data);
    }
  });

  socket.on('capture:confirmed', (data) => {
    showToast(`${data.hunted_name} wurde gefangen!`, 5000);
  });

  // Teammate location tracking (same-role players)
  socket.on('location:player', (data) => {
    if (!data.player_id || !data.lat || !data.lng) return;
    const me = get(currentPlayer);
    if (me && data.player_id !== me.id) {
      teammatePositions.update(p => ({
        ...p,
        [data.player_id]: {
          lat: data.lat,
          lng: data.lng,
          display_name: data.display_name || '',
          role: data.role || '',
        },
      }));
    }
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

  socket.on('player:left', (data) => {
    gameState.update(g => {
      if (!g) return g;
      return { ...g, players: g.players.filter(p => p.id !== data.player_id) };
    });
  });

  socket.on('player:disconnected', (data) => {
    gameState.update(g => {
      if (!g) return g;
      return {
        ...g,
        players: g.players.map(p =>
          p.id === data.player_id ? { ...p, status: 'disconnected' as const, is_online: false } : p
        ),
      };
    });
  });

  socket.on('player:reconnected', (data) => {
    gameState.update(g => {
      if (!g) return g;
      return {
        ...g,
        players: g.players.map(p =>
          p.id === data.player_id ? { ...p, status: 'active' as const, is_online: true } : p
        ),
      };
    });
    showToast(`${data.display_name} ist zurück!`);
  });

  // Teammate rerolled start position — reload own start if same role
  socket.on('player:start_rerolled', (data) => {
    const me = get(currentPlayer);
    if (!me || data.player_id === me.id) return;
    // Only reload if the rerolled player is the same role (shared start point)
    if (data.role === me.role) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('snaphunt:start_rerolled'));
      }
    }
  });

  socket.on('zone:outside', () => {
    inZone.set(false);
    showToast('Außerhalb der Zone! Du verlierst HP!');
  });

  socket.on('zone:inside', () => {
    inZone.set(true);
  });

  // Shrinking zone — schedule sent once when the game goes active
  socket.on('zone:config', (data) => {
    zoneConfig.set(data);
  });

  // Shrinking zone — authoritative geometry + phase ride along on the heartbeat
  socket.on('admin:heartbeat', (data) => {
    if (data && data.zone) {
      currentZone.set(data.zone);
      if (data.zone_phase) zonePhase.set(data.zone_phase);
    }
  });

  // Shrinking zone — state transition (holding -> shrinking)
  socket.on('zone:phase', (data) => {
    if (data?.state === 'shrinking') {
      showToast('Die Zone schrumpft!', 4000);
    }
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

export function emitPhotoIntent() {
  socket?.emit('photo:intent');
}

export function forceReconnect() {
  if (socket && !socket.connected) {
    socket.connect();
  }
}

// Immediately reconnect when user returns to the app (screen unlock / tab focus)
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && socket && !socket.connected) {
      console.log('Visibility changed to visible — forcing reconnect');
      socket.connect();
    }
  });
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
