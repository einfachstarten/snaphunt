<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '$lib/api';
  import { connectSocket, forceReconnect, emitLocation, emitPing, emitCaptureRequest, emitCaptureConfirm, emitCaptureDeny } from '$lib/stores/socket';
  import {
    screen, gameState, currentPlayer, myRole, isMaster, photos,
    timeRemaining, photoDeadline, revealedPositions, pingPositions,
    inZone, captureRequest, gameResult, showToast, teammatePositions,
    currentZone, zonePhase, currentUser,
    type GameResults
  } from '$lib/stores/game';
  import GameMap from '$lib/components/GameMap.svelte';
  import AreaDrawer from '$lib/components/AreaDrawer.svelte';
  import PhotoFeed from '$lib/components/PhotoFeed.svelte';
  import PhotoUpload from '$lib/components/PhotoUpload.svelte';
  import ResultsMap from '$lib/components/ResultsMap.svelte';

  // Gate (password protection)
  let gateRequired = $state<boolean | null>(null); // null = loading
  let gatePassword = $state('');
  let gateError = $state('');
  let gateLoading = $state(false);
  let gateStep = $state<'password' | 'consent'>('password');

  const CONSENT_TEXT = 'Ich stimme zu, dass meine Standortdaten, Fotos und Spielereignisse zu Entwicklungszwecken gespeichert werden. Die Daten werden nach dem Testzeitraum gelöscht.';

  // Form state
  let joinCode = $state('');
  let playerName = $state('');
  let selectedRole = $state<'hunter' | 'hunted'>('hunter');
  let gameName = $state('');
  let createName = $state('');
  let createRole = $state<'hunter' | 'hunted'>('hunter');
  let gameDurationMin = $state(15); // default 15 minutes
  let loading = $state(false);

  // Game info when joining
  let gameInfo = $state<any>(null);

  // Account (username + PIN, optional)
  let accountMode = $state<'login' | 'register'>('login');
  let accountUsername = $state('');
  let accountPin = $state('');
  let accountError = $state('');
  let accountLoading = $state(false);

  // ── Duration Dial ──
  const DIAL_MIN = 5;
  const DIAL_MAX = 45;
  const DIAL_START_ANGLE = 135; // degrees, bottom-left
  const DIAL_SWEEP = 270; // degrees of arc
  let dialDragging = $state(false);

  // Derived values from duration
  const derivedPhotoInterval = $derived(Math.round(120 + Math.max(0, (gameDurationMin - 5) / 40) * 60));
  const derivedPingCount = $derived(Math.round(2 + Math.max(0, (gameDurationMin - 5) / 40) * 3));

  // Dial arc length (fraction of the 270° sweep that's filled)
  const dialFraction = $derived((gameDurationMin - DIAL_MIN) / (DIAL_MAX - DIAL_MIN));
  const dialArcLen = $derived(dialFraction * 2 * Math.PI * 80 * (DIAL_SWEEP / 360));

  // Knob position on the arc
  const knobPos = $derived.by(() => {
    const angle = (DIAL_START_ANGLE + dialFraction * DIAL_SWEEP) * Math.PI / 180;
    return { x: 100 + 80 * Math.cos(angle), y: 100 + 80 * Math.sin(angle) };
  });

  // Tick marks (every 5 min, labeled at 5, 15, 30, 45)
  const dialTicks = $derived.by(() => {
    const ticks = [];
    for (let m = DIAL_MIN; m <= DIAL_MAX; m += 5) {
      const frac = (m - DIAL_MIN) / (DIAL_MAX - DIAL_MIN);
      const angle = (DIAL_START_ANGLE + frac * DIAL_SWEEP) * Math.PI / 180;
      const major = m % 15 === 0 || m === 5;
      const r1 = major ? 62 : 65;
      const r2 = 70;
      const rLabel = 54;
      ticks.push({
        x1: 100 + r1 * Math.cos(angle), y1: 100 + r1 * Math.sin(angle),
        x2: 100 + r2 * Math.cos(angle), y2: 100 + r2 * Math.sin(angle),
        lx: 100 + rLabel * Math.cos(angle), ly: 100 + rLabel * Math.sin(angle),
        major, label: major ? `${m}` : null,
        active: m <= gameDurationMin,
      });
    }
    return ticks;
  });

  function dialStart(e: PointerEvent) {
    dialDragging = true;
    (e.target as Element)?.setPointerCapture?.(e.pointerId);
    dialUpdate(e);
  }

  function dialMove(e: PointerEvent) {
    if (!dialDragging) return;
    dialUpdate(e);
  }

  function dialEnd() {
    dialDragging = false;
  }

  function dialUpdate(e: PointerEvent) {
    const svg = (e.target as Element)?.closest?.('svg');
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    let angle = Math.atan2(dy, dx) * 180 / Math.PI;
    // Normalize relative to start angle
    let rel = angle - DIAL_START_ANGLE;
    if (rel < 0) rel += 360;
    if (rel > DIAL_SWEEP + 30) rel = 0; // snap to min if past the gap
    if (rel > DIAL_SWEEP) rel = DIAL_SWEEP;
    const frac = rel / DIAL_SWEEP;
    gameDurationMin = Math.round(DIAL_MIN + frac * (DIAL_MAX - DIAL_MIN));
  }

  // Location tracking
  let watchId: number | null = null;
  let myPosition = $state<{ lat: number; lng: number } | null>(null);

  // Start position
  let startPosition = $state<{ lat: number; lng: number } | null>(null);

  // Game start loading screen
  let startingLoading = $state(false);
  let startingTipIndex = $state(0);
  const startingTips = [
    { title: 'JÄGER', text: 'Analysiere eingehende Fotos auf Hinweise: Schilder, Gebäude, Vegetation. Jedes Detail zählt.' },
    { title: 'GEJAGTE', text: 'Du musst regelmäßig Umgebungsfotos senden. Kein Foto = deine Position wird allen Jägern verraten!' },
    { title: 'PING', text: 'Jäger können einen Ping nutzen um alle Positionen kurz aufzudecken. Aber Vorsicht: auch ihre eigene wird sichtbar!' },
    { title: 'ZONE', text: 'Bleib innerhalb des Spielfelds! Außerhalb verlierst du kontinuierlich HP.' },
    { title: 'FANGEN', text: 'Wenn du jemanden findest, melde den Fang. Der Gejagte bestätigt — Ehrenprinzip.' },
    { title: 'STARTPUNKT', text: 'Geh jetzt zu deinem zugewiesenen Startpunkt. Erst wenn alle bereit sind, beginnt die Jagd.' },
  ];

  // Capture target selection
  let showCaptureList = $state(false);
  let huntedPlayers = $state<any[]>([]);

  // Tutorial overlay
  let showTutorial = $state(false);

  // Fullscreen photo viewer (results screen)
  let fullscreenPhoto = $state<string | null>(null);

  // Photo flash overlay (incoming photo for hunters)
  let incomingPhoto = $state<{ thumb_url: string; full_url: string; player_name: string; round_number: number } | null>(null);
  let photoFlashPhase = $state<'enter' | 'show' | 'exit' | null>(null);

  // Reveal alert overlay
  let revealAlert = $state<{ type: string; players: any[] } | null>(null);

  // Zone damage vibration
  let zoneDamageVibrating = $state(false);

  // Timer
  let timerInterval: ReturnType<typeof setInterval> | null = null;

  // Wake Lock — keep screen on during game
  let wakeLock: WakeLockSentinel | null = null;

  // Auto-manage wake lock based on screen state
  $effect(() => {
    const s = $screen;
    if (s === 'lobby' || s === 'starting' || s === 'game') {
      requestWakeLock();
    } else {
      releaseWakeLock();
    }
  });

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch { /* Wake Lock not available or denied */ }
  }

  function releaseWakeLock() {
    wakeLock?.release();
    wakeLock = null;
  }

  onMount(async () => {
    // Recovery when page becomes visible again (phone unlocked, tab focused)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const s = $screen;
      if (!s || s === 'home' || s === 'create' || s === 'loading') return;

      // Re-acquire wake lock
      if (!wakeLock && (s === 'lobby' || s === 'starting' || s === 'game')) {
        requestWakeLock();
      }

      // Force socket reconnect + full state refresh
      forceReconnect();
      refreshGameState();
      startLocationTracking(); // restart GPS in case it stopped
    });
    // Listen for socket-triggered game phase events
    window.addEventListener('snaphunt:starting', () => {
      // Show briefing for ALL players (not just master)
      startingLoading = true;
      startingTipIndex = 0;
      const tipInt = setInterval(() => {
        startingTipIndex = (startingTipIndex + 1) % startingTips.length;
      }, 5000);
      loadStartPosition();
      startLocationTracking();
      // Show briefing long enough to cycle through several tips
      setTimeout(() => {
        clearInterval(tipInt);
        startingLoading = false;
      }, startingTips.length * 5000);
    });
    window.addEventListener('snaphunt:started', () => {
      startTimer();
      loadPhotos();
    });
    window.addEventListener('snaphunt:start_rerolled', () => {
      loadStartPosition();
      showToast('Startpunkt wurde vom Team aktualisiert');
    });
    window.addEventListener('snaphunt:finished', () => {
      loadResults();
    });
    window.addEventListener('snaphunt:reconnected', () => {
      refreshGameState();
    });
    window.addEventListener('snaphunt:photo-incoming', ((e: CustomEvent) => {
      triggerPhotoFlash(e.detail);
    }) as EventListener);
    window.addEventListener('snaphunt:reveal', ((e: CustomEvent) => {
      triggerRevealAlert(e.detail);
    }) as EventListener);

    // Gate check — password required?
    try {
      const gateRes = await fetch('/api/gate', { credentials: 'include' });
      const gateData = await gateRes.json();
      if (gateData.required) {
        gateRequired = true;
        return; // stop here, show gate screen
      }
      gateRequired = false;
    } catch {
      gateRequired = false; // if gate check fails, let through
    }

    // Account check — optional, orthogonal to the game session
    try {
      const acc = await api.account.me();
      if (acc.user) {
        currentUser.set(acc.user);
        if (!playerName) playerName = acc.user.display_name;
        if (!createName) createName = acc.user.display_name;
      }
    } catch { /* not logged in — guests play fine */ }

    try {
      const data = await api.me();
      if (data.player) {
        currentPlayer.set(data.player);
        myRole.set(data.player.role);
        isMaster.set(data.player.is_master ?? false);

        const gs = await api.getGame(data.player.game_id);
        gameState.set(gs);

        connectSocket();
        startLocationTracking();

        if (gs.status === 'lobby') screen.set('lobby');
        else if (gs.status === 'starting') {
          screen.set('starting');
          loadStartPosition();
        } else if (gs.status === 'active') {
          screen.set('game');
          startTimer();
          loadPhotos();
          // Load teammate positions from REST (socket events haven't arrived yet)
          try {
            const state = await api.getGameState();
            if (state.teammates) {
              const positions: Record<string, any> = {};
              for (const t of state.teammates) {
                if (t.position?.coordinates) {
                  positions[t.id] = {
                    lat: t.position.coordinates[1],
                    lng: t.position.coordinates[0],
                    display_name: t.display_name,
                    role: t.role,
                  };
                }
              }
              teammatePositions.update(existing => ({ ...existing, ...positions }));
            }
          } catch { /* teammate positions will arrive via socket */ }
        }
        else if (gs.status === 'finished') {
          screen.set('finished');
          loadResults();
        }
        else screen.set('home');
      } else {
        screen.set('home');
      }
    } catch {
      screen.set('home');
    }
  });

  async function lookupGame() {
    if (joinCode.length < 4) return;
    try {
      gameInfo = await api.getGameByCode(joinCode.toUpperCase());
    } catch {
      gameInfo = null;
    }
  }

  async function joinGame() {
    if (!joinCode || !playerName) return;
    loading = true;
    try {
      const data = await api.join(joinCode, playerName, selectedRole);
      myRole.set(data.player.role);
      isMaster.set(false);

      const gs = await api.getGame(data.game.id);
      gameState.set(gs);

      // Fetch full player data (incl. pings_remaining) from /me
      const meData = await api.me();
      currentPlayer.set(meData.player);

      connectSocket();
      startLocationTracking();
      checkTutorial();
      screen.set('lobby');
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
  }

  async function createGame() {
    if (!createName) return;
    loading = true;
    try {
      const data = await api.createGame({ name: gameName, display_name: createName, role: createRole, round_duration_s: gameDurationMin * 60 });
      currentPlayer.set({
        id: data.player.id,
        display_name: createName,
        role: createRole,
        hp: 100,
        is_captured: false,
        is_ready: false,
        is_master: true,
        pings_remaining: data.game.config?.ping_count ?? 2,
      });
      myRole.set(createRole);
      isMaster.set(true);

      const gs = await api.getGame(data.game.id);
      gameState.set(gs);

      connectSocket();
      checkTutorial();
      screen.set('lobby');
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
  }

  // ── Account (username + PIN, optional) ──
  async function submitAccount() {
    if (accountUsername.trim().length < 3 || !/^\d{6}$/.test(accountPin)) {
      accountError = 'Name (min. 3 Zeichen) und 6-stelliger PIN';
      return;
    }
    accountLoading = true;
    accountError = '';
    try {
      const data = accountMode === 'register'
        ? await api.account.register(accountUsername.trim(), accountPin)
        : await api.account.login(accountUsername.trim(), accountPin);
      currentUser.set(data.user);
      playerName = data.user.display_name;
      createName = data.user.display_name;
      accountUsername = '';
      accountPin = '';
      showToast(accountMode === 'register' ? 'Account erstellt!' : 'Angemeldet!');
      screen.set('home');
    } catch (e: any) {
      accountError = e.message;
    }
    accountLoading = false;
  }

  async function logoutAccount() {
    try { await api.account.logout(); } catch { /* ignore */ }
    currentUser.set(null);
    showToast('Abgemeldet');
    screen.set('home');
  }

  async function openProfile() {
    try {
      const data = await api.account.me();
      if (data.user) currentUser.set(data.user);
    } catch { /* keep cached */ }
    screen.set('profile');
  }

  async function handleAreaSet(e: CustomEvent<any>) {
    const gs = $gameState;
    if (!gs) return;
    loading = true;
    try {
      await api.setArea(gs.id, e.detail);
      const updated = await api.getGame(gs.id);
      gameState.set(updated);
      showToast('Spielfeld gesetzt!');
    } catch (err: any) {
      showToast(err.message);
    }
    loading = false;
  }

  async function handleToggleShrink() {
    const gs = $gameState;
    if (!gs) return;
    loading = true;
    try {
      await api.updateGame(gs.id, { zone_shrink_enabled: !gs.config.zone_shrink_enabled });
      const updated = await api.getGame(gs.id);
      gameState.set(updated);
    } catch (err: any) {
      showToast(err.message);
    }
    loading = false;
  }

  async function handleStartGame() {
    const gs = $gameState;
    if (!gs) return;
    loading = true;
    startingLoading = true;
    startingTipIndex = 0;
    // Rotate tips while loading
    const tipInterval = setInterval(() => {
      startingTipIndex = (startingTipIndex + 1) % startingTips.length;
    }, 5000);
    try {
      await api.startGame(gs.id);
      const updated = await api.getGame(gs.id);
      gameState.set(updated);
      screen.set('starting');
      startLocationTracking();
      loadStartPosition();
    } catch (e: any) {
      showToast(e.message);
      clearInterval(tipInterval);
      startingLoading = false;
      loading = false;
      return;
    }
    loading = false;
    // Keep briefing visible — same duration as for non-master players
    setTimeout(() => {
      clearInterval(tipInterval);
      startingLoading = false;
    }, startingTips.length * 5000);
  }

  async function handleReady() {
    loading = true;
    try {
      const result = await api.setReady();
      if (result.game_started) {
        screen.set('game');
        startTimer();
        loadPhotos();
      }
      currentPlayer.update(p => p ? { ...p, is_ready: true } : p);
      const gs = $gameState;
      if (gs) {
        const updated = await api.getGame(gs.id);
        gameState.set(updated);
      }
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
  }

  async function handleForceStart() {
    loading = true;
    try {
      const result = await api.forceStart();
      if (result.game_started) {
        screen.set('game');
        startTimer();
        loadPhotos();
      }
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
  }

  let rerolling = $state(false);

  async function handleRerollStart() {
    rerolling = true;
    try {
      const result = await api.rerollStart();
      if (result.start_position?.coordinates) {
        startPosition = {
          lat: result.start_position.coordinates[1],
          lng: result.start_position.coordinates[0],
        };
        showToast('Neuer Startpunkt zugewiesen!');
      }
    } catch (e: any) {
      showToast(e.message);
    }
    rerolling = false;
  }

  async function loadStartPosition() {
    try {
      const player = await api.getPlayer();
      if (player.start_position) {
        const geo = typeof player.start_position === 'string'
          ? JSON.parse(player.start_position)
          : player.start_position;
        if (geo?.type === 'Point' && geo.coordinates) {
          startPosition = { lat: geo.coordinates[1], lng: geo.coordinates[0] };
        }
      }
    } catch { /* ignore */ }
  }

  function distanceBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
    const R = 6371000;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const sinLat = Math.sin(dLat / 2);
    const sinLng = Math.sin(dLng / 2);
    const h = sinLat * sinLat + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * sinLng * sinLng;
    return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  let atStartPosition = $derived(
    myPosition && startPosition
      ? distanceBetween(myPosition, startPosition) <= 30
      : false
  );

  /** Full state refresh — called on reconnect / screen unlock */
  async function refreshGameState() {
    try {
      const me = await api.me();
      if (!me.player) return;
      currentPlayer.set(me.player);

      const gs = await api.getGame(me.player.game_id);
      gameState.set(gs);

      // Sync screen state with server
      if (gs.status === 'finished' && $screen !== 'finished') {
        screen.set('finished');
        loadResults();
      } else if (gs.status === 'active' && $screen !== 'game') {
        screen.set('game');
        startTimer();
        loadPhotos();
      } else if (gs.status === 'starting' && $screen !== 'starting') {
        screen.set('starting');
        loadStartPosition();
      }

      // Refresh timer + teammate positions from server
      if (gs.status === 'active') {
        const state = await api.getGameState();
        timeRemaining.set(state.time_remaining_s ?? 0);
        if (state.self) {
          currentPlayer.update(p => p ? { ...p, hp: state.self.hp, is_captured: state.self.is_captured } : p);
        }
        // Merge teammate positions from REST into store
        if (state.teammates) {
          const positions: Record<string, any> = {};
          for (const t of state.teammates) {
            if (t.position?.coordinates) {
              positions[t.id] = {
                lat: t.position.coordinates[1],
                lng: t.position.coordinates[0],
                display_name: t.display_name,
                role: t.role,
              };
            }
          }
          teammatePositions.update(existing => ({ ...existing, ...positions }));
        }
      }
    } catch { /* ignore — will retry on next visibility change */ }
  }

  function startLocationTracking() {
    if (!navigator.geolocation) {
      showToast('GPS nicht verfügbar');
      return;
    }
    // Clear old watcher if restarting (e.g. after screen unlock)
    if (watchId !== null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude: lat, longitude: lng } = pos.coords;
        myPosition = { lat, lng };
        emitLocation(lat, lng);
      },
      (err) => console.warn('GPS error:', err),
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
    );
  }

  function startTimer() {
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(async () => {
      try {
        const state = await api.getGameState();
        timeRemaining.set(state.time_remaining_s ?? 0);
        // Update HP + captured status from server
        if (state.self) {
          currentPlayer.update(p => p ? { ...p, hp: state.self.hp ?? 100, is_captured: state.self.is_captured ?? false } : p);
        }
        if (state.game_status === 'finished') {
          screen.set('finished');
          loadResults();
          if (timerInterval) clearInterval(timerInterval);
        }
      } catch { /* ignore */ }
    }, 2000);
  }

  async function loadPhotos() {
    try {
      const data = await api.getPhotos();
      photos.set(data.photos.map((p: any) => ({
        round_number: p.round_number,
        player_id: p.player_id,
        player_name: p.player_name,
        thumb_url: p.thumb_url,
        full_url: p.full_url,
        uploaded_at: p.created_at,
      })));
    } catch { /* ignore */ }
  }

  async function openCaptureList() {
    const gs = $gameState;
    if (!gs) return;
    try {
      const state = await api.getGame(gs.id);
      huntedPlayers = (state.players || []).filter((p: any) => p.role === 'hunted' && !p.is_captured);
      showCaptureList = true;
    } catch { /* ignore */ }
  }

  function handleCapture(huntedId: string) {
    emitCaptureRequest(huntedId);
    showCaptureList = false;
    if (navigator.vibrate) navigator.vibrate([50, 30, 50]);
    showToast('Fang-Anfrage gesendet!');
  }

  function handleCaptureConfirm() {
    if (navigator.vibrate) navigator.vibrate([100, 50, 200]);
    emitCaptureConfirm($captureRequest!.capture_id);
    captureRequest.set(null);
  }

  function handleCaptureDeny() {
    if (navigator.vibrate) navigator.vibrate(50);
    emitCaptureDeny($captureRequest!.capture_id);
    captureRequest.set(null);
  }

  function triggerPhotoFlash(data: any) {
    incomingPhoto = data;
    photoFlashPhase = 'enter';
    // Show phase
    setTimeout(() => { photoFlashPhase = 'show'; }, 50);
    // Exit phase — shrink down
    setTimeout(() => { photoFlashPhase = 'exit'; }, 2500);
    // Remove
    setTimeout(() => { incomingPhoto = null; photoFlashPhase = null; }, 3200);
  }

  function triggerRevealAlert(data: { type: string; players: any[] }) {
    revealAlert = data;
    if (navigator.vibrate) navigator.vibrate([100, 50, 100, 50, 200]);
    setTimeout(() => { revealAlert = null; }, 3000);
  }

  async function loadResults() {
    const gs = $gameState;
    if (!gs) return;
    try {
      const data = await api.getResults(gs.id);
      gameResult.set({
        winner_role: data.game.winner_role,
        game: data.game,
        play_area: data.play_area ?? null,
        area_center: data.area_center ?? null,
        players: data.players,
        captures: data.captures || [],
        photos: data.photos,
      });
    } catch { /* ignore */ }
  }

  function formatDuration(seconds: number | null): string {
    if (!seconds) return '--:--';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  function formatDistance(meters: number): string {
    if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
    return `${meters} m`;
  }

  function estimateSteps(meters: number): number {
    // ~1,300 steps per km (avg walking stride ~0.75m)
    return Math.round(meters * 1.3);
  }

  function estimateKcal(meters: number, durationS: number | null): number {
    // ~60 kcal/km walking, with a time-based minimum (basal activity)
    const distKcal = (meters / 1000) * 60;
    const timeKcal = durationS ? (durationS / 3600) * 80 : 0; // ~80 kcal/h active
    return Math.round(Math.max(distKcal, timeKcal));
  }

  async function submitGatePassword() {
    if (!gatePassword) return;
    gateLoading = true;
    gateError = '';
    try {
      const res = await fetch('/api/gate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password: gatePassword }),
      });
      if (res.ok) {
        gateStep = 'consent';
      } else {
        gateError = 'Falsches Passwort';
      }
    } catch {
      gateError = 'Verbindungsfehler';
    }
    gateLoading = false;
  }

  async function submitGateConsent() {
    gateLoading = true;
    gateError = '';
    try {
      const res = await fetch('/api/gate/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ password: gatePassword, consent_text: CONSENT_TEXT }),
      });
      if (res.ok) {
        gateRequired = false;
        // Re-trigger the full app load
        const data = await api.me();
        if (data.player) {
          currentPlayer.set(data.player);
          myRole.set(data.player.role);
          isMaster.set(data.player.is_master ?? false);
          const gs = await api.getGame(data.player.game_id);
          gameState.set(gs);
          connectSocket();
          startLocationTracking();
          if (gs.status === 'lobby') screen.set('lobby');
          else if (gs.status === 'active') { screen.set('game'); startTimer(); loadPhotos(); }
          else if (gs.status === 'starting') { screen.set('starting'); loadStartPosition(); }
          else if (gs.status === 'finished') { screen.set('finished'); loadResults(); }
          else screen.set('home');
        } else {
          screen.set('home');
        }
      } else {
        gateError = 'Fehler bei der Zustimmung';
      }
    } catch {
      gateError = 'Verbindungsfehler';
    }
    gateLoading = false;
  }

  function canShare(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.share;
  }

  async function shareResults() {
    const gs = $gameState;
    if (!gs) return;
    const url = `${window.location.origin}/api/games/${gs.id}/results`;
    if (navigator.share) {
      try {
        await navigator.share({ title: `SnapHunt — ${gs.name}`, url });
      } catch { /* user cancelled */ }
    }
  }

  function formatTime(seconds: number | null): string {
    if (seconds === null) return '--:--';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  async function handleLeave() {
    try { await api.leave(); } catch { /* ignore */ }
    gameState.set(null);
    currentPlayer.set(null);
    myRole.set(null);
    isMaster.set(false);
    screen.set('home');
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    if (timerInterval) clearInterval(timerInterval);
  }

  // Stop GPS tracking when game ends
  $effect(() => {
    if ($screen === 'finished' && watchId !== null) {
      navigator.geolocation.clearWatch(watchId);
      watchId = null;
    }
  });

  // Zone damage vibration effect
  $effect(() => {
    const player = $currentPlayer;
    const zone = $inZone;
    if ($screen === 'game' && player && !zone && !player.is_captured) {
      zoneDamageVibrating = true;
      const vibInterval = setInterval(() => {
        if (navigator.vibrate) navigator.vibrate(150);
      }, 2000);
      return () => { clearInterval(vibInterval); zoneDamageVibrating = false; };
    } else {
      zoneDamageVibrating = false;
    }
  });

  // Tutorial
  function checkTutorial() {
    if (!localStorage.getItem('snaphunt_tutorial_seen')) {
      showTutorial = true;
    }
  }
  function dismissTutorial() {
    showTutorial = false;
    localStorage.setItem('snaphunt_tutorial_seen', '1');
  }

  // Refresh lobby periodically
  let lobbyInterval: ReturnType<typeof setInterval> | null = null;
  $effect(() => {
    if ($screen === 'lobby' || $screen === 'starting') {
      lobbyInterval = setInterval(async () => {
        const gs = $gameState;
        if (!gs) return;
        try {
          const updated = await api.getGame(gs.id);
          gameState.set(updated);
          if (updated.status === 'active') {
            screen.set('game');
            startTimer();
            loadPhotos();
          } else if (updated.status === 'starting' && $screen === 'lobby') {
            screen.set('starting');
            loadStartPosition();
          }
        } catch { /* ignore */ }
      }, 3000);
    } else {
      if (lobbyInterval) clearInterval(lobbyInterval);
    }
    return () => { if (lobbyInterval) clearInterval(lobbyInterval); };
  });
</script>

<!-- ═══════════════════════════════════════════
     LOADING
     ═══════════════════════════════════════════ -->
{#if gateRequired}
  <div class="screen screen-center">
    <div class="flex-col gap-lg" style="width:100%;text-align:center;">
      <div class="brand">
        <div class="brand-mark">SNAPHUNT</div>
        <div class="brand-sub">DIE TAKTISCHE FOTO-JAGD</div>
      </div>

      {#if gateStep === 'password'}
        <div class="card flex-col gap-md">
          <div class="section-label">ZUGANG</div>
          <input
            type="password"
            placeholder="PASSWORT"
            bind:value={gatePassword}
            onkeydown={(e) => e.key === 'Enter' && submitGatePassword()}
            class="input-code"
          />
          {#if gateError}
            <div style="color:var(--hunter);font-size:12px;font-family:var(--font-mono);">{gateError}</div>
          {/if}
          <button class="btn-primary btn-full" onclick={submitGatePassword} disabled={gateLoading || !gatePassword}>
            {gateLoading ? 'PRÜFE...' : 'WEITER'}
          </button>
        </div>
      {:else}
        <div class="gate-disclaimer">
          <div class="gate-disclaimer-label">HINWEIS ZUR DATENVERARBEITUNG</div>
          <p>Dieses Spiel befindet sich in aktiver Entwicklung (Closed Beta).</p>
          <p>Während der Nutzung werden folgende Daten erhoben und gespeichert:</p>
          <ul>
            <li>Standortdaten (GPS-Position, durchgehend während des Spiels)</li>
            <li>Fotos (von dir aufgenommen und hochgeladen)</li>
            <li>Spielereignisse (Beitritte, Fänge, Ergebnisse)</li>
          </ul>
          <p>Die Daten werden ausschließlich zu Entwicklungs- und Testzwecken verwendet und nach dem Testzeitraum gelöscht.</p>
        </div>

        {#if gateError}
          <div style="color:var(--hunter);font-size:12px;font-family:var(--font-mono);">{gateError}</div>
        {/if}

        <button class="btn-primary btn-full" onclick={submitGateConsent} disabled={gateLoading}>
          {gateLoading ? 'WIRD GESPEICHERT...' : 'ICH STIMME ZU'}
        </button>
        <button class="btn-ghost" onclick={() => gateStep = 'password'} style="font-size:12px;">
          ZURÜCK
        </button>
      {/if}
    </div>
  </div>

{:else if $screen === 'loading'}
  <div class="screen screen-center">
    <div class="brand">
      <div class="brand-mark">SH</div>
      <div class="brand-sub">VERBINDE...</div>
    </div>
  </div>

{:else if $screen === 'home'}
  <div class="screen screen-center">
    <div class="flex-col gap-lg" style="width:100%;text-align:center;">
      <div class="brand">
        <div class="brand-mark">SNAPHUNT</div>
        <div class="brand-sub">DIE TAKTISCHE FOTO-JAGD</div>
      </div>

      <div class="card flex-col gap-md">
        <div class="section-label">SPIEL BEITRETEN</div>
        <input
          type="text"
          placeholder="CODE EINGEBEN"
          maxlength="8"
          bind:value={joinCode}
          oninput={lookupGame}
          class="input-code"
        />

        {#if gameInfo}
          <div class="intel-card">
            <div style="font-weight:700;font-size:15px;">{gameInfo.name}</div>
            <div class="flex-row gap-sm" style="justify-content:center;margin-top:8px;">
              <span class="badge badge-hunter">JÄGER {gameInfo.slots.hunters.current}/{gameInfo.slots.hunters.max}</span>
              <span class="badge badge-hunted">GEJAGTE {gameInfo.slots.hunted.current}/{gameInfo.slots.hunted.max}</span>
            </div>
          </div>

          <input type="text" placeholder="Dein Codename" maxlength="50" bind:value={playerName} />

          <div class="role-select">
            <button
              class="role-btn"
              class:role-btn-hunter-active={selectedRole === 'hunter'}
              onclick={() => selectedRole = 'hunter'}
              disabled={gameInfo.slots.hunters.current >= gameInfo.slots.hunters.max}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
              JÄGER
            </button>
            <button
              class="role-btn"
              class:role-btn-hunted-active={selectedRole === 'hunted'}
              onclick={() => selectedRole = 'hunted'}
              disabled={gameInfo.slots.hunted.current >= gameInfo.slots.hunted.max}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9.59 4.59A2 2 0 1 1 11 8H2m10.59 11.41A2 2 0 1 0 14 16H2m15.73-8.27A2.5 2.5 0 1 1 19.5 12H2"/></svg>
              GEJAGTER
            </button>
          </div>

          <button class="btn-primary btn-full" onclick={joinGame} disabled={loading || !playerName}>
            {loading ? 'VERBINDE...' : 'BEITRETEN'}
          </button>
        {/if}
      </div>

      <button class="btn-secondary btn-full" onclick={() => screen.set('create')}>
        NEUES SPIEL ERSTELLEN
      </button>

      {#if $currentUser}
        <button class="account-chip" onclick={openProfile}>
          Eingeloggt als <strong>{$currentUser.display_name}</strong> &middot; Profil
        </button>
      {:else}
        <button class="account-chip" onclick={() => { accountError = ''; screen.set('account'); }}>
          Account anmelden oder erstellen
        </button>
      {/if}
    </div>
  </div>

<!-- ═══════════════════════════════════════════
     ACCOUNT (Login / Register)
     ═══════════════════════════════════════════ -->
{:else if $screen === 'account'}
  <div class="screen screen-center">
    <div class="flex-col gap-lg" style="width:100%;text-align:center;">
      <div class="brand">
        <div class="brand-mark">SNAPHUNT</div>
        <div class="brand-sub">{accountMode === 'register' ? 'ACCOUNT ERSTELLEN' : 'ANMELDEN'}</div>
      </div>

      <div class="card flex-col gap-md">
        <div class="role-select">
          <button class="role-btn" class:role-btn-hunted-active={accountMode === 'login'} onclick={() => { accountMode = 'login'; accountError = ''; }}>ANMELDEN</button>
          <button class="role-btn" class:role-btn-hunted-active={accountMode === 'register'} onclick={() => { accountMode = 'register'; accountError = ''; }}>NEU</button>
        </div>

        <input type="text" placeholder="Name" maxlength="30" bind:value={accountUsername} />
        <input type="text" inputmode="numeric" placeholder="6-stelliger PIN" maxlength="6" bind:value={accountPin} />

        {#if accountError}
          <div style="color:var(--hunter);font-size:12px;font-family:var(--font-mono);">{accountError}</div>
        {/if}

        <button class="btn-primary btn-full" onclick={submitAccount} disabled={accountLoading}>
          {accountLoading ? 'MOMENT...' : (accountMode === 'register' ? 'ACCOUNT ERSTELLEN' : 'ANMELDEN')}
        </button>
      </div>

      <button class="account-chip" onclick={() => screen.set('home')}>Zurueck</button>
    </div>
  </div>

<!-- ═══════════════════════════════════════════
     PROFIL (Account-Stats)
     ═══════════════════════════════════════════ -->
{:else if $screen === 'profile'}
  <div class="screen screen-center">
    <div class="flex-col gap-lg" style="width:100%;text-align:center;">
      <div class="brand">
        <div class="brand-mark">{$currentUser?.display_name ?? 'PROFIL'}</div>
        <div class="brand-sub">DEIN PROFIL</div>
      </div>

      {#if $currentUser}
        <div class="card">
          <div class="section-label">SPORT-STATS</div>
          <div class="stats-grid">
            <div class="stat-cell"><div class="stat-val">{$currentUser.stats.games_played}</div><div class="stat-label">SPIELE</div></div>
            <div class="stat-cell"><div class="stat-val">{$currentUser.stats.games_won}</div><div class="stat-label">SIEGE</div></div>
            <div class="stat-cell"><div class="stat-val">{($currentUser.stats.total_distance_m / 1000).toFixed(1)}</div><div class="stat-label">KM</div></div>
            <div class="stat-cell"><div class="stat-val">{Math.round($currentUser.stats.total_play_time_s / 60)}</div><div class="stat-label">MINUTEN</div></div>
            <div class="stat-cell"><div class="stat-val">{$currentUser.stats.total_captures}</div><div class="stat-label">FAENGE</div></div>
            <div class="stat-cell"><div class="stat-val">{$currentUser.stats.total_photos}</div><div class="stat-label">FOTOS</div></div>
          </div>
        </div>
        <button class="btn-secondary btn-full" onclick={() => screen.set('home')}>ZURUECK</button>
        <button class="account-chip" onclick={logoutAccount}>Abmelden</button>
      {:else}
        <div class="card"><p class="text-muted">Nicht angemeldet.</p></div>
        <button class="btn-secondary btn-full" onclick={() => screen.set('home')}>ZURUECK</button>
      {/if}
    </div>
  </div>

<!-- ═══════════════════════════════════════════
     CREATE GAME
     ═══════════════════════════════════════════ -->
{:else if $screen === 'create'}
  <div class="screen screen-center">
    <div class="flex-col gap-sm" style="width:100%;">
      <div class="flex-row space-between">
        <button class="btn-ghost" onclick={() => screen.set('home')} style="padding:8px 12px;">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="vertical-align:middle;margin-right:2px;"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
          ZURÜCK
        </button>
        <div class="section-label" style="padding-right:12px;">NEUES SPIEL</div>
      </div>

      <div class="card flex-col gap-sm" style="padding:16px;">
        <input type="text" placeholder="Spielname (optional)" maxlength="100" bind:value={gameName} style="padding:12px 14px;" />
        <input type="text" placeholder="Dein Codename" maxlength="50" bind:value={createName} style="padding:12px 14px;" />

        <!-- Duration Dial -->
        <div class="duration-control">
          <div class="duration-display">
            <span class="duration-value">{gameDurationMin}</span>
            <span class="duration-unit">MIN</span>
          </div>
          <div class="duration-dial-wrap">
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <svg
              class="duration-dial"
              viewBox="0 0 200 200"
              onpointerdown={dialStart}
              onpointermove={dialMove}
              onpointerup={dialEnd}
              onpointercancel={dialEnd}
            >
              <!-- Track background -->
              <circle cx="100" cy="100" r="80" fill="none" stroke="rgba(255,255,255,0.06)" stroke-width="12"
                stroke-dasharray="{2 * Math.PI * 80 * 0.875}" stroke-dashoffset="0"
                transform="rotate(135 100 100)" stroke-linecap="round" />
              <!-- Active arc -->
              <circle cx="100" cy="100" r="80" fill="none" stroke="url(#dialGrad)" stroke-width="12"
                stroke-dasharray="{dialArcLen} {2 * Math.PI * 80}" stroke-dashoffset="0"
                transform="rotate(135 100 100)" stroke-linecap="round" />
              <!-- Tick marks -->
              {#each dialTicks as tick}
                <line x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2}
                  stroke={tick.active ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.12)'}
                  stroke-width={tick.major ? 2 : 1} />
                {#if tick.major && tick.label}
                  <text x={tick.lx} y={tick.ly} text-anchor="middle" dominant-baseline="central"
                    fill={tick.active ? 'var(--text)' : 'var(--text-muted)'} font-size="10"
                    font-family="var(--font-mono)">{tick.label}</text>
                {/if}
              {/each}
              <!-- Knob -->
              <circle cx={knobPos.x} cy={knobPos.y} r="14" fill="var(--bg-elevated)" stroke="var(--text)" stroke-width="2.5" style="filter:drop-shadow(0 2px 6px rgba(0,0,0,0.5));cursor:grab;" />
              <circle cx={knobPos.x} cy={knobPos.y} r="5" fill="var(--text)" />
              <defs>
                <linearGradient id="dialGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stop-color="var(--hunted)" />
                  <stop offset="100%" stop-color="var(--cyan)" />
                </linearGradient>
              </defs>
            </svg>
          </div>
          <div class="duration-derived">
            <span>Fotos alle {derivedPhotoInterval}s</span>
            <span>{derivedPingCount} Pings</span>
          </div>
        </div>

        <div class="role-select">
          <button
            class="role-btn"
            class:role-btn-hunter-active={createRole === 'hunter'}
            onclick={() => createRole = 'hunter'}
            style="flex:1;"
          >
            JÄGER
          </button>
          <button
            class="role-btn"
            class:role-btn-hunted-active={createRole === 'hunted'}
            onclick={() => createRole = 'hunted'}
            style="flex:1;"
          >
            GEJAGTER
          </button>
        </div>

        <button class="btn-primary btn-full" onclick={createGame} disabled={loading || !createName} style="padding:12px;">
          {loading ? 'ERSTELLE...' : 'SPIEL ERSTELLEN'}
        </button>
      </div>
    </div>
  </div>

<!-- ═══════════════════════════════════════════
     LOBBY
     ═══════════════════════════════════════════ -->
{:else if $screen === 'lobby'}
  <div class="screen">
    <div class="flex-col gap-lg">
      <div class="flex-row space-between" style="gap:8px;">
        <h1 class="lobby-title">{$gameState?.name}</h1>
        <button class="btn-ghost" onclick={handleLeave} style="flex-shrink:0;">VERLASSEN</button>
      </div>

      <!-- Join Code -->
      <div class="card" style="text-align:center;">
        <div class="section-label">SPIELCODE</div>
        <div class="code-display">{$gameState?.join_code}</div>
      </div>

      <!-- Player Roster -->
      <div class="card flex-col gap-sm">
        <div class="section-label">SPIELER</div>
        {#if $gameState?.players}
          {#each $gameState.players as player}
            <div class="roster-row">
              <div class="flex-row gap-sm">
                <div class="roster-indicator" class:roster-hunter={player.role === 'hunter'} class:roster-hunted={player.role === 'hunted'}></div>
                <span style="font-weight:600;font-size:14px;">
                  {player.display_name}
                  {#if player.is_master}<span class="badge badge-master" style="margin-left:6px;font-size:9px;padding:2px 6px;">CHEF</span>{/if}
                </span>
              </div>
              <span class="badge" class:badge-hunter={player.role === 'hunter'} class:badge-hunted={player.role === 'hunted'}>
                {player.role === 'hunter' ? 'JÄGER' : 'GEJAGTER'}
              </span>
            </div>
          {/each}
        {/if}
      </div>

      <!-- Spieldynamik -->
      {#if $gameState?.area_radius_m}
        {@const r = $gameState.area_radius_m}
        {@const dynamicLabel = r < 300 ? 'SPRINT' : r < 800 ? 'INTENSIV' : r < 1500 ? 'TAKTISCH' : 'STRATEGISCH'}
        {@const dynamicColor = r < 300 ? 'var(--hunter)' : r < 800 ? 'var(--amber)' : r < 1500 ? 'var(--hunted)' : 'var(--cyan)'}
        <div class="dynamic-card" style="--dc:{dynamicColor};">
          <div class="section-label">SPIELMODUS</div>
          <div class="dynamic-label">{dynamicLabel}</div>
          <div class="dynamic-radius">
            {r < 1000 ? `${r}M` : `${(r / 1000).toFixed(1)}KM`} RADIUS
          </div>
        </div>
      {/if}

      {#if $isMaster}
        <div class="card shrink-toggle-card">
          <div class="flex-row" style="align-items:center;justify-content:space-between;gap:12px;">
            <div>
              <div class="section-label">SCHRUMPFENDE ZONE</div>
              <div class="shrink-toggle-hint">Zone schrumpft gegen Ende, alle treffen sich</div>
            </div>
            <button
              type="button"
              class="zone-toggle"
              class:zone-toggle-on={$gameState?.config?.zone_shrink_enabled}
              onclick={handleToggleShrink}
              disabled={loading}
              aria-pressed={$gameState?.config?.zone_shrink_enabled}
              aria-label="Schrumpfende Zone umschalten"
            >
              <span class="zone-toggle-knob"></span>
            </button>
          </div>
        </div>

        <AreaDrawer gameState={$gameState} on:areaSet={handleAreaSet} />

        {#if $gameState?.play_area}
          <button class="btn-primary btn-full" onclick={handleStartGame} disabled={loading}>
            {#if loading}
              <span style="display:inline-flex;align-items:center;gap:8px;">
                <span class="btn-spinner"></span> WIRD VORBEREITET...
              </span>
            {:else}
              SPIEL STARTEN
            {/if}
          </button>
        {:else}
          <p class="text-muted" style="text-align:center;font-family:var(--font-mono);font-size:12px;letter-spacing:1px;">
            SPIELFELD ZEICHNEN UM FORTZUFAHREN
          </p>
        {/if}
      {:else}
        <div class="card" style="text-align:center;">
          <div class="waiting-pulse"></div>
          <p class="text-muted" style="font-family:var(--font-mono);font-size:12px;letter-spacing:1px;margin-top:8px;">
            WARTE AUF SPIELLEITER...
          </p>
          {#if $gameState?.config?.zone_shrink_enabled}
            <p style="font-family:var(--font-mono);font-size:11px;letter-spacing:1px;color:var(--hunter);margin-top:8px;">
              SCHRUMPFENDE ZONE AKTIV
            </p>
          {/if}
        </div>
      {/if}
    </div>
  </div>

<!-- ═══════════════════════════════════════════
     STARTING (fullscreen map)
     ═══════════════════════════════════════════ -->
{:else if $screen === 'starting'}
  <div style="height:100dvh;display:flex;flex-direction:column;">
    <div class="hud-bar" style="display:flex;align-items:center;justify-content:space-between;">
      <div class="flex-row gap-sm">
        <div class="hud-dot hud-dot-cyan"></div>
        <span style="font-family:var(--font-mono);font-size:12px;font-weight:700;letter-spacing:1px;">AUFSTELLUNG</span>
      </div>
      <button class="btn-ghost" onclick={handleLeave}>VERLASSEN</button>
    </div>

    <div style="flex:1;min-height:0;">
      <GameMap
        myPosition={myPosition}
        showStartPosition={true}
        startPosition={startPosition}
        gameState={$gameState}
        role={$myRole}
        teammates={$teammatePositions}
      />
    </div>

    <div class="hud-bar-bottom flex-col gap-sm">
      {#if $currentPlayer && !$currentPlayer.is_ready}
        <button class="btn-green btn-full" onclick={handleReady} disabled={loading || !atStartPosition}>
          {#if !atStartPosition}
            GEH ZUR STARTPOSITION
          {:else}
            {loading ? 'BESTÄTIGE...' : 'ICH BIN DA!'}
          {/if}
        </button>
        {#if !atStartPosition}
          <button class="btn-ghost btn-full" onclick={handleRerollStart} disabled={rerolling} style="font-size:11px;">
            {rerolling ? 'SUCHE...' : 'STARTPUNKT NICHT ERREICHBAR? NEU WÜRFELN'}
          </button>
        {/if}
      {:else}
        <div style="text-align:center;">
          <p style="font-family:var(--font-mono);font-size:13px;font-weight:700;color:var(--hunted);letter-spacing:1px;">BEREIT</p>
          {#if $gameState?.players}
            <p style="font-family:var(--font-mono);font-size:11px;color:var(--text-muted);margin-top:4px;">
              {$gameState.players.filter(p => p.is_ready).length} / {$gameState.players.length} BEREIT
            </p>
          {/if}
        </div>
      {/if}

      {#if $isMaster}
        <button class="btn-ghost btn-full" onclick={handleForceStart} disabled={loading} style="opacity:0.5;">
          TEST: SOFORT STARTEN
        </button>
      {/if}
    </div>
  </div>

<!-- ═══════════════════════════════════════════
     GAME SCREEN (Main Gameplay)
     ═══════════════════════════════════════════ -->
{:else if $screen === 'game'}
  <div style="height:100dvh;display:flex;flex-direction:column;">
    <!-- HUD Header -->
    <div class="game-hud">
      <div class="flex-col gap-xs">
        <span class="badge" class:badge-hunter={$myRole === 'hunter'} class:badge-hunted={$myRole === 'hunted'}>
          {$myRole === 'hunter' ? 'JÄGER' : 'GEJAGTER'}
        </span>
      </div>

      <div class="game-timer">
        <div class="game-timer-value">{formatTime($timeRemaining)}</div>
      </div>

      <div class="flex-col" style="align-items:flex-end;gap:4px;">
        {#if $currentPlayer}
          <div class="hp-display">
            <div class="hp-bar" style="width:60px;">
              <div
                class="hp-bar-fill"
                style="width:{$currentPlayer.hp}%;background:{$currentPlayer.hp > 50 ? 'var(--hunted)' : $currentPlayer.hp > 25 ? 'var(--amber)' : 'var(--hunter)'};"
              ></div>
            </div>
            <span class="hp-value">{Math.round($currentPlayer.hp)}</span>
          </div>
        {/if}
      </div>
    </div>

    <!-- Map -->
    <div style="flex:1;min-height:0;">
      <GameMap
        myPosition={myPosition}
        showStartPosition={false}
        gameState={$gameState}
        role={$myRole}
        revealedPositions={$revealedPositions}
        pingPositions={$pingPositions}
        teammates={$teammatePositions}
        zoneOverride={$currentZone}
        zoneShrinking={$zonePhase?.state === 'shrinking'}
      />
    </div>

    <!-- Bottom Controls -->
    <div class="hud-bar-bottom flex-col gap-sm">
      {#if $myRole === 'hunter'}
        <div class="flex-row gap-sm">
          <button class="capture-btn" onclick={openCaptureList}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v8M8 12h8"/></svg>
            FANGEN
          </button>
          <button
            class="ping-btn"
            onclick={() => emitPing()}
            disabled={!$currentPlayer?.pings_remaining}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 010 8.49M7.76 16.24a6 6 0 010-8.49M19.07 4.93a10 10 0 010 14.14M4.93 19.07a10 10 0 010-14.14"/></svg>
            <span class="ping-count">{$currentPlayer?.pings_remaining ?? 0}</span>
          </button>
        </div>
      {/if}

      {#if $myRole === 'hunted'}
        <div class="flex-row gap-sm">
          <button
            class="ping-btn"
            onclick={() => emitPing()}
            disabled={!$currentPlayer?.pings_remaining}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 010 8.49M7.76 16.24a6 6 0 010-8.49M19.07 4.93a10 10 0 010 14.14M4.93 19.07a10 10 0 010-14.14"/></svg>
            <span class="ping-count">{$currentPlayer?.pings_remaining ?? 0}</span>
          </button>
        </div>
      {/if}

      {#if $myRole === 'hunter' && $photos.length > 0}
        <PhotoFeed photos={$photos} />
      {/if}
    </div>

    <!-- Capture Target Selection Modal -->
    {#if showCaptureList}
      <div class="modal-backdrop">
        <div class="card flex-col gap-md" style="max-width:320px;width:100%;">
          <div class="section-label">WEN HAST DU GEFANGEN?</div>
          {#each huntedPlayers as hp}
            <button class="target-btn" onclick={() => handleCapture(hp.id)}>
              <div class="roster-indicator roster-hunted"></div>
              {hp.display_name}
            </button>
          {/each}
          {#if huntedPlayers.length === 0}
            <p class="text-muted" style="text-align:center;">KEINE GEJAGTEN MEHR ÜBRIG</p>
          {/if}
          <button class="btn-ghost" onclick={() => showCaptureList = false}>ABBRECHEN</button>
        </div>
      </div>
    {/if}

    <!-- Capture Confirm Modal (for hunted) -->
    {#if $captureRequest}
      <div class="modal-backdrop">
        <div class="capture-modal">
          <div class="capture-modal-alert">ACHTUNG</div>
          <div class="capture-modal-icon">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--hunter)" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><path d="M12 8v8M8 12h8"/></svg>
          </div>
          <div class="capture-modal-text">
            <strong>{$captureRequest.hunter_name}</strong> sagt du bist gefangen!
          </div>
          <div class="capture-modal-sub">Ehrenprinzip — antworte ehrlich</div>
          <div class="flex-row gap-sm" style="width:100%;">
            <button class="capture-confirm-btn" onclick={handleCaptureConfirm}>
              JA, ERWISCHT!
            </button>
            <button class="capture-deny-btn" onclick={handleCaptureDeny}>
              NEIN!
            </button>
          </div>
        </div>
      </div>
    {/if}
  </div>

<!-- ═══════════════════════════════════════════
     FINISHED — End of Game Screen
     ═══════════════════════════════════════════ -->
{:else if $screen === 'finished'}
  {#if $gameResult}
    {@const isHunterWin = $gameResult.winner_role === 'hunter'}
    {@const hunters = $gameResult.players.filter(p => p.role === 'hunter')}
    {@const hunted = $gameResult.players.filter(p => p.role === 'hunted')}
    {@const me = $currentPlayer}

    <!-- Hero Map (full width, no .screen wrapper) -->
    <ResultsMap
      playArea={$gameResult.play_area}
      areaCenter={$gameResult.area_center}
      players={$gameResult.players}
      highlightPlayerId={me?.id ?? null}
      winnerRole={$gameResult.winner_role}
      gameName={$gameResult.game?.name ?? ''}
      durationS={$gameResult.game?.duration_s ?? null}
      endedAt={$gameResult.game?.ended_at ?? null}
    />

    <!-- Stats Section (below map with negative margin to overlap fade) -->
    <section class="end-stats-section">

      <!-- Game Summary -->
      <div class="end-section-label">Spiel</div>
      <div class="end-stat-grid">
        <div class="end-stat-card">
          <div class="end-stat-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--cyan)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          </div>
          <div class="end-stat-value">{formatDuration($gameResult.game?.duration_s ?? null)}</div>
          <div class="end-stat-label">Spielzeit</div>
        </div>
        <div class="end-stat-card">
          <div class="end-stat-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--cyan)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          </div>
          <div class="end-stat-value">{$gameResult.photos.length}</div>
          <div class="end-stat-label">Fotos</div>
        </div>
        <div class="end-stat-card">
          <div class="end-stat-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--cyan)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          </div>
          <div class="end-stat-value">{$gameResult.players.length}</div>
          <div class="end-stat-label">Spieler</div>
        </div>
      </div>

      <!-- Players with per-player fitness stats -->
      <div class="end-section-label">Spieler</div>
      <div class="end-players-list">
        {#each [...hunted, ...hunters] as player}
          {@const isHunter = player.role === 'hunter'}
          {@const pDist = player.distance_m || 0}
          {@const pDur = $gameResult.game?.duration_s ?? 0}
          {@const pSteps = estimateSteps(pDist)}
          {@const pKcal = estimateKcal(pDist, pDur)}
          {@const pSpeed = pDur > 0 && pDist > 0 ? ((pDist / 1000) / (pDur / 3600)).toFixed(1) : null}
          <div class="end-player-card">
            <div class="end-player-header">
              <div class="end-player-avatar" class:end-avatar-hunter={isHunter} class:end-avatar-hunted={!isHunter}>
                {player.display_name.charAt(0).toUpperCase()}
              </div>
              <div class="end-player-info">
                <div class="end-player-name">{player.display_name}</div>
                <div class="end-player-role" class:end-role-hunter={isHunter} class:end-role-hunted={!isHunter}>
                  {isHunter ? 'HUNTER' : 'HUNTED'}
                  {#if player.status === 'left'}
                    <span class="end-tag end-tag-left">VERLASSEN</span>
                  {:else if !isHunter && player.is_captured}
                    <span class="end-tag end-tag-captured">GEFANGEN</span>
                  {:else if !isHunter}
                    <span class="end-tag end-tag-survived">ENTKOMMEN</span>
                  {/if}
                </div>
              </div>
              <div class="end-player-hp">
                <span class="end-hp-value">{Math.round(player.hp)}</span>
                <span class="end-hp-label">HP</span>
              </div>
            </div>
            <div class="end-player-stats">
              <div class="end-ps">
                <span class="end-ps-val">{formatDistance(pDist)}</span>
                <span class="end-ps-lbl">Distanz</span>
              </div>
              <div class="end-ps">
                <span class="end-ps-val">{pSteps.toLocaleString('de-DE')}</span>
                <span class="end-ps-lbl">Schritte</span>
              </div>
              <div class="end-ps">
                <span class="end-ps-val">{pKcal}<span class="end-ps-unit">kcal</span></span>
                <span class="end-ps-lbl">Verbrannt</span>
              </div>
              {#if pSpeed}
                <div class="end-ps">
                  <span class="end-ps-val">{pSpeed}<span class="end-ps-unit">km/h</span></span>
                  <span class="end-ps-lbl">Tempo</span>
                </div>
              {/if}
              {#if !isHunter}
                <div class="end-ps">
                  <span class="end-ps-val">{player.photo_count}</span>
                  <span class="end-ps-lbl">Fotos</span>
                </div>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <!-- Timeline -->
      {#if $gameResult.captures && $gameResult.captures.length > 0}
        <div class="end-section-label">Verlauf</div>
        <div class="end-timeline">
          {#if $gameResult.game?.started_at}
            <div class="end-tl-item">
              <div class="end-tl-dot" style="background:var(--cyan);"></div>
              <div class="end-tl-time">{new Date($gameResult.game.started_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
              <div class="end-tl-text">Spiel gestartet</div>
            </div>
          {/if}
          {#each $gameResult.captures as capture}
            <div class="end-tl-item">
              <div class="end-tl-dot" style="background:var(--hunter);"></div>
              <div class="end-tl-time">{new Date(capture.confirmed_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
              <div class="end-tl-text"><strong>{capture.hunter_name}</strong> fängt <strong>{capture.hunted_name}</strong></div>
            </div>
          {/each}
          {#if $gameResult.game?.ended_at}
            <div class="end-tl-item">
              <div class="end-tl-dot" style="background:{isHunterWin ? 'var(--hunter)' : 'var(--hunted)'};"></div>
              <div class="end-tl-time">{new Date($gameResult.game.ended_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
              <div class="end-tl-text">
                {#if isHunterWin}
                  <strong style="color:var(--hunter);">Die Jäger gewinnen.</strong>
                {:else}
                  <strong style="color:var(--hunted);">Die Gejagten sind entkommen.</strong>
                {/if}
              </div>
            </div>
          {/if}
        </div>
      {/if}

      <!-- Photo Gallery -->
      {#if $gameResult.photos.length > 0}
        <div class="end-section-label">Fotogalerie ({$gameResult.photos.length})</div>
        <div class="results-gallery">
          {#each $gameResult.photos as photo}
            <button class="gallery-item" onclick={() => fullscreenPhoto = photo.full_url}>
              <img src={photo.thumb_url} alt="Runde {photo.round_number}" loading="lazy" />
              <div class="gallery-meta">
                <span class="gallery-player">{photo.player_name}</span>
                <span class="gallery-round">R{photo.round_number}</span>
              </div>
            </button>
          {/each}
        </div>
      {/if}

      <!-- Action Buttons -->
      <div class="end-actions">
        {#if canShare()}
          <button class="btn-primary btn-full" onclick={shareResults}>
            ERGEBNISSE TEILEN
          </button>
        {/if}
        <button class="btn-secondary btn-full" onclick={handleLeave}>
          ZURÜCK ZUM START
        </button>
      </div>

      <footer class="end-footer">
        <div class="end-footer-logo">SnapHunt</div>
        <div class="end-footer-sub">GPS-basiertes Jagdspiel</div>
      </footer>
    </section>

  {:else}
    <!-- Loading state -->
    <div class="screen">
      <div class="flex-col gap-lg" style="width:100%;align-items:center;">
        <div class="end-section-label" style="text-align:center;">SPIEL VORBEI</div>
        <div class="waiting-pulse"></div>
        <div style="font-size:13px;color:var(--text-muted);text-align:center;">Ergebnisse werden geladen...</div>
      </div>
    </div>
  {/if}

  <!-- Fullscreen Photo Viewer -->
  {#if fullscreenPhoto}
    <div class="modal-backdrop" onclick={() => fullscreenPhoto = null} role="button" tabindex="0" onkeydown={(e) => { if (e.key === 'Escape') fullscreenPhoto = null; }}>
      <img src={fullscreenPhoto} alt="Foto" class="fullscreen-photo" />
    </div>
  {/if}
{/if}

<!-- ═══════════════════════════════════════════
     OVERLAYS (Tutorial, Zone Damage)
     ═══════════════════════════════════════════ -->

{#if showTutorial}
  <div class="modal-backdrop" style="z-index:10001;">
    <div class="card flex-col gap-md" style="max-width:380px;width:100%;max-height:85dvh;overflow-y:auto;">
      <div class="section-label" style="text-align:center;">SPIELREGELN</div>

      <div class="flex-col gap-sm">
        <div class="brief-card brief-hunter">
          <div class="brief-title">JÄGER</div>
          <div class="brief-text">
            Lokalisiere Gejagte anhand ihrer Fotos. Analysiere Details — Schilder, Gebäude, Vegetation.
            Nutze PING um Positionen kurz aufzudecken. Aber Vorsicht: auch deine Position wird sichtbar!
          </div>
        </div>

        <div class="brief-card brief-hunted">
          <div class="brief-title">GEJAGTER</div>
          <div class="brief-text">
            Versteck dich und überlebe! Regelmäßig musst du ein Umgebungsfoto senden.
            Kein Foto = Position wird enthüllt. Bleib in der Zone — außerhalb verlierst du HP.
          </div>
        </div>

        <div class="brief-card brief-neutral">
          <div class="brief-title">FANGEN</div>
          <div class="brief-text">
            Wenn ein Hunter dich findet, meldet er den Fang. Du bestätigst — Ehrenprinzip.
          </div>
        </div>
      </div>

      <button class="btn-primary btn-full" onclick={dismissTutorial}>
        VERSTANDEN
      </button>
    </div>
  </div>
{/if}

{#if zoneDamageVibrating}
  <div class="zone-vignette">
    <div class="zone-damage-indicator">
      AUSSERHALB DER ZONE &middot; -{($gameState?.config?.zone_damage_per_s ?? 1) * 2} HP
    </div>
  </div>
{/if}

{#if $screen === 'game' && $zonePhase && $zonePhase.state !== 'done'}
  <div class="zone-phase-indicator" class:zone-phase-active={$zonePhase.state === 'shrinking'}>
    {#if $zonePhase.state === 'shrinking'}
      ZONE SCHRUMPFT
    {:else}
      ZONE SCHRUMPFT IN {formatTime($zonePhase.next_shrink_in_s)}
    {/if}
  </div>
{/if}

<!-- Game Start Briefing Overlay -->
{#if startingLoading}
  <div class="briefing-overlay">
    <div class="briefing-content">
      <div class="briefing-spinner"></div>
      <div class="briefing-title">SPIEL WIRD VORBEREITET</div>
      <div class="briefing-subtitle">Startpositionen werden berechnet...</div>

      <div class="briefing-tip-card">
        <div class="briefing-tip-label">SPIELREGEL</div>
        <div class="briefing-tip-title">{startingTips[startingTipIndex].title}</div>
        <div class="briefing-tip-text">{startingTips[startingTipIndex].text}</div>
      </div>

      <div class="briefing-dots">
        {#each startingTips as _, i}
          <div class="briefing-dot" class:briefing-dot-active={i === startingTipIndex}></div>
        {/each}
      </div>

      <button class="btn-ghost" style="margin-top:8px;color:var(--text-muted);font-size:12px;letter-spacing:1px;" onclick={() => { startingLoading = false; }}>
        ÜBERSPRINGEN
      </button>
    </div>
  </div>
{/if}

<!-- Photo upload overlay — MUST be at root level, outside all screen containers -->
{#if $myRole === 'hunted' && $photoDeadline}
  <PhotoUpload deadline={$photoDeadline} onUploaded={loadPhotos} />
{/if}

<!-- Photo Flash — incoming photo fullscreen for hunters -->
{#if incomingPhoto && photoFlashPhase}
  <div
    class="photo-flash"
    class:photo-flash-enter={photoFlashPhase === 'enter'}
    class:photo-flash-show={photoFlashPhase === 'show'}
    class:photo-flash-exit={photoFlashPhase === 'exit'}
  >
    <div class="photo-flash-frame">
      <div class="photo-flash-header">
        <div class="photo-flash-scanline"></div>
        <span class="photo-flash-tag">EINGEHENDES FOTO</span>
      </div>
      <img src={incomingPhoto.full_url} alt="Incoming" class="photo-flash-img" />
      <div class="photo-flash-info">
        <span class="photo-flash-name">{incomingPhoto.player_name?.toUpperCase()}</span>
        <span class="photo-flash-round">RUNDE {incomingPhoto.round_number}</span>
      </div>
    </div>
  </div>
{/if}

<!-- Reveal Alert — fullscreen when positions are exposed -->
{#if revealAlert}
  {@const isPing = revealAlert.type === 'ping' || revealAlert.type === 'ping-alert'}
  {@const isVictim = revealAlert.type === 'ping-alert' || revealAlert.type === 'missed'}
  <div class="reveal-overlay" class:reveal-ping={isPing} class:reveal-missed={!isPing}>
    <div class="reveal-scanlines"></div>
    <div class="reveal-content">
      <div class="reveal-icon">
        {#if isPing}
          <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="12" cy="12" r="2"/>
            <path d="M16.24 7.76a6 6 0 010 8.49M7.76 16.24a6 6 0 010-8.49M19.07 4.93a10 10 0 010 14.14M4.93 19.07a10 10 0 010-14.14"/>
          </svg>
        {:else}
          <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>
          </svg>
        {/if}
      </div>
      <div class="reveal-title">
        {#if isPing && !isVictim}
          PING AKTIV
        {:else if isPing && isVictim}
          POSITION ENTHÜLLT
        {:else}
          FOTO VERPASST
        {/if}
      </div>
      <div class="reveal-subtitle">
        {#if isVictim}
          Deine Position ist sichtbar!
        {:else}
          {revealAlert.players.map((p: any) => p.player_name || p.display_name).join(', ')}
        {/if}
      </div>
    </div>
    <div class="reveal-border-anim"></div>
  </div>
{/if}

<style>
  /* ── Duration Dial ── */
  .duration-control {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 8px 0 4px;
    gap: 2px;
  }
  .duration-display {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin-bottom: -12px;
    z-index: 1;
    pointer-events: none;
  }
  .duration-value {
    font-family: var(--font-mono);
    font-size: 42px;
    font-weight: 800;
    color: var(--text);
    line-height: 1;
  }
  .duration-unit {
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-muted);
  }
  .duration-dial-wrap {
    width: 200px;
    height: 200px;
    touch-action: none;
  }
  .duration-dial {
    width: 100%;
    height: 100%;
    touch-action: none;
  }
  .duration-derived {
    display: flex;
    gap: 16px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
    margin-top: -8px;
  }

  /* ── Lobby Title ── */
  .lobby-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  /* ── Button Spinner ── */
  .btn-spinner {
    display: inline-block;
    width: 14px;
    height: 14px;
    border: 2px solid rgba(255,255,255,0.3);
    border-top-color: white;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  /* ── Brand ── */
  .brand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  .brand-mark {
    font-family: var(--font-mono);
    font-size: 28px;
    font-weight: 900;
    letter-spacing: 6px;
    color: var(--text);
  }

  .brand-sub {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 4px;
    color: var(--text-muted);
  }

  .gate-disclaimer {
    font-size: 12px;
    line-height: 1.6;
    color: var(--text-secondary);
    max-width: 340px;
    margin: 0 auto;
    padding: 20px;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: rgba(255, 184, 0, 0.05);
    text-align: left;
  }
  .gate-disclaimer-label {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-muted);
    margin-bottom: 12px;
    text-align: center;
  }
  .gate-disclaimer p {
    margin: 8px 0;
  }
  .gate-disclaimer ul {
    margin: 8px 0;
    padding-left: 20px;
  }
  .gate-disclaimer li {
    margin: 4px 0;
  }

  /* ── Code Display ── */
  .input-code {
    text-transform: uppercase;
    text-align: center;
    font-family: var(--font-mono) !important;
    font-size: clamp(20px, 6vw, 28px) !important;
    font-weight: 800 !important;
    letter-spacing: clamp(4px, 1.5vw, 8px) !important;
    padding: 16px !important;
  }

  .code-display {
    font-family: var(--font-mono);
    font-size: clamp(24px, 8vw, 36px);
    font-weight: 900;
    letter-spacing: clamp(4px, 2vw, 10px);
    color: var(--text);
    margin-top: 4px;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .section-label {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 3px;
    color: var(--text-muted);
    text-transform: uppercase;
  }

  /* ── Intel Card ── */
  .intel-card {
    padding: 12px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
  }

  /* ── Role Select ── */
  .role-select {
    display: flex;
    gap: 8px;
  }

  .role-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 10px 12px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    color: var(--text-secondary);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 2px;
    cursor: pointer;
    transition: all 0.15s;
  }

  .role-btn-hunter-active {
    background: rgba(255, 45, 85, 0.1);
    border-color: rgba(255, 45, 85, 0.4);
    color: var(--hunter);
    box-shadow: var(--glow-hunter);
  }

  .role-btn-hunted-active {
    background: rgba(0, 229, 153, 0.1);
    border-color: rgba(0, 229, 153, 0.4);
    color: var(--hunted);
    box-shadow: var(--glow-hunted);
  }

  /* ── Roster ── */
  .roster-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }

  .roster-row > .flex-row {
    min-width: 0;
    flex: 1;
  }

  .roster-row > .flex-row > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .roster-row:last-child {
    border-bottom: none;
  }

  .roster-indicator {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }

  .roster-hunter {
    background: var(--hunter);
    box-shadow: 0 0 8px var(--hunter-glow);
  }

  .roster-hunted {
    background: var(--hunted);
    box-shadow: 0 0 8px var(--hunted-glow);
  }

  /* ── Dynamic Card ── */
  .dynamic-card {
    text-align: center;
    padding: 16px;
    background: rgba(255, 255, 255, 0.02);
    border: 1px solid color-mix(in srgb, var(--dc) 30%, transparent);
    border-radius: var(--radius-lg);
  }

  .dynamic-label {
    font-family: var(--font-mono);
    font-size: 22px;
    font-weight: 900;
    letter-spacing: 4px;
    color: var(--dc);
    margin: 4px 0;
  }

  .dynamic-radius {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-muted);
  }

  /* ── Waiting Pulse ── */
  .waiting-pulse {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--cyan);
    margin: 0 auto;
    animation: waitPulse 2s ease-in-out infinite;
  }

  @keyframes waitPulse {
    0%, 100% { opacity: 0.3; transform: scale(1); }
    50% { opacity: 1; transform: scale(1.5); }
  }

  /* ── HUD Dot ── */
  .hud-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    animation: waitPulse 2s ease-in-out infinite;
  }

  .hud-dot-cyan { background: var(--cyan); }

  /* ── Game HUD ── */
  .game-hud {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: calc(8px + env(safe-area-inset-top, 0px)) 16px 8px;
    background: var(--bg-glass);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border-bottom: 1px solid var(--border);
    z-index: 500;
  }

  .game-timer {
    text-align: center;
  }

  .game-timer-value {
    font-family: var(--font-mono);
    font-size: 32px;
    font-weight: 900;
    font-variant-numeric: tabular-nums;
    letter-spacing: 2px;
    color: var(--text);
  }

  .hp-display {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .hp-value {
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 800;
    color: var(--text-secondary);
    min-width: 24px;
    text-align: right;
  }

  /* ── Action Buttons ── */
  .capture-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 14px 20px;
    background: rgba(255, 45, 85, 0.12);
    border: 1px solid rgba(255, 45, 85, 0.3);
    border-radius: var(--radius);
    color: var(--hunter);
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 2px;
    cursor: pointer;
    transition: all 0.15s;
  }

  .capture-btn:active {
    box-shadow: var(--glow-hunter);
    transform: scale(0.97);
  }

  .ping-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 14px 18px;
    background: rgba(0, 212, 255, 0.08);
    border: 1px solid rgba(0, 212, 255, 0.25);
    border-radius: var(--radius);
    color: var(--cyan);
    font-family: var(--font-mono);
    cursor: pointer;
    transition: all 0.15s;
  }

  .ping-btn:active:not(:disabled) {
    box-shadow: var(--glow-cyan);
  }

  .ping-btn:disabled {
    opacity: 0.25;
  }

  .ping-count {
    font-size: 14px;
    font-weight: 900;
  }

  /* ── Target Selection ── */
  .target-btn {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 16px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    color: var(--text);
    font-size: 15px;
    font-weight: 700;
    cursor: pointer;
    width: 100%;
    transition: all 0.15s;
  }

  .target-btn:active {
    background: rgba(0, 229, 153, 0.1);
    border-color: rgba(0, 229, 153, 0.3);
  }

  /* ── Capture Confirm Modal ── */
  .capture-modal {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    max-width: 320px;
    width: 100%;
    padding: 28px 24px;
    background: var(--bg-card);
    backdrop-filter: blur(20px);
    border: 1px solid rgba(255, 45, 85, 0.3);
    border-radius: var(--radius-lg);
    text-align: center;
    animation: captureShake 0.4s ease;
  }

  .capture-modal-alert {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 4px;
    color: var(--hunter);
    animation: blink 1s ease infinite;
  }

  .capture-modal-icon {
    margin: 4px 0;
  }

  .capture-modal-text {
    font-size: 16px;
    color: var(--text);
    line-height: 1.4;
  }

  .capture-modal-sub {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-muted);
  }

  .capture-confirm-btn {
    flex: 1;
    padding: 14px;
    background: var(--hunter);
    color: white;
    border: none;
    border-radius: var(--radius);
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 2px;
    cursor: pointer;
    box-shadow: 0 0 20px var(--accent-glow);
  }

  .capture-deny-btn {
    flex: 1;
    padding: 14px;
    background: transparent;
    color: var(--text-secondary);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 2px;
    cursor: pointer;
  }

  @keyframes captureShake {
    0%, 100% { transform: translateX(0); }
    10% { transform: translateX(-4px); }
    20% { transform: translateX(4px); }
    30% { transform: translateX(-3px); }
    40% { transform: translateX(3px); }
    50% { transform: translateX(0); }
  }

  @keyframes blink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.3; }
  }

  /* ── End of Game Screen ── */
  .end-banner {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 48px 24px 40px;
    background: var(--bg-card);
    backdrop-filter: blur(20px);
    border: 1px solid color-mix(in srgb, var(--wc) 30%, transparent);
    border-radius: var(--radius-lg);
    overflow: hidden;
    animation: bannerIn 0.6s ease-out;
  }

  .end-banner-glow {
    position: absolute;
    top: -60%;
    left: 50%;
    transform: translateX(-50%);
    width: 200%;
    height: 120%;
    background: radial-gradient(ellipse at center, color-mix(in srgb, var(--wc) 15%, transparent) 0%, transparent 70%);
    pointer-events: none;
  }

  .end-victory .end-label { color: var(--hunted); }
  .end-defeat .end-label { color: var(--hunter); }

  .end-label {
    position: relative;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 6px;
    color: var(--text-muted);
  }

  .end-icon {
    position: relative;
    margin: 4px 0;
    animation: iconPop 0.5s ease-out 0.3s both;
  }

  .end-result {
    position: relative;
    font-family: var(--font-mono);
    font-size: clamp(18px, 5vw, 24px);
    font-weight: 900;
    letter-spacing: clamp(2px, 1vw, 4px);
    text-align: center;
  }

  .end-sub {
    position: relative;
    font-size: 13px;
    color: var(--text-secondary);
  }

  @keyframes bannerIn {
    from { opacity: 0; transform: scale(0.95) translateY(10px); }
    to { opacity: 1; transform: scale(1) translateY(0); }
  }

  @keyframes iconPop {
    from { opacity: 0; transform: scale(0.5); }
    to { opacity: 1; transform: scale(1); }
  }

  /* Personal Stats Card */
  .end-personal-card {
    background: var(--bg-card);
    backdrop-filter: blur(20px);
    border-radius: var(--radius-lg);
    border: 1px solid var(--border);
    overflow: hidden;
    animation: cardSlideIn 0.4s ease-out 0.2s both;
  }

  .end-personal-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border);
  }

  .end-personal-role {
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 2px;
    padding: 3px 8px;
    border-radius: 4px;
  }

  .end-personal-role.role-hunter {
    background: rgba(255, 45, 85, 0.15);
    color: var(--hunter);
    border: 1px solid rgba(255, 45, 85, 0.3);
  }

  .end-personal-role.role-hunted {
    background: rgba(0, 229, 153, 0.15);
    color: var(--hunted);
    border: 1px solid rgba(0, 229, 153, 0.3);
  }

  .end-personal-name {
    font-weight: 700;
    font-size: 15px;
  }

  .end-personal-stats {
    display: flex;
    align-items: center;
    padding: 16px 20px;
  }

  .end-pstat {
    flex: 1;
    text-align: center;
  }

  .end-pstat-val {
    font-family: var(--font-mono);
    font-size: 20px;
    font-weight: 900;
    letter-spacing: 0.5px;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }

  .end-pstat-label {
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 2px;
    color: var(--text-muted);
    margin-top: 2px;
  }

  .end-pstat-val-sm {
    font-family: var(--font-mono);
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.5px;
    color: var(--text-secondary);
    font-variant-numeric: tabular-nums;
  }

  .end-personal-stats-secondary {
    border-top: 1px solid var(--border);
    padding: 12px 20px;
  }

  .end-pstat-divider {
    width: 1px;
    height: 28px;
    background: var(--border);
  }

  @keyframes cardSlideIn {
    from { opacity: 0; transform: translateY(12px); }
    to { opacity: 1; transform: translateY(0); }
  }

  /* Capture Timeline */
  .end-capture-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 0;
    border-bottom: 1px solid var(--border);
  }

  .end-capture-item:last-child { border-bottom: none; }

  .end-capture-text {
    font-size: 13px;
    color: var(--text-secondary);
  }

  .end-capture-text strong {
    color: var(--text);
    font-weight: 700;
  }

  /* Player Scoreboard Rows */
  .end-player-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
  }

  .end-player-row:last-child { border-bottom: none; }

  .end-player-name {
    font-weight: 600;
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .end-player-sub {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    color: var(--text-muted);
    letter-spacing: 0.3px;
    margin-top: 1px;
  }

  .end-tag {
    font-family: var(--font-mono);
    font-size: 8px;
    font-weight: 800;
    letter-spacing: 1px;
    padding: 1px 5px;
    border-radius: 3px;
  }

  .end-tag-left {
    background: rgba(255, 255, 255, 0.08);
    color: var(--text-muted);
    border: 1px solid var(--border);
  }

  .flex-shrink-0 { flex-shrink: 0; }

  /* ── Tutorial / Briefing ── */
  .brief-card {
    padding: 14px;
    border-radius: var(--radius);
    border: 1px solid var(--border);
  }

  .brief-hunter {
    border-color: rgba(255, 45, 85, 0.2);
    background: rgba(255, 45, 85, 0.05);
  }

  .brief-hunted {
    border-color: rgba(0, 229, 153, 0.2);
    background: rgba(0, 229, 153, 0.05);
  }

  .brief-neutral {
    border-color: rgba(255, 184, 0, 0.2);
    background: rgba(255, 184, 0, 0.05);
  }

  .brief-title {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 2px;
    margin-bottom: 6px;
  }

  .brief-hunter .brief-title { color: var(--hunter); }
  .brief-hunted .brief-title { color: var(--hunted); }
  .brief-neutral .brief-title { color: var(--amber); }

  .brief-text {
    font-size: 13px;
    line-height: 1.6;
    color: var(--text-secondary);
  }

  /* ── Results Screen ── */
  .end-stats-section {
    position: relative;
    z-index: 10;
    padding: 0 20px 60px;
    max-width: 640px;
    margin: -40px auto 0;
  }

  .end-section-label {
    font-size: 10px;
    letter-spacing: 3px;
    text-transform: uppercase;
    color: var(--text-muted);
    margin-bottom: 16px;
    padding-left: 4px;
  }

  .end-stat-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-bottom: 32px;
  }

  .end-stat-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px;
    text-align: center;
    backdrop-filter: blur(12px);
  }

  .end-stat-icon {
    margin-bottom: 4px;
    display: flex;
    justify-content: center;
  }

  .end-stat-value {
    font-family: var(--font-mono);
    font-size: 24px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    color: var(--text);
  }

  .end-stat-unit {
    font-size: 12px;
    font-weight: 400;
    color: var(--text-muted);
    margin-left: 2px;
  }

  .end-stat-label {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 1px;
    color: var(--text-muted);
    margin-top: 2px;
  }

  /* Player Cards */
  .end-players-list {
    display: grid;
    gap: 12px;
    margin-bottom: 32px;
  }

  .end-player-card {
    background: var(--bg-card);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 14px 16px;
    backdrop-filter: blur(12px);
  }

  .end-player-header {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .end-player-avatar {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 16px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .end-avatar-hunter {
    background: rgba(255, 45, 85, 0.12);
    border: 2px solid var(--hunter);
    color: var(--hunter);
  }
  .end-avatar-hunted {
    background: rgba(0, 229, 153, 0.12);
    border: 2px solid var(--hunted);
    color: var(--hunted);
  }

  .end-player-info { flex: 1; min-width: 0; }
  .end-player-name { font-size: 15px; font-weight: 600; }
  .end-role-hunter { color: var(--hunter); }
  .end-role-hunted { color: var(--hunted); }
  .end-player-role {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 1.5px;
    margin-top: 1px;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .end-player-hp {
    flex-shrink: 0;
    text-align: center;
  }
  .end-hp-value {
    display: block;
    font-family: var(--font-mono);
    font-size: 18px;
    font-weight: 700;
    color: var(--text);
  }
  .end-hp-label {
    font-size: 9px;
    letter-spacing: 1px;
    color: var(--text-muted);
    text-transform: uppercase;
  }

  .end-player-stats {
    display: flex;
    gap: 6px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
    flex-wrap: wrap;
  }
  .end-ps {
    flex: 1;
    min-width: 60px;
    text-align: center;
  }
  .end-ps-val {
    display: block;
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 700;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }
  .end-ps-unit {
    font-size: 10px;
    font-weight: 500;
    opacity: 0.5;
    margin-left: 1px;
  }
  .end-ps-lbl {
    display: block;
    font-size: 9px;
    letter-spacing: 1px;
    color: var(--text-muted);
    text-transform: uppercase;
    margin-top: 2px;
  }

  .end-tag {
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 1px;
    padding: 2px 6px;
    border-radius: 4px;
  }
  .end-tag-captured {
    background: rgba(255, 45, 85, 0.12);
    color: var(--hunter);
  }
  .end-tag-survived {
    background: rgba(0, 229, 153, 0.12);
    color: var(--hunted);
  }

  /* Timeline */
  .end-timeline {
    position: relative;
    padding-left: 24px;
    margin-bottom: 32px;
  }
  .end-timeline::before {
    content: '';
    position: absolute;
    left: 6px;
    top: 4px;
    bottom: 4px;
    width: 1.5px;
    background: var(--border);
  }
  .end-tl-item {
    position: relative;
    padding-bottom: 16px;
  }
  .end-tl-dot {
    position: absolute;
    left: -21px;
    top: 3px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 2px solid var(--bg);
  }
  .end-tl-time {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-muted);
  }
  .end-tl-text {
    font-size: 13px;
    color: var(--text-secondary);
    margin-top: 1px;
  }

  /* Actions + Footer */
  .end-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-bottom: 32px;
  }

  .end-footer {
    text-align: center;
    padding: 32px 0 0;
    border-top: 1px solid var(--border);
  }
  .end-footer-logo {
    font-size: 16px;
    font-weight: 700;
    letter-spacing: -0.5px;
    color: var(--text);
  }
  .end-footer-sub {
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 2px;
  }

  @media (max-width: 420px) {
    .end-stat-grid { grid-template-columns: repeat(2, 1fr); }
    .end-stat-value { font-size: 20px; }
  }

  .results-gallery {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }

  .gallery-item {
    position: relative;
    aspect-ratio: 1;
    border-radius: var(--radius-sm);
    overflow: hidden;
    cursor: pointer;
    border: 1px solid var(--border);
    background: var(--bg-elevated);
    padding: 0;
  }

  .gallery-item img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .gallery-meta {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 3px 5px;
    background: linear-gradient(transparent, rgba(0, 0, 0, 0.8));
    font-family: var(--font-mono);
    font-size: 8px;
    font-weight: 700;
    letter-spacing: 0.5px;
  }

  .gallery-player {
    color: var(--hunted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .gallery-round {
    color: var(--text-muted);
    flex-shrink: 0;
  }

  .fullscreen-photo {
    max-width: 95vw;
    max-height: 90vh;
    object-fit: contain;
    border-radius: var(--radius);
    box-shadow: 0 16px 64px rgba(0, 0, 0, 0.8);
  }

  /* ── Photo Flash Overlay ── */
  .photo-flash {
    position: fixed;
    inset: 0;
    z-index: 9998;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.85);
    pointer-events: none;
  }

  .photo-flash-enter {
    animation: photoFlashIn 0.3s ease-out forwards;
  }

  .photo-flash-show {
    opacity: 1;
  }

  .photo-flash-exit {
    animation: photoFlashOut 0.7s ease-in forwards;
  }

  .photo-flash-frame {
    display: flex;
    flex-direction: column;
    width: 88vw;
    max-width: 400px;
    border: 2px solid rgba(0, 229, 153, 0.5);
    border-radius: var(--radius-lg);
    overflow: hidden;
    box-shadow: 0 0 40px rgba(0, 229, 153, 0.2), 0 0 80px rgba(0, 229, 153, 0.1);
    background: var(--bg-elevated);
  }

  .photo-flash-header {
    position: relative;
    padding: 8px 12px;
    background: rgba(0, 229, 153, 0.1);
    border-bottom: 1px solid rgba(0, 229, 153, 0.3);
    overflow: hidden;
  }

  .photo-flash-scanline {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      transparent 0%,
      rgba(0, 229, 153, 0.08) 50%,
      transparent 100%
    );
    animation: scanlineMove 1s linear infinite;
  }

  .photo-flash-tag {
    position: relative;
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 3px;
    color: var(--hunted);
    animation: blink 1s ease infinite;
  }

  .photo-flash-img {
    width: 100%;
    aspect-ratio: 4/3;
    object-fit: cover;
  }

  .photo-flash-info {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 14px;
    background: rgba(0, 0, 0, 0.6);
  }

  .photo-flash-name {
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 1px;
    color: var(--hunted);
  }

  .photo-flash-round {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-muted);
  }

  @keyframes photoFlashIn {
    from { opacity: 0; transform: scale(1.1); }
    to { opacity: 1; transform: scale(1); }
  }

  @keyframes photoFlashOut {
    0% { opacity: 1; transform: scale(1) translateY(0); }
    100% { opacity: 0; transform: scale(0.15) translateY(60vh); }
  }

  @keyframes scanlineMove {
    from { transform: translateY(-100%); }
    to { transform: translateY(100%); }
  }

  /* ── Reveal Alert Overlay ── */
  .reveal-overlay {
    position: fixed;
    inset: 0;
    z-index: 9997;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    animation: revealFlash 3s ease-out forwards;
  }

  .reveal-ping {
    background: rgba(0, 212, 255, 0.08);
  }

  .reveal-missed {
    background: rgba(255, 184, 0, 0.08);
  }

  .reveal-scanlines {
    position: absolute;
    inset: 0;
    background: repeating-linear-gradient(
      0deg,
      transparent,
      transparent 3px,
      rgba(255, 255, 255, 0.02) 3px,
      rgba(255, 255, 255, 0.02) 6px
    );
    animation: revealScanlines 0.15s steps(2) 3;
  }

  .reveal-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    animation: revealContentIn 0.4s ease-out;
  }

  .reveal-ping .reveal-icon { color: var(--cyan); filter: drop-shadow(0 0 20px var(--cyan-glow)); }
  .reveal-missed .reveal-icon { color: var(--amber); filter: drop-shadow(0 0 20px var(--amber-glow)); }

  .reveal-title {
    font-family: var(--font-mono);
    font-size: 22px;
    font-weight: 900;
    letter-spacing: 4px;
    text-align: center;
  }

  .reveal-ping .reveal-title { color: var(--cyan); }
  .reveal-missed .reveal-title { color: var(--amber); }

  .reveal-subtitle {
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 1px;
    color: var(--text-secondary);
    text-align: center;
    max-width: 280px;
  }

  .reveal-border-anim {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .reveal-ping .reveal-border-anim {
    box-shadow: inset 0 0 60px 20px rgba(0, 212, 255, 0.15);
    animation: revealVignette 3s ease-out forwards;
  }

  .reveal-missed .reveal-border-anim {
    box-shadow: inset 0 0 60px 20px rgba(255, 184, 0, 0.15);
    animation: revealVignette 3s ease-out forwards;
  }

  @keyframes revealFlash {
    0% { opacity: 0; }
    8% { opacity: 1; }
    70% { opacity: 1; }
    100% { opacity: 0; }
  }

  @keyframes revealContentIn {
    from { transform: scale(0.8); opacity: 0; }
    to { transform: scale(1); opacity: 1; }
  }

  @keyframes revealScanlines {
    from { transform: translateY(0); }
    to { transform: translateY(6px); }
  }

  @keyframes revealVignette {
    0% { opacity: 0; }
    10% { opacity: 1; }
    60% { opacity: 0.6; }
    100% { opacity: 0; }
  }

  /* ── Zone Damage Vignette ── */
  .zone-vignette {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 9990;
    box-shadow: inset 0 0 80px 30px rgba(255, 45, 85, 0.2);
    animation: zoneFlicker 2s ease-in-out infinite;
  }

  .zone-damage-indicator {
    position: fixed;
    top: calc(12px + env(safe-area-inset-top, 0px));
    left: 50%;
    transform: translateX(-50%);
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 2px;
    color: #ff2d55;
    background: rgba(255, 45, 85, 0.15);
    border: 1px solid rgba(255, 45, 85, 0.3);
    border-radius: var(--radius);
    padding: 8px 16px;
    white-space: nowrap;
    pointer-events: none;
    animation: zonePulse 1s ease-in-out infinite alternate;
    z-index: 9991;
  }

  @keyframes zonePulse {
    from { opacity: 0.7; }
    to { opacity: 1; }
  }

  /* ── Shrinking zone: phase indicator (game screen) ── */
  .zone-phase-indicator {
    position: fixed;
    top: calc(58px + env(safe-area-inset-top, 0px));
    left: 50%;
    transform: translateX(-50%);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 2px;
    color: #ff9500;
    background: rgba(255, 149, 0, 0.12);
    border: 1px solid rgba(255, 149, 0, 0.3);
    border-radius: var(--radius);
    padding: 6px 14px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 9985;
  }

  .zone-phase-indicator.zone-phase-active {
    color: #ff2d55;
    background: rgba(255, 45, 85, 0.15);
    border-color: rgba(255, 45, 85, 0.4);
    animation: zonePulse 0.6s ease-in-out infinite alternate;
  }

  /* ── Shrinking zone: lobby toggle ── */
  .shrink-toggle-card {
    margin-bottom: 12px;
  }

  .shrink-toggle-hint {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 4px;
  }

  .zone-toggle {
    flex-shrink: 0;
    width: 52px;
    height: 30px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    background: rgba(255, 255, 255, 0.06);
    padding: 3px;
    cursor: pointer;
    transition: background 0.2s ease, border-color 0.2s ease;
  }

  .zone-toggle:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .zone-toggle-knob {
    display: block;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--text-muted);
    transition: transform 0.2s ease, background 0.2s ease;
  }

  .zone-toggle-on {
    background: rgba(255, 45, 85, 0.25);
    border-color: rgba(255, 45, 85, 0.5);
  }

  .zone-toggle-on .zone-toggle-knob {
    transform: translateX(22px);
    background: var(--hunter);
  }

  /* ── Account chip + profile stats ── */
  .account-chip {
    background: none;
    border: none;
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 12px;
    letter-spacing: 1px;
    cursor: pointer;
    padding: 6px;
  }
  .account-chip strong {
    color: var(--cyan);
    font-weight: 700;
  }

  .stats-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-top: 10px;
  }
  .stat-cell {
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 12px 8px;
  }
  .stat-val {
    font-family: var(--font-mono);
    font-size: 22px;
    font-weight: 800;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }
  .stat-label {
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 1.5px;
    color: var(--text-muted);
    margin-top: 2px;
  }

  /* ── Briefing Overlay ── */
  .briefing-overlay {
    position: fixed;
    inset: 0;
    z-index: 10002;
    background: rgba(10, 10, 15, 0.95);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    animation: modalIn 0.3s ease;
  }

  .briefing-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 20px;
    max-width: 340px;
    width: 100%;
    text-align: center;
  }

  .briefing-spinner {
    width: 36px;
    height: 36px;
    border: 3px solid var(--border);
    border-top-color: var(--hunter);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  .briefing-title {
    font-family: var(--font-mono);
    font-size: 16px;
    font-weight: 900;
    letter-spacing: 3px;
    color: var(--text);
  }

  .briefing-subtitle {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 1px;
    color: var(--text-muted);
    margin-top: -12px;
  }

  .briefing-tip-card {
    width: 100%;
    padding: 20px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    min-height: 120px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: tipFadeIn 0.4s ease;
  }

  .briefing-tip-label {
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 3px;
    color: var(--text-muted);
  }

  .briefing-tip-title {
    font-family: var(--font-mono);
    font-size: 16px;
    font-weight: 900;
    letter-spacing: 2px;
    color: var(--hunter);
  }

  .briefing-tip-text {
    font-size: 13px;
    line-height: 1.6;
    color: var(--text-secondary);
  }

  .briefing-dots {
    display: flex;
    gap: 6px;
  }

  .briefing-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--border);
    transition: all 0.3s;
  }

  .briefing-dot-active {
    background: var(--hunter);
    box-shadow: 0 0 8px var(--accent-glow);
    transform: scale(1.3);
  }

  @keyframes tipFadeIn {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }

  @keyframes zoneFlicker {
    0%, 100% { box-shadow: inset 0 0 80px 30px rgba(255, 45, 85, 0.15); }
    50% { box-shadow: inset 0 0 120px 50px rgba(255, 45, 85, 0.35); }
  }
</style>
