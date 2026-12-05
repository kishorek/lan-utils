import { bytesLabel, el, place } from "../dom.js";

const MAX_FILE = 100 * 1024 * 1024;

export function shareTools() {
  return [
    tool("files", "Share", "Files", "Send files or a folder to paired devices.", (ctx) => {
      ctx.listen(() => {});
    }, (root, ctx) => fileTool(root, ctx, {
      id: "files",
      title: "Files",
      lede: "Files, folders, and several documents go over the direct line. Each file is checked with SHA-256. If a transfer stalls, Resume asks the sender for the missing pieces while that page is still open.",
      accept: "",
      folder: true,
      purpose: "file",
      extra: "The device that opened the session forwards files to the other devices, so a file from a joined device crosses the network twice.",
    })),
    tool("images", "Share", "Images", "A shared gallery for this session.", (ctx) => {
      ctx.listen(() => {});
    }, (root, ctx) => fileTool(root, ctx, {
      id: "images",
      title: "Images",
      lede: "Send pictures into a gallery for this session. Recipients can preview them and save a copy.",
      accept: "image/*",
      purpose: "image",
      gallery: true,
    })),
    tool("pdf", "Share", "PDFs", "Hand a PDF to another device and preview it there.", (ctx) => {
      ctx.listen(() => {});
    }, (root, ctx) => fileTool(root, ctx, {
      id: "pdf",
      title: "PDFs",
      lede: "PDF bytes stay on the direct line. After the checksum matches, preview them here or save a copy.",
      accept: "application/pdf,.pdf",
      purpose: "pdf",
      pdf: true,
    })),
    tool("media", "Share", "Media", "Play an audio or video file on a paired device.", (ctx) => {
      ctx.listen(() => {});
    }, (root, ctx) => fileTool(root, ctx, {
      id: "media",
      title: "Media",
      lede: "Pick a local audio or video file. It plays on the other device after the checksum matches, using that browser’s own play, pause, and seek controls.",
      accept: "audio/*,video/*",
      purpose: "media",
      media: true,
    })),
    tool("screen", "Share", "Screen", "Show your screen on a paired device.", attachScreen, mountScreen),
  ];
}

function fileTool(root, ctx, options) {
  const list = el("div", { class: "stack", id: options.id === "files" ? "transfer-list" : `${options.id}-list` });
  const note = el("p", { class: "field-error", role: "alert" });
  const input = el("input", {
    type: "file",
    id: options.id === "files" ? "file-send" : `${options.id}-send`,
    multiple: true,
    accept: options.accept || null,
    "aria-label": `Choose ${options.title.toLowerCase()} to send`,
    onChange: (event) => sendChosen(ctx, event.currentTarget, options.purpose, note),
  });
  const folder = options.folder
    ? el("input", {
      type: "file",
      id: "file-folder",
      webkitdirectory: true,
      multiple: true,
      "aria-label": "Choose a folder to send",
      onChange: (event) => sendChosen(ctx, event.currentTarget, options.purpose, note),
    })
    : null;
  const render = () => {
    const items = ctx.state.transfers.filter((item) => item.purpose === options.purpose);
    list.replaceChildren(...items.map((item) => cardFor(ctx, item, options)));
    if (!items.length) list.append(el("p", { class: "hint", text: "Nothing in this session yet." }));
  };
  place(root, 
    el("h2", { text: options.title }),
    el("p", { class: "lede", text: options.lede }),
    peerNote(ctx),
    options.extra ? el("p", { class: "hint", text: options.extra }) : null,
    el("div", { class: "composer-actions" },
      el("label", { class: "file-label" }, options.folder ? "Files" : "Choose", input),
      folder ? el("label", { class: "file-label" }, "Folder", folder) : null,
      el("button", { type: "button", class: "secondary", text: "Pair", onClick: () => ctx.openPair() })),
    el("p", { class: "hint", text: "Up to 100 MB on each file. Pair with a QR code or a pasted session code." }),
    note,
    list,
  );
  render();
  return render;
}

async function sendChosen(ctx, input, purpose, note) {
  const files = [...input.files];
  input.value = "";
  note.textContent = "";
  if (!files.length) return;
  if (!ctx.peers().length) {
    note.textContent = "Pair a device before sending.";
    return;
  }
  const ok = [];
  const skipped = [];
  for (const file of files) {
    if (file.size > MAX_FILE) skipped.push(file.name);
    else ok.push(file);
  }
  if (skipped.length) note.textContent = `${skipped[0]} is over 100 MB and was not sent.`;
  if (ok.length) await ctx.transfers.sendFiles(ok, purpose);
}

function cardFor(ctx, item, options) {
  const preview = previewFor(item, options);
  return el("article", { class: "card" },
    el("p", { class: "who", text: `${item.fromName || "You"} · ${item.path || item.name}` }),
    el("p", { text: `${statusText(item)} · ${bytesLabel(item.size)} · ${item.progress || 0}%` }),
    el("div", {
      class: "progress",
      role: "progressbar",
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": String(item.progress || 0),
      "aria-label": item.name || "Transfer",
    }, el("span", { style: `width:${item.progress || 0}%` })),
    item.sha256 ? el("p", { class: "hash", text: item.sha256 }) : null,
    item.ok === true ? el("p", { class: "ok", text: "Checksum matches." }) : null,
    item.ok === false ? el("p", { class: "field-error", text: "Checksum does not match." }) : null,
    preview,
    el("div", { class: "composer-actions" },
      item.url ? el("a", { href: item.url, download: item.name || "file", text: "Save" }) : null,
      item.direction === "in" && item.status === "receiving"
        ? el("button", { type: "button", class: "secondary", text: "Resume", onClick: () => ctx.transfers.resume(item.id) })
        : null,
      el("button", { type: "button", class: "ghost", text: "Dismiss", onClick: () => ctx.transfers.dismiss(item.id) })));
}

