export interface DbGame {
  id: string;
  name: string;
  join_code: string;
  status: 'lobby' | 'starting' | 'active' | 'paused' | 'finished';
  play_area: string | null;
  play_area_type: 'circle' | 'polygon' | null;
  area_center: string | null;
  area_radius_m: number | null;
  zone_shrink_enabled: boolean;
  zone_shrink_center: string | null;
  current_zone: string | null;
  round_duration_s: number;
  photo_interval_s: number;
  photo_window_s: number;
  max_hunters: number;
  max_hunted: number;
  zone_damage_per_s: number;
  ping_count: number;
  created_by: string | null;
  started_at: Date | null;
  ended_at: Date | null;
  winner_role: 'hunter' | 'hunted' | null;
  created_at: Date;
  updated_at: Date;
}

export interface DbPlayer {
  id: string;
  game_id: string;
  display_name: string;
  role: 'hunter' | 'hunted';
  is_master: boolean;
  user_id: string | null;
  session_token: string;
  status: 'active' | 'disconnected' | 'left' | 'eliminated';
  is_online: boolean;
  left_at: Date | null;
  hp: number;
  is_captured: boolean;
  is_ready: boolean;
  pings_remaining: number;
  start_position: string | null;
  current_position: string | null;
  position_updated_at: Date | null;
  last_seen_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface DbUser {
  id: string;
  username: string;
  display_name: string;
  pin_hash: string | null;
  session_token: string | null;
  games_played: number;
  games_won: number;
  total_distance_m: number;
  total_captures: number;
  total_photos: number;
  total_play_time_s: number;
  created_at: Date;
  updated_at: Date;
}

export interface RegisterBody {
  username: string;
  pin: string;
}

export interface LoginBody {
  username: string;
  pin: string;
}

export interface CreateGameBody {
  name: string;
  round_duration_s?: number;
  photo_interval_s?: number;
  photo_window_s?: number;
  max_hunters?: number;
  max_hunted?: number;
  zone_damage_per_s?: number;
  ping_count?: number;
  zone_shrink_enabled?: boolean;
}

export interface UpdateGameAreaBody {
  type: 'circle' | 'polygon';
  center?: { lat: number; lng: number };
  radius_m?: number;
  coordinates?: Array<{ lat: number; lng: number }>;
}

export interface JoinGameBody {
  join_code: string;
  display_name: string;
  role: 'hunter' | 'hunted';
}
