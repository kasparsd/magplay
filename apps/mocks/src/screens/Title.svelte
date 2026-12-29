<script lang="ts">
  import { byId, RELEASES } from '../data.ts'

  const { id }: { id: string } = $props()
  const title = $derived(byId(id))
  let later = $state(false)
  const play = () => { location.hash = `player/${title.id}` }
</script>

<div class="screen column">
  <h1>{title.name}</h1>
  <div class="row">
    <button class="button" data-focus data-autofocus onclick={play}>▶ Play best version</button>
    <button class="button" data-focus aria-pressed={later} onclick={() => { later = !later }}>{later ? '✓ Saved for later' : 'Watch later'}</button>
  </div>
  <p class="muted">{title.year} · {title.minutes} min · {title.genre} · Audio: English · Subtitles: Latvian, English</p>
  <p class="blurb">{title.blurb}</p>
  <h2>Other versions</h2>
  {#each RELEASES as release (release.size)}
    <button class="button release" data-focus onclick={play}>
      <strong>{release.quality}</strong>
      <span>{release.codec} · {release.audio}</span>
      <span>{release.size}</span>
      <span>{release.seeds} seeds</span>
      <span class={{ converts: release.plays !== 'Plays directly' }}>{release.plays}</span>
    </button>
  {/each}
</div>

<style>
  .blurb { max-width: 1000px; }
  .release { display: grid; grid-template-columns: 140px 1fr 160px 160px 260px; text-align: left; max-width: 1400px; }
  .converts { color: var(--warn); }
  .release:focus .converts { color: inherit; }
</style>
