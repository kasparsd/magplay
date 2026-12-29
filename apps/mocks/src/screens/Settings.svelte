<script lang="ts">
  import TopBar from '../TopBar.svelte'

  const settings = $state([
    { label: 'Preferred quality', options: ['1080p', '2160p', '720p'], at: 0 },
    { label: 'Subtitle language', options: ['Latvian', 'English', 'Off'], at: 0 },
    { label: 'Audio language', options: ['Original', 'Latvian', 'English'], at: 0 },
    { label: 'Play next episode', options: ['On', 'Off'], at: 0 },
  ])
</script>

<div class="screen">
  <TopBar current="settings" />
  <div class="column list">
    {#each settings as setting, i (setting.label)}
      <button class="button" data-focus data-autofocus={i === 0 || undefined} onclick={() => { setting.at = (setting.at + 1) % setting.options.length }}>
        <span>{setting.label}</span><span>{setting.options[setting.at]}</span>
      </button>
    {/each}
    <button class="button" data-focus onclick={() => { location.hash = 'connect' }}><span>Server</span><span>nas.local · Change</span></button>
  </div>
</div>

<style>
  .list { max-width: 1100px; }
  button { display: flex; justify-content: space-between; }
</style>
