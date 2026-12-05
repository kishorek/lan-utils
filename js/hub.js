import { safeFileName, encodeBase64, decodeBase64 } from "./codec.js";
import { sha256Hex } from "./hash.js";
import { missingIndexes, safePath } from "./pack.js";

const CHUNK = 16 * 1024;

export function createHub({ send, sendTo, state, changed }) {
  const outgoing = new Map();
  const incoming = new Map();
  let frame = 0;
  const pending = new Set();

  function touch(purpose) {
    pending.add(purpose || "files");
    pending.add("workspace");
    if (frame) return;
    const schedule = globalThis.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
    frame = schedule(() => {
      frame = 0;
      for (const id of pending) changed(id);
      pending.clear();
    });
  }

  function upsert(view) {
    const index = state.transfers.findIndex((item) => item.id === view.id);
    if (index === -1) state.transfers.unshift(view);
    else state.transfers[index] = { ...state.transfers[index], ...view };
    touch(view.purpose || state.transfers.find((item) => item.id === view.id)?.purpose);
  }

  async function sendChunk(id, index, target) {
    const record = outgoing.get(id);
    if (!record) return;
    const slice = record.bytes.subarray(index * CHUNK, Math.min(record.bytes.length, (index + 1) * CHUNK));
    const message = { t: "file-chunk", id, i: index, n: record.n, d: encodeBase64(slice) };
    if (target) await sendTo(target, message);
    else await send(message);
  }

  async function sendFiles(fileList, purpose) {
    for (const file of fileList) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const id = crypto.randomUUID();
      const n = Math.max(1, Math.ceil(bytes.length / CHUNK) || 1);
      const meta = {
        id,
        name: safeFileName(file.name),
        path: safePath(file.webkitRelativePath || file.name),
        mime: file.type || "application/octet-stream",
        size: bytes.length,
        sha256: await sha256Hex(bytes),
        n,
        purpose,
      };
      outgoing.set(id, { ...meta, bytes });
      upsert({ ...meta, direction: "out", status: "sending", progress: 0, ok: null, url: "", fromName: "You" });
      await send({ t: "file-meta", ...meta });
      for (let index = 0; index < n; index += 1) {
        await sendChunk(id, index);
        upsert({
          id,
          purpose,
          progress: Math.round(((index + 1) / n) * 100),
          status: index + 1 === n ? "sent" : "sending",
        });
      }
    }
  }

  async function finish(record) {
    const { meta, parts } = record;
    const all = new Uint8Array(meta.size);
    let offset = 0;
    for (const part of parts) {
      if (!part) return;
      all.set(part, offset);
      offset += part.length;
    }
    const actual = await sha256Hex(all);
    const ok = actual === meta.sha256;
    const url = URL.createObjectURL(new Blob([all], { type: meta.mime }));
    upsert({
      id: meta.id,
      status: ok ? "ready" : "mismatch",
      progress: 100,
      ok,
      url,
      actual,
      purpose: meta.purpose,
    });
  }

  async function onMessage(message) {
    if (message.t === "file-meta") {
      if (incoming.has(message.id) || outgoing.has(message.id)) return;
      incoming.set(message.id, { meta: message, parts: new Array(message.n), got: 0 });
      upsert({
        id: message.id,
        name: message.name,
        path: message.path,
        mime: message.mime,
        size: message.size,
        sha256: message.sha256,
        purpose: message.purpose,
        n: message.n,
        direction: "in",
        status: "receiving",
        progress: 0,
        ok: null,
        url: "",
        fromName: message.fromName || "Device",
        from: message.from,
      });
      return;
    }
    if (message.t === "file-chunk") {
      const record = incoming.get(message.id);
      if (!record || record.parts[message.i]) return;
      try {
        record.parts[message.i] = decodeBase64(message.d || "");
      } catch {
        return;
      }
      record.got += 1;
      const progress = Math.round((record.got / record.meta.n) * 100);
      upsert({ id: message.id, purpose: record.meta.purpose, progress, status: "receiving" });
      if (record.got === record.meta.n) await finish(record);
      return;
    }
    if (message.t === "file-need") {
      const record = outgoing.get(message.id);
      if (!record) {
        if (message.from) await sendTo(message.from, { t: "file-gone", id: message.id });
        return;
      }
      const wanted = Array.isArray(message.missing) ? message.missing.slice(0, 500) : [];
      for (const index of wanted) {
        if (index >= 0 && index < record.n) await sendChunk(message.id, index, message.from);
      }
      return;
    }
    if (message.t === "file-gone") {
      upsert({ id: message.id, status: "gone" });
    }
  }

  function resume(id) {
    const record = incoming.get(id);
    if (!record) return;
    const missing = missingIndexes(record.meta.n, record.parts);
    if (!missing.length || !record.meta.from) return;
    sendTo(record.meta.from, { t: "file-need", id, missing: missing.slice(0, 500) });
    upsert({ id, purpose: record.meta.purpose, status: "receiving" });
  }

  function dismiss(id) {
    const view = state.transfers.find((item) => item.id === id);
    if (view?.url) URL.revokeObjectURL(view.url);
    state.transfers = state.transfers.filter((item) => item.id !== id);
    outgoing.delete(id);
    incoming.delete(id);
    touch(view?.purpose);
  }

  return { sendFiles, onMessage, resume, dismiss };
}