function previewFor(item, options) {
  if (!item.url || item.ok === false) return null;
  if (options.gallery && (item.mime || "").startsWith("image/")) {
    return el("figure", { class: "gallery" }, el("img", { src: item.url, alt: item.name || "Shared image" }));
  }
  if (options.pdf) {
    return el("iframe", { class: "pdf-frame", src: item.url, title: item.name || "PDF preview" });
  }
  if (options.media) {
    const mime = item.mime || "";
    if (mime.startsWith("audio/")) return el("audio", { src: item.url, controls: true });
    if (mime.startsWith("video/")) return el("video", { class: "media-view", src: item.url, controls: true, playsinline: true });
    return el("p", { class: "hint", text: "This file is ready to save. This browser did not get a playable media type." });
  }
  return null;
}

function statusText(item) {
  if (item.status === "sending") return "Sending";
  if (item.status === "sent") return "Sent";
  if (item.status === "receiving") return "Receiving";
  if (item.status === "ready") return "Ready";
  if (item.status === "mismatch") return "Checksum failed";
  if (item.status === "gone") return "The sender no longer has this file";
  return item.status || "Waiting";
}

function attachScreen(ctx) {
  ctx.listen((message) => {
    if (message.t !== "screen" || message.active !== false) return;
    if (!ctx.state.screen || ctx.state.screen.from === message.from) {
      const stream = ctx.state.screen?.stream;
      if (stream) for (const track of stream.getTracks()) track.stop();
      ctx.state.screen = null;
      ctx.changed("screen");
    }
  });
}

function mountScreen(root, ctx) {
  const remote = el("video", { id: "screen-view", autoplay: true, playsinline: true });
  const local = el("video", { id: "screen-local", autoplay: true, muted: true, playsinline: true });
  const status = el("p", { id: "screen-status" });
  const error = el("p", { class: "field-error", role: "alert" });
  let shown = null;
  let localStream = null;

  async function stopSharing() {
    if (localStream) {
      for (const track of localStream.getTracks()) track.stop();
      localStream = null;
    }
    local.srcObject = null;
    await ctx.replaceMedia(null, null);
    if (ctx.peers().length) ctx.send({ t: "screen", active: false });
  }

  const render = () => {
    const stream = ctx.state.screen?.stream || null;
    if (stream !== shown) {
      remote.srcObject = stream;
      shown = stream;
    }
    if (stream) status.textContent = `${ctx.state.screen.name || "A device"} is sharing a screen.`;
    else status.textContent = "No screen is arriving.";
  };

  place(root, 
    el("h2", { text: "Screen" }),
    el("p", { class: "lede", text: "The picture goes straight to a paired browser. No streaming service is involved." }),
    el("p", { class: "hint", text: "If you joined someone else’s session, only that device can see your screen. If you created the session, every paired device can see it. A passphrase encrypts messages, not this video." }),
    peerNote(ctx),
    el("div", { class: "composer-actions" },
      el("button", {
        type: "button",
        id: "screen-share",
        text: "Share screen",
        onClick: async () => {
          error.textContent = "";
          if (!ctx.peers().length) {
            error.textContent = "Pair a device before sharing.";
            return;
          }
          if (!navigator.mediaDevices?.getDisplayMedia) {
            error.textContent = "This browser cannot share a screen.";
            return;
          }
          try {
            await stopSharing();
            localStream = await captureScreen();
            const video = localStream.getVideoTracks()[0] || null;
            const audio = localStream.getAudioTracks()[0] || null;
            if (video) {
              video.onended = () => {
                stopSharing().catch(() => {});
                render();
              };
            }
            await ctx.replaceMedia(video, audio);
            local.srcObject = localStream;
            ctx.send({ t: "screen", active: true });
          } catch (err) {
            error.textContent = err?.name === "NotAllowedError" || err?.name === "AbortError"
              ? "Screen sharing was cancelled."
              : "Screen sharing did not start.";
          }
        },
      }),
      el("button", { type: "button", class: "ghost", text: "Stop sharing", onClick: () => stopSharing().then(render) })),
    error,
    el("h3", { text: "From you" }),
    local,
    el("h3", { text: "Arriving" }),
    status,
    remote,
  );
  render();
  return render;
}

async function captureScreen() {
  try {
    return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  } catch (error) {
    if (error?.name === "NotAllowedError" || error?.name === "AbortError") throw error;
    return navigator.mediaDevices.getDisplayMedia({ video: true });
  }
}

function peerNote(ctx) {
  const note = el("p", { class: "hint", "data-peer-note": "", text: "Pair a device to send this across the local network." });
  note.hidden = ctx.peers().length > 0;
  return note;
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
      const draw = mount(root, ctx) || (() => {});
      redraw = () => {
        const note = root.querySelector("[data-peer-note]");
        if (note) note.hidden = ctx.peers().length > 0;
        draw();
      };
      return () => { redraw = () => {}; };
    },
    refresh() { redraw(); },
  };
}
