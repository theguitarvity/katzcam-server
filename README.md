<p align="center"><img src="docs/logo.svg" width="112" alt="KatzCam logo"></p>

# KatzCam Server


Use your own IP camera on your own network, without the maker's cloud or app:
video, sound, talk-back and pan/tilt, straight from the camera.

**Status: early.** There is a protocol library, a camera diagnosis and a web
interface with accounts for the people at home. The Frigate integration is not
here yet.

## Supported cameras

| Brand / app | Status |
|---|---|
| **Yoosee** | **tested**, on one model (two stacked lenses) |
| **iCSee** | in development |
| Other brands | in development |

"Tested" means one real camera. Run the diagnosis on yours and share the result
(see [CONTRIBUTING](CONTRIBUTING.md)).

## Run the web interface

Needs Node 22.18 or newer and `openssl`.

    npm install
    npm start                              # this machine: http://127.0.0.1:8080
    KATZCAM_HOST=<lan ip> npm start        # your network, https (self-signed)

On the first start an `admin` account is created; its password is in
`data/access.json` (or set `KATZCAM_PASSWORD`). Camera passwords are stored in
`data/`, unencrypted, readable only by the server's user: protect that machine,
and never expose the server to the internet.

## A certificate for a name

Some browsers, LG webOS TVs among them, refuse the self-signed certificate. Give
the server a name that resolves to its address on your network, get a
certificate for it (a DNS challenge needs no open port), and put `name`,
`cert.pem` and `key.pem` in a `tls` folder inside the data directory. Restart
once; later renewals are picked up by themselves. Access by address keeps
working with the self-signed certificate. A public certificate lists the name in
public logs.

## Sign in with the phone

The sign-in page can show a QR code (a television shows it at once). The phone's
camera opens it in the KatzCam app, which shows the same four digits and asks for
approval; the screen then signs in as the person who approved. A code lasts two
minutes and works once. The server needs a certificate the phone trusts.

Sessions last 30 days and survive a restart; only their digests are stored.

## On a television

Open the address with `?tv` (what a television app should load): cameras only,
driven by the remote. On the list, arrows choose and OK (or its number) opens.
While watching, left and right (or CH) change camera, up and down change lens,
the red button toggles sound and Back returns; OK starts moving, where arrows
move one step until OK or Back.

On the television a side menu has refresh, renaming, settings (theme, opening the
last camera, the button legend), signing out and closing the app. Administrators
can rename a camera there, or beside its title in the normal page.

## Browsers without H.265

The cameras send H.265, which several browsers (many on Linux) cannot decode.
For those the server converts with `ffmpeg` to H.264, or to one JPEG per picture
when the browser's decoder fails (seen on an LG webOS TV), while they watch, play
a recording or load a picture; at most three at once. Other browsers get the video
untouched. The Docker image includes ffmpeg; without Docker install it, built
with libx264, to have this.

## Forgot the password

On the server's machine, ask for a temporary one (the default account is `admin`;
an unknown name becomes a new administrator), then restart the server:

    docker exec katzcam node packages/server/src/reset-password.ts admin
    docker restart katzcam

Without Docker: `npm run reset-password -w @katzcam/server -- admin`, with the
same `KATZCAM_DATA` as the server. Signing in with it only allows choosing a new
password.

## People at home

The administrator opens "Pessoas e grupos" and:

1. creates a **group** (for example "Moradores"), picks its cameras and whether
   members may listen, move or talk;
2. adds each **person** with a user name and password, and picks their groups.

Members see only the cameras of their groups, never a camera's address or
password, and the server refuses what their groups do not grant. A person with no
group sees nothing. This controls access through the server only: a camera that
accepts movement without a password can still be reached directly by other
devices on its network.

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

**3. Get the administrator's password** (user `admin`)

    docker exec katzcam cat /data/access.json

**4. Open** `https://<lan ip>:8080`, accept the self-signed certificate, and use
"Conectar câmera".

**Update:** `git pull`, then repeat step 2 (`docker rm -f katzcam` first without
Compose). Your cameras stay in the `katzcam-data` volume.

**Do not** publish port 8080 to the internet. From outside, use a VPN.

## Record

An administrator opens a camera and turns on "Gravar". The server then keeps its
own session to that camera and writes the video exactly as it arrives (no
re-encoding, no sound) in files of about one minute under `data/recordings`.
The oldest are deleted past `KATZCAM_RECORD_GB` (default 20) or
`KATZCAM_RECORD_DAYS` (default 7). Only administrators see the history.
Recordings are not encrypted: protect the server. Removing a camera deletes its
recordings.

## Find your camera

"Conectar câmera" has "Procurar câmeras na rede", so you need not type the
address. It tries port 554 on the 254 addresses of each network the server is on
(a /24 around its own) and lists those that answer RTSP, without sending a
password. It takes about 12 seconds. A listed address may be a recorder or
another RTSP device: "Testar câmera" tells. A camera on another subnet or VLAN is
not found; type its address.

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

- `packages/core` — protocol library: `domain` (pure rules), `protocols` (RTSP,
  ONVIF, talk), `application` (diagnosis, movement, talk pacing), `adapters`
  (sockets for Node). No runtime dependencies.
- `packages/server` — the web interface: `domain`, `application`,
  `infrastructure`, `presentation`, wired in `src/server.ts`.

Rules for changing the code are in [AGENTS.md](AGENTS.md).

## Support the project

KatzCam is built on personal time and money. It is free and open source, and stays
that way. If it is useful to you, you can help pay for cameras to test and the
time to add new brands:

**[Support on Patreon](https://www.patreon.com/c/mrlopito)**

## License

Apache-2.0. See `NOTICE`.
