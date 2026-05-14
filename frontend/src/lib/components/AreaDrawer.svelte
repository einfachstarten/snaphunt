<script lang="ts">
  import { onMount, onDestroy, createEventDispatcher } from 'svelte';
  import type { GameState } from '$lib/stores/game';

  interface Props {
    gameState: GameState | null;
  }

  let { gameState }: Props = $props();
  const dispatch = createEventDispatcher();

  let mapContainer: HTMLDivElement;
  let map: any;
  let L: any;
  let mapReady = $state(false);
  let gpsLoading = $state(true);
  let drawMode = $state<'none' | 'circle' | 'polygon'>('none');
  let circleCenter = $state<{ lat: number; lng: number } | null>(null);
  let circleRadius = $state(500);
  let polygonPoints = $state<Array<{ lat: number; lng: number }>>([]);
  let previewLayer: any = null;
  let pointMarkers: any[] = [];
  let areaSet = $state(!!gameState?.play_area);
  let myLocationMarker: any = null;
  let myPos = $state<{ lat: number; lng: number } | null>(null);

  onMount(async () => {
    L = await import('leaflet');

    // Get GPS position first, then init map at that location
    const pos = await getPosition();
    const initLat = pos?.lat ?? 51.1657;
    const initLng = pos?.lng ?? 10.4515;
    const initZoom = pos ? 15 : 6;

    map = L.map(mapContainer, {
      zoomControl: false,
      attributionControl: false,
    }).setView([initLat, initLng], initZoom);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    // Zoom controls bottom-right
    L.control.zoom({ position: 'bottomright' }).addTo(map);

    if (pos) {
      myPos = pos;
      addLocationMarker(pos);
    }
    gpsLoading = false;
    mapReady = true;

    setTimeout(() => map?.invalidateSize(), 100);
    setTimeout(() => map?.invalidateSize(), 500);
  });

  onDestroy(() => {
    map?.remove();
  });

  function getPosition(): Promise<{ lat: number; lng: number } | null> {
    return new Promise((resolve) => {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000 }
      );
    });
  }

  function addLocationMarker(pos: { lat: number; lng: number }) {
    if (!L || !map) return;
    if (myLocationMarker) map.removeLayer(myLocationMarker);
    const icon = L.divIcon({
      className: 'area-my-loc',
      html: '<div class="area-loc-dot"></div><div class="area-loc-ring"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    myLocationMarker = L.marker([pos.lat, pos.lng], { icon, interactive: false }).addTo(map);
  }

  async function flyToMyPosition() {
    gpsLoading = true;
    const pos = await getPosition();
    gpsLoading = false;
    if (pos && map) {
      myPos = pos;
      addLocationMarker(pos);
      map.flyTo([pos.lat, pos.lng], 16, { duration: 0.8 });
    }
  }

  function startCircle() {
    drawMode = 'circle';
    circleCenter = null;
    clearPreview();
    map.getContainer().style.cursor = 'crosshair';
    map.on('click', handleCircleClick);
  }

  function handleCircleClick(e: any) {
    circleCenter = { lat: e.latlng.lat, lng: e.latlng.lng };
    map.off('click', handleCircleClick);
    map.getContainer().style.cursor = '';
    drawCirclePreview();
  }

  function drawCirclePreview() {
    if (!circleCenter || !L) return;
    clearPreview();
    previewLayer = L.circle([circleCenter.lat, circleCenter.lng], {
      radius: circleRadius,
      color: '#ff2d55',
      weight: 2,
      fillColor: '#ff2d55',
      fillOpacity: 0.06,
      dashArray: '6, 8',
    }).addTo(map);
    map.fitBounds(previewLayer.getBounds(), { padding: [30, 30] });
  }

  $effect(() => {
    if (drawMode === 'circle' && circleCenter) {
      drawCirclePreview();
    }
  });

  function startPolygon() {
    drawMode = 'polygon';
    polygonPoints = [];
    clearPreview();
    map.getContainer().style.cursor = 'crosshair';
    map.on('click', handlePolygonClick);
  }

  function handlePolygonClick(e: any) {
    polygonPoints = [...polygonPoints, { lat: e.latlng.lat, lng: e.latlng.lng }];
    drawPolygonPreview();
  }

  function drawPolygonPreview() {
    if (!L) return;
    clearPreview();

    for (const pt of polygonPoints) {
      const m = L.circleMarker([pt.lat, pt.lng], {
        radius: 5,
        color: '#ff2d55',
        fillColor: '#ff2d55',
        fillOpacity: 1,
        weight: 0,
      }).addTo(map);
      pointMarkers.push(m);
    }

    if (polygonPoints.length >= 3) {
      const latlngs = polygonPoints.map(p => [p.lat, p.lng]);
      previewLayer = L.polygon(latlngs, {
        color: '#ff2d55',
        weight: 2,
        fillColor: '#ff2d55',
        fillOpacity: 0.06,
        dashArray: '6, 8',
      }).addTo(map);
    }
  }

  function clearPreview() {
    if (previewLayer) { map.removeLayer(previewLayer); previewLayer = null; }
    for (const m of pointMarkers) map.removeLayer(m);
    pointMarkers = [];
  }

  function confirmArea() {
    if (drawMode === 'circle' && circleCenter) {
      dispatch('areaSet', { type: 'circle', center: circleCenter, radius_m: circleRadius });
      areaSet = true;
    } else if (drawMode === 'polygon' && polygonPoints.length >= 3) {
      dispatch('areaSet', { type: 'polygon', coordinates: polygonPoints });
      areaSet = true;
    }
    drawMode = 'none';
    map.off('click', handleCircleClick);
    map.off('click', handlePolygonClick);
    map.getContainer().style.cursor = '';
  }

  function cancelDraw() {
    drawMode = 'none';
    circleCenter = null;
    polygonPoints = [];
    clearPreview();
    map.off('click', handleCircleClick);
    map.off('click', handlePolygonClick);
    map.getContainer().style.cursor = '';
  }

  function undoLastPoint() {
    if (polygonPoints.length > 0) {
      polygonPoints = polygonPoints.slice(0, -1);
      drawPolygonPreview();
    }
  }
</script>

<div class="area-drawer">
  <div class="flex-row space-between" style="margin-bottom:12px;">
    <div class="section-label">SPIELFELD</div>
    {#if areaSet}
      <div class="area-set-badge">GESETZT</div>
    {/if}
  </div>

  <!-- Map Container -->
  <div class="area-map-wrap">
    {#if gpsLoading && !mapReady}
      <div class="area-map-loading">
        <div class="area-loading-spinner"></div>
        <span class="area-loading-text">GPS-SIGNAL WIRD GESUCHT...</span>
      </div>
    {/if}
    <div bind:this={mapContainer} class="area-map" class:area-map-visible={mapReady}></div>

    <!-- My Location Button -->
    {#if mapReady}
      <button class="area-locate-btn" onclick={flyToMyPosition} disabled={gpsLoading} aria-label="Mein Standort">
        {#if gpsLoading}
          <div class="area-loading-spinner-sm"></div>
        {:else}
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <circle cx="12" cy="12" r="3"/>
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
          </svg>
        {/if}
      </button>
    {/if}
  </div>

  {#if drawMode === 'none'}
    <div class="draw-mode-row">
      <button class="draw-mode-btn" onclick={startCircle}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="9"/>
          <circle cx="12" cy="12" r="1.5" fill="currentColor"/>
        </svg>
        <span>KREIS</span>
      </button>
      <button class="draw-mode-btn" onclick={startPolygon}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">
          <path d="M4 18L12 4l8 14H4z"/>
          <circle cx="4" cy="18" r="1.5" fill="currentColor"/><circle cx="12" cy="4" r="1.5" fill="currentColor"/><circle cx="20" cy="18" r="1.5" fill="currentColor"/>
        </svg>
        <span>FREIHAND</span>
      </button>
    </div>

  {:else if drawMode === 'circle'}
    {#if !circleCenter}
      <p class="draw-hint">Tippe auf die Karte für den Mittelpunkt</p>
    {:else}
      <div class="flex-col gap-sm" style="margin-top:12px;">
        <div class="flex-row space-between">
          <span class="section-label">RADIUS</span>
          <span class="radius-value">{circleRadius}M</span>
        </div>
        <input
          type="range"
          min="100"
          max="5000"
          step="50"
          bind:value={circleRadius}
          class="range-tactical"
        />
        <div class="draw-action-row">
          <button class="draw-action-btn draw-action-confirm" onclick={confirmArea} aria-label="Bestätigen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
          </button>
          <button class="draw-action-btn draw-action-cancel" onclick={cancelDraw} aria-label="Abbrechen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
          </button>
        </div>
      </div>
    {/if}

  {:else if drawMode === 'polygon'}
    <div class="flex-col gap-sm" style="margin-top:12px;">
      <p class="draw-hint">Tippe Punkte auf die Karte ({polygonPoints.length} gesetzt)</p>
      <div class="draw-action-row">
        {#if polygonPoints.length >= 3}
          <button class="draw-action-btn draw-action-confirm" onclick={confirmArea} aria-label="Bestätigen">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
          </button>
        {/if}
        {#if polygonPoints.length > 0}
          <button class="draw-action-btn draw-action-undo" onclick={undoLastPoint} aria-label="Rückgängig">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10h10a5 5 0 015 5v0a5 5 0 01-5 5H11"/><path d="M7 6l-4 4 4 4"/></svg>
          </button>
        {/if}
        <button class="draw-action-btn draw-action-cancel" onclick={cancelDraw} aria-label="Abbrechen">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .area-drawer {
    background: var(--bg-card);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
    border-radius: var(--radius-lg);
    border: 1px solid var(--border);
    padding: 20px;
  }

  .area-map-wrap {
    position: relative;
    border-radius: var(--radius);
    overflow: hidden;
    border: 1px solid var(--border);
  }

  .area-map {
    width: 100%;
    height: 50vh;
    min-height: 300px;
    max-height: 500px;
    opacity: 0;
    transition: opacity 0.3s;
  }

  .area-map-visible {
    opacity: 1;
  }

  .area-map-loading {
    position: absolute;
    inset: 0;
    z-index: 500;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    background: var(--bg-elevated);
  }

  .area-loading-spinner {
    width: 28px;
    height: 28px;
    border: 2.5px solid var(--border);
    border-top-color: var(--cyan);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .area-loading-spinner-sm {
    width: 16px;
    height: 16px;
    border: 2px solid rgba(255,255,255,0.15);
    border-top-color: var(--cyan);
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .area-loading-text {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-muted);
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  /* Locate button */
  .area-locate-btn {
    position: absolute;
    top: 10px;
    right: 10px;
    z-index: 500;
    width: 40px;
    height: 40px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg-glass);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    color: var(--cyan);
    cursor: pointer;
    transition: all 0.15s;
  }

  .area-locate-btn:active:not(:disabled) {
    background: rgba(0, 212, 255, 0.1);
    border-color: rgba(0, 212, 255, 0.3);
  }

  .area-locate-btn:disabled {
    opacity: 0.5;
  }

  /* My location dot on map */
  :global(.area-my-loc) {
    background: transparent !important;
    border: none !important;
  }

  :global(.area-loc-dot) {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--cyan);
    border: 2px solid white;
    box-shadow: 0 0 8px rgba(0, 212, 255, 0.5);
    z-index: 2;
  }

  :global(.area-loc-ring) {
    position: absolute;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1.5px solid var(--cyan);
    opacity: 0.4;
    animation: locPulse 2s ease-in-out infinite;
  }

  @keyframes locPulse {
    0%, 100% { transform: translate(-50%, -50%) scale(1); opacity: 0.4; }
    50% { transform: translate(-50%, -50%) scale(1.5); opacity: 0.15; }
  }

  /* Draw mode selection */
  .draw-mode-row {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }

  .draw-mode-btn {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 14px 12px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    color: var(--text-secondary);
    cursor: pointer;
    transition: all 0.15s;
  }

  .draw-mode-btn span {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 2px;
  }

  .draw-mode-btn:active {
    background: rgba(255, 45, 85, 0.1);
    border-color: rgba(255, 45, 85, 0.3);
    color: var(--hunter);
  }

  /* Draw action buttons (confirm, undo, cancel) */
  .draw-action-row {
    display: flex;
    gap: 8px;
    justify-content: center;
  }

  .draw-action-btn {
    width: 48px;
    height: 48px;
    padding: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    border: 2px solid var(--border);
    background: rgba(255, 255, 255, 0.04);
    cursor: pointer;
    transition: all 0.15s;
  }

  .draw-action-btn:active {
    transform: scale(0.9);
  }

  .draw-action-confirm {
    border-color: rgba(0, 229, 153, 0.4);
    color: var(--hunted);
    background: rgba(0, 229, 153, 0.08);
  }

  .draw-action-confirm:active {
    box-shadow: 0 0 16px rgba(0, 229, 153, 0.3);
  }

  .draw-action-cancel {
    border-color: rgba(255, 45, 85, 0.3);
    color: var(--hunter);
    background: rgba(255, 45, 85, 0.06);
  }

  .draw-action-cancel:active {
    box-shadow: 0 0 16px rgba(255, 45, 85, 0.3);
  }

  .draw-action-undo {
    border-color: rgba(0, 212, 255, 0.3);
    color: var(--cyan);
    background: rgba(0, 212, 255, 0.06);
  }

  .draw-action-undo:active {
    box-shadow: 0 0 16px rgba(0, 212, 255, 0.3);
  }

  .area-set-badge {
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 2px;
    color: var(--hunted);
    background: rgba(0, 229, 153, 0.1);
    border: 1px solid rgba(0, 229, 153, 0.3);
    padding: 2px 8px;
    border-radius: 4px;
  }

  .draw-hint {
    text-align: center;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 1px;
    color: var(--text-muted);
    margin-top: 12px;
  }

  .radius-value {
    font-family: var(--font-mono);
    font-size: 14px;
    font-weight: 800;
    color: var(--cyan);
    letter-spacing: 1px;
  }

  .range-tactical {
    width: 100%;
    accent-color: var(--hunter);
    height: 4px;
  }

  .section-label {
    font-family: var(--font-mono);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 3px;
    color: var(--text-muted);
    text-transform: uppercase;
  }
</style>
