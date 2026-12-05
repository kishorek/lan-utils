import { download, el } from "../dom.js";
import { applyDraw, paintBoard } from "../draw.js";
import { vcard } from "../pack.js";
import { drawQr } from "../qrdraw.js";

export function roomTools() {
  return [
    tool("whiteboard", "Room", "Whiteboard", "Draw together on one canvas for this session.", attachBoard, mountBoard),
    tool("presentation", "Room", "Slides", "Run slides here, or drive them from a phone.", attachSlides, mountSlides),
    tool("pairing", "Room", "Pairing", "Connect phones, laptops, and tablets on this network.", () => {}, mountPairing),
    tool("qr", "Room", "QR codes", "Make a QR code for text, a contact, or a pairing code.", () => {}, mountQr),
  ];
}

function attachBoard(ctx) {
  ctx.listen((message) => {
    if (message.t === "draw" && message.op) {
      ctx.state.board = applyDraw(ctx.state.board, message.op);
      ctx.changed("whiteboard");
    }
    if (message.t === "board-sync" && Array.isArray(message.ops) && message.ops.length >= ctx.state.board.length) {
      ctx.state.board = message.ops.slice(-400);
      ctx.changed("whiteboard");
    }
  });
}

function mountBoard(root, ctx) {
  const canvas = el("canvas", { class: "board", width: "1200", height: "700", "aria-label": "Shared whiteboard" });
  const text = el("input", { id: "board-text", maxlength: "160", placeholder: "Annotation", "aria-label": "Annotation text" });
  const color = el("input", { type: "color", value: "#1c1406", "aria-label": "Ink color" });
  const size = el("input", { type: "range", min: "1", max: "12", value: "3", "aria-label": "Stroke size" });
  let mode = "pen";
  let drawing = null;

  function ink() {
    return { color: color.value || "#1c1406", size: Number(size.value) || 3 };
  }

  function commit(op) {
    ctx.state.board = applyDraw(ctx.state.board, op).slice(-400);
    paintBoard(canvas, ctx.state.board);
    if (ctx.peers().length) ctx.send({ t: "draw", op });
  }

  function rel(event) {
    const rect = canvas.getBoundingClientRect();
    const width = rect.width || 1;
    const height = rect.height || 1;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / height)),
    };
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const point = rel(event);
    if (mode === "text") {
      const value = text.value.trim();
      if (!value) return;
      commit({ kind: "text", ...ink(), ...point, text: value });
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    drawing = { kind: mode, ...ink(), points: [[point.x, point.y]], x: point.x, y: point.y, x1: point.x, y1: point.y, x2: point.x, y2: point.y };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    const point = rel(event);
    if (drawing.kind === "pen") {
      const last = drawing.points[drawing.points.length - 1];
      if (Math.hypot(point.x - last[0], point.y - last[1]) < 0.002) return;
      if (drawing.points.length < 500) drawing.points.push([point.x, point.y]);
    } else {
      drawing.x2 = point.x;
      drawing.y2 = point.y;
    }
    paintBoard(canvas, [...ctx.state.board, shape(drawing)]);
  });
  canvas.addEventListener("pointerup", () => {
    if (!drawing) return;
    const op = shape(drawing);
    drawing = null;
    if (op) commit(op);
    else paintBoard(canvas, ctx.state.board);
  });
  canvas.addEventListener("pointercancel", () => {
    drawing = null;
    paintBoard(canvas, ctx.state.board);
  });

  root.append(
    el("h2", { text: "Whiteboard" }),
    el("p", { class: "lede", text: "Pens, shapes, and notes stay in this session. Export saves the canvas as a PNG on this device." }),
    el("div", { class: "composer-actions", role: "toolbar", "aria-label": "Drawing tools" },
      ...["pen", "line", "rect", "ellipse", "text"].map((name) => el("button", {
        type: "button",
        class: "secondary",
        text: name === "rect" ? "Rectangle" : name[0].toUpperCase() + name.slice(1),
        onClick: (event) => {
          mode = name;
          for (const button of event.currentTarget.parentElement.querySelectorAll("button")) button.classList.remove("is-on");
          event.currentTarget.classList.add("is-on");
        },
      })),
      color,
      size,
      text,
      el("button", { type: "button", class: "secondary", text: "Undo", onClick: () => { if (ctx.state.board.length) commit({ kind: "undo" }); } }),
      el("button", { type: "button", class: "ghost", text: "Clear", onClick: () => commit({ kind: "clear" }) }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Export PNG",
        onClick: () => canvas.toBlob((blob) => { if (blob) download("whiteboard.png", blob); }),
      })),
    el("div", { class: "canvas-wrap" }, canvas),
  );
  root.querySelector("button").classList.add("is-on");
  paintBoard(canvas, ctx.state.board);
  return () => { if (!drawing) paintBoard(canvas, ctx.state.board); };
}

