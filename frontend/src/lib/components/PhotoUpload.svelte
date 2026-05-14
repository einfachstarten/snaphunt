<script lang="ts">
  import { api } from '$lib/api';
  import { showToast } from '$lib/stores/game';
  import { emitPhotoIntent } from '$lib/stores/socket';

  interface Props {
    deadline: string;
    onUploaded: () => void;
  }

  let { deadline, onUploaded }: Props = $props();

  let uploading = $state(false);
  let uploaded = $state(false);
  let remaining = $state(0);
  let prevRemaining = $state(0);
  let fileInput: HTMLInputElement;
  let alarmFired = $state(false);
  let tickCtx: AudioContext | null = null;
  let error = $state('');
  let retryFile: File | null = null;

  // Countdown timer
  $effect(() => {
    const dl = deadline;
    uploaded = false;
    alarmFired = false;

    const interval = setInterval(() => {
      const diff = new Date(dl).getTime() - Date.now();
      remaining = Math.max(0, Math.ceil(diff / 1000));
    }, 200);
    return () => clearInterval(interval);
  });

  // Tick sound on each second change
  $effect(() => {
    const r = remaining;
    if (r > 0 && r !== prevRemaining && !uploaded) {
      prevRemaining = r;
      playTick(r);
    }
  });

  function playTick(secondsLeft: number) {
    try {
      if (!tickCtx) tickCtx = new AudioContext();
      const ctx = tickCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      // Higher pitch + louder when critical
      if (secondsLeft <= 5) {
        osc.frequency.value = 1200;
        gain.gain.value = 0.15;
      } else if (secondsLeft <= 10) {
        osc.frequency.value = 900;
        gain.gain.value = 0.1;
      } else {
        osc.frequency.value = 660;
        gain.gain.value = 0.06;
      }
      osc.type = 'sine';
      osc.start(ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      osc.stop(ctx.currentTime + 0.08);
    } catch { /* AudioContext not available */ }
  }

  // Fire alarm once per round
  $effect(() => {
    if (remaining > 0 && !alarmFired && !uploaded) {
      alarmFired = true;
      triggerAlarm();
    }
  });

  function triggerAlarm() {
    if (navigator.vibrate) {
      navigator.vibrate([200, 100, 200, 100, 400]);
    }
    try {
      const ctx = new AudioContext();
      // Two-tone tactical alert
      for (const [freq, start] of [[880, 0], [1100, 0.15]] as const) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.frequency.value = freq;
        osc.type = 'square';
        gain.gain.value = 0.1;
        osc.start(ctx.currentTime + start);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + 0.2);
        osc.stop(ctx.currentTime + start + 0.2);
      }
    } catch { /* AudioContext not available */ }
  }

  function handleCapture() {
    fileInput.click();
  }

  async function uploadFile(file: File) {
    emitPhotoIntent();
    uploading = true;
    error = '';
    try {
      await api.uploadPhoto(file);
      uploaded = true;
      retryFile = null;
      if (navigator.vibrate) navigator.vibrate(100);
      showToast('Foto hochgeladen!');
      onUploaded();
    } catch (err: any) {
      error = err.message || 'Upload fehlgeschlagen';
      retryFile = file;
    }
    uploading = false;
  }

  async function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    await uploadFile(file);
    input.value = '';
  }

  async function handleRetry() {
    if (!retryFile) return;
    await uploadFile(retryFile);
  }

  let urgencyLevel = $derived(
    remaining <= 5 ? 'critical' : remaining <= 10 ? 'warning' : 'normal'
  );
</script>

