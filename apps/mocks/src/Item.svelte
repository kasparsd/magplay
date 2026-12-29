<script lang="ts">
  import type { Title } from './data.ts'

  const { title, progress, autofocus = false }: { title: Title, progress?: number, autofocus?: boolean } = $props()
</script>

<button class="button" data-focus data-autofocus={autofocus || undefined} onclick={() => { location.hash = `title/${title.id}` }}>
  <strong>{title.name}</strong>
  {#if progress === undefined}
    <span class="facts">{title.year} · {title.minutes} min · {title.genre}</span>
  {:else}
    <span class="bar"><span style:width="{progress}%"></span></span>
    <span class="facts">{Math.ceil(title.minutes * (1 - progress / 100))} min left</span>
  {/if}
</button>

<style>
  button { display: flex; flex-direction: column; gap: 8px; text-align: left; padding: 20px 28px; }
  .facts { font-size: 22px; opacity: 0.65; }
  .bar { height: 6px; border-radius: 3px; background: #8884; }
  .bar span { display: block; height: 100%; border-radius: 3px; background: var(--accent); }
</style>
