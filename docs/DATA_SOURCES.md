# Data sources and licences

Books data: Open Library (CC0), National Library of Israel, Wikidata (CC0), Hebrew Wikipedia (CC BY-SA), Project Ben-Yehuda (public domain).

Code: AGPL-3.0-or-later. Library locations include OpenStreetMap data © OpenStreetMap contributors, ODbL. IP geolocation (admin only) by [DB-IP](https://db-ip.com), CC BY 4.0.

## Book catalogues the app asks

All free and open; no paid APIs. Each search is logged (`lookups`, `lookup_calls`; summaries in
the views `lookup_source_daily` and `lookup_match_quality`).

- A local copy of Open Library (the monthly dump, CC0), refreshed by `deploy/ol-refresh.sh`.
- A local Hebrew title index from Hebrew Wikipedia, Wikidata, Project Ben-Yehuda and publishers'
  sites (`deploy/refs-refresh.sh`, `server/scripts/sites.js`: only where robots.txt and the terms
  allow; the bot explains itself at `/bot`).
- The National Library of Israel (keyed API), Google Books and Open Library online, throttled.
- A local SearXNG for checking a reading on the web.
