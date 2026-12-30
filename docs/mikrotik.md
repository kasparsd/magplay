# Running on a MikroTik router

`ghcr.io/kasparsd/magplay-core` is meant for RouterOS's container runtime: no ffmpeg, about 107 MB unpacked and 37 MB to pull, and nothing it plays is transcoded. The full `magplay` image runs too, but a router's CPU cannot transcode, so there is no reason to use it there.

There are two ways to install it: **as an app** through the `/app` menu (RouterOS 7.21; a custom store like this repository's [app store file](#install-as-an-app-custom-stores-from-routeros-722) needs 7.22), where RouterOS builds the networking and port redirects for you, or **as a manual container**, where you wire the veth, bridge and NAT yourself ([Setup](#setup-with-manual-containers-routeros-74-or-without-the-app-layer)). The app route is the simpler one; the manual route is for RouterOS before 7.21, for a device not on 7.22 yet, or for fine-grained control. Both run on `arm64` and `x86` devices; a 32-bit `arm` router has no image to pull ([which routers can run it](#which-routers-can-run-it)).

**Status: setup checked on an emulated router; the app has since run on an RB5009 (RouterOS 7.25.2), where [its streaming memory was measured](checkpoints/2026-11-29-stream-memory.md).** The image was pulled from GHCR, started and used on RouterOS 7.25.1 (an ARM64 CHR virtual machine under QEMU on a Mac, see [Testing without a router](#testing-without-a-router)). That settled the image's metadata, user, permissions and DNS questions below. Still open, and the reason roadmap item 4 stays open: memory on hardware while downloading, and `/raw` throughput over the LAN (an emulated CPU says nothing about speed).

## Does the image need special metadata?

No. RouterOS pulls standard OCI images and reads the usual config. On 7.25.1 it read this image's `CMD`, `ENV`, `USER node`, `WORKDIR /app` and Docker `HEALTHCHECK` with no settings of its own (`/container/print detail` shows them as `default-cmd`, `default-user`, `default-workdir` and `default-healthcheck-cmd`). What matters is how the image is published:

| Property of the image | Why RouterOS cares |
| --- | --- |
| **`linux/amd64` and `linux/arm64` only.** RouterOS's `arm64` is `linux/arm64` and its `x86` is `linux/amd64`. | RouterOS runs `arm`, `arm64` and `x86`. A 32-bit ARM router cannot run this image: there is no `linux/arm/v7` variant. A wrong architecture shows up as `exec format error` in the container log. |
| **No attestations.** `publish-image.yml` sets `provenance: false`, and SBOM attestations are off by default. | BuildKit's provenance and SBOM attestations add an `unknown/unknown` manifest to the image index. RouterOS's registry pull fails on it (a 404 or `could not load next layer`) for any GitHub-built image. The published `edge` index pulled cleanly. **Keep `provenance: false` and don't enable `sbom`.** |
| **Multi-arch index.** | A registry pull resolves the index to the router's own platform; verified (`arch=arm64`). Only an offline `.tar` needs the architecture picked by hand. |
| **`USER node` (uid 1000), `CACHE_DIR=/data`.** | RouterOS runs the process as `node` (checked: `uid=1000`). See [Data and permissions](#data-and-permissions). |
| **`ENV NODE_OPTIONS="--max-old-space-size=128 --max-semi-space-size=1"`.** | The variable is applied (checked inside the container with the first option). This is the heap ceiling that keeps Node inside a small memory limit ([container memory](resources.md#container-memory)). |
| **`HEALTHCHECK`** | RouterOS reads it: a running container reports `healthcheck-status: good`. `stop-on-unhealthy=yes` makes RouterOS stop it when the check fails. |

## What the router needs

- RouterOS 7 with the `container` package, on an `arm64` or `x86` device. Containers need RouterOS 7.4 or later; tested on 7.25.1. 7.20 added per-container memory limits, `name` and `/container/log`; `restart-policy` needs 7.23. A registry host inside `remote-image` (used below) needs 7.18.
- Container mode, enabled once, with a physical confirmation and a reboot: `/system/device-mode/update container=yes`, then press the reset button briefly (or cold-reboot on x86 and CHR) while the command waits. A long reset press resets the configuration instead of confirming. Until this is done, enabling an app or adding a container fails with `container device-mode needs to be enabled`.
- **An external disk** for the container's root directory and temporary extraction, ideally 100 MB/s sequential and 10,000 random IOPS. MikroTik warns against the internal flash, and pulling needs free RAM for extraction.
- Enough RAM. The container used 54-70 MiB right after starting on the emulated router. [Container memory](resources.md#container-memory) measured peaks of up to about 340 MiB while downloading, streaming or remuxing, in a 384 MiB limit on arm64 Docker. Versions up to 0.5.0 grow with every byte streamed (over 1 GiB on an RB5009, [checkpoint](checkpoints/2026-11-29-stream-memory.md)), so update before setting a limit. The memory RouterOS shows for the container also includes reclaimable file cache. The app manual gives no minimum; plan on a router with 1 GiB.
- **DNS the container can use.** See [DNS](#dns). Without it the container starts but cannot resolve indexer or tracker names.
- A reachable indexer, unless the [built-in index](#the-built-in-index) is enough. `.local` source names do not resolve here (no avahi-daemon socket), so use IP addresses or DNS names. RouterOS's app catalog ships [Jackett and Prowlarr](https://manual.mikrotik.com/docs/containers/apps/available-apps) as separate apps, so a router can host its own indexer; that is a second container's RAM on top of the server's ([Enough RAM](#what-the-router-needs)).

### Which routers can run it

Checked on 2026-11-30 against MikroTik's product pages. This is a selection, not the full range.

| Model | RAM | CPU | magplay |
| --- | --- | --- | --- |
| [hAP ax lite](https://mikrotik.com/product/hap_ax_lite) | 256 MB | 32-bit ARM | No image |
| [hEX refresh](https://mikrotik.com/product/hex_2024) | 512 MB | 32-bit ARM, `arm32v5` images only | No image |
| [hAP ax S](https://mikrotik.com/product/hap_ax_s) | 512 MB | 32-bit ARM | No image |
| [L009](https://mikrotik.com/product/l009uigs_rm) | 512 MB | 32-bit ARM | No image |
| [hAP ax²](https://mikrotik.com/product/hap_ax2) | 1 GB | `arm64` | Runs, but the page lists no USB port for the external disk |
| [hAP ax³](https://mikrotik.com/product/hap_ax3) | 1 GB | `arm64` | Runs, with a USB disk |
| [RB5009](https://mikrotik.com/product/rb5009ug_s_in) | 1 GB | `arm64` | Runs, with a USB disk; the one model measured here |
| [hAP be³ Media](https://mikrotik.com/product/hap_be3_media) | 2 GB | `arm64` | Runs, with the most room among these home models |
| [CCR2004-16G-2S+](https://mikrotik.com/product/ccr2004_16g_2splus) | 4 GB | `arm64` | Runs |
| [RDS2216](https://mikrotik.com/product/rds2216) | 32 GB | `arm64` | Runs |

"Runs" means the architecture and RAM fit; only the RB5009 has been tried. [MikroTik's app manual](https://manual.mikrotik.com/docs/containers/apps/) lists `arm64`, `arm32` and `x86` devices for `/app`, so a 32-bit router can run other apps, just not this image. It also says enabling the first app creates a swap file of about 1 GiB on the app disk.

On a 1 GiB router the RAM is shared with RouterOS and every other app. Forum users report [running several light containers on a hAP ax³](https://forum.mikrotik.com/t/ssd-virtual-ram-request-for-container/267463), with 1 GB too little in some cases, and [an app install exhausting an RB5009's memory](https://forum.mikrotik.com/t/v7-22-1-stable-is-released/269391) until its interfaces dropped. These are single reports, not measurements.

## Install as an app (custom stores from RouterOS 7.22)

The `/app` menu manages containers from a small YAML, and RouterOS creates the veth interface, bridge port, NAT, port redirects and DNS-relevant config when the app is enabled. The repository ships a [custom app store](../mikrotik.yml) at its root so no YAML is typed on the router at all. Custom stores need RouterOS 7.22; the `/app` menu itself runs from 7.21:

```routeros
# Once, after /app/setup picked the app disk, LAN bridge and router-ip
/app/settings/set app-store-urls="https://raw.githubusercontent.com/kasparsd/magplay/main/mikrotik.yml"
/app/print                      # magplay appears with flag s (custom store)
/app/enable magplay
/app/print detail where name=magplay   # status while starting; ui-url when running
```

- The prerequisites above still apply: the `container` package, container device mode, a mounted disk and DNS the container can use. An app runs on RouterOS's `internal` bridge (`172.18.0.1/24`) instead of the manual route's `172.17.0.1`, and the [DNS](#dns) problem follows: the container's resolver is the router, so `allow-remote-requests=yes` is required (its default `no` makes the router refuse the queries even where the firewall lets them through) and the input rules must accept UDP and TCP 53 from the app's veth subnet. Check the container's `dns` and `default-dns` in `/container/print detail`, then `nslookup` inside `/container/shell app-magplay`.
- `use-https` defaults to `yes`, and without a working app certificate from the cloud service the app sits in `status=wait for reverse proxy`. On a LAN, plain HTTP is the simple choice: `/app/set magplay use-https=no`, and the URL becomes `http://<router-ip>:8080`.
- The YAML's port mappings are defaults, published on the router IP. Change the router-side ports per install with the app's `firewall-redirects` property, in `router-port:container-port:protocol:name` form, when something on the router already uses 8080 or 6881 (another app, or a second torrent client):

```routeros
/app/set magplay firewall-redirects="8081:8080:web,6882:6881,6882:6881/udp:utp"
```

   The container side stays as the image serves it unless you also change `PORT` (web) or `TORRENT_PORT` (peers, TCP and uTP) on the environment; a redirect's two sides have to match whatever the container listens on. Keep the `web` name on the HTTP port so the app keeps its `ui-url`.
- The store entry tracks `edge`. To pin a version, publish a forked store file with a pinned tag and point `app-store-urls` at it. Editing a store entry's YAML in place (`/app/edit magplay yaml`) is documented for blank custom apps and has been reported as rejected for store entries, so it is unverified here. `/app/update` re-pulls and restarts; `auto-update=yes` does it per boot.
- The indexer is best set on the app's environment, in `service:key=value` form, then restart the app. A value set this way is not stored in `/data` with the saved settings ([cleanup](#cleanup-deletes-settings)), and Settings shows it read-only (more sources can still be added there). An API key set this way is stored in the router configuration. Whether the environment survives `/app/cleanup` is unverified:

```routeros
/app/set magplay environment="magplay:TORZNAB_URL=http://192.168.88.50:3333/torznab/api"
/app/restart magplay
```

### Disk space

The app needs a disk: `/app/setup` picks it, and RouterOS puts the image, magplay's `/data` and a swap file of about 1 GiB there. RouterOS's app format has no field for a required size, so nothing checks it at install. Plan for the sum of:

| What | Space |
| --- | --- |
| Image and swap file | about 1.2 GiB |
| Torrent cache | up to `CACHE_MAX_GB`, 50 by default |
| Built-in index, if you turn it on, in `/data/magdex` | starts empty; 1.8 GB held 6.4 million torrents, and at 30,000 new ones a day it grows by about 3 GB a year |

A smaller disk works: magplay deletes the least recently used torrents to keep `MIN_FREE_GB` (1 by default) free, whatever `CACHE_MAX_GB` says. The index is never deleted to make room. It stops while less than `MIN_FREE_GB` is free and continues once there is space again.

### The built-in index

The image contains magplay's own [torrent index](../packages/magdex/README.md), which needs no separate indexer. It is **off by default**. Turn it on in **Settings → Sources**, or from the prompt magplay shows while no search source is set up. Before you do:

- It starts empty and finds roughly 20 torrents a minute, so add an indexer as well if you want full results in the first weeks.
- It uses memory, the disk and the network all the time. It sends up to 150 small UDP packets a second to addresses all over the internet, and each address takes an entry in the router's connection tracking until it times out.
- In a 384 MiB container on a Mac it added about 20–40 MiB, and magplay peaked at 196 MiB while remuxing a video with it on.
- It downloads about 800 MB of IMDb's lists for Explore, and again every month. Turn off **Films and series from IMDb** in the same place if you only want search, or choose a longer time between downloads.
- It writes to the disk all the time, which wears out a USB stick. Raise its **Save interval** in Settings to write less; about five minutes gets most of what there is to save.
- **It has not been tried on a router yet.** Watch the router's free memory after turning it on.

Leave `MAGDEX_ENABLED` unset on the app: a value there overrides Settings and makes the switch read-only.

### Cleanup deletes settings

`/app/cleanup` is not a cache cleaner. MikroTik documents it as [removing the app's data, configuration files and image](https://manual.mikrotik.com/docs/cli-reference/app/cleanup/), leaving the app disabled. For magplay that is everything under `/data`: `magplay.db` (search sources, BitMagnet's address, limits, watch history), the torrent cache and the built-in index. On an RB5009 (RouterOS 7.25.2) nothing of the app was left on disk afterwards.

- To free the space torrents take, use **Settings → Debug → Clear torrent cache** instead. It keeps settings. `CACHE_MAX_GB` and `MIN_FREE_GB` also delete old torrents on their own ([eviction](resources.md#torrent-cache-eviction)).
- Before running cleanup for another reason, save a copy of `<app-disk>/apps/magplay/data/magplay.db`, or note the settings to enter again. The file holds API keys in plain text, and your watch history. Copying it back has not been tried.

### An indexer from the app catalog

MikroTik's app catalog ships [Jackett and Prowlarr](https://manual.mikrotik.com/docs/containers/apps/available-apps), so a router that has to host its own indexer enables one the same way, as a separate app rather than a service bundled into magplay.

1. Enable it like any app and read its UI address from `/app/print detail where name=jackett` (`ui-url`; with `use-https=no` it is `http://<router-ip>:9117` for Jackett, port 9696 for Prowlarr). Add your trackers/indexers in that UI first.
2. Copy the API key from the indexer's web UI (Prowlarr: Settings → General).
3. Point magplay at it, then restart. magplay speaks to Jackett as Torznab and to Prowlarr over its REST API, so the variables match the README's source table: `JACKETT_URL`/`JACKETT_APIKEY` with the optional `JACKETT_INDEXER` (default `all`, every configured tracker), or `PROWLARR_URL`/`PROWLARR_APIKEY` with the optional `PROWLARR_INDEXERS` (default: all torrent indexers):

```routeros
/app/set magplay environment="magplay:JACKETT_URL=http://<jackett-address>:9117,magplay:JACKETT_APIKEY=<key>"
/app/set magplay environment="magplay:PROWLARR_URL=http://<prowlarr-address>:9696,magplay:PROWLARR_APIKEY=<key>"
/app/restart magplay
```

   For `<jackett-address>` use the indexer app's own `ip-address` from `/app/print detail`: apps on the internal network share RouterOS's internal bridge, so the veth address reaches the service without a port mapping. The router IP with the mapped port works only where the dstnat rule matches the traffic and hairpin source NAT applies for same-subnet clients, so test that path on the device. Setting several values in one `environment="..."` string matches the documented `service:key=value` form but is unverified on a store entry; if the CLI arg rejects it, add the sources in magplay's own **Settings** UI instead.

- The one-service app's container is named `app-magplay`; the [Verify](#verify) and [If it does not start](#if-it-does-not-start) sections apply with that name, reading `/health` from the app's `ui-url`. A memory limit is not part of the app YAML; `/container/set [find name=app-magplay] memory-max=402653184` is the shape, but whether RouterOS accepts the change on an app-managed container and keeps it across app updates is unverified. The manual container route shows the limit being applied directly.
- The store file declares `arm64` and `x86` under `supported-archs`, which is what the published image supports; a 32-bit `arm` router is excluded because there is [no image for it](#which-routers-can-run-it). Catalog filtering is documented for MikroTik's own catalog, not guaranteed for a custom store, so treat the entry as visible on any device.
- The app route was written from the RouterOS 7.22 app manual against the image metadata the manual container route verified. It has since run as an app on an RB5009 ([checkpoint](checkpoints/2026-11-29-stream-memory.md)); the individual steps above were not re-checked there.

## Setup with manual containers (RouterOS 7.4, or without the app layer)

Following MikroTik's [container manual](https://manual.mikrotik.com/docs/containers/), with magplay's values. Use your own subnet, disk name and version tag. These commands, in this order, took a blank CHR to a running, healthy container. The `/app` menu above generates the same veth, bridge, NAT and port redirects from its YAML, so skip all of it when installing the app instead.

```routeros
# One-time network for containers
/interface/veth/add name=veth-magplay address=172.17.0.2/24 gateway=172.17.0.1
/interface/bridge/add name=containers
/ip/address/add address=172.17.0.1/24 interface=containers
/interface/bridge/port/add bridge=containers interface=veth-magplay
/ip/firewall/nat/add chain=srcnat action=masquerade src-address=172.17.0.0/24

# DNS for containers (see DNS: the router answers them, and only them)
/ip/dns/set allow-remote-requests=yes
/ip/firewall/filter/add chain=input in-interface=containers protocol=udp dst-port=53 action=accept
/ip/firewall/filter/add chain=input in-interface=containers protocol=tcp dst-port=53 action=accept

# Registry and extraction directory
/container/config/set registry-url=https://ghcr.io tmpdir=disk1/tmp

# Settings: the same variables as the README's table. Secrets here are stored in the router configuration.
/container/envs/add list=magplay key=TORZNAB_URL value="http://192.168.88.50:3333/torznab/api"
/container/envs/add list=magplay key=CACHE_MAX_GB value=20

# Data (see Data and permissions)
/container/mounts/add list=magplay-data src=disk1/magplay-data dst=/data

/container/add remote-image=ghcr.io/kasparsd/magplay-core:0.4.2 name=magplay \
  interface=veth-magplay root-dir=disk1/containers/magplay \
  envlists=magplay mountlists=magplay-data \
  logging=yes start-on-boot=yes memory-max=402653184
/container/start magplay
```

- Pin a version tag rather than `edge`. RouterOS does not update a container in place: to upgrade, stop and remove it and add it again with the new tag, keeping the mounts. `envlists=` is `envlist=` before 7.20.
- The pull downloads and extracts about 40 MB of layers; with a fast link it took about 20 seconds on the emulated router. The container is added stopped, so start it.
- `memory-max=402653184` is the 384 MiB limit the memory notes were measured under, hard, in bytes. It kills the container if it passes it. `memory-high` throttles and reclaims instead of killing and may suit a router better; pick from a device run.
- `logging=yes` sends the server's JSON log to RouterOS's log. `/container/log` (7.20+) keeps the last messages.

### DNS

By default RouterOS points a container's `resolv.conf` at the veth's gateway (`172.17.0.1` here), so the router has to answer DNS for the container. That needs `/ip/dns/set allow-remote-requests=yes`; the router's default is `no`, and then every lookup fails with `Connection refused` while the container itself runs fine. Setting `dns=172.17.0.1` on the container does not help, and leaving `dns` empty does not change what the container uses.

`allow-remote-requests=yes` makes the router answer DNS from any interface its firewall lets reach it. MikroTik's default firewall already drops DNS from the internet, but the container bridge is not in the default `LAN` interface list, so the two `input` rules above let it in (on a router with the default firewall, move them above its final `drop` rule; on the emulated router's empty firewall, plain `add` worked). Keep your WAN input rules intact. Alternatively give the container a real resolver (`dns=1.1.1.1`, say), at the cost of bypassing the router's DNS.

### Reaching it

The bridge is a routed subnet, so LAN clients may open `http://172.17.0.2:8080/` directly if your firewall forwards LAN traffic to it. To put it on the router's own address instead, with the router at `192.168.88.1`:

```routeros
/ip/firewall/nat/add chain=dstnat dst-address=192.168.88.1 dst-port=3382 protocol=tcp action=dst-nat to-addresses=172.17.0.2 to-ports=8080
```

A request through such a rule (from outside the router) reached the UI, `/api/debug` and `PATCH /api/settings` on the emulated router.

Peers: outbound connections work through the masquerade rule. Inbound peers need `6881` forwarded to the container on **both TCP and UDP** from the interface the peers come from, and `TORRENT_PORT` unchanged (the DHT uses a port of its own and needs nothing forwarded). Without it, torrents work with fewer peers. For public torrent traffic, see also [the VPN deployment](vpn.md); a VPN on the router is a RouterOS routing matter, not something the container configures.

The write protection against other websites ([architecture](architecture.md)) compares the page's `Origin` or `Sec-Fetch-Site` with the `Host` it was loaded from, so any address that serves the page works, including the router's NAT address.

## Data and permissions

The image runs as `node` (uid 1000) and `/data` in the image is owned by it. RouterOS bind mounts have no uid, gid or mode setting. What happened on 7.25.1 with the `mounts/add` above:

- `disk1/magplay-data` did not exist, so RouterOS created it **and filled it from the image's `/data`**, which carried `node:node` ownership with it (MikroTik documents the fill: "if `src` does not exist it is populated with whatever the container has in `dst`"). Inside the container `/data` was `drwxr-xr-x node node`, and `PATCH /api/settings` wrote `settings.json` there, visible from RouterOS as `disk1/magplay-data/settings.json`. The HLS directory was created too. Torrent data goes in the same mount.
- If the source directory **already exists** (made in Winbox or with `/file`), RouterOS does not fill it, and it is owned by root, so `node` could not write to it. Let RouterOS create the directory, or use a new name.
- Without the `mountlists` line, `/data` lives in the container's `root-dir` and is also writable. It survives restarts and reboots but not removing the container, which is what an upgrade does; the torrent cache and `magplay.db` would be lost, so keep the mount for anything you want to keep.
- Per MikroTik's forum, a mount whose directory has no `.type` file (the marker RouterOS writes when it creates the directory) is read-only inside the container and read-write from `/file`. Leave the marker alone.

## Verify

```routeros
/container/print detail where name=magplay
/log/print where topics~"container"
/container/shell magplay      # then: id ; env | grep -E 'NODE_OPTIONS|CACHE' ; ls -ld /data ; nslookup github.com
```

From a LAN host: `curl http://172.17.0.2:8080/health` returns `{"ok":true,...}`, and Settings → Debug shows the ffmpeg check as “Not installed” in green (expected on `magplay-core`). `/container/print` shows `healthcheck-status` from the image's own check.

## If it does not start

| Symptom | Likely cause |
| --- | --- |
| Pull fails with a 404, `could not load next layer` or an unsupported manifest | An image published with attestations. Check `publish-image.yml` still has `provenance: false`. As a workaround, `docker pull --platform linux/arm64`, `docker save`, put the tar on the router (`/tool/fetch` works) and `/container/add file=...`. |
| `exec format error` in the log | Wrong architecture: a 32-bit ARM router, or a tar saved for another platform. |
| `failure: container device-mode needs to be enabled` on enable or add | Container mode is not enabled yet: run `/system/device-mode/update container=yes` and confirm physically (a short reset-button press, or a cold reboot on x86 and CHR); the router reboots. Check with `/system/device-mode/print`. |
| The container is added but never starts | Container mode not enabled (check `/system/device-mode/print`), or the extraction directory is out of space. |
| Starts and serves, but search finds nothing and the log shows `ENOTFOUND` or `EAI_AGAIN` | DNS: see [DNS](#dns). |
| Search shows `ECONNREFUSED` or a timeout for the indexer | The indexer address is not reachable from the container's subnet, or the masquerade rule is missing. |
| Exits with a permission error on `/data` or `magplay.db` | A mount whose source directory already existed. See [Data and permissions](#data-and-permissions). |
| Killed after a while, `memory-max` reached | Raise it, or lower the load (fewer simultaneous streams, a smaller `CACHE_MAX_GB`); see [container memory](resources.md#container-memory). |

## Testing without a router

A MikroTik CHR (cloud hosted router) is the RouterOS virtual machine. An **ARM64 CHR runs under QEMU on Apple Silicon**, which is how this guide was checked. It is software emulation, so it is slow, and it does not measure a real router's speed or memory, but it runs the real container runtime. Run it in QEMU directly: a VM inside Docker Desktop needs nested virtualization, and hardware acceleration (`-accel hvf`) did not start RouterOS's CHR here (it ships some 32-bit ARM binaries that Apple Silicon's hypervisor cannot run), so use `-accel tcg`.

```sh
brew install qemu
V=7.25.1
curl -LO https://download.mikrotik.com/routeros/$V/chr-$V-arm64.img.zip && unzip chr-$V-arm64.img.zip
cp /opt/homebrew/share/qemu/edk2-arm-vars.fd vars.fd
qemu-img create -f qcow2 disk1.qcow2 6G          # the "external disk" for containers

qemu-system-aarch64 -M virt -m 1024 -smp 2 -accel tcg,tb-size=512 -cpu cortex-a72 \
  -drive if=pflash,format=raw,readonly=on,unit=0,file=/opt/homebrew/share/qemu/edk2-aarch64-code.fd \
  -drive if=pflash,format=raw,unit=1,file=vars.fd \
  -drive file=chr-$V-arm64.img,format=raw,if=none,id=d0 -device virtio-blk-pci,drive=d0,bootindex=0 \
  -drive file=disk1.qcow2,format=qcow2,if=none,id=d1 -device virtio-blk-pci,drive=d1 \
  -netdev user,id=n0,hostfwd=tcp::9180-:80,hostfwd=tcp::18080-:18080 -device virtio-net-pci,netdev=n0 \
  -display none -monitor none -chardev socket,id=s0,path=serial.sock,server=on,wait=off -serial chardev:s0
```

- Use `-device virtio-blk-pci` for the disks. The `if=virtio` shorthand is an MMIO device on this machine type and RouterOS's kernel stalls on it. It boots in about a minute.
- The VM has internet through QEMU's NAT, so it can reach `ghcr.io`. `10.0.2.2` is the Mac as seen from the VM; `hostfwd` publishes the router's port 80 (the REST API) and 18080 on the Mac.
- Everything above can be driven over the REST API with `curl -u admin: -X POST -H 'Content-Type: application/json' -d '{...}' http://localhost:9180/rest/<menu path>` (a blank `admin` password on a fresh CHR). The serial console (`nc -U serial.sock`) is only needed for `/container/shell`, and asks to change the password first (Ctrl-C skips it).
- Enable the package: `check-for-updates` then `enable` and `apply-changes` under `/system/package` (it reboots). Then start `POST /rest/system/device-mode/update {"container":"yes"}`, leave that request waiting, and **kill and restart QEMU**: a cold reboot is what confirms it, and a `/system/reboot` is not enough.
- A new disk needs `/disk/format` (not `format-drive` on 7.25.1) with `file-system=ext4`; `/disk/set slot=disk1` gives it the name the commands here use.
- For the `dst-nat` rule use `dst-port=18080` on the router and open `http://localhost:18080/` on the Mac.

## Sources

- [RouterOS container manual](https://manual.mikrotik.com/docs/containers/) and [the container CLI reference](https://manual.mikrotik.com/docs/cli-reference/container/), plus the [app manual](https://manual.mikrotik.com/docs/containers/apps/) and [its CLI reference](https://manual.mikrotik.com/docs/cli-reference/app/) for the `/app` route.
- [MikroTik forum: attestations break pulls](https://forum.mikrotik.com/t/import-adguard-dns-container-image-problem/164536), [non-root containers and volumes](https://forum.mikrotik.com/t/non-root-container-and-volume/177963).
- [Container limitations](https://tangentsoft.com/mikrotik/wiki?name=Container+Limitations) (a community write-up of how RouterOS differs from Docker).
- [CHR under QEMU and UTM](https://forum.mikrotik.com/t/chr-using-apple-virtualization-qemu-for-linux-ready-to-use/173805) and [`tikoci/mikropkl`](https://github.com/tikoci/mikropkl), for the boot flags.
