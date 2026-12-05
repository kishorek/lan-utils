export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function normalizeHash(input) {
  return String(input || "").trim().toLowerCase().replace(/[^0-9a-f]/g, "");
}
