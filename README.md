# company55 V3 — photographic depth prototype

Static, self-contained site. Serve this folder as the web root **or** as a GitHub Pages subpath (`/company55-preview/`). All asset URLs are relative to `index.html`.

```bash
# local
python3 -m http.server 4173 --directory site
# subpath check
mkdir -p /tmp/preview/company55-preview && cp -R site/. /tmp/preview/company55-preview/
python3 -m http.server 4174 --directory /tmp/preview
# open http://127.0.0.1:4174/company55-preview/
```

## Features

- Real Carl’s Paracord photography (`assets/photos/`)
- Depth Anything V2 depth maps + BiRefNet masks (`assets/depth`, `assets/masks`, `assets/bg`)
- Three.js depth-parallax shader (foreground moves more than background)
- iOS `DeviceOrientationEvent.requestPermission()` via “Enable spatial view”
- Desktop mouse parallax; touch drag before gyro

Preprocessing: `../tools/depth/`.
