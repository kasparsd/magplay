<script lang="ts">
  const servers = [['nas.local', 'magplay 0.9.2'], ['mini-pc.local', 'magplay 0.9.2']] as const
  const open = () => { location.hash = 'home' }
</script>

<div class="screen split">
  <div class="column">
    <h1>Connect to your magplay</h1>
    <p class="muted">Found on this network:</p>
    {#each servers as [host, version], i (host)}
      <button class="button server" data-focus data-autofocus={i === 0 || undefined} onclick={open}><strong>{host}</strong><span>{version}</span></button>
    {/each}
    <button class="button" data-focus onclick={open}>Type an address</button>
  </div>
  <div class="column phone">
    <!-- A drawing of a QR code, not a working one -->
    <div class="qr" aria-label="QR code placeholder"></div>
    <h2>Or use your phone</h2>
    <p class="muted">Scan the code and enter the address there.</p>
  </div>
</div>

<style>
  .split { display: grid; grid-template-columns: 1fr 560px; gap: 160px; align-items: center; }
  .server { display: flex; justify-content: space-between; text-align: left; }
  .server span { opacity: 0.6; }
  .phone { align-items: center; text-align: center; }
  .qr { width: 360px; height: 360px; border: 24px solid #fff; background: repeating-conic-gradient(#000 0 25%, #fff 0 50%) 0 0 / 48px 48px; }
</style>