{#if (remaining > 0 || error) && !uploaded}
  <div class="photo-overlay" class:photo-critical={urgencyLevel === 'critical'}>
    <!-- Stress vignette -->
    <div class="photo-vignette" class:photo-vignette-warn={urgencyLevel === 'warning'} class:photo-vignette-crit={urgencyLevel === 'critical'}></div>

    <!-- Scanline effect during critical -->
    {#if urgencyLevel === 'critical'}
      <div class="photo-scanlines"></div>
    {/if}

    <div class="photo-content">
      <!-- Tactical header -->
      <div class="photo-header">
        <div class="photo-header-line"></div>
        <span class="photo-header-label">{error ? 'UPLOAD FEHLGESCHLAGEN' : 'FOTO FÄLLIG'}</span>
        <div class="photo-header-line"></div>
      </div>

      {#if error}
        <!-- Error state with retry -->
        <div class="photo-error">{error}</div>
        <button
          class="photo-retry-btn"
          onclick={handleRetry}
          disabled={uploading}
        >
          {#if uploading}
            <div class="photo-btn-uploading"></div>
          {:else}
            ERNEUT VERSUCHEN
          {/if}
        </button>
        <button
          class="photo-btn"
          onclick={handleCapture}
          disabled={uploading}
          style="margin-top: 12px;"
        >
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z"/>
            <circle cx="12" cy="13" r="4"/>
          </svg>
        </button>
        <div class="photo-btn-label">NEUES FOTO</div>
      {:else}
        <!-- Countdown -->
        <div class="photo-timer" class:photo-timer-warn={urgencyLevel === 'warning'} class:photo-timer-crit={urgencyLevel === 'critical'}>
          {remaining}
        </div>
        <div class="photo-timer-sub">SEKUNDEN</div>

        <!-- Snap button -->
        <button
          class="photo-btn"
          class:photo-btn-crit={urgencyLevel === 'critical'}
          onclick={handleCapture}
          disabled={uploading}
        >
          {#if uploading}
            <div class="photo-btn-uploading"></div>
          {:else}
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
              <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z"/>
              <circle cx="12" cy="13" r="4"/>
            </svg>
          {/if}
        </button>
        <div class="photo-btn-label">{uploading ? 'WIRD GESENDET...' : 'FOTO AUFNEHMEN'}</div>
      {/if}
    </div>
  </div>
{:else if uploaded}
  <div class="photo-confirmed">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
      <polyline points="20 6 9 17 4 12"/>
    </svg>
    FOTO GESENDET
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

<style>
  .photo-overlay {
    position: fixed;
    inset: 0;
    z-index: 9995;
    background: rgba(10, 10, 15, 0.92);
    display: flex;
    align-items: center;
    justify-content: center;
    animation: overlayIn 0.2s ease;
  }

  .photo-vignette {
    position: absolute;
    inset: 0;
    pointer-events: none;
    transition: box-shadow 0.5s;
  }

  .photo-vignette-warn {
    box-shadow: inset 0 0 100px 30px rgba(255, 184, 0, 0.15);
  }

  .photo-vignette-crit {
    box-shadow: inset 0 0 120px 50px rgba(255, 45, 85, 0.25);
    animation: vignetteFlicker 0.3s ease-in-out infinite alternate;
  }

  .photo-scanlines {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: repeating-linear-gradient(
      0deg,
      transparent,
      transparent 2px,
      rgba(255, 45, 85, 0.03) 2px,
      rgba(255, 45, 85, 0.03) 4px
    );
    animation: scanScroll 0.1s linear infinite;
  }

  .photo-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    z-index: 1;
  }

  .photo-header {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 8px;
  }

  .photo-header-line {
    width: 40px;
    height: 1px;
    background: rgba(255, 255, 255, 0.2);
  }

  .photo-header-label {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 3px;
    color: var(--text-muted);
  }

  .photo-timer {
    font-family: var(--font-mono);
    font-size: 96px;
    font-weight: 800;
    line-height: 1;
    font-variant-numeric: tabular-nums;
    color: var(--text);
    transition: color 0.3s;
  }

  .photo-timer-warn {
    color: #ffb800;
  }

  .photo-timer-crit {
    color: #ff2d55;
    animation: timerGlitch 0.15s ease infinite;
    text-shadow: 0 0 30px rgba(255, 45, 85, 0.5);
  }

  .photo-timer-sub {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 6px;
    color: var(--text-muted);
    margin-bottom: 24px;
  }

  .photo-btn {
    width: 88px;
    height: 88px;
    border-radius: 50%;
    background: transparent;
    color: white;
    border: 3px solid rgba(255, 255, 255, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: all 0.15s;
    position: relative;
    padding: 0;
  }

  .photo-btn::before {
    content: '';
    position: absolute;
    inset: 6px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.08);
    transition: background 0.15s;
  }

  .photo-btn:active {
    transform: scale(0.92);
  }

  .photo-btn:active::before {
    background: rgba(255, 255, 255, 0.2);
  }

  .photo-btn-crit {
    border-color: var(--accent);
    animation: btnPulse 0.5s ease infinite alternate;
  }

  .photo-btn-crit::before {
    background: rgba(255, 45, 85, 0.15);
  }

  .photo-btn:disabled {
    opacity: 0.5;
  }

  .photo-btn-uploading {
    width: 24px;
    height: 24px;
    border: 3px solid rgba(255, 255, 255, 0.2);
    border-top-color: white;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  .photo-btn-label {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 2px;
    color: var(--text-secondary);
    margin-top: 12px;
  }

  .photo-error {
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 600;
    color: #ff2d55;
    text-align: center;
    max-width: 260px;
    margin-bottom: 16px;
    line-height: 1.4;
  }

  .photo-retry-btn {
    font-family: var(--font-mono);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 2px;
    color: white;
    background: rgba(255, 45, 85, 0.2);
    border: 2px solid rgba(255, 45, 85, 0.5);
    border-radius: var(--radius);
    padding: 14px 32px;
    cursor: pointer;
    transition: all 0.15s;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 48px;
  }

  .photo-retry-btn:active {
    transform: scale(0.95);
    background: rgba(255, 45, 85, 0.35);
  }

  .photo-retry-btn:disabled {
    opacity: 0.5;
  }

  .photo-confirmed {
    position: fixed;
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 20px;
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 2px;
    color: #00e599;
    background: rgba(0, 229, 153, 0.1);
    border: 1px solid rgba(0, 229, 153, 0.3);
    border-radius: var(--radius);
    z-index: 9996;
    animation: confirmedFade 3s ease forwards;
    pointer-events: none;
  }

  @keyframes confirmedFade {
    0%, 70% { opacity: 1; }
    100% { opacity: 0; }
  }

  @keyframes overlayIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  @keyframes vignetteFlicker {
    from { box-shadow: inset 0 0 120px 50px rgba(255, 45, 85, 0.2); }
    to { box-shadow: inset 0 0 150px 60px rgba(255, 45, 85, 0.35); }
  }

  @keyframes scanScroll {
    from { background-position-y: 0; }
    to { background-position-y: 4px; }
  }

  @keyframes timerGlitch {
    0%, 100% { transform: translate(0); }
    25% { transform: translate(-2px, 1px); }
    75% { transform: translate(2px, -1px); }
  }

  @keyframes btnPulse {
    from { box-shadow: 0 0 20px rgba(255, 45, 85, 0.2); }
    to { box-shadow: 0 0 40px rgba(255, 45, 85, 0.5); }
  }

  @keyframes spin {
    to { transform: rotate(360deg); }
  }
</style>
