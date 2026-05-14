<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import type { GameState, Role } from '$lib/stores/game';

  interface Props {
    myPosition: { lat: number; lng: number } | null;
    showStartPosition: boolean;
    startPosition?: { lat: number; lng: number } | null;
    gameState: GameState | null;
    role: Role | null;
    revealedPositions?: any[];
    pingPositions?: any[];
    teammates?: Record<string, { lat: number; lng: number; display_name: string; role: string }>;
    // Shrinking zone: authoritative current zone (overrides play_area when set)
    zoneOverride?: any;
    zoneShrinking?: boolean;
  }

  let { myPosition, showStartPosition, startPosition = null, gameState, role, revealedPositions = [], pingPositions = [], teammates = {}, zoneOverride = null, zoneShrinking = false }: Props = $props();

  let mapContainer: HTMLDivElement;
  let map = $state<any>(null);
  let L = $state<any>(null);
  let myMarker: any = null;
  let myPulseCircle: any = null;
  let headingConeMarker: any = null;
  let deviceHeading: number | null = $state(null);
  let startCircleLayer: any = null;
  let startMarker: any = null;
  let areaLayer: any = null;
  let areaGlowLayer: any = null;
  let areaMaskLayer: any = null;
  let revealMarkers: any[] = [];
  let pingMarkers: any[] = [];
  let pingRadarLayers: any[] = [];
  let teammateMarkers: Record<string, any> = {};
  let initialViewSet = false;

  function bearingBetween(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
    const dLng = (to.lng - from.lng) * Math.PI / 180;
    const lat1 = from.lat * Math.PI / 180;
    const lat2 = to.lat * Math.PI / 180;
    const y = Math.sin(dLng) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    return ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;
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

  let distance = $derived(
    myPosition && startPosition ? Math.round(distanceBetween(myPosition, startPosition)) : null
  );

  let bearing = $derived(
    myPosition && startPosition ? bearingBetween(myPosition, startPosition) : null
  );

  const roleColor = $derived(role === 'hunter' ? '#ff2d55' : '#00e599');
  const roleGlow = $derived(role === 'hunter' ? 'rgba(255,45,85,0.5)' : 'rgba(0,229,153,0.5)');

  // Device heading listener — separate handlers for absolute vs iOS
  let usingAbsoluteOrientation = false;

  function onAbsoluteOrientation(e: any) {
    if (e.alpha != null) {
      deviceHeading = (360 - e.alpha) % 360;
    }
  }

  function onDeviceOrientation(e: DeviceOrientationEvent) {
    // Skip if we're already getting absolute values from the other listener
    if (usingAbsoluteOrientation) return;
    // iOS: webkitCompassHeading is absolute compass heading
    if ((e as any).webkitCompassHeading != null) {
      deviceHeading = (e as any).webkitCompassHeading;
    } else if (e.alpha != null) {
      deviceHeading = (360 - e.alpha) % 360;
    }
  }

  let orientationCleanup: (() => void) | null = null;

  async function initDeviceOrientation() {
    // iOS 13+ requires permission request
    const DOE = DeviceOrientationEvent as any;
    if (typeof DOE.requestPermission === 'function') {
      try {
        const perm = await DOE.requestPermission();
        if (perm !== 'granted') return;
      } catch { return; }
    }

    // Android Chrome: deviceorientationabsolute gives compass-relative values
    if ('ondeviceorientationabsolute' in window) {
      usingAbsoluteOrientation = true;
      window.addEventListener('deviceorientationabsolute', onAbsoluteOrientation, true);
      orientationCleanup = () => window.removeEventListener('deviceorientationabsolute', onAbsoluteOrientation, true);
    } else {
      // iOS + fallback
      window.addEventListener('deviceorientation', onDeviceOrientation, true);
      orientationCleanup = () => window.removeEventListener('deviceorientation', onDeviceOrientation, true);
    }
  }

  onMount(async () => {
    const leaflet = await import('leaflet');
    L = leaflet;

    const initPos = myPosition ?? startPosition ?? { lat: 47.5, lng: 14.5 };
    const initZoom = myPosition || startPosition ? 16 : 6;

    map = leaflet.map(mapContainer, {
      zoomControl: false,
      attributionControl: false,
    }).setView([initPos.lat, initPos.lng], initZoom);

    leaflet.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    setTimeout(() => map?.invalidateSize(), 100);
    setTimeout(() => map?.invalidateSize(), 500);

    initDeviceOrientation();
  });

  onDestroy(() => {
    orientationCleanup?.();
    map?.remove();
  });

  // My position marker — tactical dot with pulse ring
  $effect(() => {
    if (!map || !L || !myPosition) return;

    const icon = L.divIcon({
      className: 'marker-me',
      html: `<div class="tac-marker" style="--c:${roleColor};--g:${roleGlow}">
        <div class="tac-marker-dot"></div>
        <div class="tac-marker-ring"></div>
      </div>`,
      iconSize: [40, 40],
      iconAnchor: [20, 20],
    });

    if (myMarker) {
      myMarker.setLatLng([myPosition.lat, myPosition.lng]);
    } else {
      myMarker = L.marker([myPosition.lat, myPosition.lng], { icon, zIndexOffset: 1000 }).addTo(map);
      if (!initialViewSet) {
        if (showStartPosition && startPosition) {
          const bounds = L.latLngBounds([
            [myPosition.lat, myPosition.lng],
            [startPosition.lat, startPosition.lng],
          ]);
          map.fitBounds(bounds, { padding: [60, 60], maxZoom: 17 });
        } else {
          map.setView([myPosition.lat, myPosition.lng], 16);
        }
        initialViewSet = true;
      }
    }
  });

  // Heading cone overlay on my marker
  $effect(() => {
    if (!map || !L || !myPosition || deviceHeading === null) {
      if (headingConeMarker) { map?.removeLayer(headingConeMarker); headingConeMarker = null; }
      return;
    }

    const deg = deviceHeading;
    const coneHtml = `<div class="heading-cone-wrap" style="transform:rotate(${deg}deg)">
      <svg width="120" height="120" viewBox="0 0 120 120">
        <defs>
          <radialGradient id="cone-fade" cx="50%" cy="100%" r="100%" fx="50%" fy="100%">
            <stop offset="0%" stop-color="${roleColor}" stop-opacity="0.35"/>
            <stop offset="100%" stop-color="${roleColor}" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <path d="M60 120 L20 10 A50 50 0 0 1 100 10 Z" fill="url(#cone-fade)"/>
      </svg>
    </div>`;

    if (headingConeMarker) {
      headingConeMarker.setLatLng([myPosition.lat, myPosition.lng]);
      const el = headingConeMarker.getElement();
      if (el) {
        const wrap = el.querySelector('.heading-cone-wrap') as HTMLElement;
        if (wrap) wrap.style.transform = `rotate(${deg}deg)`;
      }
    } else {
      const icon = L.divIcon({
        className: 'marker-heading-cone',
        html: coneHtml,
        iconSize: [120, 120],
        iconAnchor: [60, 120],
      });
      headingConeMarker = L.marker([myPosition.lat, myPosition.lng], { icon, zIndexOffset: 999, interactive: false }).addTo(map);
    }
  });

  // Start position marker
  $effect(() => {
    if (!map || !L || !showStartPosition) return;

    if (startCircleLayer) { map.removeLayer(startCircleLayer); startCircleLayer = null; }
    if (startMarker) { map.removeLayer(startMarker); startMarker = null; }

    if (!startPosition) return;

    startCircleLayer = L.circle([startPosition.lat, startPosition.lng], {
      radius: 30,
      color: '#00d4ff',
      weight: 1,
      fillColor: '#00d4ff',
      fillOpacity: 0.08,
      className: 'zone-circle-start',
    }).addTo(map);

    const icon = L.divIcon({
      className: 'marker-start',
      html: `<div class="tac-marker" style="--c:#00d4ff;--g:rgba(0,212,255,0.5)">
        <div class="tac-marker-dot" style="width:10px;height:10px;"></div>
        <div class="tac-marker-ring" style="width:24px;height:24px;"></div>
      </div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
    });
    startMarker = L.marker([startPosition.lat, startPosition.lng], { icon })
      .addTo(map)
      .bindTooltip('STARTPUNKT', { permanent: true, direction: 'top', offset: [0, -18] });

    if (!initialViewSet && !myPosition) {
      map.setView([startPosition.lat, startPosition.lng], 16);
      initialViewSet = true;
    }
  });

  // Play area — tactical zone border with glow. Renders the shrinking current
  // zone (zoneOverride) when available, otherwise the static play_area.
  $effect(() => {
    const rawArea = zoneOverride ?? gameState?.play_area;
    if (!map || !L || !rawArea) return;

    if (areaLayer) map.removeLayer(areaLayer);
    if (areaGlowLayer) map.removeLayer(areaGlowLayer);
    if (areaMaskLayer) map.removeLayer(areaMaskLayer);

    try {
      const area = typeof rawArea === 'string' ? JSON.parse(rawArea) : rawArea;

      if (area?.type === 'Polygon' && area.coordinates) {
        const latlngs = area.coordinates[0].map((c: number[]) => [c[1], c[0]]);

        // Darkened mask outside the play area (inverted polygon)
        const worldBounds: [number, number][] = [
          [-90, -180], [-90, 180], [90, 180], [90, -180], [-90, -180],
        ];
        areaMaskLayer = L.polygon([worldBounds, latlngs], {
          color: 'transparent',
          weight: 0,
          fillColor: '#000000',
          fillOpacity: 0.45,
          interactive: false,
        }).addTo(map);

        // Outer glow layer — pulses harder while the zone is actively shrinking
        areaGlowLayer = L.polygon(latlngs, {
          color: '#ff2d55',
          weight: 10,
          fillColor: 'transparent',
          fillOpacity: 0,
          opacity: zoneShrinking ? 0.3 : 0.12,
          className: zoneShrinking ? 'zone-glow zone-shrinking' : 'zone-glow',
        }).addTo(map);

        // Main zone border
        areaLayer = L.polygon(latlngs, {
          color: '#ff2d55',
          weight: 2.5,
          fillColor: 'transparent',
          fillOpacity: 0,
          dashArray: '8, 6',
          className: zoneShrinking ? 'zone-border zone-shrinking' : 'zone-border',
        }).addTo(map);

        // Only fit to the original play_area, never to a shrinking override
        if (!initialViewSet && !zoneOverride) {
          map.fitBounds(areaLayer.getBounds(), { padding: [20, 20] });
          initialViewSet = true;
        }
      }
    } catch { /* ignore invalid area */ }
  });

  // Revealed positions — glitch markers
  $effect(() => {
    if (!map || !L) return;

    revealMarkers.forEach(m => map.removeLayer(m));
    revealMarkers = [];

    if (revealedPositions.length === 0) return;

    for (const pos of revealedPositions) {
      const icon = L.divIcon({
        className: 'marker-reveal',
        html: `<div class="reveal-ping">
          <div class="reveal-ping-dot"></div>
          <div class="reveal-ping-ring"></div>
          <div class="reveal-ping-ring reveal-ping-ring-2"></div>
        </div>`,
        iconSize: [48, 48],
        iconAnchor: [24, 24],
      });
      const m = L.marker([pos.lat, pos.lng], { icon })
        .addTo(map)
        .bindTooltip(pos.player_name?.toUpperCase() ?? 'UNBEKANNT', { permanent: true, direction: 'top', offset: [0, -28] });
      revealMarkers.push(m);
    }
  });

  // Teammate markers (same-role players)
  $effect(() => {
    if (!map || !L) return;

    const ids = new Set(Object.keys(teammates));

    // Remove markers for teammates no longer present
    for (const id of Object.keys(teammateMarkers)) {
      if (!ids.has(id)) {
        map.removeLayer(teammateMarkers[id]);
        delete teammateMarkers[id];
      }
    }

    // Add/update teammate markers
    for (const [id, tm] of Object.entries(teammates)) {
      const color = tm.role === 'hunter' ? '#ff2d55' : '#00e599';
      const glow = tm.role === 'hunter' ? 'rgba(255,45,85,0.3)' : 'rgba(0,229,153,0.3)';

      if (teammateMarkers[id]) {
        teammateMarkers[id].setLatLng([tm.lat, tm.lng]);
      } else {
        const icon = L.divIcon({
          className: 'marker-teammate',
          html: `<div class="tac-marker" style="--c:${color};--g:${glow}">
            <div class="tac-marker-dot" style="width:10px;height:10px;opacity:0.7;"></div>
          </div>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        teammateMarkers[id] = L.marker([tm.lat, tm.lng], { icon, zIndexOffset: 500 })
          .addTo(map)
          .bindTooltip(tm.display_name?.toUpperCase() || '?', {
            permanent: false,
            direction: 'top',
            offset: [0, -14],
          });
      }
    }
  });

  // Ping positions — radar sweep animation
  $effect(() => {
    if (!map || !L) return;

    pingMarkers.forEach(m => map.removeLayer(m));
    pingMarkers = [];
    pingRadarLayers.forEach(l => map.removeLayer(l));
    pingRadarLayers = [];

    if (pingPositions.length === 0) return;

    for (const pos of pingPositions) {
      const isHunter = pos.role === 'hunter';
      const color = isHunter ? '#ff2d55' : '#00e599';
      const glow = isHunter ? 'rgba(255,45,85,0.5)' : 'rgba(0,229,153,0.5)';

      // Radar sweep ring
      const radarIcon = L.divIcon({
        className: 'marker-radar',
        html: `<div class="radar-sweep" style="--c:${color}"></div>`,
        iconSize: [120, 120],
        iconAnchor: [60, 60],
      });
      const radar = L.marker([pos.lat, pos.lng], { icon: radarIcon, interactive: false }).addTo(map);
      pingRadarLayers.push(radar);

      // Position dot
      const icon = L.divIcon({
        className: 'marker-ping',
        html: `<div class="tac-marker" style="--c:${color};--g:${glow}">
          <div class="tac-marker-dot" style="width:14px;height:14px;"></div>
          <div class="tac-marker-ring" style="width:32px;height:32px;"></div>
        </div>`,
        iconSize: [36, 36],
        iconAnchor: [18, 18],
      });
      const m = L.marker([pos.lat, pos.lng], { icon, zIndexOffset: 500 })
        .addTo(map)
        .bindTooltip(pos.display_name?.toUpperCase() ?? '', { permanent: true, direction: 'top', offset: [0, -22] });
      pingMarkers.push(m);
    }
  });
</script>

<div class="map-wrapper tactical-map">
  <div bind:this={mapContainer} class="map-container"></div>

  <!-- Grid overlay for tactical feel -->
  <div class="map-grid-overlay"></div>

  {#if showStartPosition && bearing !== null && distance !== null}
    <div class="direction-hud">
      <div class="direction-arrow-wrap" style="transform:rotate({bearing}deg);">
        <svg width="36" height="36" viewBox="0 0 36 36">
          <path d="M18 2 L26 22 L18 17 L10 22 Z" fill="#00d4ff" opacity="0.9"/>
        </svg>
      </div>
      <div class="direction-dist">{distance}<span class="direction-unit">m</span></div>
    </div>
  {/if}
</div>

<style>
  .map-wrapper {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 250px;
    overflow: hidden;
  }

  .map-container {
    width: 100%;
    height: 100%;
  }

  /* Subtle grid overlay */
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

  /* Direction HUD */
  .direction-hud {
    position: absolute;
    top: 12px;
    right: 12px;
    z-index: 1000;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    background: rgba(10, 10, 15, 0.8);
    backdrop-filter: blur(12px);
    border: 1px solid rgba(0, 212, 255, 0.2);
    border-radius: 12px;
    padding: 10px 14px;
    pointer-events: none;
  }

  .direction-arrow-wrap {
    transition: transform 0.3s ease;
    filter: drop-shadow(0 0 8px rgba(0, 212, 255, 0.5));
  }

  .direction-dist {
    font-family: var(--font-mono);
    font-size: 20px;
    font-weight: 800;
    color: #00d4ff;
    font-variant-numeric: tabular-nums;
  }

  .direction-unit {
    font-size: 12px;
    font-weight: 600;
    opacity: 0.5;
    margin-left: 1px;
  }

  /* Marker classes */
  :global(.marker-me),
  :global(.marker-start),
  :global(.marker-reveal),
  :global(.marker-ping),
  :global(.marker-radar),
  :global(.marker-teammate),
  :global(.marker-heading-cone) {
    background: transparent !important;
    border: none !important;
  }

  :global(.heading-cone-wrap) {
    width: 120px;
    height: 120px;
    transition: transform 0.15s ease-out;
    transform-origin: 50% 100%;
  }

  /* Tactical marker dot + ring */
  :global(.tac-marker) {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  :global(.tac-marker-dot) {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--c);
    border: 2px solid rgba(255, 255, 255, 0.9);
    box-shadow: 0 0 12px var(--g), 0 0 4px var(--g);
    z-index: 2;
  }

  :global(.tac-marker-ring) {
    position: absolute;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: 1.5px solid var(--c);
    opacity: 0.4;
    animation: markerPulse 2s ease-in-out infinite;
  }

  /* Reveal ping animation */
  :global(.reveal-ping) {
    position: relative;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  :global(.reveal-ping-dot) {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #ffb800;
    border: 2px solid white;
    box-shadow: 0 0 16px rgba(255, 184, 0, 0.6);
    z-index: 2;
  }

  :global(.reveal-ping-ring) {
    position: absolute;
    width: 40px;
    height: 40px;
    border-radius: 50%;
    border: 2px solid #ffb800;
    animation: revealExpand 1.5s ease-out infinite;
  }

  :global(.reveal-ping-ring-2) {
    animation-delay: 0.5s;
  }

  /* Radar sweep */
  :global(.radar-sweep) {
    width: 120px;
    height: 120px;
    border-radius: 50%;
    border: 2px solid var(--c);
    animation: radarSweep 1.5s ease-out infinite;
    opacity: 0;
  }

  /* Zone border animation */
  :global(.zone-border) {
    animation: borderPulse 3s ease-in-out infinite;
  }

  :global(.zone-glow) {
    animation: borderPulse 3s ease-in-out infinite;
    filter: blur(4px);
  }

  /* Zone actively shrinking — faster, more urgent pulse */
  :global(.zone-shrinking) {
    animation: borderPulse 0.8s ease-in-out infinite;
  }

  @keyframes markerPulse {
    0%, 100% { transform: scale(1); opacity: 0.4; }
    50% { transform: scale(1.4); opacity: 0.15; }
  }

  @keyframes revealExpand {
    0% { transform: scale(0.3); opacity: 0.8; }
    100% { transform: scale(1.5); opacity: 0; }
  }

  @keyframes -global-radarSweep {
    0% { transform: scale(0); opacity: 0.8; }
    100% { transform: scale(1); opacity: 0; }
  }

  @keyframes -global-pulse {
    from { transform: scale(1); opacity: 1; }
    to { transform: scale(1.3); opacity: 0.6; }
  }

  @keyframes -global-borderPulse {
    0%, 100% { opacity: 0.4; }
    50% { opacity: 0.9; }
  }
</style>
