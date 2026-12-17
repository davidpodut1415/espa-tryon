# Espadrilles try-on demo — Vosto Baby Silk Faggio
- `index.html` — whole app (three.js + tracker + shoe model + product-photo textures, no network needed)
- `vosto-baby-silk-faggio.glb` — the shoe pair as a standard glTF model (also built in the page; `.glb` button re-exports it)
- `serve.mjs` — `node serve.mjs`, then open the printed https://<your-LAN-IP>:8443 on the phone (accept the self-signed cert warning)
- `build/` — sources (`npm i && node build.mjs`); `build/prep.py` extracts outline + textures from the product photos
Use: phone flat on the floor/stand, back camera down → step out of frame (4 s floor calibration) → step in barefoot/socks.
