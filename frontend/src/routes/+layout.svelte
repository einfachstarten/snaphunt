<script lang="ts">
  import '../app.css';
  import { toastMessage } from '$lib/stores/game';

  let { children } = $props();
</script>

{#if $toastMessage}
  <div class="toast">{$toastMessage}</div>
{/if}

{@render children()}
