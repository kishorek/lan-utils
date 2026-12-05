import { decodeBase64, encodeBase64 } from "./codec.js";

export function slimSdp(sdp) {
  const lines = String(sdp || "").split(/\r\n|\n/);
  const kept = lines.filter((line) => {
    if (!line.startsWith("a=candidate:")) return true;
    return line.includes(" typ host");
  });
  const body = kept.filter((line, index) => line || index === kept.length - 1).join("\r\n");
  return body.endsWith("\n") ? body : `${body}\r\n`;
}

export function hostCandidateCount(sdp) {
  return String(sdp || "")
    .split(/\r\n|\n/)
    .filter((line) => line.startsWith("a=candidate:") && line.includes(" typ host")).length;
}

function toUrl(bytes) {
  return encodeBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromUrl(text) {
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  return decodeBase64(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodePayload(value) {
  const raw = new TextEncoder().encode(JSON.stringify(value));
  let body = raw;
  let flag = 0;
  if (typeof CompressionStream !== "undefined") {
    const compressed = await deflate(raw);
    if (compressed.length + 1 < raw.length) {
      body = compressed;
      flag = 1;
    }
  }
  const packed = new Uint8Array(1 + body.length);
  packed[0] = flag;
  packed.set(body, 1);
  return `L1${toUrl(packed)}`;
}

export async function decodePayload(text) {
  const compact = String(text || "").trim().replace(/\s+/g, "");
  if (!compact.startsWith("L1")) throw new Error("This is not a LAN Utils pairing code.");
  const packed = fromUrl(compact.slice(2));
  if (packed.length < 2) throw new Error("That pairing code is incomplete.");
  const body = packed.subarray(1);
  const jsonBytes = packed[0] === 1 ? await inflate(body) : body;
  const value = JSON.parse(new TextDecoder().decode(jsonBytes));
  if (!value || typeof value !== "object" || (value.role !== "offer" && value.role !== "answer")) {
    throw new Error("That pairing code does not describe a session.");
  }
  if (typeof value.sdp !== "string" || !value.sdp.includes("v=0")) {
    throw new Error("That pairing code has no connection data.");
  }
  return value;
}

export function safePath(input) {
  return String(input || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/")
    .slice(0, 180);
}

export function missingIndexes(total, parts) {
  const missing = [];
  const count = Math.max(0, Number(total) || 0);
  for (let index = 0; index < count; index += 1) {
    if (!parts[index]) missing.push(index);
  }
  return missing;
}

export function mergeDevices(local, incoming) {
  const map = new Map();
  for (const item of local || []) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of incoming || []) {
    if (!item?.id || !item.name) continue;
    const prev = map.get(item.id);
    if (!prev || Number(item.updated || 0) >= Number(prev.updated || 0)) map.set(item.id, item);
  }
  return [...map.values()];
}

export function vcard({ name, phone, email }) {
  const lines = ["BEGIN:VCARD", "VERSION:3.0"];
  if (name) lines.push(`FN:${name.replace(/[\r\n]/g, " ")}`);
  if (phone) lines.push(`TEL:${phone.replace(/[\r\n]/g, "")}`);
  if (email) lines.push(`EMAIL:${email.replace(/[\r\n]/g, "")}`);
  lines.push("END:VCARD");
  return lines.join("\n");
}
