import {
  HISTORY_LIMIT,
  MAX_FILE_BYTES,
  MAX_TEXT,
  FILE_CHUNK,
  buildRoomUrl,
  cleanName,
  decodeBase64,
  deriveKey,
  encodeBase64,
  formatBytes,
  formatRoomCode,
  isPeerId,
  isRoomCode,
  normalizeRoomCode,
  randomRoomCode,
  readRoomLocation,
  safeFileName,
} from "./codec.js";
import { createMesh } from "./mesh.js";
import { connectSignal } from "./signal.js";

const NAME_KEY = "lan-chat-name";
const ACTIVE_KEY = "lan-chat-active";

const lobby = document.querySelector("#view-lobby");
const roomView = document.querySelector("#view-room");
const nameInput = document.querySelector("#name");
const passInput = document.querySelector("#passphrase");
const codeInput = document.querySelector("#room-code");
const nameError = document.querySelector("#name-error");
const codeError = document.querySelector("#code-error");
const formError = document.querySelector("#form-error");
const startButton = document.querySelector("#start-room");
const joinButton = document.querySelector("#join-room");
const roomLabel = document.querySelector("#room-label");
const copyCodeButton = document.querySelector("#copy-code");
const copyLinkButton = document.querySelector("#copy-link");
const leaveButton = document.querySelector("#leave-room");
const signalLamp = document.querySelector("#signal-lamp");
const signalText = document.querySelector("#signal-text");
const retryButton = document.querySelector("#retry-signal");
const privacyFlag = document.querySelector("#privacy-flag");
const peopleList = document.querySelector("#people-list");
const log = document.querySelector("#log");
const emptyLog = document.querySelector("#empty-log");
const jumpButton = document.querySelector("#jump");
const announce = document.querySelector("#announce");
const yourName = document.querySelector("#your-name");
const draft = document.querySelector("#draft");
const attachButton = document.querySelector("#attach");
const fileInput = document.querySelector("#file-input");
const sendButton = document.querySelector("#send");
const composer = document.querySelector("#composer");

const timeFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

let session = null;
let stick = true;

function setError(node, message) {
  node.textContent = message || "";
}

function say(text) {
  announce.textContent = "";
  announce.textContent = text;
}

function storedName() {
  return cleanName(localStorage.getItem(NAME_KEY) || "");
}

function rememberName(name) {
  localStorage.setItem(NAME_KEY, name);
}

function routeOf(href) {
  return readRoomLocation(href || location.href);
}

function showLobby() {
  roomView.hidden = true;
  lobby.hidden = false;
  document.body.classList.remove("in-room");
  document.title = "LAN Chat";
  nameInput.value = storedName();
  const route = routeOf();
  if (isRoomCode(route.room)) codeInput.value = formatRoomCode(route.room);
  if (route.pass && !passInput.value) passInput.value = route.pass;
}