function shape(drawing) {
  if (drawing.kind === "pen") {
    if (drawing.points.length < 2) return null;
    return { kind: "pen", color: drawing.color, size: drawing.size, points: drawing.points };
  }
  if (drawing.kind === "line") {
    return { kind: "line", color: drawing.color, size: drawing.size, x1: drawing.x1, y1: drawing.y1, x2: drawing.x2, y2: drawing.y2 };
  }
  const x = Math.min(drawing.x, drawing.x2);
  const y = Math.min(drawing.y, drawing.y2);
  const w = Math.abs(drawing.x2 - drawing.x);
  const h = Math.abs(drawing.y2 - drawing.y);
  if (w < 0.004 && h < 0.004) return null;
  return { kind: drawing.kind, color: drawing.color, size: drawing.size, x, y, w, h };
}

function attachSlides(ctx) {
  ctx.listen((message) => {
    if (message.t === "slide-cmd" && ctx.state.slides.owner === ctx.localId) {
      applySlideCmd(ctx.state.slides, message.cmd);
      ctx.send({ t: "slides", ...publicSlides(ctx.state.slides) });
      ctx.changed("presentation");
    }
    if (message.t === "slides" && message.owner !== ctx.localId) {
      ctx.state.slides = sanitizeSlides(message);
      ctx.changed("presentation");
    }
  });
}

