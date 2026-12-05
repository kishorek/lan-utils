# LAN Chat

Public page: https://kishorek.github.io/lan-utils/

A static chat page for devices on the same network. Nothing in the conversation is stored on a server you run.

Open the page on each device, start a room or join with the code, and talk. After the browsers connect, messages and files travel on a direct WebRTC line. On a normal home or office network that path stays on the LAN.

## What the public broker sees

The page uses a public MQTT broker (HiveMQ, then EMQX, then the Mosquitto test server) only to introduce browsers: presence and WebRTC setup. It does not carry the chat. Anyone who knows the room code can attempt to join, because the broker is shared.

A passphrase encrypts chat and file bytes in the browser with AES-GCM before they are sent. The key never goes to the broker. Put the passphrase in the link hash only when you use **Copy link**; the hash is not sent to GitHub Pages.

There is no relay. Guest Wi-Fi that blocks device-to-device traffic will fail the direct line, and the people list says so.

## Run locally

```bash
npm test
python3 -m http.server 4173
```

Open `http://127.0.0.1:4173/` in two browsers on the same machine or network.
