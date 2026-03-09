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
  let drawMode = $state<'none' | 'circle' | 'polygon'>('none');
  let circleCenter = $state<{ lat: number; lng: number } | null>(null);
  let circleRadius = $state(500);
  let polygonPoints = $state<Array<{ lat: number; lng: number }>>([]);
  let previewLayer: any = null;
  let pointMarkers: any[] = [];
  let areaSet = $state(!!gameState?.play_area);

  onMount(async () => {
    L = await import('leaflet');

    // Default to user location or central Europe
    map = L.map(mapContainer, {
      zoomControl: true,
      attributionControl: false,
    }).setView([48.137, 11.576], 14);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
    }).addTo(map);

    // Try to center on user location
    navigator.geolocation?.getCurrentPosition(
      (pos) => map.setView([pos.coords.latitude, pos.coords.longitude], 15),
      () => {},
      { enableHighAccuracy: true, timeout: 5000 }
    );

    setTimeout(() => map.invalidateSize(), 100);
  });

  onDestroy(() => {
    map?.remove();
  });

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
      color: '#e94560',
      weight: 2,
      fillColor: '#e94560',
      fillOpacity: 0.15,
      dashArray: '8, 4',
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

    // Draw point markers
    for (const pt of polygonPoints) {
      const m = L.circleMarker([pt.lat, pt.lng], {
        radius: 6,
        color: '#e94560',
        fillColor: '#e94560',
        fillOpacity: 1,
      }).addTo(map);
      pointMarkers.push(m);
    }

    if (polygonPoints.length >= 3) {
      const latlngs = polygonPoints.map(p => [p.lat, p.lng]);
      previewLayer = L.polygon(latlngs, {
        color: '#e94560',
        weight: 2,
        fillColor: '#e94560',
        fillOpacity: 0.15,
        dashArray: '8, 4',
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
      dispatch('areaSet', {
        type: 'circle',
        center: circleCenter,
        radius_m: circleRadius,
      });
      areaSet = true;
    } else if (drawMode === 'polygon' && polygonPoints.length >= 3) {
      dispatch('areaSet', {
        type: 'polygon',
        coordinates: polygonPoints,
      });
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

<div class="card flex-col gap-md">
  <h2>Spielfeld {areaSet ? '✓' : ''}</h2>

  <div bind:this={mapContainer} style="width:100%;height:250px;border-radius:8px;overflow:hidden;"></div>

  {#if drawMode === 'none'}
    <div class="flex-row gap-sm">
      <button class="btn-secondary" style="flex:1;" onclick={startCircle}>
        Kreis zeichnen
      </button>
      <button class="btn-secondary" style="flex:1;" onclick={startPolygon}>
        Freihand zeichnen
      </button>
    </div>

  {:else if drawMode === 'circle'}
    {#if !circleCenter}
      <p class="text-muted" style="text-align:center;">Tippe auf die Karte für den Mittelpunkt</p>
    {:else}
      <div class="flex-col gap-sm">
        <label class="text-muted" style="font-size:13px;">Radius: {circleRadius}m</label>
        <input
          type="range"
          min="100"
          max="5000"
          step="50"
          bind:value={circleRadius}
          style="width:100%;accent-color:var(--accent);"
        />
        <div class="flex-row gap-sm">
          <button class="btn-green" style="flex:1;" onclick={confirmArea}>Bestätigen</button>
          <button class="btn-secondary" onclick={cancelDraw}>Abbrechen</button>
        </div>
      </div>
    {/if}

  {:else if drawMode === 'polygon'}
    <div class="flex-col gap-sm">
      <p class="text-muted" style="text-align:center;">
        Tippe Punkte auf die Karte ({polygonPoints.length} gesetzt)
      </p>
      <div class="flex-row gap-sm">
        {#if polygonPoints.length >= 3}
          <button class="btn-green" style="flex:1;" onclick={confirmArea}>Bestätigen</button>
        {/if}
        {#if polygonPoints.length > 0}
          <button class="btn-secondary" onclick={undoLastPoint}>Rückgängig</button>
        {/if}
        <button class="btn-secondary" onclick={cancelDraw}>Abbrechen</button>
      </div>
    </div>
  {/if}
</div>