function mountSlides(root, ctx) {
  if (!ctx.state.slides.items.length) {
    ctx.state.slides.items.push({ id: crypto.randomUUID(), title: "First slide", body: "" });
  }
  const stage = el("div", { class: "stage", id: "slide-stage", tabindex: "0" });
  const title = el("p", { class: "slide-title", id: "slide-title" });
  const body = el("p", { class: "slide-body", id: "slide-body" });
  stage.append(title, body);
  const current = el("p", { id: "slide-current" });
  const editor = el("div", { class: "stack", id: "slide-editor" });
  const editTitle = el("input", { id: "slide-edit-title", maxlength: "120", "aria-label": "Slide title" });
  const editBody = el("textarea", { id: "slide-edit-body", rows: "5", maxlength: "2000", "aria-label": "Slide text" });

  function slides() {
    return ctx.state.slides;
  }

  function publish() {
    if (slides().owner === ctx.localId && ctx.peers().length) ctx.send({ t: "slides", ...publicSlides(slides()) });
  }

  function command(cmd) {
    if (slides().owner === ctx.localId) {
      applySlideCmd(slides(), cmd);
      publish();
      render();
      return;
    }
    if (slides().owner && ctx.peers().length) ctx.send({ t: "slide-cmd", cmd });
  }

  function selected() {
    return slides().items[slides().index] || slides().items[0];
  }

  function render() {
    const deck = slides();
    const slide = deck.items[deck.index] || deck.items[0];
    stage.classList.toggle("blackout", Boolean(deck.blackout));
    title.textContent = slide?.title || "Untitled";
    body.textContent = slide?.body || "";
    const who = deck.owner === ctx.localId ? "You are presenting." : deck.owner ? "Another device is presenting." : "Nobody is presenting.";
    current.textContent = `${who} Slide ${deck.index + 1} of ${deck.items.length}${deck.blackout ? ". Blackout is on." : "."}`;
    const typing = document.activeElement === editTitle || document.activeElement === editBody;
    if (!typing && slide) {
      editTitle.value = slide.title || "";
      editBody.value = slide.body || "";
    }
    editor.replaceChildren(...deck.items.map((item, index) => el("button", {
      type: "button",
      class: index === deck.index ? "secondary is-on" : "secondary",
      text: `${index + 1}. ${item.title || "Untitled"}`,
      onClick: () => {
        if (deck.owner && deck.owner !== ctx.localId) return;
        deck.index = index;
        publish();
        render();
      },
    })));
  }

  function writeFields() {
    const slide = selected();
    if (!slide) return;
    slide.title = editTitle.value.slice(0, 120);
    slide.body = editBody.value.slice(0, 2000);
    publish();
    render();
  }

  stage.addEventListener("keydown", (event) => {
    if (slides().owner !== ctx.localId) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      command("next");
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      command("prev");
    } else if (event.key === "b" || event.key === "B") {
      event.preventDefault();
      command("blackout");
    }
  });

  root.append(
    el("h2", { text: "Slides" }),
    el("p", { class: "lede", text: "Build the deck on the computer, then present there. A paired phone can move forward, back, and black out the screen." }),
    current,
    stage,
    el("div", { class: "composer-actions" },
      el("button", { type: "button", id: "slide-prev", text: "Previous", onClick: () => command("prev") }),
      el("button", { type: "button", id: "slide-next", text: "Next", onClick: () => command("next") }),
      el("button", { type: "button", class: "secondary", text: "Blackout", onClick: () => command("blackout") }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Full screen",
        onClick: () => stage.requestFullscreen?.().catch(() => {}),
      })),
    el("p", { class: "hint", text: "Click the slide, then use the arrow keys. B toggles blackout." }),
    el("div", { class: "composer-actions" },
      el("button", {
        type: "button",
        id: "slide-present",
        text: "Present on this device",
        onClick: () => {
          slides().owner = ctx.localId;
          slides().live = true;
          publish();
          render();
          stage.focus();
        },
      }),
      el("button", {
        type: "button",
        class: "ghost",
        text: "Stop presenting",
        onClick: () => {
          if (slides().owner !== ctx.localId) return;
          slides().owner = "";
          slides().live = false;
          slides().blackout = false;
          if (ctx.peers().length) ctx.send({ t: "slides", ...publicSlides(slides()) });
          render();
        },
      }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Add slide",
        onClick: () => {
          slides().items.push({ id: crypto.randomUUID(), title: "New slide", body: "" });
          slides().index = slides().items.length - 1;
          publish();
          render();
        },
      })),
    editTitle,
    editBody,
    el("button", { type: "button", class: "secondary", text: "Save slide text", onClick: writeFields }),
    editor,
  );
  editTitle.addEventListener("change", writeFields);
  editBody.addEventListener("change", writeFields);
  render();
  return render;
}

function applySlideCmd(deck, cmd) {
  if (cmd === "next") deck.index = Math.min(deck.items.length - 1, deck.index + 1);
  if (cmd === "prev") deck.index = Math.max(0, deck.index - 1);
  if (cmd === "blackout") deck.blackout = !deck.blackout;
  if (cmd === "first") deck.index = 0;
}

function publicSlides(deck) {
  return {
    items: deck.items.map((item) => ({
      id: item.id,
      title: String(item.title || "").slice(0, 120),
      body: String(item.body || "").slice(0, 2000),
    })).slice(0, 40),
    index: deck.index,
    live: Boolean(deck.live),
    blackout: Boolean(deck.blackout),
    owner: deck.owner,
  };
}

function sanitizeSlides(message) {
  const items = Array.isArray(message.items) ? message.items.slice(0, 40).map((item) => ({
    id: String(item?.id || crypto.randomUUID()),
    title: String(item?.title || "").slice(0, 120),
    body: String(item?.body || "").slice(0, 2000),
  })) : [];
  if (!items.length) items.push({ id: crypto.randomUUID(), title: "First slide", body: "" });
  const index = Math.max(0, Math.min(items.length - 1, Number(message.index) || 0));
  return {
    items,
    index,
    live: Boolean(message.live),
    blackout: Boolean(message.blackout),
    owner: String(message.owner || ""),
  };
}

