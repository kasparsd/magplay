<script lang="ts">
  import { tick } from 'svelte'
  import { TITLES } from '../data.ts'
  import Item from '../Item.svelte'
  import TopBar from '../TopBar.svelte'

  const keys = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')
  const genres = ['Any', ...new Set(TITLES.map(t => t.genre))]
  const filters = $state([
    { label: 'Quality', options: ['Any', '2160p', '1080p', '720p'], at: 0 },
    { label: 'Genre', options: genres, at: 0 },
    { label: 'Subtitles', options: ['Any', 'Latvian', 'English'], at: 0 },
  ])
  let query = $state('')
  let filtering = $state(false)
  let toggle: HTMLButtonElement

  async function open (panel: boolean) {
    filtering = panel
    await tick()
    ;(panel ? document.querySelector<HTMLElement>('.filter') : toggle)?.focus()
  }

  // Back closes the panel before it leaves the screen
  function onkeydown (event: KeyboardEvent) {
    if (!filtering || (event.key !== 'Escape' && event.key !== 'Backspace')) return
    event.preventDefault()
    event.stopImmediatePropagation()
    void open(false)
  }

  // Only the genre narrows the sample list
  const genre = $derived(genres[filters[1]!.at])
  const results = $derived(TITLES.filter(t => t.name.toLowerCase().includes(query.trim()) && (genre === 'Any' || t.genre === genre)))
</script>

<svelte:window onkeydowncapture={onkeydown} />

<div class="screen">
  <TopBar current="search" />
  <div class="layout">
    <div class="column">
      <p class={['query', { muted: !query }]}>{query || 'Type a title…'}</p>
      <div class="keys">
        {#each keys as key, i (key)}
          <button class="button" data-focus data-autofocus={i === 0 || undefined} onclick={() => { query += key }}>{key}</button>
        {/each}
        <button class="button wide" data-focus onclick={() => { query += ' ' }}>Space</button>
        <button class="button wide" data-focus onclick={() => { query = query.slice(0, -1) }}>Delete</button>
      </div>
      <p class="muted">The remote’s microphone or your phone keyboard can type here too.</p>
    </div>
    <div class="column results">
      <button class="button toggle" data-focus bind:this={toggle} aria-expanded={filtering} onclick={() => open(!filtering)}>Filters</button>
      {#each results as title (title.id)}
        <Item {title} />
      {:else}
        <p class="muted">Nothing found.</p>
      {/each}
    </div>
    {#if filtering}
      <aside class="column">
        <h2>Filters</h2>
        {#each filters as filter (filter.label)}
          <button class="button filter" data-focus onclick={() => { filter.at = (filter.at + 1) % filter.options.length }}>
            <span>{filter.label}</span><span>{filter.options[filter.at]}</span>
          </button>
        {/each}
      </aside>
    {/if}
  </div>
</div>

<style>
  .layout { display: grid; grid-template-columns: 560px 1fr; gap: 64px; height: 840px; }
  .query { font-size: 40px; border-bottom: 3px solid var(--line); padding-bottom: 12px; }
  .keys { display: grid; grid-template-columns: repeat(6, 1fr); gap: 12px; }
  .keys .button { padding: 12px 0; }
  .wide { grid-column: span 3; }
  .results { overflow: hidden; padding: 12px; gap: 16px; }
  .results > :global(*) { flex: none; }
  .toggle { align-self: flex-end; }
  aside { position: absolute; top: 0; right: 0; bottom: 0; width: 560px; padding: var(--safe-y) 48px; background: #211e1b; box-shadow: -24px 0 60px #000a; }
  .filter { display: flex; justify-content: space-between; }
</style>
