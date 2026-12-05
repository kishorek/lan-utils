# LAN Utils

Public page: https://kishorek.github.io/lan-utils/

Twenty browser tools for devices on the same network. The page is static. After two browsers pair, messages, files, notes, and checks travel on a direct WebRTC line. No account, no install, and no server in the middle of the session.

## Pair

1. Open the page on each device and set a name.
2. If you want encryption, type the same passphrase on both devices **before** the first pairing code. The passphrase is not written into the code. A `#p=` link hash stays in the browser and is not sent to GitHub Pages.
3. On one device, choose **Pair** and **Create pairing code**. Show the QR or copy the text.
4. On the other device, paste or scan that code and choose **Join with this code**.
5. Paste the answer back on the first device and choose **Accept answer**.

Each code pairs one device. Create another for the next one. Joined devices talk to the device that created the session, and that device forwards messages to the others. A speed test uses a direct line only, so a joined device measures the session host.

The code carries only local network addresses (`typ host`). There is no STUN server and no public broker. If the Wi-Fi isolates clients, the status line says there is no direct path.

A passphrase encrypts data-channel messages with AES-GCM. Screen video uses the direct line without that extra encryption. A screen shared by a joined device is visible to the session host. A screen shared by the host is visible to every paired device.

## Tools

Talk: chat, clipboard, broadcast, shared notes, code, workspace.

Share: files and folders, images, PDFs, media playback, screen sharing.

Room: whiteboard, presentation remote, pairing, QR codes.

Network: device-to-device speed, connectivity, a hand-kept device directory, an editable network map, and file checksums.

Directory and map stay in this browser. Notes, chat, drawings, and transfers last for the page session. Files are limited to 100 MB and can be resumed while the sender still has the page open. Transfers are checked with SHA-256.

## Run locally

```bash
npm test
python3 -m http.server 4173
```

Open `http://127.0.0.1:4173/` in two browsers on the same machine or network.
