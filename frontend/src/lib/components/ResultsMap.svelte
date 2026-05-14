<script lang="ts">
  import { onMount, onDestroy } from 'svelte';

  interface PlayerTrack {
    id: string;
    display_name: string;
    role: string;
    track: any | null;
  }

  interface Props {
    playArea: any | null;
    areaCenter: { lat: number; lng: number } | null;
    players: PlayerTrack[];
    highlightPlayerId?: string | null;
    winnerRole?: string;
    gameName?: string;
    durationS?: number | null;
    endedAt?: string | null;
  }

  let {
    playArea, areaCenter, players, highlightPlayerId = null,
    winnerRole = '', gameName = '', durationS = null, endedAt = null,
  }: Props = $props();

  let mapContainer: HTMLDivElement;
  let map: any = null;
  let L: any = null;
  let animationFrames: number[] = [];
  let replayDone = $state(false);

  const HUNTER_COLOR = '#ff2d55';
  const HUNTED_COLOR = '#00e599';
  const REPLAY_DURATION_MS = 4000;

  interface TrackAnimData {
    latLngs: [number, number][];
    color: string;
    weight: number;
    opacity: number;
    displayName: string;
    polyline: any;
    glowLine: any;
    headMarker: any;
    endMarker: any;
  }

  let trackDataList: TrackAnimData[] = [];

  // Format date for banner subtitle
  function formatBannerDate(): string {
    if (!endedAt) return '';
    try {
      const d = new Date(endedAt);
      return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
    } catch { return ''; }
  }

  function formatMin(s: number | null): string {
    if (!s) return '';
    return `${Math.round(s / 60)} min`;
  }

  $effect(() => {
    // Derive banner text reactively
    isHunterWin = winnerRole === 'hunter';
  });
  let isHunterWin = $state(false);

  // Rebuild map when data changes (REST results arrive after initial socket mount)
  let lastPlayersJson = '';
  $effect(() => {
    const pJson = JSON.stringify(players.map(p => p.id + (p.track ? '1' : '0')));
    if (map && L && pJson !== lastPlayersJson) {
      lastPlayersJson = pJson;
      // Clear existing layers and rebuild
      map.eachLayer((layer: any) => {
        if (!(layer instanceof L.TileLayer)) {
          map.removeLayer(layer);
        }
      });
      stopAnimations();
      buildMap();
      setTimeout(() => runReplay(), 600);
    }
  });

  function buildMap() {
    if (!map || !L) return;

    // ── Play Area with dark mask outside ──
    if (playArea) {
      const areaCoords = playArea.coordinates[0];
      const areaLatLngs = areaCoords.map((c: number[]) => [c[1], c[0]]);

      // World mask (darkens everything outside play area)
      const worldBounds: [number, number][] = [[-90, -180], [-90, 180], [90, 180], [90, -180], [-90, -180]];
      L.polygon([worldBounds, areaLatLngs], {
        color: 'transparent',
        weight: 0,
        fillColor: '#000000',
        fillOpacity: 0.45,
        interactive: false,
      }).addTo(map);

      // Outer glow
      L.polygon(areaLatLngs, {
        color: '#00d4ff',
        weight: 10,
        fillColor: 'transparent',
        fillOpacity: 0,
        opacity: 0.12,
        className: 'zone-glow',
      }).addTo(map);

      // Dashed border with pulse
      L.polygon(areaLatLngs, {
        color: '#00d4ff',
        weight: 2.5,
        fillColor: 'transparent',
        fillOpacity: 0,
        dashArray: '8, 6',
        className: 'zone-border',
      }).addTo(map);
    }

    const allBounds: any[] = [];
    trackDataList = [];

    for (const player of players) {
      if (!player.track) continue;
      const coords: [number, number][] = player.track.coordinates;
      if (!coords || coords.length < 2) continue;

      const color = player.role === 'hunter' ? HUNTER_COLOR : HUNTED_COLOR;
      const isHighlighted = highlightPlayerId === player.id;
      const weight = isHighlighted ? 4 : 3;
      const opacity = isHighlighted ? 0.8 : 0.7;

      const latLngs = coords.map(c => [c[1], c[0]] as [number, number]);

      // Compute bounds from all points
      const trackBounds = L.latLngBounds(latLngs);
      allBounds.push(trackBounds);

      // Glow line (wider, dim, underneath — starts empty for animation)
      const glowLine = L.polyline([], {
        color,
        weight: 10,
        opacity: 0.15,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(map);

      // Main track line (starts empty for animation)
      const polyline = L.polyline([], {
        color,
        weight,
        opacity,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(map);

      // Start marker (tactical dot)
      const startPt = latLngs[0];
      const startIcon = L.divIcon({
        className: 'marker-tac',
        html: `<div class="tac-dot" style="--dot-color:${color};--dot-glow:${color}40;background:${color};"></div>`,
        iconSize: [12, 12],
        iconAnchor: [6, 6],
      });
      L.marker(startPt, { icon: startIcon, interactive: false }).addTo(map);

      // Moving head marker (visible during animation)
      const headIcon = L.divIcon({
        className: 'marker-tac',
        html: `<div class="tac-head" style="--dot-color:${color};--dot-glow:${color}80;background:${color};"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });
      const headMarker = L.marker(startPt, { icon: headIcon, interactive: false }).addTo(map);

      // End marker (hidden until animation done)
      const endPt = latLngs[latLngs.length - 1];
      const endIcon = L.divIcon({
        className: 'marker-tac marker-hidden',
        html: `<div class="tac-dot" style="--dot-color:${color};--dot-glow:${color}40;background:${color};"></div>`,
        iconSize: [12, 12],
        iconAnchor: [6, 6],
      });
      const endMarker = L.marker(endPt, { icon: endIcon, interactive: false })
        .bindTooltip(player.display_name, {
          permanent: false,
          direction: 'top',
          offset: [0, -10],
          className: 'tooltip-tac',
        }).addTo(map);

      trackDataList.push({
        latLngs,
        color,
        weight,
        opacity,
        displayName: player.display_name,
        polyline,
        glowLine,
        headMarker,
        endMarker,
      });
    }

    // Fit bounds
    if (allBounds.length > 0) {
      let combined = allBounds[0];
      for (let i = 1; i < allBounds.length; i++) {
        combined = combined.extend(allBounds[i]);
      }
      map.fitBounds(combined, { padding: [40, 40] });
    } else if (playArea) {
      const areaCoords = playArea.coordinates[0];
      const areaLatLngs = areaCoords.map((c: number[]) => [c[1], c[0]]);
      map.fitBounds(L.latLngBounds(areaLatLngs), { padding: [30, 30] });
    } else if (areaCenter) {
      map.setView([areaCenter.lat, areaCenter.lng], 15);
    }
  }

  function runReplay() {
    if (trackDataList.length === 0) {
      replayDone = true;
      return;
    }

    replayDone = false;

    // Reset
    for (const td of trackDataList) {
      td.polyline.setLatLngs([]);
      td.glowLine.setLatLngs([]);
      td.headMarker.getElement()?.classList.remove('marker-hidden');
      td.endMarker.getElement()?.classList.add('marker-hidden');
    }

    const startTime = performance.now();

    function step(now: number) {
      const elapsed = now - startTime;
      const t = Math.min(elapsed / REPLAY_DURATION_MS, 1);
      const eased = 1 - Math.pow(1 - t, 3);

      for (const td of trackDataList) {
        const totalPts = td.latLngs.length;
        const idx = Math.floor(eased * (totalPts - 1));
        const partialCoords = td.latLngs.slice(0, idx + 1);

        // Interpolate for smooth motion
        if (idx < totalPts - 1) {
          const frac = (eased * (totalPts - 1)) - idx;
          const a = td.latLngs[idx];
          const b = td.latLngs[idx + 1];
          const interp: [number, number] = [
            a[0] + (b[0] - a[0]) * frac,
            a[1] + (b[1] - a[1]) * frac,
          ];
          partialCoords.push(interp);
          td.headMarker.setLatLng(interp);
        } else {
          td.headMarker.setLatLng(td.latLngs[totalPts - 1]);
        }

        td.polyline.setLatLngs(partialCoords);
        td.glowLine.setLatLngs(partialCoords);
      }

      if (t < 1) {
        animationFrames.push(requestAnimationFrame(step));
      } else {
        finishReplay();
      }
    }

    animationFrames.push(requestAnimationFrame(step));
  }

  function finishReplay() {
    replayDone = true;
    for (const td of trackDataList) {
      td.polyline.setLatLngs(td.latLngs);
      td.glowLine.setLatLngs(td.latLngs);
      td.headMarker.getElement()?.classList.add('marker-hidden');
      td.endMarker.getElement()?.classList.remove('marker-hidden');
    }
  }

  function handleReplay() {
    stopAnimations();
    runReplay();
  }

  function stopAnimations() {
    for (const id of animationFrames) cancelAnimationFrame(id);
    animationFrames = [];
  }

  onMount(async () => {
    const leaflet = await import('leaflet');
    L = leaflet.default ?? leaflet;

    map = L.map(mapContainer, {
      zoomControl: false,
      attributionControl: false,
      dragging: true,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      touchZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    // Multiple invalidateSize calls to handle various layout timing
    setTimeout(() => map?.invalidateSize(), 100);
    setTimeout(() => {
      map?.invalidateSize();
      // buildMap + replay triggered by $effect when players change
      // but also trigger here for initial data that's already available
      const pJson = JSON.stringify(players.map(p => p.id + (p.track ? '1' : '0')));
      lastPlayersJson = pJson;
      buildMap();
      setTimeout(() => runReplay(), 600);
    }, 300);
  });

  onDestroy(() => {
    stopAnimations();
    map?.remove();
    map = null;
  });
</script>

<section class="map-hero">
  <div class="map-container" bind:this={mapContainer}></div>
  <div class="map-grid-overlay"></div>
  <div class="map-fade"></div>

  <!-- Result banner overlaid on map -->
  <div class="result-banner">
    <div class="result-label">GAME OVER</div>
    <div class="result-title" class:hunter={isHunterWin} class:hunted={!isHunterWin}>
      {isHunterWin ? 'Die Jäger gewinnen.' : 'Die Gejagten sind entkommen.'}
    </div>
    <div class="result-sub">
      {gameName}{durationS ? ` · ${formatMin(durationS)}` : ''}{endedAt ? ` · ${formatBannerDate()}` : ''}
    </div>
  </div>

  <!-- Legend + Replay -->
  <div class="map-controls">
    <div class="map-legend">
      <span class="legend-item"><span class="legend-dot" style="background:{HUNTER_COLOR}"></span>Jäger</span>
      <span class="legend-item"><span class="legend-dot" style="background:{HUNTED_COLOR}"></span>Gejagte</span>
    </div>
    {#if replayDone && trackDataList.length > 0}
      <button class="replay-btn" onclick={handleReplay} title="Replay">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="1 4 1 10 7 10"></polyline>
          <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path>
        </svg>
      </button>
    {/if}
  </div>
</section>

<style>
  .map-hero {
    position: relative;
    height: 70vh;
    min-height: 400px;
    width: 100%;
  }

  .map-container {
    width: 100%;
    height: 100%;
    background: #0a0a0f;
  }

  /* Tactical grid overlay */
  .map-grid-overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 400;
    background:
      linear-gradient(rgba(0, 212, 255, 0.02) 1px, transparent 1px),
      linear-gradient(90deg, rgba(0, 212, 255, 0.02) 1px, transparent 1px);
    background-size: 60px 60px;
  }

  /* Bottom fade into stats below */
  .map-fade {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    height: 120px;
    background: linear-gradient(to bottom, transparent, var(--bg, #0a0a0f));
    pointer-events: none;
    z-index: 401;
  }

  /* Result banner */
  .result-banner {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 500;
    padding: 20px;
    text-align: center;
    background: linear-gradient(to bottom, rgba(10, 10, 15, 0.85) 0%, transparent 100%);
    pointer-events: none;
  }

  .result-label {
    font-family: var(--font-mono, monospace);
    font-size: 10px;
    letter-spacing: 4px;
    text-transform: uppercase;
    color: var(--text-muted, rgba(232, 232, 237, 0.55));
    margin-bottom: 4px;
  }

  .result-title {
    font-size: 28px;
    font-weight: 800;
    letter-spacing: -1px;
  }
  .result-title.hunter { color: var(--hunter, #ff2d55); }
  .result-title.hunted { color: var(--hunted, #00e599); }

  .result-sub {
    font-size: 13px;
    color: var(--text-muted, rgba(232, 232, 237, 0.55));
    margin-top: 4px;
  }

  /* Map tile darkening */
  :global(.map-hero .leaflet-tile) {
    filter: brightness(0.7) saturate(0.3) contrast(1.1);
  }

  /* Controls (legend + replay) */
  .map-controls {
    position: absolute;
    bottom: 12px;
    right: 12px;
    z-index: 500;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .map-legend {
    display: flex;
    gap: 10px;
    background: rgba(10, 10, 15, 0.85);
    backdrop-filter: blur(8px);
    padding: 4px 10px;
    border-radius: 6px;
    border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
    font-family: var(--font-mono, monospace);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.5px;
    color: var(--text-secondary, rgba(232, 232, 237, 0.8));
  }

  .legend-item {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .legend-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }

  .replay-btn {
    background: rgba(10, 10, 15, 0.85);
    backdrop-filter: blur(8px);
    border: 1px solid var(--border, rgba(255, 255, 255, 0.08));
    border-radius: 6px;
    color: var(--text-secondary, rgba(232, 232, 237, 0.8));
    padding: 6px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 0.2s, border-color 0.2s;
  }

  .replay-btn:hover {
    color: var(--text, #e8e8ed);
    border-color: var(--text-secondary, rgba(232, 232, 237, 0.8));
  }

  /* Zone border animations */
  :global(.zone-border) {
    animation: borderPulse 3s ease-in-out infinite;
  }
  :global(.zone-glow) {
    animation: borderPulse 3s ease-in-out infinite;
    filter: blur(4px);
  }

  @keyframes borderPulse {
    0%, 100% { opacity: 0.4; }
    50% { opacity: 0.9; }
  }

  /* Tactical markers */
  :global(.marker-tac) {
    background: transparent !important;
    border: none !important;
  }
  :global(.marker-hidden) {
    opacity: 0 !important;
    pointer-events: none !important;
  }

  :global(.tac-dot) {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid rgba(255, 255, 255, 0.9);
    box-shadow: 0 0 12px var(--dot-glow), 0 0 4px var(--dot-glow);
    position: relative;
  }
  :global(.tac-dot::after) {
    content: '';
    position: absolute;
    inset: -8px;
    border-radius: 50%;
    border: 1.5px solid var(--dot-color);
    opacity: 0.4;
    animation: markerPulse 2s ease-in-out infinite;
  }

  :global(.tac-head) {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid #fff;
    box-shadow: 0 0 16px var(--dot-glow), 0 0 6px var(--dot-glow);
    animation: headPulse 0.8s ease-in-out infinite;
  }

  @keyframes markerPulse {
    0%, 100% { transform: scale(1); opacity: 0.4; }
    50% { transform: scale(1.5); opacity: 0.15; }
  }

  @keyframes headPulse {
    0%, 100% { transform: scale(1); opacity: 1; }
    50% { transform: scale(1.3); opacity: 0.7; }
  }

  /* Tooltip */
  :global(.tooltip-tac) {
    background: rgba(10, 10, 15, 0.8) !important;
    backdrop-filter: blur(8px);
    border: 1px solid rgba(0, 212, 255, 0.2) !important;
    border-radius: 4px !important;
    color: var(--text, #e8e8ed) !important;
    font-family: var(--font-mono, monospace) !important;
    font-size: 9px !important;
    font-weight: 700 !important;
    letter-spacing: 2px !important;
    padding: 3px 8px !important;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4) !important;
  }
  :global(.tooltip-tac::before) {
    border-top-color: rgba(10, 10, 15, 0.8) !important;
  }
</style>
