<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '$lib/api';
  import { connectSocket, emitLocation, emitPing, emitCaptureRequest, emitCaptureConfirm, emitCaptureDeny } from '$lib/stores/socket';
  import {
    screen, gameState, currentPlayer, myRole, isMaster, photos,
    timeRemaining, photoDeadline, revealedPositions, pingPositions,
    inZone, captureRequest, gameResult, showToast
  } from '$lib/stores/game';
  import GameMap from '$lib/components/GameMap.svelte';
  import AreaDrawer from '$lib/components/AreaDrawer.svelte';
  import PhotoFeed from '$lib/components/PhotoFeed.svelte';
  import PhotoUpload from '$lib/components/PhotoUpload.svelte';

  // Form state
  let joinCode = $state('');
  let playerName = $state('');
  let selectedRole = $state<'hunter' | 'hunted'>('hunter');
  let gameName = $state('');
  let createName = $state('');
  let createRole = $state<'hunter' | 'hunted'>('hunter');
  let loading = $state(false);

  // Game info when joining
  let gameInfo = $state<any>(null);

  // Location tracking
  let watchId: number | null = null;
  let myPosition = $state<{ lat: number; lng: number } | null>(null);

  // Capture target selection
  let showCaptureList = $state(false);
  let huntedPlayers = $state<any[]>([]);

  // Timer
  let timerInterval: ReturnType<typeof setInterval> | null = null;

  onMount(async () => {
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
        else if (gs.status === 'starting') screen.set('starting');
        else if (gs.status === 'active') {
          screen.set('game');
          startTimer();
          loadPhotos();
        }
        else if (gs.status === 'finished') screen.set('finished');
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
      currentPlayer.set(data.player);
      myRole.set(data.player.role);
      isMaster.set(false);

      const gs = await api.getGame(data.game.id);
      gameState.set(gs);

      connectSocket();
      startLocationTracking();
      screen.set('lobby');
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
  }

  async function createGame() {
    if (!gameName || !createName) return;
    loading = true;
    try {
      const data = await api.createGame({ name: gameName, display_name: createName, role: createRole });
      currentPlayer.set({
        id: data.player.id,
        display_name: createName,
        role: createRole,
        hp: 100,
        is_captured: false,
        is_ready: false,
        is_master: true,
      });
      myRole.set(createRole);
      isMaster.set(true);

      const gs = await api.getGame(data.game.id);
      gameState.set(gs);

      connectSocket();
      screen.set('lobby');
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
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

  async function handleStartGame() {
    const gs = $gameState;
    if (!gs) return;
    loading = true;
    try {
      await api.startGame(gs.id);
      const updated = await api.getGame(gs.id);
      gameState.set(updated);
      screen.set('starting');
      startLocationTracking();
    } catch (e: any) {
      showToast(e.message);
    }
    loading = false;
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

  function startLocationTracking() {
    if (watchId !== null) return;
    if (!navigator.geolocation) {
      showToast('GPS nicht verfügbar');
      return;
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
        timeRemaining.set(state.time_remaining_s);
        if (state.game_status === 'finished') {
          screen.set('finished');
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
    showToast('Fang-Anfrage gesendet!');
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
          }
        } catch { /* ignore */ }
      }, 3000);
    } else {
      if (lobbyInterval) clearInterval(lobbyInterval);
    }
    return () => { if (lobbyInterval) clearInterval(lobbyInterval); };
  });
</script>

