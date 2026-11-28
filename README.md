# KatzCam Server

Use your own IP camera on your own network, without the maker's cloud or app:
video, sound, talk-back and pan/tilt, straight from the camera.

**Status: early.** There is a protocol library, a camera diagnosis and a first web
interface (connect a camera, watch, listen, talk, move). The Frigate integration
is not here yet.

## Run the web interface

Needs Node 22.18 or newer and `openssl`.

    npm install
    npm start                              # this machine: http://127.0.0.1:8080
    KATZCAM_HOST=<lan ip> npm start        # your network, https (self-signed)

The access password is generated in `data/access.json` (or set
`KATZCAM_PASSWORD`). Camera passwords are stored in `data/`, unencrypted, readable
only by your user: protect that machine, and never expose the server to the
internet. Docker packaging is not done yet.

## Deploy it yourself

You need a Linux machine on the same network as the cameras (a small PC or a
Raspberry Pi class board with a 64-bit system should do; only x86 and Apple
Silicon were tried). Docker's host network is required: the camera sends video
over UDP straight to the server.

**1. Get the code**

    git clone https://github.com/theguitarvity/katzcam-server.git
    cd katzcam-server

**2a. With Docker Compose**

    KATZCAM_HOST=<this machine's LAN ip> docker compose up -d --build

**2b. Without Compose**

    docker build -t katzcam-server .
    docker run -d --name katzcam --restart unless-stopped --network host \
      -e KATZCAM_HOST=<this machine's LAN ip> -v katzcam-data:/data katzcam-server

**3. Get the access password**

    docker exec katzcam cat /data/access.json

**4. Open** `https://<lan ip>:8080`, accept the self-signed certificate, and use
"Conectar câmera".

**Update:** `git pull`, then repeat step 2 (`docker rm -f katzcam` first without
Compose). Your cameras stay in the `katzcam-data` volume.

**Do not** publish port 8080 to the internet. From outside, use a VPN.

## Check your camera

Needs Node 22.18 or newer, and the camera's **local access password** (not your
account password in the maker's app).

    npm install
    CAMERA_PASSWORD='...' npm run diagnose -- <camera-ip>

Add `--move` to move the lens one step right and back, `--json` for a report. The
report holds no password, address or media, so you can share it to help the
compatibility list.

## Compatibility

Measured on **one** camera of the Yoosee family (two stacked lenses). Please do
not assume yours works until the diagnosis says so.

| Feature | How | Seen on that camera |
|---|---|---|
| Video | RTSP, RTP over UDP, H.265 | yes |
| Sound | PCMA 16 kHz | arrives |
| Pan/tilt | ONVIF ContinuousMove | yes, fixed steps |
| Talk-back | vendor RTSP command | accepted; not yet heard |
| Alarms | none found | no |

## Security

On the measured camera, pan/tilt and talk-back need **no password**, and telnet is
open. Keep such cameras on an isolated network, never reachable from the internet.
Run this only against cameras you own or are allowed to manage.

## Layout

- `packages/core` — protocol code, no runtime dependencies; sockets and MD5 are
  injected (`@katzcam/core/node` provides them for Node).
- `packages/server` — the self-hosted web interface.

## License

Apache-2.0. See `NOTICE`.
