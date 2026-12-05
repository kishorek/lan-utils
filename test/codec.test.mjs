import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRoomUrl,
  cleanName,
  decodeBase64,
  deriveKey,
  encodeBase64,
  formatRoomCode,
  isInitiator,
  isPeerId,
  isRoomCode,
  normalizeRoomCode,
  open,
  randomRoomCode,
  readRoomLocation,
  safeFileName,
  seal,
} from "../js/codec.js";
import { inboxTopic, presenceTopic } from "../js/signal.js";

test("room codes use the unambiguous alphabet", () => {
  for (let i = 0; i < 30; i += 1) {
    const code = randomRoomCode();
    assert.match(code, /^[23456789abcdefghjkmnpqrstuvwxyz]{10}$/);
    assert.equal(formatRoomCode(code), `${code.slice(0, 5)}-${code.slice(5)}`);
    assert.equal(isRoomCode(formatRoomCode(code)), true);
  }
});

test("normalize strips separators and rejects topic metacharacters", () => {
  assert.equal(normalizeRoomCode(" AB3K-9QmP "), "ab3k9qmp");
  assert.equal(normalizeRoomCode("a/b+c#d"), "abcd");
  assert.equal(isRoomCode("short"), false);
  assert.equal(isRoomCode("////////"), false);
});

test("names and file names lose control characters", () => {
  assert.equal(cleanName("  Ada\nLovelace\u0000  "), "Ada Lovelace");
  assert.equal(cleanName("x".repeat(40)).length, 32);
  assert.equal(safeFileName('../notes".pdf'), "notes.pdf");
  assert.equal(safeFileName("   "), "file");
});

test("exactly one side initiates", () => {
  const left = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
  const right = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2";
  assert.equal(isInitiator(left, right), true);
  assert.equal(isInitiator(right, left), false);
  assert.equal(isPeerId(left), true);
  assert.equal(isPeerId("not a peer"), false);
});

test("topics stay inside the room prefix", () => {
  const room = normalizeRoomCode("k7nqm-4px2r");
  const peer = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
  assert.equal(presenceTopic(room), `lanchat/v1/${room}/presence`);
  assert.equal(inboxTopic(room, peer), `lanchat/v1/${room}/to/${peer}`);
  assert.equal(presenceTopic(room).includes("+"), false);
  assert.equal(presenceTopic(room).includes("#"), false);
});

test("share links round-trip the passphrase", () => {
  const url = buildRoomUrl("https://example.com/lan-utils/?old=1", "k7nqm4px2r", "a b&c/ö");
  assert.equal(url.searchParams.get("room"), "k7nqm4px2r");
  assert.equal(url.searchParams.get("old"), null);
  const read = readRoomLocation(url.href);
  assert.equal(read.room, "k7nqm4px2r");
  assert.equal(read.pass, "a b&c/ö");
  const openRoom = buildRoomUrl(url.href, "k7nqm4px2r", "");
  assert.equal(openRoom.hash, "");
});

test("base64 round-trips every byte", () => {
  const bytes = new Uint8Array(256);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i;
  assert.deepEqual(decodeBase64(encodeBase64(bytes)), bytes);
});

test("frames round-trip with and without a passphrase", async () => {
  const room = "k7nqm4px2r";
  const key = await deriveKey("correct horse", room, 1000);
  const payload = { t: "chat", text: "patch bay" };
  const sealed = await seal(key, payload);
  assert.equal(sealed[0], 1);
  assert.deepEqual(await open(key, sealed), payload);

  const plain = await seal(null, payload);
  assert.equal(plain[0], 0);
  assert.deepEqual(await open(null, plain), payload);

  await assert.rejects(() => open(null, sealed));
  await assert.rejects(() => open(key, plain));
  const tampered = new Uint8Array(sealed);
  tampered[tampered.length - 1] ^= 0xff;
  await assert.rejects(() => open(key, tampered));

  const other = await deriveKey("other horse", room, 1000);
  await assert.rejects(() => open(other, sealed));
});
