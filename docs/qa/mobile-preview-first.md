# Mobile preview-first transfer flow

Branch: `fix/mobile-preview-first`, based on `d97db2a`.

Implementation uses the shipped iOS source (`ImportView.swift` action hierarchy) as the reference: link → preview + Match → review + Create. No iOS code, matching logic, analytics calls, monitoring, SEO metadata, App Store URL, or ads were changed.

- Click and Enter use the existing form submit handler; paste only updates input state.
- Submit blurs the input, prevents duplicate requests, and reveals progress in the result area. Completion focuses and scrolls to the actual preview/review.
- Preview shows the playlist title, count and songs, with Match beside the result. Review puts Create after its summary and before the detailed metrics/song groups.
- No standalone Apple connection card is shown. Create starts authorization only if needed. Cancellation and create errors retain review and retry.
- Navigation follows the flow; narrow inputs can stack Preview below the field. Long names wrap; buttons can grow vertically; result padding includes the safe-area inset. Mobile hides the duplicate landing CTA.

## Executed validation

- `npm test`: 57 passing tests, including four new flow tests with a simulated DOM and API/MusicKit responses.
- `npm run check`: passed.
- `npm run build`: passed.
- `git diff --check`: passed.
- Flow tests cover submit/keyboard blur, paste without submit, loading then real preview rendering, Match/Create visibility, invalid/private input recovery, matching without authorization, cancellation and repeat attempt, and connected Create without authorization.

These are automated behavior checks, not browser layout or real Apple/Spotify integration tests.

## Pending browser/device validation

No iPhone, iOS simulator, Android device, or desktop visual validation completed. No mobile screenshots captured. Do not treat this change as release-validated.

Concrete environment blockers:

- `xcrun simctl list devices booted`: CoreSimulatorService connection invalid; unable to locate device set.
- Local web server: `listen EPERM: operation not permitted 127.0.0.1:8792`.
- Playwright Chrome launch terminated; Playwright WebKit executable is not installed.
- Connected Chrome cannot reach a local server that failed to start. Browser security policy rejects local `file:` navigation; no workaround was attempted.

Before release, run Safari iPhone/simulator at 390×844 and 320×568, Android Chrome, and desktop Chrome. Check real keyboard dismissal, visual viewport/Safari toolbar, horizontal overflow, visible preview title/count/songs and review/Create, long titles/buttons, invalid/private links, authenticated Create, and authorization cancel/retry. Capture Link → Preview → Review at both mobile widths. Use a test Apple Music library for the final create check.

No deploy, push, or publication performed. Existing modifications in the original checkout were left untouched, including `docs/roadmap.md` and deployment files.
