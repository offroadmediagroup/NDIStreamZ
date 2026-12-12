# NDIStreamZ

Turn websites (YouTube, Twitch, X/Twitter, Instagram, Rumble, Kick, or any URL)
into NDI® sources on your network, on **Windows x64 and Apple silicon Macs (macOS 26+)**.

Each *feed* is a hidden Chromium page that loads the site you choose, stays
signed in between launches, and is published as its own NDI source at the
resolution and frame rate you pick, with the page's audio.

## Features

- Any number of feeds at once, each with its own NDI name.
- Resolution presets (720p, 1080p, 1440p, 4K, vertical 1080×1920 / 720×1280) or custom; 23.976 to 60 fps.
- **Video stream only** pulls each frame straight from the site's video player, at the video's own resolution and without the page's overlays, controls or captions drawn by the site, and fits it to the output with black bars if the shapes differ. **Whole page** sends the page as is.
- Sign in with **Sign in / browse…**: a normal browser window sharing that feed's login profile. Feeds with the same profile share logins; use different profiles for different accounts.
- Live preview in the app. Click, scroll and type on the preview to control the hidden page (press play, pick a stream, dismiss a cookie banner).
- Per-feed audio straight from the page's media elements (no system audio, no virtual audio drivers). Optionally hear it locally.
- **A/V sync for long streams** (see below).
- Settings and feeds are saved; feeds can start automatically when the app opens.

## Keeping audio and video in sync

Video frames are stamped with the computer's clock when Chromium paints them;
audio comes from the sound clock, which runs slightly fast or slow (typically
50 to 500 ppm). Over a multi-hour live stream that difference adds up to
seconds. NDIStreamZ handles it without a restart:

- Audio and video are sent with NDI timecodes from **one shared clock**.
- Audio is continuously, inaudibly resampled (at most ±0.5%) so it tracks
  that clock. The feed header shows the current lock error and correction.
- Big jumps (a stalled tab, an ad break, a stream reconnect) trigger an
  automatic re-lock.
- **Resync A/V** re-locks immediately, and **Audio offset (ms)** shifts audio
  later (positive) or earlier (negative) live, for receivers that need a fixed trim.
- **Live** jumps a live stream back to its live edge, and **Stay at the live
  edge** does that automatically when the player falls more than 8 s behind.

## Requirements

- **NDI runtime**: install [NDI Tools](https://ndi.video/tools/) (free). NDIStreamZ finds the runtime automatically and tells you if it's missing.
- Windows 10/11 x64, or an Apple silicon Mac on macOS 26 or later. Intel Macs aren't supported.
- On macOS, allow **Local Network** access when asked so NDI receivers can discover the feeds.

## Limitations

- DRM-protected video (Netflix, Disney+, paid rentals and similar) renders black. This is a browser restriction.
- Some sites refuse sign-in from embedded browsers. NDIStreamZ presents itself as standard Chrome, which works for Google/YouTube, Twitch, X, Instagram and Rumble at the time of writing, but sites can change this.
- A few sites serve their video from another domain in a way that browsers won't let any page script read (no CORS). For those, *Video stream only* falls back to cropping the rendered page around the video, and the feed header says so. Audio from such videos may also be silent.
- Audio from media inside cross-origin iframes (for example an embedded player on a third-party site) isn't captured. Open the player's own page instead.

## Installing the builds

Every push to `main` builds both installers and publishes them on the repo's **Releases** page as `v<version>-build.<n>`. Pushing a tag like `v0.2.0-beta.1` publishes a pre-release. Pull requests build too, with the installers kept on the run page for 14 days. Builds run on our own PC and Mac; see [docs/BUILD-MACHINES.md](docs/BUILD-MACHINES.md) to set them up or switch back to GitHub's machines.

- **Windows**: run `NDIStreamZ-Windows-x64.exe`. SmartScreen may warn because the build isn't code-signed yet: *More info → Run anyway*.
- **macOS**: open `NDIStreamZ-MacOS-Arm64.dmg` and drag NDIStreamZ to Applications. The build isn't notarized yet, so the first time you open it macOS blocks it: go to *System Settings → Privacy & Security*, click **Open Anyway**, and confirm.

## Development

```bash
npm install
npm start          # run the app
npm run check      # syntax check
npm test           # unit tests (set NDISTREAMZ_NDI_LIB to a mock or real libndi to include the NDI test)
npm run dist:win   # build on Windows
npm run dist:mac   # build on macOS
```

### How it works

```
 ┌──────── control window (src/renderer) ────────┐
 │ feeds, settings, preview, remote input        │
 └───────────────▲───────────────────────────────┘
                 │ IPC
 ┌───────────────┴─── main process (src/main) ───┐
 │ Feed: offscreen BrowserWindow per site        │
 │   paint event → BGRA frame (crop/letterbox)   │──┐
 │ feed-preload: Web Audio tap → PCM + timestamp │──┤
 └───────────────────────────────────────────────┘  │
 ┌─── sender-worker (one thread per feed) ────────┐  │
 │ AudioAligner (drift correction) + NDI sender  │◀─┘
 │ via koffi FFI → NDI runtime                   │
 └───────────────────────────────────────────────┘
```

- `src/main/ndi.js`: NDI bindings loaded at runtime with [koffi](https://koffi.dev) (no native compile step).
- `src/main/av-sync.js`: the audio/video clock alignment.
- `vendor/ndi/`: optionally bundle the NDI runtime inside the app (see the README there and the NDI SDK license).

### Code signing (later)

To ship signed builds, add `CSC_LINK`/`CSC_KEY_PASSWORD` (Windows and macOS
certificates) and `APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID`
(notarization) as repository secrets, remove `"identity": "-"` and set
`"hardenedRuntime": true` in `package.json`. The entitlements in
`build/entitlements.mac.plist` already allow loading the NDI runtime.

---

NDI® is a registered trademark of Vizrt NDI AB.
