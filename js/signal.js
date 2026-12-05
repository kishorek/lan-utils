import { isPeerId } from "./codec.js";

export const BROKERS = [
  "wss://broker.hivemq.com:8884/mqtt",
  "wss://broker.emqx.io:8084/mqtt",
  "wss://test.mosquitto.org:8081",
];

export function presenceTopic(roomId) {
  return `lanchat/v1/${roomId}/presence`;
}

export function inboxTopic(roomId, peerId) {
  return `lanchat/v1/${roomId}/to/${peerId}`;
}

export function connectSignal({
  roomId,
  peerId,
  name,
  onPresence,
  onDirect,
  onStatus,
}) {
  const mqttLib = globalThis.mqtt;
  let displayName = name;
  let client = null;
  let closed = false;
  let generation = 1;
  let brokerIndex = 0;
  let retryTimer = 0;
  const outbox = [];
  const roomTopic = presenceTopic(roomId);
  const mineTopic = inboxTopic(roomId, peerId);

  if (!mqttLib || typeof mqttLib.connect !== "function") {
    onStatus({
      state: "down",
      detail: "The messaging library did not load.",
    });
    return inert();
  }

  function inert() {
    return {
      publishDirect() {
        return false;
      },
      publishPresence() {},
      updateName() {},
      retry() {},
      close() {},
    };
  }

  function rawPublish(topic, body) {
    client.publish(topic, JSON.stringify(body));
  }

  function flushOutbox() {
    if (!client?.connected) return;
    const queued = outbox.splice(0);
    for (const [to, body] of queued) rawPublish(inboxTopic(roomId, to), body);
  }

  function publishPresence(type) {
    if (!client?.connected) return;
    rawPublish(roomTopic, {
      peerId,
      name: displayName,
      type,
      gen: generation,
      ts: Date.now(),
    });
  }

  function publishDirect(to, body) {
    if (!isPeerId(to)) return false;
    const message = { ...body, from: peerId };
    if (!client?.connected) {
      outbox.push([to, message]);
      if (outbox.length > 200) outbox.shift();
      return false;
    }
    rawPublish(inboxTopic(roomId, to), message);
    return true;
  }

  function decodePayload(payload) {
    if (typeof payload === "string") return payload;
    return new TextDecoder().decode(payload);
  }

  function handleMessage(topic, payload) {
    let data;
    try {
      data = JSON.parse(decodePayload(payload));
    } catch {
      return;
    }
    if (!data || typeof data !== "object") return;
    if (topic === roomTopic) {
      if (!isPeerId(data.peerId) || data.peerId === peerId) return;
      onPresence(data);
      return;
    }
    if (topic === mineTopic) {
      if (!isPeerId(data.from) || data.from === peerId) return;
      onDirect(data);
    }
  }

  function detach(next) {
    try {
      next.end(true);
    } catch {
      /* already closing */
    }
  }

  function failOver(next, detail) {
    if (client === next) client = null;
    detach(next);
    if (closed) return;
    const upcoming = brokerIndex + 1;
    if (upcoming < BROKERS.length) {
      onStatus({ state: "connecting", detail });
      start(upcoming);
      return;
    }
    onStatus({
      state: "down",
      detail: "No introduction broker is reachable. Check the network, then retry.",
    });
  }

  function start(index) {
    if (closed) return;
    clearTimeout(retryTimer);
    brokerIndex = index % BROKERS.length;
    const url = BROKERS[brokerIndex];
    onStatus({
      state: "connecting",
      detail: "Contacting an introduction broker…",
    });
    const next = mqttLib.connect(url, {
      clientId: `lc${peerId.replace(/-/g, "")}`,
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 7000,
      keepalive: 25,
      protocolVersion: 4,
    });
    client = next;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled || client !== next) return;
      settled = true;
      failOver(next, "That broker did not answer. Trying another…");
    }, 8000);

    next.on("connect", () => {
      if (closed || client !== next) return;
      settled = true;
      clearTimeout(timer);
      next.subscribe([roomTopic, mineTopic], { qos: 0 }, (err) => {
        if (err) {
          failOver(next, "Could not subscribe to the room. Trying another broker…");
          return;
        }
        onStatus({ state: "up", detail: "Introduction line is up." });
        publishPresence("join");
        flushOutbox();
      });
    });

    next.on("message", handleMessage);

    next.on("error", () => {
      if (settled || client !== next) return;
      settled = true;
      clearTimeout(timer);
      failOver(next, "That broker refused the connection. Trying another…");
    });

    next.on("close", () => {
      if (closed || client !== next || !settled) return;
      client = null;
      onStatus({
        state: "connecting",
        detail: "Introduction line dropped. Reconnecting…",
      });
      retryTimer = setTimeout(() => start(brokerIndex + 1), 700);
    });
  }

  function retry() {
    clearTimeout(retryTimer);
    generation += 1;
    if (client) {
      const old = client;
      client = null;
      detach(old);
    }
    start(0);
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(retryTimer);
    if (client?.connected) {
      try {
        publishPresence("leave");
      } catch {
        /* best effort */
      }
    }
    if (client) detach(client);
    client = null;
  }

  return {
    start: () => start(0),
    publishDirect,
    publishPresence: () => publishPresence("join"),
    updateName(nextName) {
      displayName = nextName;
      publishPresence("join");
    },
    retry,
    close,
  };
}
