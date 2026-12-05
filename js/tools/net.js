import { el } from "../dom.js";
import { sha256Hex, normalizeHash } from "../hash.js";
import { mergeDevices } from "../pack.js";

const CHUNK = 16 * 1024;
const KINDS = ["computer", "phone", "tablet", "printer", "router", "switch", "other"];
const DEVICE_LIMIT = 80;

let incoming = null;
let pingTimer = 0;

export function netTools() {
  return [
    tool("speed", "Network", "Speed", "Measure throughput to one paired device.", attachNet, mountSpeed),
    tool("connectivity", "Network", "Connectivity", "Check latency and a short transfer to a paired device.", () => {}, mountConnectivity),
    tool("directory", "Network", "Directory", "Keep your own list of devices on this network.", attachDirectory, mountDirectory),
    tool("map", "Network", "Network map", "Draw the devices you entered as a topology.", attachMap, mountMap),
    tool("checksum", "Network", "Checksum", "Hash a file on this device and compare it.", () => {}, mountChecksum),
  ];
}

function attachNet(ctx) {
  ctx.listen((message) => {
    if (message.t === "speed-start") {
      incoming = {
        id: message.id,
        bytes: Number(message.bytes) || 0,
        kind: message.kind || "speed",
        from: message.from,
        got: 0,
        t0: 0,
        last: 0,
        gaps: [],
      };
      return;
    }
    if (message.t === "speed-end" && incoming && incoming.id === message.id) {
      finishRun(ctx, incoming);
      incoming = null;
      return;
    }
    if (message.t === "speed-result" && message.id === ctx.state.speed.id) {
      const ms = Math.max(1, Number(message.ms) || 1);
      const bytes = Number(message.bytes) || 0;
      ctx.state.speed = {
        ...ctx.state.speed,
        status: "done",
        ms,
        bytes,
        mbps: (bytes * 8) / ms / 1000,
        stability: message.stability || "steady",
        maxGap: Number(message.maxGap) || 0,
      };
      ctx.changed("speed");
      if (message.kind === "probe") {
        ctx.state.probe = { ...ctx.state.probe, mbps: ctx.state.speed.mbps, status: "done" };
        ctx.changed("connectivity");
      }
    }
    if (message.t === "ping" && message.echo) {
      const rtt = performance.now() - Number(message.sent);
      ctx.state.pings[message.from] = { rtt, at: Date.now() };
      ctx.changed("connectivity");
      return;
    }
    if (message.t === "ping" && !message.echo && message.from) {
      ctx.sendTo(message.from, { t: "ping", id: message.id, sent: message.sent, echo: true });
    }
  });
  ctx.listenBinary((event) => {
    if (!incoming) return;
    const part = parseFrame(event.bytes);
    if (!part) return;
    const now = performance.now();
    if (!incoming.t0) incoming.t0 = now;
    if (incoming.last) incoming.gaps.push(now - incoming.last);
    incoming.last = now;
    incoming.got += part.data.length;
  });
}

function finishRun(ctx, run) {
  const ms = Math.max(1, run.t0 ? performance.now() - run.t0 : 1);
  const mean = run.gaps.length ? run.gaps.reduce((sum, gap) => sum + gap, 0) / run.gaps.length : 0;
  const maxGap = run.gaps.length ? Math.max(...run.gaps) : 0;
  const stability = !mean || maxGap / mean < 2 ? "steady" : maxGap / mean < 4 ? "uneven" : "bursty";
  ctx.sendTo(run.from, {
    t: "speed-result",
    id: run.id,
    ms,
    bytes: run.got,
    maxGap,
    meanGap: mean,
    stability,
    kind: run.kind,
  });
}

