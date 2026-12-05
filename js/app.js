import { cleanName, deriveKey, randomRoomCode, readRoomLocation } from "./codec.js";
import { createHub } from "./hub.js";
import { drawQr } from "./qrdraw.js";
import { createSession } from "./session.js";
import { netTools } from "./tools/net.js";
import { roomTools } from "./tools/room.js";
import { shareTools } from "./tools/share.js";
import { talkTools } from "./tools/talk.js";
import { el } from "./dom.js";

const DEVICE_KEY = "lan-utils-devices";
const MAP_KEY = "lan-utils-map";
const NAME_KEY = "lan-utils-name";
const TOOL_KEY = "lan-utils-tool";

const nameInput = document.querySelector("#your-name");
const passphraseInput = document.querySelector("#passphrase");
const passHint = document.querySelector("#pass-hint");
const live = document.querySelector("#announce");
const banner = document.querySelector("#banner");
const bannerText = document.querySelector("#banner-text");
const nav = document.querySelector("#nav");
const main = document.querySelector("#tool");
const lamp = document.querySelector("#pair-lamp");
const pairText = document.querySelector("#pair-text");
const pairNames = document.querySelector("#pair-names");
const dialog = document.querySelector("#pair-dialog");
const codeBox = document.querySelector("#pair-code");
const codeLabel = document.querySelector("#pair-code-label");
const inputBox = document.querySelector("#pair-input");
const pairError = document.querySelector("#pair-error");
const pairHosts = document.querySelector("#pair-hosts");
const pairQr = document.querySelector("#pair-qr");
const pairVideo = document.querySelector("#pair-video");

const located = readRoomLocation(location.href);
let roomId = located.room || randomRoomCode();
let key = null;
let sealed = false;
let current = "chat";
let unmount = () => {};
let bannerTimer = 0;
let scanStream = null;
let scanFrame = 0;

const state = {
  chat: [],
  clips: [],
  announcements: [],
  note: { text: "", rev: 0, name: "" },
  snippets: [],
  work: [],
  transfers: [],
  board: [],
  slides: {
    items: [{ id: "first", title: "First slide", body: "" }],
    index: 0,
    live: false,
    blackout: false,
    owner: "",
  },
  devices: loadJson(DEVICE_KEY, []),
  map: loadJson(MAP_KEY, { nodes: [], links: [], updated: 0 }),
  speed: { id: "", status: "idle", ms: 0, bytes: 0, mbps: 0, stability: "", maxGap: 0, kind: "", error: "" },
  probe: { mbps: 0, status: "idle" },
  pings: {},
  screen: null,
  roster: null,
  pairingCode: "",
};

if (!Array.isArray(state.devices)) state.devices = [];
if (!state.map || !Array.isArray(state.map.nodes)) state.map = { nodes: [], links: [], updated: 0 };
if (!Array.isArray(state.map.links)) state.map.links = [];

nameInput.value = localStorage.getItem(NAME_KEY) || "";
if (located.pass) passphraseInput.value = located.pass;

const session = createSession({
  name: () => nameInput.value,
  getKey: () => key,
  describe: () => ({ room: roomId, locked: Boolean(key) }),
  onOffer: async (payload) => {
    if (payload.room) roomId = payload.room;
    if (sealed) return;
    if (payload.locked) {
      const pass = passphraseInput.value;
      if (!pass) return;
      key = await deriveKey(pass, roomId);
    }
    sealPassphrase();
  },
});

const messageListeners = new Set();
const binaryListeners = new Set();

function announce(text) {
  if (!text) return;
  live.textContent = "";
  setTimeout(() => {
    live.textContent = text;
  }, 20);
}

function showBanner(text) {
  bannerText.textContent = text;
  banner.hidden = false;
  announce(text);
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    banner.hidden = true;
  }, 8000);
}

function persistDevices() {
  localStorage.setItem(DEVICE_KEY, JSON.stringify(state.devices));
}

function persistMap() {
  localStorage.setItem(MAP_KEY, JSON.stringify(state.map));
}

function peersForUi() {
  const direct = session.list().map((peer) => ({ ...peer, direct: true }));
  const map = new Map(direct.map((peer) => [peer.id, peer]));
  for (const person of state.roster || []) {
    if (!person?.id || person.id === session.localId || map.has(person.id)) continue;
    map.set(person.id, { ...person, direct: false });
  }
  return [...map.values()];
}

function changed(id) {
  const tool = tools.find((item) => item.id === id);
  if (tool && tool.id === current) tool.refresh();
  renderStatus();
}

