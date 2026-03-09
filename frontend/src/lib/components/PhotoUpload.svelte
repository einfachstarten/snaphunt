<script lang="ts">
  import { api } from '$lib/api';
  import { showToast } from '$lib/stores/game';

  interface Props {
    deadline: string;
    onUploaded: () => void;
  }

  let { deadline, onUploaded }: Props = $props();

  let uploading = $state(false);
  let uploaded = $state(false);
  let remaining = $state(0);
  let fileInput: HTMLInputElement;

  // Countdown timer
  $effect(() => {
    const interval = setInterval(() => {
      const diff = new Date(deadline).getTime() - Date.now();
      remaining = Math.max(0, Math.ceil(diff / 1000));
      if (remaining <= 0) {
        uploaded = false; // Reset for next round
      }
    }, 200);
    return () => clearInterval(interval);
  });

  async function handleCapture() {
    fileInput.click();
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;

    uploading = true;
    try {
      await api.uploadPhoto(file);
      uploaded = true;
      showToast('Foto hochgeladen!');
      onUploaded();
    } catch (err: any) {
      showToast(err.message);
    }
    uploading = false;
    input.value = '';
  }
</script>

{#if remaining > 0 && !uploaded}
  <div style="display:flex;align-items:center;gap:12px;">
    <button
      class="btn-green"
      style="flex:1;display:flex;align-items:center;justify-content:center;gap:8px;"
      onclick={handleCapture}
      disabled={uploading}
    >
      {#if uploading}
        Lade hoch...
      {:else}
        📸 Foto machen
      {/if}
    </button>
    <div style="text-align:center;min-width:50px;">
      <div style="font-size:20px;font-weight:800;color:{remaining <= 10 ? 'var(--accent)' : 'var(--text)'};">
        {remaining}s
      </div>
    </div>
  </div>
{:else if uploaded}
  <div style="text-align:center;padding:8px;color:var(--green);font-weight:600;">
    ✓ Foto geschickt
  </div>
{/if}

<input
  bind:this={fileInput}
  type="file"
  accept="image/*"
  capture="environment"
  onchange={handleFileChange}
  style="display:none;"
/>
