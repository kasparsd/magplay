---
"@magplay/server": patch
---

Fixed the example Nginx reverse proxy configuration, which dropped the port. If you copied it and serve magplay on a non-default port, replace $host with $http_host in the Host and X-Forwarded-Host lines.
