<script lang="ts">
  import type { PhotoEntry } from '$lib/stores/game';

  interface Props {
    photos: PhotoEntry[];
  }

  let { photos }: Props = $props();

  let expanded = $state(false);
  let selectedPhoto = $state<PhotoEntry | null>(null);
</script>

{#if photos.length > 0}
  <div>
    <button
      class="btn-secondary btn-full"
      onclick={() => expanded = !expanded}
      style="padding:10px;font-size:14px;"
    >
      📸 Fotos ({photos.length}) {expanded ? '▼' : '▲'}
    </button>

    {#if expanded}
      <div style="display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-top:8px;max-height:200px;overflow-y:auto;">
        {#each photos as photo}
          <button
            style="padding:0;border-radius:4px;overflow:hidden;aspect-ratio:1;background:var(--bg);border:none;"
            onclick={() => selectedPhoto = photo}
          >
            <img
              src={photo.thumb_url}
              alt="Foto Runde {photo.round_number}"
              style="width:100%;height:100%;object-fit:cover;"
            />
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<!-- Fullscreen photo viewer -->
{#if selectedPhoto}
  <div
    style="position:fixed;inset:0;background:rgba(0,0,0,0.95);z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;"
    role="dialog"
  >
    <button
      style="position:absolute;top:16px;right:16px;background:none;color:white;font-size:24px;padding:8px;"
      onclick={() => selectedPhoto = null}
    >
      ✕
    </button>
    <div style="font-size:14px;color:var(--text-muted);margin-bottom:8px;">
      {selectedPhoto.player_name} — Runde {selectedPhoto.round_number}
    </div>
    <img
      src={selectedPhoto.full_url}
      alt="Foto"
      style="max-width:100%;max-height:80vh;border-radius:8px;"
    />
  </div>
{/if}