function parseFrame(bytes) {
  if (!bytes || bytes.length < 5 || bytes[0] !== 1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { index: view.getUint32(1), data: bytes.subarray(5) };
}

function frame(index, slice) {
  const out = new Uint8Array(5 + slice.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, 1);
  view.setUint32(1, index);
  out.set(slice, 5);
  return out;
}

async function runTransfer(ctx, peerId, bytes, kind) {
  const id = crypto.randomUUID();
  ctx.state.speed = { id, status: "running", ms: 0, bytes, mbps: 0, stability: "", maxGap: 0, kind, error: "" };
  ctx.changed(kind === "probe" ? "connectivity" : "speed");
  const payload = new Uint8Array(bytes);
  crypto.getRandomValues(payload.subarray(0, Math.min(payload.length, 65536)));
  const n = Math.max(1, Math.ceil(payload.length / CHUNK));
  const started = await ctx.sendTo(peerId, { t: "speed-start", id, bytes, n, kind });
  if (!started) {
    ctx.state.speed = { ...ctx.state.speed, status: "error", error: "That device is not on a direct line from here." };
    return;
  }
  for (let index = 0; index < n; index += 1) {
    const slice = payload.subarray(index * CHUNK, Math.min(payload.length, (index + 1) * CHUNK));
    const ok = await ctx.sendBinary(peerId, frame(index, slice));
    if (!ok) {
      ctx.state.speed = { ...ctx.state.speed, status: "error", error: "The direct line closed during the test." };
      return;
    }
  }
  await ctx.sendTo(peerId, { t: "speed-end", id, kind });
  await new Promise((resolve) => setTimeout(resolve, 20000));
  if (ctx.state.speed.id === id && ctx.state.speed.status === "running") {
    ctx.state.speed = { ...ctx.state.speed, status: "error", error: "No result came back within 20 seconds." };
    ctx.changed(kind === "probe" ? "connectivity" : "speed");
  }
}

function mountSpeed(root, ctx) {
  const pick = el("select", { id: "speed-peer", "aria-label": "Device to test" });
  const result = el("div", { id: "speed-result" });
  const render = () => {
    const peers = ctx.directPeers();
    const previous = pick.value;
    pick.replaceChildren(...peers.map((peer) => el("option", { value: peer.id, text: peer.name, selected: peer.id === previous })));
    if (!peers.length) pick.append(el("option", { value: "", text: "No direct device" }));
    const run = ctx.state.speed;
    result.replaceChildren();
    if (run.status === "running") result.append(el("p", { text: "Sending test data over the direct line…" }));
    if (run.status === "done") {
      result.append(
        el("p", { text: `${run.mbps.toFixed(1)} Mb/s` }),
        el("p", { text: `Duration ${(run.ms / 1000).toFixed(2)} s · ${run.bytes} bytes` }),
        el("p", { text: `Stability: ${labelStability(run.stability)} · longest gap ${Math.round(run.maxGap)} ms` }),
      );
    }
    if (run.error) result.append(el("p", { class: "field-error", text: run.error }));
  };
  root.append(
    el("h2", { text: "Speed" }),
    el("p", { class: "lede", text: "This sends test data to one device on the direct line and reports what arrived. It does not measure your internet connection." }),
    el("p", { class: "hint", text: "Pick a device you paired with directly. A joined device can measure the session host, not another joined device." }),
    pick,
    el("div", { class: "composer-actions" },
      el("button", { type: "button", id: "speed-go", text: "Test 1 MB", onClick: () => start(ctx, pick, 1024 * 1024, render) }),
      el("button", { type: "button", class: "secondary", id: "speed-go-4", text: "Test 4 MB", onClick: () => start(ctx, pick, 4 * 1024 * 1024, render) })),
    result,
  );
  render();
  return render;
}

function start(ctx, pick, bytes, render) {
  if (ctx.state.speed.status === "running") return;
  const peerId = pick.value;
  if (!peerId) return;
  render();
  runTransfer(ctx, peerId, bytes, "speed").then(() => ctx.changed("speed"));
}

function labelStability(value) {
  if (value === "uneven") return "Uneven";
  if (value === "bursty") return "Bursty";
  return "Steady";
}

function mountConnectivity(root, ctx) {
  const pick = el("select", { id: "ping-peer", "aria-label": "Device to check" });
  const read = el("div", { id: "ping-read" });

  function stop() {
    clearInterval(pingTimer);
    pingTimer = 0;
  }

  function render() {
    const peers = ctx.directPeers();
    const previous = pick.value;
    pick.replaceChildren(...peers.map((peer) => el("option", { value: peer.id, text: `${peer.name} · ${peer.detail || peer.state}`, selected: peer.id === previous })));
    if (!peers.length) pick.append(el("option", { value: "", text: "No direct device" }));
    read.replaceChildren();
    for (const peer of peers) {
      const ping = ctx.state.pings[peer.id];
      read.append(el("p", { text: ping ? `${peer.name}: ${Math.round(ping.rtt)} ms latency · ${peer.state}` : `${peer.name}: ${peer.state} · ${peer.detail || "No sample yet"}` }));
    }
    if (ctx.state.probe.mbps) read.append(el("p", { text: `Short transfer: ${ctx.state.probe.mbps.toFixed(1)} Mb/s` }));
    if (ctx.state.speed.kind === "probe" && ctx.state.speed.error) read.append(el("p", { class: "field-error", text: ctx.state.speed.error }));
  }

  root.append(
    el("h2", { text: "Connectivity" }),
    el("p", { class: "lede", text: "See whether a paired device answers, how long a round trip takes, and how a short transfer behaves." }),
    pick,
    el("div", { class: "composer-actions" },
      el("button", {
        type: "button",
        id: "ping-start",
        text: "Start checks",
        onClick: () => {
          stop();
          const sendPing = () => {
            const peerId = pick.value;
            if (!peerId) return;
            ctx.sendTo(peerId, { t: "ping", id: crypto.randomUUID(), sent: performance.now() });
          };
          sendPing();
          stop();
          pingTimer = setInterval(sendPing, 2000);
        },
      }),
      el("button", { type: "button", class: "secondary", text: "Stop", onClick: stop }),
      el("button", {
        type: "button",
        class: "secondary",
        id: "probe-go",
        text: "Send 256 KB",
        onClick: () => {
          const peerId = pick.value;
          if (!peerId || ctx.state.speed.status === "running") return;
          runTransfer(ctx, peerId, 256 * 1024, "probe").then(() => ctx.changed("connectivity"));
        },
      })),
    read,
  );
  render();
  return () => {
    render();
  };
}

function attachDirectory(ctx) {
  ctx.listen((message) => {
    if (message.t !== "devices" || !Array.isArray(message.items)) return;
    ctx.state.devices = mergeDevices(ctx.state.devices, message.items.map(cleanDevice).filter(Boolean)).slice(0, DEVICE_LIMIT);
    ctx.persistDevices();
    ctx.changed("directory");
  });
}

function mountDirectory(root, ctx) {
  const name = el("input", { id: "device-name", maxlength: "40", placeholder: "Kitchen printer", "aria-label": "Device name" });
  const ip = el("input", { id: "device-ip", maxlength: "64", placeholder: "192.168.1.20", "aria-label": "IP address or host name" });
  const description = el("input", { id: "device-note", maxlength: "160", placeholder: "Label tray, or where it sits", "aria-label": "Description" });
  const kind = el("select", { id: "device-kind", "aria-label": "Kind of device" }, ...KINDS.map((value) => el("option", { value, text: value })));
  const list = el("div", { class: "stack", id: "device-list" });
  const render = () => {
    list.replaceChildren(...ctx.state.devices.map((device) => el("article", { class: "card" },
      el("p", { class: "who", text: `${device.name} · ${device.kind}` }),
      el("p", { text: device.description || "No description" }),
      addressLine(device.ip),
      el("button", {
        type: "button",
        class: "ghost",
        text: "Remove",
        onClick: () => {
          ctx.state.devices = ctx.state.devices.filter((item) => item.id !== device.id);
          ctx.persistDevices();
          render();
        },
      }))));
    if (!ctx.state.devices.length) list.append(el("p", { class: "hint", text: "No devices yet. Add the machines, phones, and printers you care about." }));
  };
  root.append(
    el("h2", { text: "Directory" }),
    el("p", { class: "lede", text: "This list is typed by hand. It stays in this browser, and you can send a copy to paired devices." }),
    name,
    ip,
    kind,
    description,
    el("div", { class: "composer-actions" },
      el("button", {
        type: "button",
        id: "device-add",
        text: "Add device",
        onClick: () => {
          const device = cleanDevice({
            id: crypto.randomUUID(),
            name: name.value,
            ip: ip.value,
            description: description.value,
            kind: kind.value,
            updated: Date.now(),
          });
          if (!device) return;
          ctx.state.devices = mergeDevices(ctx.state.devices, [device]).slice(0, DEVICE_LIMIT);
          ctx.persistDevices();
          name.value = "";
          ip.value = "";
          description.value = "";
          render();
        },
      }),
      el("button", {
        type: "button",
        class: "secondary",
        id: "device-sync",
        text: "Send directory",
        onClick: () => {
          if (ctx.peers().length) ctx.send({ t: "devices", items: ctx.state.devices });
        },
      })),
    list,
  );
  render();
  return render;
}

function addressLine(ip) {
  if (!ip) return el("p", { class: "hint", text: "No address" });
  if (/^(?:\d{1,3}(?:\.\d{1,3}){3}|[a-zA-Z0-9.-]+)$/.test(ip) && !ip.includes("..")) {
    return el("p", {}, el("a", { href: `http://${ip}`, rel: "noreferrer", text: ip }));
  }
  return el("p", { text: ip });
}

function cleanDevice(input) {
  const name = String(input?.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (!input?.id || !name) return null;
  const kind = KINDS.includes(input.kind) ? input.kind : "other";
  return {
    id: String(input.id).slice(0, 80),
    name,
    ip: String(input.ip || "").trim().slice(0, 64),
    description: String(input.description || "").replace(/\s+/g, " ").trim().slice(0, 160),
    kind,
    updated: Number(input.updated) || Date.now(),
  };
}

function attachMap(ctx) {
  ctx.listen((message) => {
    if (message.t !== "map" || !message.map) return;
    const next = sanitizeMap(message.map);
    if (Number(next.updated || 0) >= Number(ctx.state.map.updated || 0)) {
      ctx.state.map = next;
      ctx.persistMap();
      ctx.changed("map");
    }
  });
}

function mountMap(root, ctx) {
  const wrap = el("div", { class: "map-wrap", id: "net-map" });
  const label = el("input", { id: "map-label", maxlength: "40", placeholder: "Living room switch", "aria-label": "Node label" });
  const kind = el("select", { "aria-label": "Node kind" }, ...["router", "switch", "computer", "phone", "printer", "other"].map((value) => el("option", { value, text: value })));
  let armed = "";
  let drag = null;

  function save() {
    ctx.state.map.updated = Date.now();
    ctx.persistMap();
  }

  function render() {
    wrap.replaceChildren(drawMap(ctx.state.map, { armed, onPointer }));
  }

  function onPointer(event, node) {
    const group = event.currentTarget;
    const svg = group.ownerSVGElement;
    const point = svgPoint(svg, event);
    if (event.type === "pointerdown") {
      group.setPointerCapture(event.pointerId);
      drag = { id: node.id, x: point.x, y: point.y, moved: false };
      return;
    }
    if (!drag || drag.id !== node.id) return;
    if (event.type === "pointermove") {
      const dx = point.x - drag.x;
      const dy = point.y - drag.y;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      node.x = clamp(node.x + dx, 40, 960);
      node.y = clamp(node.y + dy, 40, 600);
      drag.x = point.x;
      drag.y = point.y;
      placeNode(group, node);
      moveLinks(svg, ctx.state.map);
      return;
    }
    if (!drag.moved) {
      if (armed && armed !== node.id) {
        toggleLink(ctx.state.map, armed, node.id);
        armed = "";
      } else armed = node.id;
      save();
    } else save();
    drag = null;
    render();
  }

  root.append(
    el("h2", { text: "Network map" }),
    el("p", { class: "lede", text: "Place routers, computers, switches, and the other gear you know about. Drag a node to move it. Click two nodes to connect them." }),
    el("div", { class: "composer-actions" },
      label,
      kind,
      el("button", {
        type: "button",
        text: "Add node",
        onClick: () => {
          const text = label.value.trim();
          if (!text) return;
          ctx.state.map.nodes.push({ id: crypto.randomUUID(), label: text.slice(0, 40), kind: kind.value, x: 180 + ctx.state.map.nodes.length * 24, y: 160 });
          label.value = "";
          save();
          render();
        },
      }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Add directory devices",
        onClick: () => {
          for (const device of ctx.state.devices) {
            if (ctx.state.map.nodes.some((node) => node.label === device.name)) continue;
            ctx.state.map.nodes.push({
              id: device.id,
              label: device.name,
              kind: mapKind(device.kind),
              x: 120 + (ctx.state.map.nodes.length % 5) * 140,
              y: 120 + Math.floor(ctx.state.map.nodes.length / 5) * 110,
            });
          }
          save();
          render();
        },
      }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Send map",
        onClick: () => { if (ctx.peers().length) ctx.send({ t: "map", map: ctx.state.map }); },
      }),
      el("button", {
        type: "button",
        class: "ghost",
        text: "Clear links",
        onClick: () => {
          ctx.state.map.links = [];
          save();
          render();
        },
      })),
    wrap,
  );
  render();
  return render;
}

