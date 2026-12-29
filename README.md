# Rose Meter for the browser

Compare your song to a reference: tone and loudness, side by side. Your songs never leave your device.

Open `index.html` in a browser. There is nothing to install or build.

Press Play to switch between the two songs at matched loudness. Open "Which part to compare" to pick a section of each song: drag to select, scroll to zoom.

## How accurate it is
WAV, FLAC and AIFF give the same numbers as the Rose Meter plugin. Browsers cut decoded MP3s off at 0 dB, so a loud MP3's PLR (peak to loudness) is left blank. The mono loss behind the phase warning is only on this page, so there is no plugin number to match.

## Files
- `src/loudness.js`: the measuring, a port of the plugin's code. It runs in a background worker.
- `src/decode.js`: reads a song at its own sample rate.
- `src/words.js`: the plain-language summary.
- `src/main.js`: the page.

Don't rename `loudness.js` back to `analyse.js`: ad blockers block that name.

## Testing
- `node test/units.mjs` checks the mono loss and the loudest part on signals with known answers.
- `node test/compare.mjs [songs...]` checks every number against the plugin. It needs ffmpeg and a built copy of the plugin's test program next to this folder.
- `node tools/serve.mjs` serves the page at http://localhost:5178 on this computer only.

The fonts are Space Grotesk and Merriweather Sans (SIL Open Font License, see `fonts/`). The look matches https://roseguardmusic.com/.

## Licence
GNU Affero General Public License v3 (`LICENSE`). The fonts have their own licence, above.
