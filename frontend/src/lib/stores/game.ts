import { writable, derived } from 'svelte/store';

export type Screen = 'loading' | 'home' | 'create' | 'lobby' | 'starting' | 'game' | 'finished' | 'account' | 'profile';
export type Role = 'hunter' | 'hunted';

export interface UserStats {
  games_played: number;
  games_won: number;
  total_distance_m: number;
  total_captures: number;
  total_photos: number;
  total_play_time_s: number;
}

export interface User {
  id: string;
  username: string;
  display_name: string;
  stats: UserStats;
}

export type PlayerStatus = 'active' | 'disconnected' | 'left' | 'eliminated';

export interface Player {
  id: string;
  display_name: string;
  role: Role;
  hp: number;
  is_captured: boolean;
  is_ready: boolean;
  is_master: boolean;
  pings_remaining?: number;
  status?: PlayerStatus;
  is_online?: boolean;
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
    zone_shrink_enabled: boolean;
  };
  players: Player[];
  play_area: any;
  current_zone?: any;
  area_radius_m: number | null;
  started_at: string | null;
}

export interface ZonePhase {
  phase: number;
  state: 'holding' | 'shrinking' | 'done';
  next_shrink_in_s: number | null;
}

export interface ZoneConfig {
  enabled: boolean;
  center: { lat: number; lng: number };
  round_duration_s: number;
  phases: number;
  first_start_frac: number;
  last_end_frac: number;
  hold_ratio: number;
  final_factor: number;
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
// Logged-in account (optional — guests have currentUser = null)
export const currentUser = writable<User | null>(null);
export const myRole = writable<Role | null>(null);
export const isMaster = writable(false);
export const photos = writable<PhotoEntry[]>([]);
export const timeRemaining = writable<number | null>(null);
export const photoDeadline = writable<string | null>(null);
export const revealedPositions = writable<any[]>([]);
export const pingPositions = writable<any[]>([]);
export const inZone = writable(true);
// Shrinking zone: authoritative current zone geometry + phase status + schedule
export const currentZone = writable<any>(null);
export const zonePhase = writable<ZonePhase | null>(null);
export const zoneConfig = writable<ZoneConfig | null>(null);
export const teammatePositions = writable<Record<string, { lat: number; lng: number; display_name: string; role: string }>>({});
export const captureRequest = writable<{ capture_id: string; hunter_name: string } | null>(null);
export interface GameResults {
  winner_role: string;
  game: {
    name: string;
    winner_role: string;
    duration_s: number | null;
    area_radius_m: number | null;
    total_rounds: number;
    started_at: string | null;
    ended_at: string | null;
  };
  play_area: any | null;
  area_center: { lat: number; lng: number } | null;
  players: Array<{
    id: string;
    display_name: string;
    role: string;
    is_master: boolean;
    hp: number;
    is_captured: boolean;
    photo_count: number;
    distance_m: number;
    track: any | null;
    status?: string;
  }>;
  captures: Array<{
    hunter_id: string;
    hunted_id: string;
    hunter_name: string;
    hunted_name: string;
    confirmed_at: string;
  }>;
  photos: Array<{
    id: string;
    round_number: number;
    player_name: string;
    player_id: string;
    thumb_url: string;
    full_url: string;
    created_at: string;
  }>;
}

export const gameResult = writable<GameResults | null>(null);
export const toastMessage = writable<string | null>(null);

export function showToast(msg: string, duration = 3000) {
  toastMessage.set(msg);
  setTimeout(() => toastMessage.set(null), duration);
}