function placeNode(group, node) {
  const shape = group.querySelector("rect, circle");
  if (!shape) return;
  if (shape.localName === "circle") {
    shape.setAttribute("cx", node.x);
    shape.setAttribute("cy", node.y);
  } else {
    shape.setAttribute("x", node.x - 28);
    shape.setAttribute("y", node.y - 18);
  }
  const caption = group.querySelector("text");
  if (!caption) return;
  caption.setAttribute("x", node.x);
  caption.setAttribute("y", node.y + 46);
}

function moveLinks(svg, map) {
  for (const line of svg.querySelectorAll(".map-link")) {
    const a = map.nodes.find((node) => node.id === line.getAttribute("data-a"));
    const b = map.nodes.find((node) => node.id === line.getAttribute("data-b"));
    if (!a || !b) continue;
    line.setAttribute("x1", a.x);
    line.setAttribute("y1", a.y);
    line.setAttribute("x2", b.x);
    line.setAttribute("y2", b.y);
  }
}

function mapKind(kind) {
  if (["router", "switch", "computer", "phone", "printer"].includes(kind)) return kind;
  return "other";
}

function drawMap(map, handlers) {
  const svg = svgEl("svg", { viewBox: "0 0 1000 640", class: "map", role: "img", "aria-label": "Network diagram" });
  for (const link of map.links || []) {
    const a = map.nodes.find((node) => node.id === link.a);
    const b = map.nodes.find((node) => node.id === link.b);
    if (!a || !b) continue;
    svg.append(svgEl("line", { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: "map-link", "data-a": link.a, "data-b": link.b }));
  }
  for (const node of map.nodes || []) {
    const group = svgEl("g", { class: handlers.armed === node.id ? "map-node is-on" : "map-node", tabindex: "0" });
    group.append(shapeFor(node));
    const caption = svgEl("text", { x: node.x, y: node.y + 46, "text-anchor": "middle" });
    caption.textContent = `${node.label} (${node.kind})`;
    group.append(caption);
    group.addEventListener("pointerdown", (event) => handlers.onPointer(event, node));
    group.addEventListener("pointermove", (event) => handlers.onPointer(event, node));
    group.addEventListener("pointerup", (event) => handlers.onPointer(event, node));
    svg.append(group);
  }
  return svg;
}

