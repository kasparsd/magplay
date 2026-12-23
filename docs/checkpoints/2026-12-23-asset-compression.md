# Asset compression

The client's built scripts and stylesheet are now precompressed ([how it works](../http-caching.md#compression)).

| Codec chunk | Uncompressed bytes | gzip | Brotli |
|---|---|---|---|
| DTS | 1,623,701 | 416,693 | 339,988 |
| AC-3 | 1,147,497 | 297,028 | 239,000 |
| AAC | 992,558 | 253,815 | 203,209 |

Checked: 399 unit tests, typecheck, lint, and 123 Playwright tests run with the installed Google Chrome. Not checked: a Docker image build (no daemon was running).

[wasmshake](https://github.com/sudo-kw/wasmshake) was considered for shrinking the codec WebAssembly and not adopted: the codecs are already size-optimised builds, so large cuts would need profile-guided removal, which can trap on audio variants the samples missed. It was not run.
