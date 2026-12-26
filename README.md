# Variometer

Reads a phone's real 3-axis magnetometer, flags changes in the magnetic field, and records unprocessed sound on the same clock. Plain HTML, CSS and JavaScript with no build step and no server code. Recordings stay on the phone.

## Run it

Sensors and the microphone need an `https` address. Put this folder on any static host. `vercel.json` sets the right headers for Vercel.

On an Android phone, open the address in Chrome. Then, once only:

1. Open `chrome://flags/#enable-experimental-web-platform-features` in a new tab.
2. Set Experimental Web Platform features to Enabled and tap Relaunch.
3. Return to the app. Use Chrome's menu, Add to Home screen, to install it.

| | Field | Sound |
|---|---|---|
| Chrome on Android, switch on | yes | yes |
| Chrome on Android, switch off | no | yes |
| iPhone, any browser | no, Apple doesn't expose it | yes |

## Android app

`android/` wraps the same pages and reads the magnetometer, motion sensors and microphone straight from Android, so it needs no Chrome switch. Every push to `main` builds it, tries it on an Android 12 emulator and publishes `Variometer.apk` under Releases.

For the web version on Vercel, set the project's root directory to `web`.

## Files

Paths are inside `web/`.

| File | Job |
|---|---|
| `js/sensors.js` | Magnetometer, movement check, microphone |
| `viewer.html`, `js/viewer.js`, `js/link.js` | Computer view over Wi-Fi. `LinkServer.java` serves it from the phone |
| `js/i18n.js`, `js/es.js` | Languages. Phrases are English in the code, with their Spanish in `es.js` |
| `js/native.js` | Bridge to the Android app |
| `js/dsp.js` | Zeroing, flags, spectra, WAV. No browser code |
| `js/capture-worklet.js` | Copies microphone samples untouched |
| `js/phone.js` | Phone profiles (Redmi 9) and the tuning calculation |
| `js/recorder.js`, `js/store.js` | Sessions, saved every two seconds |
| `js/analysis.js` | Chance test for matching sounds and field changes, blind check |
| `js/report.js`, `js/zip.js` | Exported report and ZIP |
| `js/review.js`, `js/draw.js`, `js/app.js` | Playback and export, charts, screens |

## Numbers worth knowing

- Chrome limits the magnetometer to 10 readings a second and rounds to 0.01 µT, so changes faster than 5 Hz, including mains hum, are out of reach.
- Sound is requested with echo cancelling, noise reduction, automatic gain and voice isolation off. It is saved as 24-bit mono WAV at the microphone's own rate, and each session shows what the phone confirmed.

Fira Sans is included under the SIL Open Font License (`fonts/OFL.txt`).
