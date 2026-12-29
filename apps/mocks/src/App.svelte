<script lang="ts">
  import { tick } from 'svelte'
  import type { Component } from 'svelte'
  import { focusFirst, move } from './remote.ts'
  import Connect from './screens/Connect.svelte'
  import Home from './screens/Home.svelte'
  import Player from './screens/Player.svelte'
  import Search from './screens/Search.svelte'
  import Settings from './screens/Settings.svelte'
  import Title from './screens/Title.svelte'

  // Only some screens take the id from the URL
  const screens: Record<string, Component<any>> = { connect: Connect, home: Home, search: Search, title: Title, player: Player, settings: Settings }

  // The screen is the URL hash (#title/sintel), so each one can be linked and Back is the browser's
  let hash = $state(location.hash)
  const route = $derived(hash.slice(1).split('/'))
  const Screen = $derived(screens[route[0] ?? ''] ?? screens.connect!)
  let width = $state(window.innerWidth)
  let height = $state(window.innerHeight)
  const scale = $derived(Math.min(width / 1920, height / 1080))

  $effect(() => {
    void hash
    void tick().then(() => focusFirst())
  })

  function onkeydown (event: KeyboardEvent) {
    const { key } = event
    if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown') {
      event.preventDefault()
      move(key)
    } else if (key === 'Escape' || key === 'Backspace') {
      event.preventDefault()
      history.back()
    }
  }
</script>

<svelte:window {onkeydown} onhashchange={() => { hash = location.hash }} bind:innerWidth={width} bind:innerHeight={height} />

<div class="stage" style:transform="translate(-50%, -50%) scale({scale})">
  {#key hash}
    <Screen id={route[1] ?? ''} />
  {/key}
</div>

<style>
  .stage { position: fixed; top: 50%; left: 50%; width: 1920px; height: 1080px; background: var(--bg); overflow: clip; }
</style>
