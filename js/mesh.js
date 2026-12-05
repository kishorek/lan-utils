import { isInitiator, open, seal, toArrayBuffer } from "./codec.js";

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

function plainDescription(description) {
  if (!description) return null;
  return { type: description.type, sdp: description.sdp };
}

function plainCandidate(candidate) {
  if (!candidate) return null;
  if (typeof candidate.toJSON === "function") return candidate.toJSON();
  return {
    candidate: candidate.candidate,
    sdpMid: candidate.sdpMid,
    sdpMLineIndex: candidate.sdpMLineIndex,
    usernameFragment: candidate.usernameFragment,
  };
}

export function createMesh({ peerId, sendSignal, onPeer, onMessage, getKey }) {
  const peers = new Map();

  function snapshot(peer) {
    return {
      id: peer.id,
      name: peer.name,
      state: peer.linkState,
      detail: peer.detail,
    };
  }

  function emit(peer) {
    onPeer(snapshot(peer));
  }

  async function deliver(channel, value) {
    const bytes = await seal(getKey(), value);
    while (channel.bufferedAmount > 1_000_000) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (channel.readyState !== "open") return false;
    }
    channel.send(toArrayBuffer(bytes));
    return true;
  }

  function bindChannel(peer, channel) {
    if (peer.dc && peer.dc !== channel && peer.dc.readyState === "open") return;
    peer.dc = channel;
    channel.binaryType = "arraybuffer";
    channel.onopen = () => {
      peer.dcOpen = true;
      peer.linkState = "direct";
      peer.detail = "Direct line";
      emit(peer);
      onMessage({ peerId: peer.id, event: "open" });
    };
    channel.onclose = () => {
      if (peer.dc !== channel) return;
      peer.dcOpen = false;
      if (peer.linkState !== "gone") {
        peer.linkState = "linking";
        peer.detail = "Data channel closed. Looking again…";
        emit(peer);
      }
    };
    channel.onmessage = async (event) => {
      try {
        const value = await open(getKey(), new Uint8Array(event.data));
        onMessage({ peerId: peer.id, event: "data", value });
      } catch {
        onMessage({ peerId: peer.id, event: "decrypt-fail" });
      }
    };
  }

  function createPeer(remoteId, name) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = {
      id: remoteId,
      name: name || "Someone",
      pc,
      dc: null,
      makingOffer: false,
      ignoreOffer: false,
      iceQueue: [],
      localCandidates: [],
      polite: !isInitiator(peerId, remoteId),
      linkState: "linking",
      detail: "Setting up a direct line…",
      retries: 0,
      dcOpen: false,
      offerTries: 0,
    };

    pc.onicecandidate = ({ candidate }) => {
      const plain = plainCandidate(candidate);
      if (!plain) return;
      peer.localCandidates.push(plain);
      sendSignal(remoteId, { kind: "ice", candidate: plain });
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        peer.retries = 0;
        peer.linkState = peer.dcOpen ? "direct" : "linking";
        peer.detail = peer.dcOpen ? "Direct line" : "Connected, opening the data channel…";
      } else if (state === "connecting" || state === "disconnected") {
        if (!peer.dcOpen) {
          peer.linkState = "linking";
          peer.detail = state === "disconnected" ? "Line hiccup. Waiting…" : "Finding a path…";
        }
      } else if (state === "failed") {
        if (isInitiator(peerId, remoteId) && peer.retries < 2) {
          peer.retries += 1;
          peer.linkState = "linking";
          peer.detail = "Retrying the direct line…";
          try {
            pc.restartIce();
          } catch {
            /* restart is best effort */
          }
        } else {
          peer.linkState = "blocked";
          peer.detail = "No direct path. Some Wi-Fi blocks device-to-device traffic.";
        }
      } else if (state === "closed") {
        peer.linkState = "gone";
        peer.detail = "Left";
      }
      emit(peer);
    };

    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        const description = plainDescription(pc.localDescription);
        sendSignal(remoteId, { kind: "sdp", description });
      } catch {
        peer.linkState = "linking";
        peer.detail = "Could not start the call. Retrying…";
        emit(peer);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.ondatachannel = (event) => bindChannel(peer, event.channel);

    if (isInitiator(peerId, remoteId)) {
      bindChannel(peer, pc.createDataChannel("lan"));
    }

    return peer;
  }

  function ensure(remoteId, name) {
    let peer = peers.get(remoteId);
    if (!peer) {
      peer = createPeer(remoteId, name);
      peers.set(remoteId, peer);
    } else if (name && name !== peer.name) {
      peer.name = name;
    }
    emit(peer);
    return peer;
  }

  async function flushIce(peer) {
    const queued = peer.iceQueue.splice(0);
    for (const candidate of queued) {
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch {
        /* duplicate or stale candidate */
      }
    }
  }

  async function handleSignal(fromId, message) {
    const peer = ensure(fromId);
    const pc = peer.pc;
    try {
      if (message.kind === "sdp" && message.description) {
        const description = message.description;
        const offerCollision =
          description.type === "offer" &&
          (peer.makingOffer || pc.signalingState !== "stable");
        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;
        await pc.setRemoteDescription(description);
        await flushIce(peer);
        if (description.type === "offer") {
          await pc.setLocalDescription();
          sendSignal(fromId, {
            kind: "sdp",
            description: plainDescription(pc.localDescription),
          });
        }
      } else if (message.kind === "ice" && message.candidate) {
        if (peer.ignoreOffer) return;
        if (!pc.remoteDescription) {
          peer.iceQueue.push(message.candidate);
          return;
        }
        try {
          await pc.addIceCandidate(message.candidate);
        } catch (error) {
          if (!peer.ignoreOffer) throw error;
        }
      }
    } catch {
      peer.linkState = "linking";
      peer.detail = "Call setup hit a snag. Still trying…";
      emit(peer);
    }
  }

  function retransmit() {
    for (const peer of peers.values()) {
      if (peer.dcOpen || peer.linkState === "gone") continue;
      if (!isInitiator(peerId, peer.id)) continue;
      const description = plainDescription(peer.pc.localDescription);
      if (!description || description.type !== "offer") continue;
      peer.offerTries += 1;
      sendSignal(peer.id, { kind: "sdp", description });
      for (const candidate of peer.localCandidates) {
        sendSignal(peer.id, { kind: "ice", candidate });
      }
      if (peer.offerTries === 8 && peer.linkState !== "blocked") {
        peer.detail = "Still looking. Same-network devices usually connect in a few seconds.";
        emit(peer);
      }
    }
  }

  async function sendTo(remoteId, value) {
    const peer = peers.get(remoteId);
    if (!peer?.dc || peer.dc.readyState !== "open") return false;
    return deliver(peer.dc, value);
  }

  async function broadcast(value) {
    const openPeers = [...peers.values()].filter((peer) => peer.dc?.readyState === "open");
    let sent = 0;
    for (const peer of openPeers) {
      if (await deliver(peer.dc, value)) sent += 1;
    }
    return sent;
  }

  function remove(id) {
    const peer = peers.get(id);
    if (!peer) return null;
    const last = snapshot(peer);
    peer.linkState = "gone";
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
    peers.delete(id);
    onPeer({ ...last, state: "gone", detail: "Left" });
    return last;
  }

  const timer = setInterval(retransmit, 2000);

  function close() {
    clearInterval(timer);
    for (const id of [...peers.keys()]) remove(id);
  }

  function list() {
    return [...peers.values()].map(snapshot);
  }

  return { ensure, handleSignal, retransmit, sendTo, broadcast, remove, close, list };
}