function shapeFor(node) {
  if (node.kind === "switch" || node.kind === "router") {
    return svgEl("rect", { x: node.x - 28, y: node.y - 18, width: 56, height: 36, rx: node.kind === "router" ? 16 : 2 });
  }
  return svgEl("circle", { cx: node.x, cy: node.y, r: 18 });
}

function toggleLink(map, a, b) {
  const exists = map.links.findIndex((link) => (link.a === a && link.b === b) || (link.a === b && link.b === a));
  if (exists >= 0) map.links.splice(exists, 1);
  else map.links.push({ a, b });
}

function svgPoint(svg, event) {
  const rect = svg.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * 1000,
    y: ((event.clientY - rect.top) / rect.height) * 640,
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

const NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
  return node;
}

function sanitizeMap(map) {
  const nodes = Array.isArray(map.nodes) ? map.nodes.slice(0, 80).map((node) => ({
    id: String(node.id || ""),
    label: String(node.label || "Device").slice(0, 40),
    kind: mapKind(node.kind),
    x: clamp(Number(node.x) || 100, 40, 960),
    y: clamp(Number(node.y) || 100, 40, 600),
  })).filter((node) => node.id) : [];
  const ids = new Set(nodes.map((node) => node.id));
  const links = Array.isArray(map.links) ? map.links.filter((link) => ids.has(link.a) && ids.has(link.b)).slice(0, 160) : [];
  return { nodes, links, updated: Number(map.updated) || 0 };
}

