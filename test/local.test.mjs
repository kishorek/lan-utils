import test from "node:test";
import assert from "node:assert/strict";
import { applyDraw } from "../js/draw.js";
import { normalizeHash, sha256Hex } from "../js/hash.js";
import { decodePayload, encodePayload, mergeDevices, missingIndexes, safePath, slimSdp, vcard } from "../js/pack.js";

test("slim SDP keeps host candidates and drops the rest", () => {
  const sdp = [
    "v=0",
    "o=- 1 1 IN IP4 0.0.0.0",
    "a=candidate:1 1 udp 2122260223 192.168.1.5 5000 typ host",
    "a=candidate:2 1 udp 1686052607 1.2.3.4 5000 typ srflx raddr 0.0.0.0 rport 0",
    "a=candidate:3 1 udp 2122260223 abcd.local 5000 typ host",
    "",
  ].join("\r\n");
  const slim = slimSdp(sdp);
  assert.match(slim, /192\.168\.1\.5/);
  assert.match(slim, /abcd\.local/);
  assert.equal(slim.includes("srflx"), false);
  assert.equal(slim.includes("1.2.3.4"), false);
  assert.ok(slim.endsWith("\r\n"));
});

test("pairing codes round-trip and reject junk", async () => {
  const code = await encodePayload({ role: "offer", sdp: "v=0\r\n", name: "Ada", room: "k7nqm4px2r" });
  assert.match(code, /^L1[A-Za-z0-9_-]+$/);
  const back = await decodePayload(`  ${code.slice(0, 8)} ${code.slice(8)} `);
  assert.equal(back.name, "Ada");
  assert.equal(back.room, "k7nqm4px2r");
  await assert.rejects(() => decodePayload("nope"));
  await assert.rejects(() => decodePayload("L1aaaa"));
});

test("missing chunks, paths, contacts, and directory merges", () => {
  const parts = [new Uint8Array([1]), undefined, new Uint8Array([3])];
  assert.deepEqual(missingIndexes(3, parts), [1]);
  assert.equal(safePath("..\\notes\\..\\a\\b"), "notes/a/b");
  assert.match(vcard({ name: "Ada\nLovelace", phone: "555", email: "ada@lab.test" }), /FN:Ada Lovelace/);
  const merged = mergeDevices(
    [{ id: "a", name: "Old", updated: 1 }, { id: "b", name: "Keep", updated: 5 }],
    [{ id: "a", name: "New", updated: 2 }, { id: "c" }, { id: "d", name: "Phone", updated: 1 }]
  );
  assert.equal(merged.find((item) => item.id === "a").name, "New");
  assert.equal(merged.find((item) => item.id === "b").name, "Keep");
  assert.equal(merged.some((item) => item.id === "c"), false);
  assert.equal(merged.find((item) => item.id === "d").name, "Phone");
});

test("drawing ops undo and clear", () => {
  let ops = [];
  ops = applyDraw(ops, { kind: "pen", points: [[0, 0]] });
  ops = applyDraw(ops, { kind: "rect", x: 0, y: 0, w: 1, h: 1 });
  assert.equal(ops.length, 2);
  ops = applyDraw(ops, { kind: "undo" });
  assert.equal(ops.length, 1);
  ops = applyDraw(ops, { kind: "clear" });
  assert.deepEqual(ops, []);
});

test("sha256 matches the empty and abc vectors", async () => {
  assert.equal(
    await sha256Hex(new Uint8Array()),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
  );
  assert.equal(
    await sha256Hex(new TextEncoder().encode("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
  assert.equal(normalizeHash(" BA78-16 "), "ba7816");
});
