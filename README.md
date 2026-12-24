# Clipr

<p align="center"><em>Screen recording in, X-ready demo video out, in one export.</em></p>

![Clipr workspace with the sample screen recording loaded, the timeline trimmed to 15 seconds, the vertical 9:16 format selected and the exported result ready to download](docs/screenshot.png)

## Overview

**Clipr** is a browser tool for developers and indie builders who share screen recordings of their projects on X. Recordings are often too long, the wrong shape for phones, or larger than they need to be. Normally that means running a trimmer, then a cropper, then a compressor, and downloading and re-opening the file between each step.

Clipr puts all three into one workspace and one **Export for X** button:

1. **Trim** the recording on a timeline with start and end handles, or use length presets.
2. **Crop** to Horizontal (16:9), Vertical (9:16) or Square (1:1), and drag the preview to choose which part of the frame stays.
3. **Compress** to an H.264 MP4 sized for X, with an estimated file size shown before export.

Clipr opens on a landing page that explains the tool, with features, a 3-step guide and an FAQ. The **Open Clipr**, **Open editor** and **Try sample video** buttons open the workspace, and clicking the logo in the workspace goes back to the landing page.

Clipr is a static site. Video processing runs inside the browser with [FFmpeg compiled to WebAssembly](https://ffmpegwasm.netlify.app/), using the single-threaded core so it works on any static host without special cross-origin headers. There is no login, no server and no upload: the recording never leaves the device.

## Features

- **Load a recording** by drag-and-drop or the file picker (MP4, WebM, MOV and other formats the browser can decode). Clipr shows the file name, duration, resolution and size.
- **Try sample recording** loads a bundled 30-second screen recording, so the tool can be tried in one click.
- **Timeline trimming** with draggable start and end handles over a filmstrip of thumbnails, plus keyboard nudging with the arrow keys (hold Shift for 1-second steps).
- **Length presets**: Full, 15 s, 30 s, 60 s and 2:20. A preset keeps the start point and caps the selection; presets longer than the recording are disabled.
- **Playback controls**: play or pause the selection, scrub, and loop the selection while you adjust the cut.
- **Formats**: Horizontal 16:9 (1280×720), Vertical 9:16 (720×1280) and Square 1:1 (720×720), the resolutions X recommends for playback.
- **Crop position**: drag inside the preview to pan the crop window, use the Left / Center / Right (or Top / Middle / Bottom) buttons, or fine-tune with the slider. The preview always shows exactly what will be exported.
- **Quality levels**: High, Balanced and Small file, each with a target bitrate. Audio is kept as AAC when the recording has it, and can be dropped with a checkbox.
- **Live estimate** of the output resolution, length and file size, with a check against X's upload limits.
- **One-click export** that trims, crops, scales, converts to 30 fps and compresses in a single encode, with a progress bar and a Cancel button.
- **Result panel** with a preview of the exported file and its duration, resolution, size and codecs read back from the output, plus a **Download MP4** button.
- Responsive layout for desktop and mobile.

## X video limits used

These values come from X's official media upload documentation ([Media upload best practices](https://github.com/xdevplatform/docs/blob/main/x-api/media/quickstart/best-practices.mdx)):

| Setting | Value used by Clipr |
| --- | --- |
| Maximum duration (standard accounts) | 20 minutes per Post video |
| Maximum file size (standard accounts) | 512 MB per Post video |
| Minimum duration | 0.5 seconds |
| Recommended resolution | 1280×720 landscape, 720×1280 portrait, 720×720 square |
| Video codec | H.264 High Profile, YUV 4:2:0, progressive, 30 fps |
| Audio codec | AAC LC, stereo |
| Aspect ratio | between 1:3 and 3:1 |

Premium accounts can post longer and larger videos, so Clipr uses the standard-account limits as its reference. The selection is capped at 20 minutes, and the bitrate is lowered automatically if an estimate would exceed 512 MB.

## How it works

1. The selected file is opened in a `<video>` element to read its duration and resolution and to drive the preview. The same file is kept for encoding.
2. The crop rectangle is the largest rectangle of the chosen aspect ratio that fits inside the source frame. It slides along whichever axis has spare room, controlled by the crop position (0 to 1).
3. While exporting, the FFmpeg engine is loaded once from `ffmpeg/` on the same site and the file is written into its in-memory file system.
4. One FFmpeg command does the whole job:
   - `-ss <start> -t <length>` trims the selection,
   - `crop` cuts the chosen window,
   - `scale` fits it to the output size for the format with Lanczos scaling,
   - `fps=30`, `setsar=1` and `format=yuv420p` match X's playback requirements,
   - `libx264` (High profile, target bitrate with a max-rate cap) and `aac` encode the streams,
   - `-movflags +faststart` moves the MP4 index to the front so playback starts quickly.
5. The output is read back and probed by the same engine, and the result panel shows the real duration, resolution, codecs and size of the file you download.

## Tech stack

| Area | Tools |
| --- | --- |
| Markup | Semantic HTML5 with ARIA roles for radio groups and sliders |
| Styling | Hand-written CSS with custom properties, grid and media queries |
| Scripting | Vanilla JavaScript (ES modules), no UI framework |
| Video processing | [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) 0.13 (`@ffmpeg/ffmpeg`) with the single-threaded `@ffmpeg/core` 0.13, including libx264 |
| Media preview | HTML `<video>`, Canvas (timeline thumbnails), Pointer Events (dragging) |
| Fonts | Self-hosted with [Fontsource](https://fontsource.org/): Inter Variable and JetBrains Mono Variable |
| Build tool | [Vite](https://vite.dev/) 8 |

## Project structure

```
clipr/
├── docs/
│   └── screenshot.png            # README screenshot
├── public/
│   ├── favicon.svg               # Site icon (brand mark on a dark rounded square)
│   ├── favicon.png               # 64x64 PNG icon
│   ├── favicon-32.png            # 32x32 PNG icon
│   ├── apple-touch-icon.png      # 180x180 icon for iOS home screens
│   ├── icon-192.png              # 192x192 app icon
│   ├── clipr-logo.png            # Horizontal Clipr logo with transparent background
│   ├── og-image.png              # 1200x630 social share image
│   ├── editor-preview.png        # Screenshot of the editor shown on the landing page
│   ├── ffmpeg/
│   │   ├── ffmpeg-core.js        # FFmpeg WebAssembly engine (single thread)
│   │   ├── ffmpeg-core.wasm
│   │   └── LICENSE
│   └── samples/
│       └── orbit-screen-recording.mp4   # Bundled sample recording
├── src/
│   ├── main.js                   # App state, preview, timeline, crop and export
│   └── styles.css                # All styles and responsive rules
├── index.html                    # Landing page, workspace markup and meta tags
├── vite.config.js                # Vite config (relative base path)
├── package.json
├── package-lock.json
├── LICENSE
└── README.md
```

## Getting started

### Prerequisites

- [Node.js](https://nodejs.org/) **20.19+ or 22.12+** (required by Vite 8)
- npm (bundled with Node.js)
- Git

### Installation

```bash
git clone https://github.com/Crypto001-ai/clipr.git
cd clipr
npm install
```

### Development

```bash
npm run dev
```

Open the local URL printed in the terminal (by default http://127.0.0.1:5173).

### Production build

```bash
npm run build     # outputs the static site to dist/
npm run preview   # serves dist/ locally to check the build
```

## Deployment

The Vite config sets `base: "./"`, so the built files in `dist/` use relative paths and work from a domain root or any subfolder. The FFmpeg engine is loaded with a relative URL from `ffmpeg/` next to `index.html`.

### Vercel

1. Import this repository into Vercel.
2. Vercel detects **Vite** automatically. Keep these settings:
   - **Framework Preset:** Vite
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. Click **Deploy**.

### Other static hosts

Run `npm run build` and upload the **contents** of the `dist/` folder (not the folder itself) to your host, for example Netlify, GitHub Pages or a `public_html` directory. No server-side code and no special headers are needed.

## Performance notes

- The FFmpeg engine is about 33 MB and is downloaded when a recording is loaded or an export starts. After that the browser caches it.
- Encoding runs on a single thread, so export time grows with the length and resolution of the selection. A 15-second 1080p screen recording usually takes well under a minute on a laptop.
- Very large recordings are limited by the memory available to the browser tab.

## Privacy

Everything runs locally in your browser. Recordings are read from your device, processed in the tab and saved back as a download. They are never uploaded anywhere.

## Browser support

Current versions of Chrome, Edge, Firefox and Safari. A file can only be opened if the browser can decode it, so some MOV files recorded with HEVC may not open in every browser.

## Credits

- **Video engine:** [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) (MIT), which bundles [FFmpeg](https://ffmpeg.org/) (LGPL/GPL) and [x264](https://www.videolan.org/developers/x264.html) (GPL).
- **Fonts** (via Fontsource): [Inter](https://fonts.google.com/specimen/Inter) and [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono), both under the SIL Open Font License.
- **Sample recording:** a clip from the ORBIT concept landing page by Adeniran Abdullahi.
- **Build tool:** [Vite](https://vite.dev/).

## License

The source code is released under the [MIT License](LICENSE). The bundled FFmpeg WebAssembly build and the font files keep their own licenses.