function mountChecksum(root, ctx) {
  const output = el("p", { class: "hash", id: "checksum-value" });
  const compare = el("input", { id: "checksum-compare", placeholder: "Paste a checksum to compare", "aria-label": "Checksum to compare", spellcheck: "false" });
  const verdict = el("p", { id: "checksum-verdict" });
  let hex = "";

  function judge() {
    const want = normalizeHash(compare.value);
    if (!hex || !want) {
      verdict.textContent = "";
      verdict.className = "";
      return;
    }
    const same = want === hex;
    verdict.className = same ? "ok" : "field-error";
    verdict.textContent = same ? "Checksum matches." : "Checksum does not match.";
  }

  const received = el("div", { class: "stack" });
  const render = () => {
    received.replaceChildren(...ctx.state.transfers.filter((item) => item.sha256).slice(0, 12).map((item) => el("p", {
      class: "hash",
      text: `${item.name}: ${item.sha256}${item.ok === true ? " · matches" : item.ok === false ? " · does not match" : ""}`,
    })));
  };

  root.append(
    el("h2", { text: "Checksum" }),
    el("p", { class: "lede", text: "Hash a file in this browser, or compare a hash you received with one you compute here." }),
    el("input", {
      type: "file",
      id: "checksum-file",
      "aria-label": "File to hash",
      onChange: async (event) => {
        const file = event.currentTarget.files?.[0];
        if (!file) return;
        hex = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
        output.textContent = `${file.name} · SHA-256 ${hex}`;
        judge();
      },
    }),
    output,
    compare,
    verdict,
    el("h3", { text: "Files in this session" }),
    received,
  );
  compare.addEventListener("input", judge);
  render();
  return render;
}

function tool(id, group, title, summary, attach, mount) {
  let redraw = () => {};
  return {
    id,
    group,
    title,
    summary,
    attach,
    mount(root, ctx) {
      root.replaceChildren();
      redraw = mount(root, ctx) || (() => {});
      return () => { redraw = () => {}; };
    },
    refresh() { redraw(); },
  };
}
