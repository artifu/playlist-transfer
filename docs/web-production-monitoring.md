# PlaylistXfer production monitoring

The GitHub monitor remains the backstop and opens/closes the incident issue. Its 15-minute schedule is intentionally offset from the hour boundary; [GitHub can delay or drop scheduled runs](https://docs.github.com/en/actions/how-tos/troubleshoot-workflows#scheduled-workflows-running-at-unexpected-times). Do not treat a green run as evidence of continuous coverage. `/health` returns `degraded` with HTTP 200 when one configured Spotify ingestion backend is unavailable or the Apple developer token is nearing expiry, and `unhealthy` with HTTP 503 when neither ingestion backend is available or the required Apple token is invalid, expired, or missing.

## Independent monitor setup (not provisioned)

Use a user-owned [Checkly Hobby account](https://www.checklyhq.com/pricing/) with a verified alert email. The current plan includes 10,000 API check runs per month and email notifications. Configure one location and a 15-minute interval for each of the three probes below: 8,928 base API runs in a 31-day month. Leave room for setup and retries; start without automatic retries, alert after two consecutive failures to avoid paging on a single transient, and send one recovery notification. Do not enable a trial, paid tier, or parallel locations. Check quota and alert settings before going live.

| Check | Request | Pass condition |
| --- | --- | --- |
| Health and redundancy | `GET https://playlistxfer.com/health` | HTTP 200, `$.ok = true`, `$.status = healthy`, and both `$.dependencies.spotifyIngestionPrimary.ok` and `$.dependencies.spotifyIngestionFallback.ok` are `true`. Use a timeout above the 15-second dependency deadline. |
| Spotify preview | `POST https://playlistxfer.com/api/spotify/public-playlist-preview` with `{"input":"<dedicated public test playlist>"}` | HTTP 200, non-null `$.playlist`, non-null `$.tracks[0]`. Use the same synthetic fixture as the GitHub monitor, never a customer link. |
| Apple Music catalog | `POST https://playlistxfer.com/api/apple-music/catalog-search` with `{"term":"The Beatles","limit":1}` | HTTP 200 and non-null `$.results[0]`. Set a fresh `x-playlisttransfer-session` UUID on each run; do not reuse a real user session. |

Use `Content-Type: application/json` on both POSTs. Keep the monitor private and use only the public synthetic fixture. Before enabling probes, verify the provider's retention settings and scrub request/response details from stored runs where supported; omit playlist URLs, track data, and session identifiers from alert messages. No Cloudflare, Apple, or GitHub credential is needed for these probes. Do not add Apple authorization or playlist writes to the synthetic check.

Confirm all three live checks pass and use the provider's alert verification flow to confirm delivery and recovery without breaking production. Leave GitHub Actions enabled until the external alerts, recovery and cadence are verified. Compare actual timestamps during the first day.
