---
"@magplay/server": patch
---

The built-in index keeps seeder counts fresher: torrents it already has are counted again when other nodes list them and their count is over 30 days old, starting with those that seemed to have no seeders. Debug shows how many were seen, recounted and found to have seeders again.