function showRoom() {
  lobby.hidden = true;
  roomView.hidden = false;
  document.body.classList.add("in-room");
  draft.focus();
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

function flash(button, next) {
  const previous = button.textContent;
  button.textContent = next;
  setTimeout(() => {
    if (button.textContent === next) button.textContent = previous;
  }, 1400);
}

function createSession({ room, pass, name }) {
  const peerId = crypto.randomUUID();
  const abort = new AbortController();
  const listen = { signal: abort.signal };
  let key = null;
  let signal = null;
  let mesh = null;
  let closed = false;
  let unread = 0;
  let warnedSolo = false;
  let displayName = name;
  let heart = 0;
  let stale = 0;
  const presence = new Map();
  const seen = new Set();
  const transcript = [];
  const files = new Map();
  const announced = new Set();
  const decryptWarned = new Set();
  const fileRows = new Map();

  const api = {
    async start() {
      if (pass) {
        privacyFlag.textContent = "Encrypted";
        signalText.textContent = "Locking the room…";
        key = await deriveKey(pass, room);
      } else {
        privacyFlag.textContent = "Open room";
      }
      roomLabel.textContent = formatRoomCode(room);
      yourName.value = name;
      document.title = `LAN Chat · ${formatRoomCode(room)}`;
      const share = buildRoomUrl(location.href, room, pass);
      history.replaceState(null, "", share);
      sessionStorage.setItem(ACTIVE_KEY, room);
      renderPeople();

      mesh = createMesh({
        peerId,
        getKey: () => key,
        sendSignal(to, body) {
          signal?.publishDirect(to, body);
        },
        onPeer() {
          renderPeople();
        },
        onMessage: handleMeshMessage,
      });

      signal = connectSignal({
        roomId: room,
        peerId,
        name: displayName,
        onStatus: setSignal,
        onPresence: handlePresence,
        onDirect(message) {
          mesh.handleSignal(message.from, message);
        },
      });
      signal.start();

      heart = setInterval(() => signal.publishPresence(), 8000);
      stale = setInterval(dropStale, 5000);
      showRoom();
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(heart);
      clearInterval(stale);
      abort.abort();
      signal?.close();
      mesh?.close();
      sessionStorage.removeItem(ACTIVE_KEY);
    },
    retry() {
      signal?.retry();
    },
    shareUrl() {
      return buildRoomUrl(location.href, room, pass).href;
    },
    code: room,
  };

  function setSignal({ state, detail }) {
    signalLamp.dataset.state = state;
    signalText.textContent = detail;
    retryButton.hidden = state !== "down";
    renderPeople();
  }

  function handlePresence(data) {
    if (data.type === "leave") {
      const known = presence.get(data.peerId);
      if (known && data.gen && known.gen !== data.gen) return;
      dropPeer(data.peerId);
      return;
    }
    if (data.type !== "join") return;
    const peerName = cleanName(data.name) || "Someone";
    presence.set(data.peerId, { name: peerName, gen: data.gen || 0, last: Date.now() });
    mesh.ensure(data.peerId, peerName);
    announceJoin(data.peerId);
  }

  function dropStale() {
    const now = Date.now();
    for (const [id, info] of presence) {
      if (now - info.last < 22000) continue;
      const link = mesh.list().find((peer) => peer.id === id);
      if (link?.state === "direct") continue;
      dropPeer(id);
    }
  }

  function dropPeer(id) {
    const info = presence.get(id);
    const link = mesh.list().find((peer) => peer.id === id);
    presence.delete(id);
    mesh.remove(id);
    if (announced.has(id)) {
      announced.delete(id);
      pushSystem(`${info?.name || link?.name || "Someone"} left.`);
    }
  }

  async function handleMeshMessage({ peerId: remoteId, event, value }) {
    if (event === "open") {
      announceJoin(remoteId);
      await mesh.sendTo(remoteId, { t: "hello", name: displayName });
      const recent = transcript
        .filter((item) => item.kind === "chat")
        .slice(-HISTORY_LIMIT);
      for (const item of recent) {
        await mesh.sendTo(remoteId, {
          t: "backlog",
          id: item.id,
          from: item.from,
          name: item.name,
          text: item.text,
          ts: item.ts,
        });
      }
      return;
    }
    if (event === "decrypt-fail") {
      if (decryptWarned.has(remoteId)) return;
      decryptWarned.add(remoteId);
      const remote = mesh.list().find((peer) => peer.id === remoteId);
      pushSystem(
        pass
          ? `${remote?.name || "Someone"} is using a different passphrase, so their messages can't be read.`
          : `${remote?.name || "Someone"} is using a passphrase. Add the same one and rejoin to read the room.`
      );
      return;
    }
    if (event !== "data" || !value || typeof value !== "object") return;
    if (value.t === "hello" || value.t === "rename") {
      const peerName = cleanName(value.name);
      if (!peerName) return;
      const info = presence.get(remoteId);
      if (info) info.name = peerName;
      mesh.ensure(remoteId, peerName);
      announceJoin(remoteId);
      return;
    }
    if (value.t === "chat" || value.t === "backlog") {
      acceptChat(value, remoteId, value.t === "backlog");
    }
    if (value.t === "file-begin") acceptFileBegin(value, remoteId);
    if (value.t === "file-chunk") acceptFileChunk(value);
  }

  function knownName(id) {
    const info = presence.get(id);
    if (info?.name && info.name !== "Someone") return info.name;
    const link = mesh.list().find((peer) => peer.id === id);
    if (link?.name && link.name !== "Someone") return link.name;
    return "";
  }

  function announceJoin(id) {
    if (announced.has(id)) return;
    const link = mesh.list().find((peer) => peer.id === id);
    if (!link || link.state !== "direct") return;
    const peerName = knownName(id);
    if (!peerName) return;
    announced.add(id);
    pushSystem(`${peerName} joined.`);
  }

  function acceptChat(value, remoteId, silent) {
    if (!value.id || seen.has(value.id)) return;
    const text = String(value.text || "").slice(0, MAX_TEXT);
    if (!text.trim()) return;
    const entry = {
      kind: "chat",
      id: String(value.id),
      from: isPeerId(value.from) ? value.from : remoteId,
      name: cleanName(value.name) || "Someone",
      text,
      ts: Number(value.ts) || Date.now(),
      self: value.from === peerId,
    };
    commit(entry);
    if (silent || entry.self) return;
    say(`${entry.name}: ${entry.text}`);
    if (document.hidden) {
      unread += 1;
      document.title = `(${unread}) LAN Chat · ${formatRoomCode(room)}`;
    }
  }

  function acceptFileBegin(value, remoteId) {
    if (!value.id || files.has(value.id)) return;
    const size = Number(value.size) || 0;
    if (size < 0 || size > MAX_FILE_BYTES) return;
    const record = {
      id: String(value.id),
      name: safeFileName(value.fileName),
      mime: String(value.mime || "application/octet-stream").slice(0, 120),
      size,
      n: Math.max(1, Number(value.n) || 1),
      chunks: new Array(Math.max(1, Number(value.n) || 1)),
      got: 0,
      sender: cleanName(value.sender) || "Someone",
      from: remoteId,
    };
    files.set(record.id, record);
    const row = pushFileRow(record, "Receiving…");
    fileRows.set(record.id, row);
  }

  function acceptFileChunk(value) {
    const record = files.get(value.id);
    if (!record || record.done) return;
    const index = Number(value.i);
    if (!Number.isInteger(index) || index < 0 || index >= record.n) return;
    if (record.chunks[index]) return;
    let bytes;
    try {
      bytes = decodeBase64(String(value.d || ""));
    } catch {
      return;
    }
    record.chunks[index] = bytes;
    record.got += 1;
    const row = fileRows.get(record.id);
    if (row) row.status.textContent = `Receiving ${record.got} of ${record.n}`;
    if (record.got < record.n) return;
    const blob = new Blob(record.chunks, { type: record.mime });
    record.done = true;
    record.chunks = null;
    const url = URL.createObjectURL(blob);
    if (row) {
      row.status.textContent = formatBytes(record.size);
      const link = document.createElement("a");
      link.href = url;
      link.download = record.name;
      link.textContent = "Download";
      row.actions.append(link);
    }
    say(`${record.sender} sent ${record.name}`);
  }

  function commit(entry) {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    transcript.push(entry);
    emptyLog.hidden = true;
    const shouldStick = stick;
    log.append(renderEntry(entry));
    if (shouldStick) log.scrollTop = log.scrollHeight;
    else jumpButton.hidden = false;
  }

  function pushSystem(text) {
    const entry = {
      kind: "system",
      id: crypto.randomUUID(),
      text,
      ts: Date.now(),
    };
    commit(entry);
    say(text);
  }

  function pushFileRow(record, statusText) {
    emptyLog.hidden = true;
    const row = document.createElement("li");
    row.className = "msg file-msg";
    const time = document.createElement("time");
    time.dateTime = new Date().toISOString();
    time.textContent = timeFormat.format(new Date());
    const body = document.createElement("div");
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = record.sender;
    const title = document.createElement("p");
    title.className = "file-name";
    title.textContent = record.name;
    const status = document.createElement("p");
    status.className = "file-status";
    status.textContent = statusText;
    const actions = document.createElement("p");
    actions.className = "file-actions";
    body.append(who, title, status, actions);
    row.append(time, body);
    const shouldStick = stick;
    log.append(row);
    if (shouldStick) log.scrollTop = log.scrollHeight;
    else jumpButton.hidden = false;
    return { status, actions, row };
  }

  function renderEntry(entry) {
    const row = document.createElement("li");
    if (entry.kind === "system") {
      row.className = "msg system";
      const time = document.createElement("time");
      time.dateTime = new Date(entry.ts).toISOString();
      time.textContent = timeFormat.format(entry.ts);
      row.append(time, document.createTextNode(` ${entry.text}`));
      return row;
    }
    row.className = entry.self ? "msg self" : "msg";
    const time = document.createElement("time");
    time.dateTime = new Date(entry.ts).toISOString();
    time.textContent = timeFormat.format(entry.ts);
    const body = document.createElement("div");
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = entry.self ? `${entry.name} · you` : entry.name;
    const text = document.createElement("p");
    text.textContent = entry.text;
    body.append(who, text);
    row.append(time, body);
    return row;
  }

  function renderPeople() {
    peopleList.replaceChildren();
    const you = document.createElement("li");
    const youLamp = document.createElement("span");
    youLamp.className = "lamp";
    youLamp.setAttribute("aria-hidden", "true");
    youLamp.dataset.state = signalLamp.dataset.state === "up" ? "direct" : "linking";
    const youText = document.createElement("span");
    youText.className = "person-name";
    youText.textContent = yourName.value || name;
    const youSub = document.createElement("span");
    youSub.className = "person-sub";
    youSub.textContent = "This device";
    you.append(youLamp, youText, youSub);
    peopleList.append(you);

    const others = mesh ? mesh.list() : [];
    for (const peer of others) {
      if (peer.state === "gone") continue;
      const item = document.createElement("li");
      const lamp = document.createElement("span");
      lamp.className = "lamp";
      lamp.setAttribute("aria-hidden", "true");
      lamp.dataset.state = peer.state;
      const label = document.createElement("span");
      label.className = "person-name";
      label.textContent = peer.name;
      const sub = document.createElement("span");
      sub.className = "person-sub";
      sub.textContent = peer.detail;
      item.append(lamp, label, sub);
      peopleList.append(item);
    }
    const count = others.filter((peer) => peer.state !== "gone").length;
    peopleList.dataset.count = String(count);
    document.querySelector("#people-heading").textContent =
      count === 0 ? "On this line" : `On this line · ${count + 1}`;
  }

  async function sendChat(text) {
    const clean = text.slice(0, MAX_TEXT);
    const entry = {
      kind: "chat",
      id: crypto.randomUUID(),
      from: peerId,
      name: displayName,
      text: clean,
      ts: Date.now(),
      self: true,
    };
    commit(entry);
    const sent = await mesh.broadcast({
      t: "chat",
      id: entry.id,
      from: peerId,
      name: entry.name,
      text: entry.text,
      ts: entry.ts,
    });
    if (sent === 0 && !warnedSolo) {
      warnedSolo = true;
      const waiting = mesh.list().some((peer) => peer.state !== "gone");
      pushSystem(
        waiting
          ? "No direct line is open yet. This message stays here and is shared when someone connects."
          : "You're the only one here so far. This stays on the line for the next person who connects."
      );
    }
  }

  async function sendFile(file) {
    if (file.size > MAX_FILE_BYTES) {
      pushSystem(`${safeFileName(file.name)} is over 20 MB. Pick a smaller file.`);
      return;
    }
    const direct = mesh.list().some((peer) => peer.state === "direct");
    if (!direct) {
      pushSystem("Nobody is connected yet, so the file stayed on this device.");
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const n = Math.max(1, Math.ceil(bytes.length / FILE_CHUNK));
    const id = crypto.randomUUID();
    const sender = displayName;
    const record = {
      id,
      sender,
      name: safeFileName(file.name),
      size: file.size,
    };
    const row = pushFileRow(record, "Sending…");
    await mesh.broadcast({
      t: "file-begin",
      id,
      sender,
      fileName: record.name,
      mime: file.type || "application/octet-stream",
      size: file.size,
      n,
      ts: Date.now(),
    });
    for (let index = 0; index < n; index += 1) {
      const slice = bytes.subarray(index * FILE_CHUNK, Math.min(bytes.length, (index + 1) * FILE_CHUNK));
      await mesh.broadcast({
        t: "file-chunk",
        id,
        i: index,
        n,
        d: encodeBase64(slice),
      });
      row.status.textContent = `Sending ${index + 1} of ${n}`;
    }
    row.status.textContent = `Sent · ${formatBytes(file.size)}`;
  }

  yourName.addEventListener("change", () => {
    const next = cleanName(yourName.value);
    if (!next) {
      yourName.value = displayName;
      return;
    }
    displayName = next;
    rememberName(next);
    yourName.value = next;
    signal.updateName(next);
    mesh.broadcast({ t: "rename", name: next }).catch(() => {});
    renderPeople();
  }, listen);

  composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = draft.value;
    if (!text.trim()) return;
    if (text.length > MAX_TEXT) {
      pushSystem("That message is over 4,000 characters.");
      return;
    }
    draft.value = "";
    draft.style.height = "auto";
    sendButton.disabled = true;
    try {
      await sendChat(text);
    } finally {
      sendButton.disabled = false;
      draft.focus();
    }
  }, listen);

  attachButton.addEventListener("click", () => fileInput.click(), listen);
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    attachButton.disabled = true;
    try {
      await sendFile(file);
    } finally {
      attachButton.disabled = false;
    }
  }, listen);

  log.addEventListener("scroll", () => {
    stick = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    if (stick) jumpButton.hidden = true;
  }, listen);
  jumpButton.addEventListener("click", () => {
    log.scrollTop = log.scrollHeight;
    stick = true;
    jumpButton.hidden = true;
    draft.focus();
  }, listen);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && session === api) {
      unread = 0;
      document.title = `LAN Chat · ${formatRoomCode(room)}`;
    }
  }, listen);

  return api;
}

