import { cleanName, open, seal, toArrayBuffer } from "./codec.js";
import { decodePayload, encodePayload, hostCandidateCount, slimSdp } from "./pack.js";

function waitIce(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener("icegatheringstatechange", onState);
      pc.removeEventListener("icecandidate", onCandidate);
      clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const onCandidate = (event) => {
      if (!event.candidate) finish();
    };
    const timer = setTimeout(finish, 4000);
    pc.addEventListener("icegatheringstatechange", onState);
    pc.addEventListener("icecandidate", onCandidate);
  });
}

function videoTransceiver(pc, stored) {
  if (stored) return stored;
  return pc.getTransceivers().find((item) => item.receiver?.track?.kind === "video")
    || pc.getTransceivers()[0]
    || null;
}

function audioTransceiver(pc, stored) {
  if (stored) return stored;
  return pc.getTransceivers().find((item) => item.receiver?.track?.kind === "audio")
    || pc.getTransceivers()[1]
    || null;
}

export function createSession({ name, getKey, onOffer, describe }) {
  const localId = crypto.randomUUID();
  const peers = new Map();
  const listeners = new Set();
  let isHost = false;
  let pending = null;
  let screenVideo = null;
  let screenAudio = null;

  function emit(event) {
    for (const listener of listeners) listener(event);
  }

  function displayName() {
    return cleanName(name()) || "This device";
  }

  function list() {
    return [...peers.values()].map((peer) => {
      const raw = peer.pc.connectionState;
      const state = peer.ready || raw === "failed" || raw === "disconnected" || raw === "closed" ? raw : "connecting";
      return {
        id: peer.remoteId,
        name: peer.name || "Device",
        state,
        detail: detailFor(state),
      };
    });
  }

  function detailFor(state) {
    if (state === "connected") return "Direct line";
    if (state === "failed") return "No direct path. Some Wi-Fi blocks device-to-device traffic.";
    if (state === "disconnected") return "Line hiccup. Waiting…";
    return "Finding a local path…";
  }

  function notifyPeers() {
    emit({ type: "peers", peers: list(), isHost });
    if (!isHost) return;
    const people = list().map((peer) => ({
      id: peer.id,
      name: peer.name,
      state: peer.state,
      detail: peer.detail,
    }));
    for (const peer of peers.values()) {
      if (!peer.ready) continue;
      sendRaw(peer, {
        t: "roster",
        people,
        from: localId,
        fromName: displayName(),
        relayed: true,
      }).catch(() => {});
    }
  }

  async function sendRaw(peer, message) {
    const channel = peer.dc;
    if (!channel || channel.readyState !== "open") return false;
    const bytes = await seal(getKey(), message);
    while (channel.bufferedAmount > 1_000_000) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (channel.readyState !== "open") return false;
    }
    channel.send(toArrayBuffer(bytes));
    return true;
  }

  function bindChannel(peer, channel) {
    peer.dc = channel;
    channel.binaryType = "arraybuffer";
    let inbox = Promise.resolve();
    channel.onopen = async () => {
      peer.ready = true;
      notifyPeers();
      try {
        await sendRaw(peer, { t: "hello", peerId: localId, name: displayName(), from: localId });
      } catch {
        /* the next message surfaces a bad passphrase */
      }
      emit({ type: "link", peerId: peer.remoteId });
    };
    channel.onclose = () => {
      peer.ready = false;
      notifyPeers();
    };
    channel.onmessage = (event) => {
      const bytes = new Uint8Array(event.data);
      inbox = inbox.then(() => takeMessage(peer, bytes)).catch(() => {});
    };
  }

  async function takeMessage(peer, bytes) {
    if (bytes[0] === 2) {
      emit({ type: "binary", from: peer.remoteId, bytes: bytes.subarray(1) });
      return;
    }
    try {
      const message = await open(getKey(), bytes);
      await accept(peer, message);
    } catch {
      emit({ type: "bad-key", peerId: peer.remoteId });
    }
  }

  async function accept(peer, message) {
    if (!message || typeof message !== "object") return;
    if (message.t === "hello") {
      peer.name = cleanName(message.name) || peer.name;
      if (message.peerId) peer.remoteId = message.peerId;
      notifyPeers();
      return;
    }
    if (message.to && message.to !== localId) {
      const target = [...peers.values()].find((item) => item.remoteId === message.to && item !== peer);
      if (isHost && target) await sendRaw(target, { ...message, relayed: true });
      return;
    }
    emit({ type: "message", message });
    if (isHost && !message.relayed && !message.to) {
      const forward = { ...message, relayed: true };
      for (const other of peers.values()) {
        if (other === peer || !other.ready) continue;
        await sendRaw(other, forward);
      }
    }
  }

  function watch(peer) {
    peer.pc.onconnectionstatechange = () => {
      notifyPeers();
      if (peer.pc.connectionState === "failed" || peer.pc.connectionState === "closed") {
        emit({
          type: "status",
          text: peer.pc.connectionState === "failed"
            ? `${peer.name || "A device"} has no direct path.`
            : "",
        });
      }
    };
    peer.pc.ontrack = (event) => {
      const publish = () => emit({ type: "track", from: peer.remoteId, name: peer.name, track: event.track });
      if (event.track.kind === "video") {
        event.track.onunmute = publish;
        if (!event.track.muted && event.track.readyState === "live") publish();
        return;
      }
      publish();
    };
  }

  function remember(peer) {
    peers.set(peer.remoteId, peer);
    watch(peer);
    notifyPeers();
  }

  async function applyScreen(peer) {
    const video = videoTransceiver(peer.pc, peer.video);
    const audio = audioTransceiver(peer.pc, peer.audio);
    try {
      if (video?.sender) await video.sender.replaceTrack(screenVideo);
      if (audio?.sender) await audio.sender.replaceTrack(screenAudio);
    } catch {
      /* the transceiver may still be settling */
    }
  }

  async function createOffer() {
    cancelPending();
    isHost = true;
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
    const video = pc.addTransceiver("video", { direction: "sendrecv" });
    const audio = pc.addTransceiver("audio", { direction: "sendrecv" });
    const dc = pc.createDataChannel("lan");
    const remoteId = crypto.randomUUID();
    const peer = { pc, video, audio, dc, remoteId, name: "Joining device", ready: false };
    bindChannel(peer, dc);
    pending = peer;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIce(pc);
    const sdp = slimSdp(pc.localDescription.sdp);
    const about = describe ? describe() : {};
    const code = await encodePayload({
      v: 1,
      role: "offer",
      name: displayName(),
      peerId: localId,
      linkId: remoteId,
      room: about.room || "",
      locked: Boolean(getKey()),
      hosts: hostCandidateCount(sdp),
      sdp,
    });
    return { code, hosts: hostCandidateCount(sdp) };
  }

  async function acceptAnswer(text) {
    if (!pending) throw new Error("Create a pairing code before pasting an answer.");
    const payload = await decodePayload(text);
    if (payload.role !== "answer") throw new Error("Paste the answer code from the joining device.");
    await pending.pc.setRemoteDescription({ type: "answer", sdp: payload.sdp });
    pending.name = cleanName(payload.name) || "Device";
    if (payload.peerId) pending.remoteId = payload.peerId;
    const peer = pending;
    pending = null;
    remember(peer);
    await applyScreen(peer);
    return peer.remoteId;
  }

  async function createAnswer(text) {
    if (peers.size) throw new Error("This device is already in a session. Disconnect before joining another.");
    cancelPending();
    isHost = false;
    const payload = await decodePayload(text);
    if (payload.role !== "offer") throw new Error("Paste the pairing code from the device that created the session.");
    if (onOffer) await onOffer(payload);
    if (payload.locked && !getKey()) throw new Error("This session has a passphrase. Enter the same one, then join.");
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
    try {
    const peer = {
      pc,
      video: null,
      audio: null,
      dc: null,
      remoteId: payload.peerId || crypto.randomUUID(),
      name: cleanName(payload.name) || "Host",
      ready: false,
    };
    pc.ondatachannel = (event) => bindChannel(peer, event.channel);
    watch(peer);
    await pc.setRemoteDescription({ type: "offer", sdp: payload.sdp });
    peer.video = videoTransceiver(pc);
    peer.audio = audioTransceiver(pc);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitIce(pc);
    pending = peer;
    const sdp = slimSdp(pc.localDescription.sdp);
    const code = await encodePayload({
      v: 1,
      role: "answer",
      name: displayName(),
      peerId: localId,
      locked: Boolean(getKey()),
      hosts: hostCandidateCount(sdp),
      sdp,
    });
    remember(peer);
    pending = null;
    await applyScreen(peer);
    return { code, hosts: hostCandidateCount(sdp), locked: Boolean(payload.locked) };
    } catch (error) {
      if (payload.peerId) peers.delete(payload.peerId);
      try { pc.close(); } catch { /* already closed */ }
      throw error;
    }
  }

  function cancelPending() {
    if (!pending) return;
    try {
      pending.dc?.close();
    } catch {
      /* already closed */
    }
    try {
      pending.pc.close();
    } catch {
      /* already closed */
    }
    pending = null;
  }

  async function publish(obj) {
    const message = { ...obj, from: localId, fromName: displayName() };
    const openPeers = [...peers.values()].filter((peer) => peer.ready);
    if (!isHost) {
      if (openPeers[0]) await sendRaw(openPeers[0], message);
      return openPeers.length ? 1 : 0;
    }
    let sent = 0;
    for (const peer of openPeers) {
      if (await sendRaw(peer, message)) sent += 1;
    }
    return sent;
  }

  async function sendTo(peerId, obj) {
    const message = { ...obj, from: localId, fromName: displayName(), to: peerId };
    const direct = [...peers.values()].find((peer) => peer.remoteId === peerId && peer.ready);
    if (direct) return sendRaw(direct, message);
    if (!isHost) {
      const host = [...peers.values()].find((peer) => peer.ready);
      if (host) return sendRaw(host, message);
    }
    return false;
  }

  async function sendBinary(peerId, bytes) {
    const direct = [...peers.values()].find((peer) => peer.remoteId === peerId && peer.ready);
    const channel = direct?.dc;
    if (!channel || channel.readyState !== "open") return false;
    while (channel.bufferedAmount > 256 * 1024) {
      await new Promise((resolve) => setTimeout(resolve, 15));
      if (channel.readyState !== "open") return false;
    }
    const frame = new Uint8Array(bytes.length + 1);
    frame[0] = 2;
    frame.set(bytes, 1);
    channel.send(toArrayBuffer(frame));
    return true;
  }

  async function replaceMedia(videoTrack, audioTrack) {
    screenVideo = videoTrack;
    screenAudio = audioTrack;
    for (const peer of peers.values()) await applyScreen(peer);
  }

  function disconnect(peerId) {
    const peer = [...peers.values()].find((item) => item.remoteId === peerId);
    if (!peer) return;
    try {
      peer.dc?.close();
    } catch {
      /* already closed */
    }
    try {
      peer.pc.close();
    } catch {
      /* already closed */
    }
    peers.delete(peer.remoteId);
    if (!peers.size) isHost = false;
    notifyPeers();
  }

  function close() {
    cancelPending();
    for (const id of [...peers.keys()]) disconnect(id);
    if (screenVideo) screenVideo.stop();
    if (screenAudio) screenAudio.stop();
    screenVideo = null;
    screenAudio = null;
  }

  return {
    localId,
    get isHost() {
      return isHost;
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list,
    createOffer,
    acceptAnswer,
    createAnswer,
    cancelPending,
    publish,
    sendTo,
    sendBinary,
    replaceMedia,
    disconnect,
    close,
  };
}
