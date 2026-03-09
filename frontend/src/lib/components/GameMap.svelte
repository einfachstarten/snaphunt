<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import type { GameState, Role } from '$lib/stores/game';

  interface Props {
    myPosition: { lat: number; lng: number } | null;
    showStartPosition: boolean;
    gameState: GameState | null;
    role: Role | null;
    revealedPositions?: any[];
    pingPositions?: any[];
  }

  let { myPosition, showStartPosition, gameState, role, revealedPositions = [], pingPositions = [] }: Props = $props();

  let mapContainer: HTMLDivElement;
  let map: any;
  let myMarker: any;
  let startMarker: any;
  let areaLayer: any;
  let revealMarkers: any[] = [];
  let pingMarkers: any[] = [];
  let L: any;

  onMount(async () => {
    L = await import('leaflet');

    map = L.map(mapContainer, {
      zoomControl: false,
      attributionControl: false,
    }).setView([48.137, 11.576], 15);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    // Force resize after mount
    setTimeout(() => map.invalidateSize(), 100);
  });

  onDestroy(() => {
    map?.remove();
  });

  // My position marker
  $effect(() => {
    if (!map || !L || !myPosition) return;

    const icon = L.divIcon({
      className: 'my-marker',
      html: `<div style="width:20px;height:20px;background:${role === 'hunter' ? '#e94560' : '#4ecca3'};border:3px solid white;border-radius:50%;box-shadow:0 0 10px rgba(0,0,0,0.5);"></div>`,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    });

    if (myMarker) {
      myMarker.setLatLng([myPosition.lat, myPosition.lng]);
    } else {
      myMarker = L.marker([myPosition.lat, myPosition.lng], { icon }).addTo(map);
      map.setView([myPosition.lat, myPosition.lng], 16);
    }
  });

  // Start position marker
  $effect(() => {
    if (!map || !L || !showStartPosition) return;

    // Get start position from API data (stored in player)
    // This will be set via the player endpoint
    // For now just show a placeholder if we have game area
  });

  // Play area polygon
  $effect(() => {
    if (!map || !L || !gameState?.play_area) return;

    if (areaLayer) map.removeLayer(areaLayer);

    try {
      const area = typeof gameState.play_area === 'string'
        ? JSON.parse(gameState.play_area)
        : gameState.play_area;

      if (area?.type === 'Polygon' && area.coordinates) {
        const latlngs = area.coordinates[0].map((c: number[]) => [c[1], c[0]]);
        areaLayer = L.polygon(latlngs, {
          color: '#e94560',
          weight: 2,
          fillColor: '#e94560',
          fillOpacity: 0.1,
          dashArray: '8, 4',
        }).addTo(map);

        map.fitBounds(areaLayer.getBounds(), { padding: [20, 20] });
      }
    } catch { /* ignore invalid area */ }
  });

  // Revealed positions (photo miss penalty)
  $effect(() => {
    if (!map || !L) return;

    // Clear old
    revealMarkers.forEach(m => map.removeLayer(m));
    revealMarkers = [];

    if (revealedPositions.length === 0) return;

    for (const pos of revealedPositions) {
      const icon = L.divIcon({
        className: 'reveal-marker',
        html: `<div style="width:16px;height:16px;background:#ffd93d;border:2px solid #e94560;border-radius:50%;animation:pulse 0.5s ease infinite alternate;"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8],
      });
      const m = L.marker([pos.lat, pos.lng], { icon })
        .addTo(map)
        .bindTooltip(pos.player_name, { permanent: true, direction: 'top', offset: [0, -12] });
      revealMarkers.push(m);
    }
  });

  // Ping positions
  $effect(() => {
    if (!map || !L) return;

    pingMarkers.forEach(m => map.removeLayer(m));
    pingMarkers = [];

    if (pingPositions.length === 0) return;

    for (const pos of pingPositions) {
      const color = pos.role === 'hunter' ? '#e94560' : '#4ecca3';
      const icon = L.divIcon({
        className: 'ping-marker',
        html: `<div style="width:24px;height:24px;background:${color};border:3px solid white;border-radius:50%;box-shadow:0 0 20px ${color};animation:pulse 0.5s ease infinite alternate;"></div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      const m = L.marker([pos.lat, pos.lng], { icon })
        .addTo(map)
        .bindTooltip(pos.display_name, { permanent: true, direction: 'top', offset: [0, -16] });
      pingMarkers.push(m);
    }
  });
</script>

<div bind:this={mapContainer} style="width:100%;height:100%;min-height:250px;"></div>

<style>
  :global(.my-marker), :global(.reveal-marker), :global(.ping-marker) {
    background: transparent !important;
    border: none !important;
  }

  @keyframes -global-pulse {
    from { transform: scale(1); opacity: 1; }
    to { transform: scale(1.3); opacity: 0.7; }
  }
</style>