function validate(mode) {
  const name = cleanName(nameInput.value);
  const pass = passInput.value;
  const room = normalizeRoomCode(codeInput.value);
  setError(nameError, "");
  setError(codeError, "");
  setError(formError, "");
  if (!name) {
    setError(nameError, "Add a name so other people can tell you apart.");
    nameInput.focus();
    return null;
  }
  if (pass.length > 200) {
    setError(formError, "Use a passphrase under 200 characters.");
    passInput.focus();
    return null;
  }
  if (mode === "join" && !isRoomCode(room)) {
    setError(codeError, "Enter the room code. It looks like 10 letters and numbers.");
    codeInput.focus();
    return null;
  }
  if (!window.isSecureContext) {
    setError(formError, "Open this page over localhost or https. The browser blocks the direct line otherwise.");
    return null;
  }
  return { name, pass, room: mode === "join" ? room : randomRoomCode() };
}

async function enter(mode) {
  if (session) return;
  const fields = validate(mode);
  if (!fields) return;
  startButton.disabled = true;
  joinButton.disabled = true;
  const previousStart = startButton.textContent;
  const previousJoin = joinButton.textContent;
  if (mode === "start") startButton.textContent = "Starting…";
  else joinButton.textContent = "Joining…";
  try {
    rememberName(fields.name);
    const next = createSession(fields);
    session = next;
    await next.start();
  } catch (error) {
    console.error(error);
    session?.close();
    session = null;
    setError(formError, "Could not open the room. Reload the page and try again.");
    showLobby();
  } finally {
    startButton.disabled = false;
    joinButton.disabled = false;
    startButton.textContent = previousStart;
    joinButton.textContent = previousJoin;
  }
}

