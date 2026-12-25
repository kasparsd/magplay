# Touch devices: no accidental zoom (2026-12-25)

**Problem.** On iOS, tapping a field zoomed the page and left it zoomed: fields inherited the 15px body text, and iOS zooms into anything under 16px.

**Change.** Fields and selects are at least 16px; double-tap zoom is off on controls; touch rules in `styles/touch.css` (see [User interface](../user-interface.md#visual-and-layout)).

**Validation.** `tests/e2e/layouts.test.js` asserts, on each device size, that no field on the home, search, Explore, torrent and Settings pages computes under 16px. Run in Chromium with device emulation. Not tried on a physical iOS or Android device or in WebKit.
