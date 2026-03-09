import { writable, derived } from 'svelte/store';

export type Screen = 'loading' | 'home' | 'create' | 'lobby' | 'starting' | 'game' | 'finished';
export type Role = 'hunter' | 'hunted';

export interface Player {
  id: string;
  display_name: string;
  role: Role;
  hp: number;
  is_captured: boolean;
  is_ready: boolean;
  is_master: boolean;
  pings_remaining?: number;
}

export interface GameState {
  id: string;
  name: string;
  join_code: string;
  status: string;
  config: {
    round_duration_s: number;
    photo_interval_s: number;
    photo_window_s: number;
    max_hunters: number;
    max_hunted: number;
    zone_damage_per_s: number;
    ping_count: number;
  };
  players: Player[];
  play_area: any;
  started_at: string | null;
}

export interface PhotoEntry {
  round_number: number;
  player_id: string;
  player_name: string;
  thumb_url: string;
  full_url: string;
  uploaded_at: string;
}

export const screen = writable<Screen>('loading');
export const gameState = writable<GameState | null>(null);
export const currentPlayer = writable<Player | null>(null);
export const myRole = writable<Role | null>(null);
export const isMaster = writable(false);
export const photos = writable<PhotoEntry[]>([]);
export const timeRemaining = writable<number | null>(null);
export const photoDeadline = writable<string | null>(null);
export const revealedPositions = writable<any[]>([]);
export const pingPositions = writable<any[]>([]);
export const inZone = writable(true);
export const captureRequest = writable<{ capture_id: string; hunter_name: string } | null>(null);
export const gameResult = writable<{ winner_role: string } | null>(null);
export const toastMessage = writable<string | null>(null);

export function showToast(msg: string, duration = 3000) {
  toastMessage.set(msg);
  setTimeout(() => toastMessage.set(null), duration);
}
