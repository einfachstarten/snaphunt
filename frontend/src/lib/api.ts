const BASE = '';

async function request<T>(method: string, path: string, body?: any): Promise<T> {
  const opts: RequestInit = {
    method,
    credentials: 'include',
    headers: {},
  };
  if (method !== 'GET') {
    (opts.headers as Record<string, string>)['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body ?? {});
  }
  const res = await fetch(`${BASE}${path}`, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Request failed');
  return data;
}

export const api = {
  // Auth
  join: (join_code: string, display_name: string, role: string) =>
    request<any>('POST', '/api/auth/join', { join_code, display_name, role }),
  me: () => request<any>('GET', '/api/auth/me'),
  leave: () => request<any>('POST', '/api/auth/leave'),

  // Account (username + PIN, no email)
  account: {
    register: (username: string, pin: string) =>
      request<any>('POST', '/api/account/register', { username, pin }),
    login: (username: string, pin: string) =>
      request<any>('POST', '/api/account/login', { username, pin }),
    me: () => request<any>('GET', '/api/account/me'),
    logout: () => request<any>('POST', '/api/account/logout'),
  },

  // Games
  createGame: (data: any) => request<any>('POST', '/api/games', data),
  getGame: (id: string) => request<any>('GET', `/api/games/${id}`),
  getGameByCode: (code: string) => request<any>('GET', `/api/games/join/${code}`),
  updateGame: (id: string, data: any) => request<any>('PATCH', `/api/games/${id}`, data),
  setArea: (id: string, data: any) => request<any>('PATCH', `/api/games/${id}/area`, data),
  startGame: (id: string) => request<any>('POST', `/api/games/${id}/start`),

  // Players
  getPlayer: () => request<any>('GET', '/api/players/me'),
  setReady: () => request<any>('PATCH', '/api/players/me/ready'),
  forceStart: () => request<any>('POST', '/api/players/force-start'),
  getGameState: () => request<any>('GET', '/api/players/game-state'),
  rerollStart: () => request<any>('POST', '/api/players/reroll-start'),

  // Results
  getResults: (id: string) => request<any>('GET', `/api/games/${id}/results`),

  // Photos
  getPhotos: () => request<any>('GET', '/api/photos'),
  uploadPhoto: async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${BASE}/api/photos/upload`, {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Upload failed');
    return data;
  },
};