function mountPairing(root, ctx) {
  const list = el("ul", { class: "peers", id: "peer-list" });
  const render = () => {
    const people = ctx.peers();
    list.replaceChildren(...people.map((peer) => el("li", {},
      el("span", { text: `${peer.name} · ${peer.state || "unknown"} · ${peer.detail || ""}` }),
      peer.direct ? el("button", {
        type: "button",
        class: "ghost",
        text: "Disconnect",
        onClick: () => ctx.disconnect(peer.id),
      }) : el("span", { class: "hint", text: "Reached through the session host" }))));
    if (!people.length) list.append(el("li", { class: "hint", text: "No devices are paired." }));
  };
  root.append(
    el("h2", { text: "Pairing" }),
    el("p", { class: "lede", text: "One device creates a code. The other joins, then hands back an answer. After that, every tool on this page can use the same local line." }),
    el("p", { class: "hint", text: "Each code pairs one device. Create another for the next one. Set a passphrase before the first code if you want messages encrypted. The passphrase is not written into the code." }),
    el("div", { class: "composer-actions" },
      el("button", { type: "button", id: "open-pair", text: "Pair a device", onClick: () => ctx.openPair() })),
    el("h3", { text: "In this session" }),
    list,
  );
  render();
  return render;
}

function mountQr(root, ctx) {
  const mode = el("select", { id: "qr-mode", "aria-label": "QR content" },
    el("option", { value: "text", text: "Text" }),
    el("option", { value: "vcard", text: "Contact" }),
    el("option", { value: "pairing", text: "Pairing code" }));
  const text = el("textarea", { id: "qr-text", rows: "4", maxlength: "2000", placeholder: "Text to encode", "aria-label": "Text to encode" });
  const name = el("input", { id: "qr-name", maxlength: "80", placeholder: "Name", "aria-label": "Contact name" });
  const phone = el("input", { id: "qr-phone", maxlength: "40", placeholder: "Phone", "aria-label": "Contact phone" });
  const email = el("input", { id: "qr-email", maxlength: "80", placeholder: "Email", "aria-label": "Contact email" });
  const canvas = el("canvas", { id: "qr-canvas", "aria-label": "QR code" });
  const error = el("p", { class: "field-error", role: "alert" });
  const decoded = el("pre", { class: "plain", id: "qr-decoded" });
  const contact = el("div", { class: "stack", hidden: true }, name, phone, email);

  function payload() {
    if (mode.value === "vcard") return vcard({ name: name.value.trim(), phone: phone.value.trim(), email: email.value.trim() });
    if (mode.value === "pairing") return ctx.state.pairingCode || text.value.trim();
    return text.value.trim();
  }

  mode.addEventListener("change", () => {
    contact.hidden = mode.value !== "vcard";
    if (mode.value === "pairing" && ctx.state.pairingCode) text.value = ctx.state.pairingCode;
  });

  root.append(
    el("h2", { text: "QR codes" }),
    el("p", { class: "lede", text: "Encode text, a contact card, or the current pairing code. Scanning stays on the device that reads the image." }),
    mode,
    text,
    contact,
    el("div", { class: "composer-actions" },
      el("button", {
        type: "button",
        id: "qr-make",
        text: "Generate",
        onClick: () => {
          error.textContent = "";
          const value = payload();
          if (!value) {
            error.textContent = mode.value === "pairing"
              ? "Create a pairing code first, or paste one into the text box."
              : "Enter something to encode.";
            return;
          }
          try {
            drawQr(canvas, value);
          } catch {
            error.textContent = "That text is too long for a QR image. Copy it instead.";
          }
        },
      }),
      el("button", {
        type: "button",
        class: "secondary",
        text: "Save PNG",
        onClick: () => canvas.toBlob((blob) => { if (blob) download("lan-code.png", blob); }),
      })),
    error,
    el("div", { class: "canvas-wrap" }, canvas),
    el("h3", { text: "Read a QR image" }),
    el("input", {
      type: "file",
      id: "qr-read",
      accept: "image/*",
      "aria-label": "QR image to read",
      onChange: async (event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        decoded.textContent = "";
        if (!file) return;
        const found = await readQrFile(file);
        decoded.textContent = found || "No QR code found in that image.";
      },
    }),
    decoded,
  );
  return () => {};
}

async function readQrFile(file) {
  if (typeof jsQR !== "function") return "QR reading is not available in this browser.";
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const code = jsQR(image.data, image.width, image.height);
  return code?.data || "";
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