<!-- HOME SCREEN -->
{#if $screen === 'loading'}
  <div class="screen screen-center">
    <h1>Snaphunt</h1>
    <p class="text-muted">Laden...</p>
  </div>

{:else if $screen === 'home'}
  <div class="screen screen-center">
    <div class="flex-col gap-md" style="width:100%;text-align:center;">
      <h1>Snaphunt</h1>
      <p class="text-muted">Die Foto-Jagd</p>

      <div class="card flex-col gap-md" style="margin-top:20px;">
        <h2>Spiel beitreten</h2>
        <input
          type="text"
          placeholder="Spielcode eingeben"
          maxlength="8"
          bind:value={joinCode}
          oninput={lookupGame}
          style="text-transform:uppercase;text-align:center;font-size:24px;letter-spacing:4px;"
        />

        {#if gameInfo}
          <div class="flex-col gap-sm" style="padding:10px;background:var(--bg);border-radius:8px;">
            <span style="font-weight:700;">{gameInfo.name}</span>
            <div class="flex-row gap-sm" style="justify-content:center;">
              <span class="badge badge-hunter">Jäger: {gameInfo.slots.hunters.current}/{gameInfo.slots.hunters.max}</span>
              <span class="badge badge-hunted">Gejagte: {gameInfo.slots.hunted.current}/{gameInfo.slots.hunted.max}</span>
            </div>
          </div>

          <input type="text" placeholder="Dein Name" maxlength="50" bind:value={playerName} />

          <div class="flex-row gap-sm" style="justify-content:center;">
            <button
              class:btn-primary={selectedRole === 'hunter'}
              class:btn-secondary={selectedRole !== 'hunter'}
              onclick={() => selectedRole = 'hunter'}
              disabled={gameInfo.slots.hunters.current >= gameInfo.slots.hunters.max}
            >
              Jäger
            </button>
            <button
              class:btn-primary={selectedRole === 'hunted'}
              class:btn-secondary={selectedRole !== 'hunted'}
              onclick={() => selectedRole = 'hunted'}
              disabled={gameInfo.slots.hunted.current >= gameInfo.slots.hunted.max}
            >
              Gejagter
            </button>
          </div>

          <button class="btn-primary btn-full" onclick={joinGame} disabled={loading || !playerName}>
            {loading ? 'Beitreten...' : 'Beitreten'}
          </button>
        {/if}
      </div>

      <div style="margin-top:20px;">
        <button class="btn-secondary btn-full" onclick={() => screen.set('create')}>
          Neues Spiel erstellen
        </button>
      </div>
    </div>
  </div>

<!-- CREATE GAME SCREEN -->
{:else if $screen === 'create'}
  <div class="screen screen-center">
    <div class="flex-col gap-md" style="width:100%;">
      <button class="btn-secondary" onclick={() => screen.set('home')} style="align-self:flex-start;padding:8px 16px;">
        ← Zurück
      </button>
      <h1>Neues Spiel</h1>

      <div class="card flex-col gap-md">
        <input type="text" placeholder="Spielname" maxlength="100" bind:value={gameName} />
        <input type="text" placeholder="Dein Name" maxlength="50" bind:value={createName} />

        <div>
          <span class="text-muted" style="font-size:13px;">Deine Rolle</span>
          <div class="flex-row gap-sm" style="margin-top:6px;">
            <button
              class:btn-primary={createRole === 'hunter'}
              class:btn-secondary={createRole !== 'hunter'}
              onclick={() => createRole = 'hunter'}
              style="flex:1;"
            >
              Jäger
            </button>
            <button
              class:btn-primary={createRole === 'hunted'}
              class:btn-secondary={createRole !== 'hunted'}
              onclick={() => createRole = 'hunted'}
              style="flex:1;"
            >
              Gejagter
            </button>
          </div>
        </div>

        <button class="btn-primary btn-full" onclick={createGame} disabled={loading || !gameName || !createName}>
          {loading ? 'Erstelle...' : 'Spiel erstellen'}
        </button>
      </div>
    </div>
  </div>

<!-- LOBBY SCREEN -->
{:else if $screen === 'lobby'}
  <div class="screen">
    <div class="flex-col gap-lg">
      <div class="flex-row space-between">
        <h1>{$gameState?.name}</h1>
        <button class="btn-secondary" onclick={handleLeave} style="padding:8px 12px;font-size:14px;">Verlassen</button>
      </div>

      <div class="card flex-col gap-sm" style="text-align:center;">
        <span class="text-muted">Spielcode</span>
        <span style="font-size:32px;font-weight:800;letter-spacing:6px;">{$gameState?.join_code}</span>
      </div>

      <div class="card flex-col gap-md">
        <h2>Spieler</h2>
        {#if $gameState?.players}
          {#each $gameState.players as player}
            <div class="flex-row space-between" style="padding:8px 0;">
              <span>
                {player.display_name}
                {#if player.is_master}<span style="font-size:11px;color:var(--yellow);">★</span>{/if}
              </span>
              <span class="badge" class:badge-hunter={player.role === 'hunter'} class:badge-hunted={player.role === 'hunted'}>
                {player.role === 'hunter' ? 'Jäger' : 'Gejagter'}
              </span>
            </div>
          {/each}
        {/if}
      </div>

      {#if $isMaster}
        <AreaDrawer gameState={$gameState} on:areaSet={handleAreaSet} />

        {#if $gameState?.play_area}
          <button class="btn-primary btn-full" onclick={handleStartGame} disabled={loading}>
            {loading ? 'Starte...' : 'Spiel starten'}
          </button>
        {:else}
          <p class="text-muted" style="text-align:center;">Zuerst Spielfeld zeichnen, dann starten.</p>
        {/if}
      {:else}
        <div class="card" style="text-align:center;">
          <p class="text-muted">Warte auf den Game Master...</p>
        </div>
      {/if}
    </div>
  </div>

<!-- STARTING SCREEN -->
{:else if $screen === 'starting'}
  <div class="screen screen-center">
    <div class="flex-col gap-lg" style="width:100%;text-align:center;">
      <h1>Startpositionen</h1>
      <p>Geh zu deiner Startposition!</p>

      <GameMap
        myPosition={myPosition}
        showStartPosition={true}
        gameState={$gameState}
        role={$myRole}
      />

      {#if $currentPlayer && !$currentPlayer.is_ready}
        <button class="btn-green btn-full" onclick={handleReady} disabled={loading}>
          {loading ? 'Wird gesetzt...' : 'Ich bin da!'}
        </button>
      {:else}
        <div class="card" style="text-align:center;">
          <p class="text-green">Bereit! Warte auf andere Spieler...</p>
          {#if $gameState?.players}
            <p class="text-muted" style="margin-top:8px;">
              {$gameState.players.filter(p => p.is_ready).length} /
              {$gameState.players.length} bereit
            </p>
          {/if}
        </div>
      {/if}
    </div>
  </div>

<!-- GAME SCREEN -->
{:else if $screen === 'game'}
  <div style="height:100dvh;display:flex;flex-direction:column;">
    <!-- Header -->
    <div style="padding:12px 16px;background:var(--bg-card);display:flex;align-items:center;justify-content:space-between;gap:8px;">
      <div class="flex-col">
        <span style="font-size:12px;color:var(--text-muted);">{$gameState?.name}</span>
        <span class="badge" class:badge-hunter={$myRole === 'hunter'} class:badge-hunted={$myRole === 'hunted'}>
          {$myRole === 'hunter' ? 'Jäger' : 'Gejagter'}
        </span>
      </div>

      <div style="text-align:center;">
        <div style="font-size:24px;font-weight:800;font-variant-numeric:tabular-nums;">
          {formatTime($timeRemaining)}
        </div>
        <div style="font-size:10px;color:var(--text-muted);">verbleibend</div>
      </div>

      <div class="flex-col" style="align-items:flex-end;">
        {#if $currentPlayer}
          <div class="hp-bar" style="width:60px;">
            <div
              class="hp-bar-fill"
              style="width:{$currentPlayer.hp}%;background:{$currentPlayer.hp > 50 ? 'var(--green)' : $currentPlayer.hp > 25 ? 'var(--yellow)' : 'var(--accent)'};"
            ></div>
          </div>
          <span style="font-size:10px;color:var(--text-muted);">{Math.round($currentPlayer.hp)} HP</span>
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
      />
    </div>

    <!-- Bottom Controls -->
    <div style="padding:12px 16px;background:var(--bg-card);display:flex;flex-direction:column;gap:8px;">
      {#if $myRole === 'hunted' && $photoDeadline}
        <PhotoUpload deadline={$photoDeadline} onUploaded={loadPhotos} />
      {/if}

      {#if $myRole === 'hunter'}
        <div class="flex-row gap-sm">
          <button class="btn-primary" style="flex:1;" onclick={openCaptureList}>
            Fangen melden
          </button>
          <button
            class="btn-secondary"
            onclick={() => emitPing()}
            disabled={!$currentPlayer?.pings_remaining}
          >
            PING ({$currentPlayer?.pings_remaining ?? 0})
          </button>
        </div>
      {/if}

      {#if $myRole === 'hunter' && $photos.length > 0}
        <PhotoFeed photos={$photos} />
      {/if}
    </div>

    <!-- Capture Target Selection -->
    {#if showCaptureList}
      <div style="position:fixed;inset:0;background:rgba(0,0,0,0.8);display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px;">
        <div class="card flex-col gap-md" style="max-width:320px;width:100%;">
          <h2>Wen hast du gefangen?</h2>
          {#each huntedPlayers as hp}
            <button class="btn-secondary btn-full" onclick={() => handleCapture(hp.id)}>
              {hp.display_name}
            </button>
          {/each}
          {#if huntedPlayers.length === 0}
            <p class="text-muted">Keine Gejagten mehr übrig.</p>
          {/if}
          <button class="btn-secondary" onclick={() => showCaptureList = false}>Abbrechen</button>
        </div>
      </div>
    {/if}

    <!-- Capture Request Modal (for hunted) -->
    {#if $captureRequest}
      <div style="position:fixed;inset:0;background:rgba(0,0,0,0.8);display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px;">
        <div class="card flex-col gap-md" style="text-align:center;max-width:320px;">
          <h2>Gefangen?</h2>
          <p><strong>{$captureRequest.hunter_name}</strong> sagt du bist gefangen!</p>
          <div class="flex-row gap-sm" style="justify-content:center;">
            <button class="btn-primary" onclick={() => { emitCaptureConfirm($captureRequest!.capture_id); captureRequest.set(null); }}>
              Ja, erwischt!
            </button>
            <button class="btn-secondary" onclick={() => { emitCaptureDeny($captureRequest!.capture_id); captureRequest.set(null); }}>
              Nein!
            </button>
          </div>
        </div>
      </div>
    {/if}
  </div>

<!-- FINISHED SCREEN -->
{:else if $screen === 'finished'}
  <div class="screen screen-center">
    <div class="flex-col gap-lg" style="text-align:center;">
      <h1>Spiel vorbei!</h1>
      {#if $gameResult}
        <div class="card" style="padding:30px;">
          <p style="font-size:48px;margin-bottom:12px;">
            {$gameResult.winner_role === 'hunter' ? '🎯' : '🏃'}
          </p>
          <h2>
            {$gameResult.winner_role === 'hunter' ? 'Die Jäger gewinnen!' : 'Die Gejagten entkommen!'}
          </h2>
        </div>
      {/if}
      <button class="btn-primary btn-full" onclick={handleLeave}>
        Zurück zum Start
      </button>
    </div>
  </div>
{/if}
