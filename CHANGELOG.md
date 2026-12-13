# Changelog

## Unreleased

- Click a point on the part of the tune bar that plays to jump there. The sound is the one a full run would have at that point, so a note that rings there goes on.
- Fill a faint highlight between the end of the bar and the point you clicked as a jump works. A new click replaces the jump, and pausing or changing tune stops it.
- Show a line under the cursor on the part that plays, with a box above it that gives the time at that point.
- Scan the song that plays in a background worker and keep a saved state every 10 s, so jumps start from a saved state and the page stays free. The worker stops while the music is paused or the tab is hidden.
- Show how far the saved states reach on the playing part of the tune bar, as a faint orange tint that grows while the song is scanned.
- Render the SID chip faster, with the same audio.

## 1.0.1 (2026-12-09)

- Fix silent or quiet drum hits when playing Commando instruments. [#1](https://github.com/angelday/sid-explorer/pull/1)
- Resync the tracker and oscilloscope after song and tune changes in Firefox. [#2](https://github.com/angelday/sid-explorer/pull/2)
- Keep tracker order lists in place between pattern changes so playback redraws less and manual scrolling holds. [#3](https://github.com/angelday/sid-explorer/pull/3)

## 1.0.0 (2026-12-06)

The first public release.

- Classic C64 tunes laid out like a music tracker, played by running each tune's original music code on an emulated 6502 and SID chip
- Song mode with per-voice soloing, a hover piano that shows a voice's notes, and stepping row by row while paused
- Instruments mode: play a tune's instruments yourself, and open an instrument's setup to see how its sound was built
- Readers for Rob Hubbard's player, Dane's (Tour De Force) and Georg Feil's (Synth Sample), which show the composer's own patterns and instruments; Synth Sample also has exact, snapped and event views
- Rows, instruments and blocks rebuilt from chip writes for every other tune
- Open or drop any PSID/RSID file
- 18 built-in tunes, precompiled at build time so they open at once
- Builds to one self-contained HTML file that needs no server