const ctx = {
  state,
  send: (obj) => session.publish(obj),
  sendTo: (id, obj) => session.sendTo(id, obj),
  sendBinary: (id, bytes) => session.sendBinary(id, bytes),
  peers: peersForUi,
  directPeers: () => session.list().map((peer) => ({ ...peer, direct: true })),
  get localId() {
    return session.localId;
  },
  changed,
  listen(fn) {
    messageListeners.add(fn);
  },
  listenBinary(fn) {
    binaryListeners.add(fn);
  },
  transfers: null,
  openPair() {
    pairError.textContent = "";
    dialog.showModal();
  },
  setTool,
  replaceMedia: (video, audio) => session.replaceMedia(video, audio),
  disconnect(id) {
    session.disconnect(id);
    renderStatus();
    changed(current);
  },
  name: () => cleanName(nameInput.value) || "This device",
  announce,
  showBanner,
  isHost: () => session.isHost,
  persistDevices,
  persistMap,
};

ctx.transfers = createHub({
  send: (message) => session.publish(message),
  sendTo: (id, message) => session.sendTo(id, message),
  state,
  changed,
});

const tools = [...talkTools(), ...shareTools(), ...roomTools(), ...netTools()];
for (const tool of tools) tool.attach(ctx);

session.on((event) => {
  if (event.type === "message") {
    const message = event.message;
    if (message?.t === "roster" && Array.isArray(message.people)) {
      state.roster = message.people;
      changed(current);
      return;
    }
    ctx.transfers.onMessage(message);
    for (const listener of messageListeners) listener(message);
    return;
  }
  if (event.type === "binary") {
    for (const listener of binaryListeners) listener(event);
    return;
  }
  if (event.type === "track") {
    if (!state.screen || state.screen.from !== event.from) {
      state.screen = { from: event.from, name: event.name || "Device", stream: new MediaStream() };
    }
    const tracks = state.screen.stream.getTracks();
    if (!tracks.includes(event.track)) state.screen.stream.addTrack(event.track);
    state.screen.name = event.name || state.screen.name;
    changed("screen");
    announce(`${state.screen.name} is sharing a screen`);
    return;
  }
  if (event.type === "bad-key") {
    showBanner("The passphrase does not match. Pair again with the same passphrase.");
  }
  if (event.type === "status" && event.text) announce(event.text);
  if (event.type === "link") onLink();
  renderStatus();
  changed(current);
});

function renderStatus() {
  const direct = session.list();
  const connected = direct.filter((peer) => peer.state === "connected");
  const failed = direct.filter((peer) => peer.state === "failed");
  const stateName = connected.length ? "connected" : failed.length ? "failed" : direct.length ? "connecting" : "idle";
  lamp.dataset.state = stateName;
  if (connected.length) pairText.textContent = `Direct line · ${connected.length} ${connected.length === 1 ? "device" : "devices"}`;
  else if (failed.length) pairText.textContent = "No direct path";
  else if (direct.length) pairText.textContent = "Finding a local path";
  else pairText.textContent = "Not paired";
  pairNames.textContent = peersForUi().map((peer) => peer.name).join(", ");
}

function renderNav() {
  const groups = [];
  for (const tool of tools) {
    let group = groups.find((item) => item.name === tool.group);
    if (!group) {
      group = { name: tool.group, tools: [] };
      groups.push(group);
    }
    group.tools.push(tool);
  }
  nav.replaceChildren(...groups.map((group) => el("div", { class: "nav-group" },
    el("p", { class: "nav-label", text: group.name }),
    ...group.tools.map((tool) => el("button", {
      type: "button",
      class: "nav-btn",
      text: tool.title,
      title: tool.summary,
      "aria-current": tool.id === current ? "page" : null,
      onClick: () => setTool(tool.id, true),
    })))));
}

function setTool(id, focus) {
  const tool = tools.find((item) => item.id === id) || tools[0];
  current = tool.id;
  unmount();
  unmount = tool.mount(main, ctx) || (() => {});
  try {
    sessionStorage.setItem(TOOL_KEY, current);
  } catch {
    /* private mode */
  }
  renderNav();
  if (focus) main.focus();
}

async function onLink() {
  try {
    if (state.note.text) await session.publish({ t: "note", text: state.note.text, rev: state.note.rev || Date.now() });
    if (state.board.length) await session.publish({ t: "board-sync", ops: state.board.slice(-400) });
    if (state.devices.length) await session.publish({ t: "devices", items: state.devices });
    if (state.slides.owner === session.localId && state.slides.live) {
      await session.publish({ t: "slides", ...state.slides });
    }
  } catch {
    /* a bad passphrase surfaces on the next message */
  }
}

