const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const ROOM_BYTES = 10;

export const FILE_CHUNK = 12 * 1024;
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT = 4000;
export const HISTORY_LIMIT = 50;
export const KEY_ITERATIONS = 100000;

export function randomRoomCode() {
  const out = [];
  const buf = new Uint8Array(64);
  let offset = buf.length;
  while (out.length < ROOM_BYTES) {
    if (offset >= buf.length) {
      crypto.getRandomValues(buf);
      offset = 0;
    }
    const value = buf[offset++];
    if (value >= 256 - (256 % ALPHABET.length)) continue;
    out.push(ALPHABET[value % ALPHABET.length]);
  }
  return out.join("");
}

export function normalizeRoomCode(input) {
  return String(input || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 20);
}

export function isRoomCode(input) {
  return /^[a-z0-9]{8,20}$/.test(normalizeRoomCode(input));
}

export function formatRoomCode(input) {
  const code = normalizeRoomCode(input);
  if (code.length !== 10) return code;
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

export function cleanName(input) {
  return String(input || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
}

export function safeFileName(input) {
  const name = String(input || "file")
    .replace(/[/\\]/g, "")
    .replace(/["\r\n]/g, "")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
  return name || "file";
}

export function isPeerId(input) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(input || "")
  );
}

export function isInitiator(localId, remoteId) {
  return String(localId) < String(remoteId);
}

export function buildRoomUrl(href, room, pass) {
  const url = new URL(href);
  url.search = "";
  url.searchParams.set("room", normalizeRoomCode(room));
  if (pass) {
    const hash = new URLSearchParams();
    hash.set("p", pass);
    url.hash = hash.toString();
  } else {
    url.hash = "";
  }
  return url;
}

export function readRoomLocation(href) {
  const url = new URL(href);
  const room = normalizeRoomCode(url.searchParams.get("room") || "");
  const rawHash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
  const pass = new URLSearchParams(rawHash).get("p") || "";
  return { room, pass };
}

export async function deriveKey(passphrase, roomId, iterations = KEY_ITERATIONS) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode(`lan-chat:${roomId}`),
      iterations,
      hash: "SHA-256",
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function seal(key, value) {
  const plain = new TextEncoder().encode(JSON.stringify(value));
  if (!key) {
    const out = new Uint8Array(1 + plain.length);
    out[0] = 0;
    out.set(plain, 1);
    return out;
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain)
  );
  const out = new Uint8Array(1 + iv.length + ct.length);
  out[0] = 1;
  out.set(iv, 1);
  out.set(ct, 13);
  return out;
}

export async function open(key, bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data.length < 1) throw new Error("empty frame");
  if (data[0] === 0) {
    if (key) throw new Error("refusing unencrypted frame");
    return JSON.parse(new TextDecoder().decode(data.subarray(1)));
  }
  if (data[0] === 1) {
    if (!key) throw new Error("missing passphrase");
    if (data.length < 14) throw new Error("short frame");
    const iv = data.subarray(1, 13);
    const ct = data.subarray(13);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(plain));
  }
  throw new Error("unknown frame");
}

export function toArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

export function encodeBase64(bytes) {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function decodeBase64(value) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function formatBytes(size) {
  const n = Number(size) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
