<script lang="ts">
  import { byId } from '../data.ts'

  const { id }: { id: string } = $props()
  const title = $derived(byId(id))
  let playing = $state(true)
  let seconds = $state(130)
  let subtitles = $state(false)
  const total = $derived(title.minutes * 60)
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  const seek = (by: number) => { seconds = Math.min(total, Math.max(0, seconds + by)) }

  $effect(() => {
    if (!playing) return
    const timer = setInterval(() => seek(1), 1000)
    return () => clearInterval(timer)
  })
</script>

<div class="screen player">
  <div>
    <h2>{title.name}</h2>
    <p class="muted">1080p · 14 peers · 6.2 MB/s</p>
  </div>
  {#if subtitles}<p class="caption">A sample subtitle line.</p>{/if}
  <div class="column">
    <div class="bar"><span style:width="{seconds / total * 100}%"></span></div>
    <div class="row">
      <span>{clock(seconds)} / {clock(total)}</span>
      <button class="button" data-focus onclick={() => seek(-10)}>−10 s</button>
      <button class="button" data-focus data-autofocus onclick={() => { playing = !playing }}>{playing ? 'Pause' : 'Play'}</button>
      <button class="button" data-focus onclick={() => seek(30)}>+30 s</button>
      <button class="button" data-focus aria-pressed={subtitles} onclick={() => { subtitles = !subtitles }}>Subtitles: {subtitles ? 'English' : 'off'}</button>
      <button class="button" data-focus onclick={() => history.back()}>Stop</button>
    </div>
  </div>
</div>

<style>
  .player { display: flex; flex-direction: column; justify-content: space-between; background: #000; }
  .caption { align-self: center; margin-top: auto; margin-bottom: 40px; font-size: 40px; background: #000a; padding: 4px 20px; }
  .bar { height: 12px; border-radius: 6px; background: #fff3; }
  .bar span { display: block; height: 100%; border-radius: 6px; background: var(--accent); }
</style>