async function lockFromForm() {
  if (sealed) return;
  const pass = passphraseInput.value;
  if (pass) key = await deriveKey(pass, roomId);
  sealPassphrase();
}

function sealPassphrase() {
  sealed = true;
  passphraseInput.disabled = true;
  passHint.textContent = key
    ? "Messages on this page use the passphrase from before the first pairing code."
    : "This session has no passphrase. Reload the page to start again with one.";
}

function showCode(result, label) {
  state.pairingCode = result.code;
  codeBox.value = result.code;
  codeLabel.textContent = label;
  const local = result.hosts
    ? `Local addresses in this code: ${result.hosts}.`
    : "No local address was found. Pairing may fail on this network.";
  pairQr.hidden = false;
  try {
    drawQr(pairQr, result.code);
    pairHosts.textContent = local;
  } catch {
    pairQr.hidden = true;
    pairHosts.textContent = `${local} This code is too long for a QR image. Copy the text.`;
  }
}

async function busy(button, work) {
  button.disabled = true;
  try {
    await work();
  } catch (error) {
    pairError.textContent = error?.message || "That pairing step failed.";
  } finally {
    button.disabled = false;
  }
}

function stopScan() {
  cancelAnimationFrame(scanFrame);
  scanFrame = 0;
  if (scanStream) {
    for (const track of scanStream.getTracks()) track.stop();
    scanStream = null;
  }
  pairVideo.srcObject = null;
  pairVideo.hidden = true;
}

document.querySelector("#pair-open").addEventListener("click", () => ctx.openPair());
document.querySelector("#open-pair")?.addEventListener("click", () => ctx.openPair());
document.querySelector("#pair-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("close", stopScan);
document.querySelector("#banner-dismiss").addEventListener("click", () => {
  banner.hidden = true;
});

document.querySelector("#pair-create").addEventListener("click", (event) => {
  busy(event.currentTarget, async () => {
    pairError.textContent = "";
    pairHosts.textContent = "Gathering a local address…";
    await lockFromForm();
    const result = await session.createOffer();
    showCode(result, "Give this code to one device. Create another code for the next device.");
  });
});

document.querySelector("#pair-join").addEventListener("click", (event) => {
  busy(event.currentTarget, async () => {
    pairError.textContent = "";
    pairHosts.textContent = "Gathering a local address…";
    const result = await session.createAnswer(inputBox.value);
    showCode(result, "Paste this answer on the device that created the code.");
  });
});

document.querySelector("#pair-accept").addEventListener("click", (event) => {
  busy(event.currentTarget, async () => {
    pairError.textContent = "";
    await session.acceptAnswer(inputBox.value);
    pairHosts.textContent = "Answer accepted. The direct line opens in a moment.";
    inputBox.value = "";
  });
});

document.querySelector("#pair-copy").addEventListener("click", async () => {
  if (!codeBox.value) return;
  try {
    await navigator.clipboard.writeText(codeBox.value);
    announce("Pairing code copied");
  } catch {
    codeBox.focus();
    codeBox.select();
  }
});

document.querySelector("#pair-scan").addEventListener("click", async () => {
  stopScan();
  if (!navigator.mediaDevices?.getUserMedia || typeof jsQR !== "function") {
    pairError.textContent = "Scanning is not available. Paste the code instead.";
    return;
  }
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  } catch {
    pairError.textContent = "The camera is not available. Paste the code instead.";
    return;
  }
  pairVideo.srcObject = scanStream;
  pairVideo.hidden = false;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const tick = () => {
    if (!scanStream) return;
    if (pairVideo.readyState >= 2) {
      canvas.width = pairVideo.videoWidth;
      canvas.height = pairVideo.videoHeight;
      context.drawImage(pairVideo, 0, 0);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsQR(image.data, image.width, image.height);
      if (found?.data) {
        inputBox.value = found.data;
        stopScan();
        announce("QR code read");
        return;
      }
    }
    scanFrame = requestAnimationFrame(tick);
  };
  tick();
});

nameInput.addEventListener("change", () => {
  try {
    localStorage.setItem(NAME_KEY, cleanName(nameInput.value));
  } catch {
    /* private mode */
  }
});

function loadJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "");
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

const savedTool = sessionStorage.getItem(TOOL_KEY);
setTool(tools.some((tool) => tool.id === savedTool) ? savedTool : "chat", false);
renderStatus();
