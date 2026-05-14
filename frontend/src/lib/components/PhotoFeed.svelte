<script lang="ts">
  import type { PhotoEntry } from '$lib/stores/game';

  interface Props {
    photos: PhotoEntry[];
  }

  let { photos }: Props = $props();

  let selectedPhoto = $state<PhotoEntry | null>(null);

  // Pinch-to-zoom state
  let scale = $state(1);
  let translateX = $state(0);
  let translateY = $state(0);
  let lastPinchDist = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;
  let isDragging = false;

  // Portal: render viewer at document.body to escape stacking context (backdrop-filter)
  let viewerEl = $state<HTMLDivElement | null>(null);

  $effect(() => {
    if (viewerEl) {
      document.body.appendChild(viewerEl);
      return () => {
        viewerEl?.parentNode?.removeChild(viewerEl);
      };
    }
  });

  function resetZoom() {
    scale = 1;
    translateX = 0;
    translateY = 0;
  }

  function openPhoto(photo: PhotoEntry) {
    selectedPhoto = photo;
    resetZoom();
  }

  function closePhoto() {
    selectedPhoto = null;
    resetZoom();
  }

  function handleTouchStart(e: TouchEvent) {
    if (e.touches.length === 2) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      lastPinchDist = Math.sqrt(dx * dx + dy * dy);
    } else if (e.touches.length === 1 && scale > 1) {
      isDragging = true;
      lastTouchX = e.touches[0].clientX;
      lastTouchY = e.touches[0].clientY;
    }
  }

  function handleTouchMove(e: TouchEvent) {
    if (e.touches.length === 2) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (lastPinchDist > 0) {
        const delta = dist / lastPinchDist;
        scale = Math.max(1, Math.min(5, scale * delta));
        if (scale === 1) { translateX = 0; translateY = 0; }
      }
      lastPinchDist = dist;
    } else if (e.touches.length === 1 && isDragging && scale > 1) {
      e.preventDefault();
      const dx = e.touches[0].clientX - lastTouchX;
      const dy = e.touches[0].clientY - lastTouchY;
      translateX += dx;
      translateY += dy;
      lastTouchX = e.touches[0].clientX;
      lastTouchY = e.touches[0].clientY;
    }
  }

  function handleTouchEnd(e: TouchEvent) {
    if (e.touches.length < 2) lastPinchDist = 0;
    if (e.touches.length === 0) isDragging = false;
  }

  function handleDblClick() {
    if (scale > 1) resetZoom();
    else scale = 2.5;
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    scale = Math.max(1, Math.min(5, scale * delta));
    if (scale === 1) { translateX = 0; translateY = 0; }
  }

  function handleViewerTap(e: MouseEvent) {
    if (scale > 1) return;
    const target = e.target as HTMLElement;
    if (target.closest('.pf-viewer-header')) return;
    closePhoto();
  }
</script>

{#if photos.length > 0}
  <div class="feed-strip" role="list">
    {#each photos as photo}
      <button
        class="strip-thumb"
        onclick={() => openPhoto(photo)}
        role="listitem"
        aria-label="Foto Runde {photo.round_number} von {photo.player_name}"
      >
        <img
          src={photo.thumb_url}
          alt="R{photo.round_number}"
          loading="lazy"
        />
        <span class="strip-badge">R{photo.round_number}</span>
      </button>
    {/each}
  </div>
{/if}

<!-- Fullscreen Viewer — portaled to document.body to escape backdrop-filter stacking context -->
{#if selectedPhoto}
  <div bind:this={viewerEl} class="pf-portal">
    <div
      class="pf-viewer"
      role="dialog"
      tabindex="-1"
      onclick={handleViewerTap}
      ontouchstart={handleTouchStart}
      ontouchmove={handleTouchMove}
      ontouchend={handleTouchEnd}
      onwheel={handleWheel}
    >
      <div class="pf-viewer-header">
        <div class="pf-viewer-meta">
          <span class="pf-viewer-name">{selectedPhoto.player_name?.toUpperCase()}</span>
          <span class="pf-viewer-round">RUNDE {selectedPhoto.round_number}</span>
        </div>
        <button class="pf-viewer-close" onclick={closePhoto} aria-label="Close">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <path d="M18 6L6 18M6 6l12 12"/>
          </svg>
        </button>
      </div>

      <div
        class="pf-viewer-img-wrap"
        ondblclick={handleDblClick}
        role="img"
        aria-label="Photo zoom area"
      >
        <img
          src={selectedPhoto.full_url}
          alt="Captured location"
          class="pf-viewer-img"
          style="transform:scale({scale}) translate({translateX / scale}px, {translateY / scale}px);transition:{scale === 1 ? 'transform 0.2s' : 'none'};"
          draggable="false"
        />
      </div>

      {#if scale > 1}
        <div class="pf-viewer-zoom">{Math.round(scale * 100)}%</div>
      {/if}

      {#if scale === 1}
        <div class="pf-viewer-hint">Tippen zum Schließen</div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .feed-strip {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    overflow-y: hidden;
    padding: 6px 0;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }

  .feed-strip::-webkit-scrollbar {
    display: none;
  }

  .strip-thumb {
    position: relative;
    flex-shrink: 0;
    width: 56px;
    height: 56px;
    padding: 0;
    border: 2px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
    background: var(--bg-elevated);
    cursor: pointer;
    transition: border-color 0.15s;
  }

  .strip-thumb:active {
    border-color: var(--cyan);
  }

  .strip-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .strip-badge {
    position: absolute;
    bottom: 1px;
    right: 2px;
    font-family: var(--font-mono);
    font-size: 8px;
    font-weight: 800;
    color: rgba(255, 255, 255, 0.85);
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
    pointer-events: none;
  }
</style>

<!-- Global styles for the portaled viewer (outside Svelte scoping) -->
<svelte:head>
  <style>
    .pf-portal {
      display: contents;
    }

    .pf-viewer {
      position: fixed;
      inset: 0;
      background: rgba(10, 10, 15, 0.97);
      z-index: 9999;
      display: flex;
      flex-direction: column;
      touch-action: none;
      animation: pf-modalIn 0.2s ease;
    }

    .pf-viewer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 16px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }

    .pf-viewer-meta {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .pf-viewer-name {
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 1px;
      color: var(--text, #e0e0e0);
    }

    .pf-viewer-round {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 2px;
      color: var(--text-muted, #666);
    }

    .pf-viewer-close {
      background: none;
      border: none;
      color: var(--text-secondary, #999);
      padding: 8px;
      cursor: pointer;
      border-radius: 8px;
    }

    .pf-viewer-close:active {
      background: rgba(255, 255, 255, 0.05);
    }

    .pf-viewer-img-wrap {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      min-height: 0;
    }

    .pf-viewer-img {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }

    .pf-viewer-zoom {
      position: absolute;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 700;
      color: var(--text-muted, #666);
      background: rgba(10, 10, 15, 0.8);
      padding: 4px 10px;
      border-radius: 20px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      pointer-events: none;
    }

    .pf-viewer-hint {
      position: absolute;
      bottom: 20px;
      left: 50%;
      transform: translateX(-50%);
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 600;
      letter-spacing: 1px;
      color: var(--text-muted, #666);
      opacity: 0.5;
      pointer-events: none;
    }

    @keyframes pf-modalIn {
      from { opacity: 0; }
      to { opacity: 1; }
    }
  </style>
</svelte:head>
