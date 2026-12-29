<script lang="ts">
  const { current }: { current: 'home' | 'search' | 'settings' } = $props()
  const links = [['home', 'Home'], ['search', 'Search'], ['settings', 'Settings']] as const
</script>

<nav class="row">
  <strong><span>mag</span>play</strong>
  {#each links as [name, label] (name)}
    <button class={['button', { current: name === current }]} data-focus onclick={() => { location.hash = name }}>{label}</button>
  {/each}
</nav>

<style>
  nav { margin-bottom: 40px; }
  strong { font-size: 40px; margin-right: 32px; }
  span { color: var(--accent); }
  .button:not(:focus) { background: none; color: var(--muted); }
  .current:not(:focus) { color: var(--fg); background: var(--btn); }
</style>
