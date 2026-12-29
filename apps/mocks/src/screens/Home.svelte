<script lang="ts">
  import { byId, TITLES } from '../data.ts'
  import Item from '../Item.svelte'
  import TopBar from '../TopBar.svelte'

  const continuing = [['sintel', 62], ['cosmos', 20], ['bunny', 85]] as const
</script>

<div class="screen">
  <TopBar current="home" />
  <div class="column">
    <h2>Continue watching</h2>
    <div class="grid">
      {#each continuing as [id, progress], i (id)}
        <Item title={byId(id)} {progress} autofocus={i === 0} />
      {/each}
    </div>
    <h2>Explore</h2>
    <div class="grid">
      {#each TITLES as title (title.id)}
        <Item {title} />
      {/each}
    </div>
  </div>
</div>

<style>
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
</style>