startButton.addEventListener("click", () => enter("start"));
joinButton.addEventListener("click", () => enter("join"));
codeInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    enter("join");
  }
});
nameInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    enter(isRoomCode(codeInput.value) ? "join" : "start");
  }
});

copyCodeButton.addEventListener("click", async () => {
  if (!session) return;
  const ok = await copyText(formatRoomCode(session.code));
  flash(copyCodeButton, ok ? "Copied" : "Copy failed");
});

copyLinkButton.addEventListener("click", async () => {
  if (!session) return;
  const ok = await copyText(session.shareUrl());
  flash(copyLinkButton, ok ? "Copied" : "Copy failed");
});

retryButton.addEventListener("click", () => session?.retry());

leaveButton.addEventListener("click", () => {
  session?.close();
  session = null;
  stick = true;
  log.replaceChildren();
  emptyLog.hidden = false;
  jumpButton.hidden = true;
  draft.value = "";
  history.replaceState(null, "", location.pathname);
  showLobby();
  nameInput.focus();
});

draft.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    composer.requestSubmit();
  }
});

draft.addEventListener("input", () => {
  draft.style.height = "auto";
  draft.style.height = `${Math.min(draft.scrollHeight, 160)}px`;
});

const initial = routeOf();
if (storedName()) nameInput.value = storedName();
if (isRoomCode(initial.room)) codeInput.value = formatRoomCode(initial.room);
if (initial.pass) passInput.value = initial.pass;

if (
  isRoomCode(initial.room) &&
  storedName() &&
  sessionStorage.getItem(ACTIVE_KEY) === initial.room
) {
  enter("join");
} else if (isRoomCode(initial.room)) {
  codeInput.focus();
} else {
  nameInput.focus();
}
