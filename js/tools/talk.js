import { el, place } from "../dom.js";
import { paintCode } from "../highlight.js";

const EMOJI = ["😀", "😁", "😂", "🙂", "😉", "😍", "😎", "🤝", "👍", "👎", "👏", "🔥", "✨", "❤️", "🎉", "✅", "❌", "⭐", "📌", "📎", "💡", "🛠️", "📣", "📝"];

function when(ts) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(ts || Date.now());
}

function peerNote(ctx) {
  const note = el("p", { class: "hint", "data-peer-note": "", text: "Pair a device to send this across the local network." });
  note.hidden = ctx.peers().length > 0;
  return note;
}

export function talkTools() {
  const seen = new Set();
  return [
    tool("chat", "Talk", "Chat", "Text, emoji, and history for this session only.", (ctx) => {
      ctx.listen((message) => {
        if (message.t !== "chat" || !message.id || seen.has(message.id)) return;
        seen.add(message.id);
        ctx.state.chat.push({
          id: message.id,
          text: String(message.text || "").slice(0, 4000),
          name: message.fromName || "Device",
          self: message.from === ctx.localId,
          ts: message.ts || Date.now(),
        });
        ctx.changed("chat");
        if (!message.self && message.from !== ctx.localId) ctx.announce(`${message.fromName}: ${message.text}`);
      });
    }, (root, ctx) => {
      const log = el("ol", { class: "log" });
      const draft = el("textarea", { id: "draft", rows: "2", maxlength: "4000", placeholder: "Message the paired devices", "aria-label": "Message" });
      const picker = el("div", { class: "emoji", hidden: true });
      for (const emoji of EMOJI) {
        picker.append(el("button", {
          type: "button",
          class: "secondary emoji-btn",
          text: emoji,
          onClick: () => {
            draft.value += emoji;
            draft.focus();
          },
        }));
      }
      const render = () => {
        log.replaceChildren();
        if (!ctx.state.chat.length) log.append(el("li", { class: "hint", text: "No messages in this session yet." }));
        for (const item of ctx.state.chat) {
          log.append(el("li", { class: item.self ? "msg self" : "msg" },
            el("time", { text: when(item.ts) }),
            el("div", {}, el("div", { class: "who", text: item.self ? `${item.name} · you` : item.name }), el("p", { text: item.text }))));
        }
        log.scrollTop = log.scrollHeight;
      };
      place(root, 
        el("h2", { text: "Chat" }),
        el("p", { class: "lede", text: "Messages travel on the direct line and stay in this browser until you leave the session." }),
        peerNote(ctx),
        log,
        picker,
        el("form", {
          class: "composer",
          id: "composer",
          onSubmit: (event) => {
            event.preventDefault();
            const text = draft.value.trim();
            if (!text) return;
            if (!ctx.peers().length) return;
            const item = { t: "chat", id: crypto.randomUUID(), text, ts: Date.now() };
            seen.add(item.id);
            ctx.state.chat.push({ id: item.id, text, name: ctx.name(), self: true, ts: item.ts });
            draft.value = "";
            ctx.send(item);
            render();
          },
        },
        draft,
        el("div", { class: "composer-actions" },
          el("button", { type: "button", class: "secondary", text: "Emoji", onClick: () => { picker.hidden = !picker.hidden; } }),
          el("button", { type: "submit", text: "Send" }))),
      );
      draft.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          draft.form?.requestSubmit();
        }
      });
      render();
      return render;
    }),
    tool("clipboard", "Talk", "Clipboard", "Send text you choose. Nothing is read from the system clipboard.", (ctx) => {
      ctx.listen((message) => {
        if (message.t !== "clip" || !message.id || seen.has(message.id)) return;
        seen.add(message.id);
        ctx.state.clips.unshift({ id: message.id, text: String(message.text || "").slice(0, 20000), name: message.fromName, ts: Date.now() });
        ctx.changed("clipboard");
      });
    }, (root, ctx) => {
      const box = el("textarea", { rows: "4", maxlength: "20000", placeholder: "Paste text, a link, or a snippet to send" });
      const list = el("div", { class: "stack" });
      const render = () => {
        list.replaceChildren(...ctx.state.clips.map((item) => el("article", { class: "card" },
          el("p", { class: "who", text: `${item.name} · ${when(item.ts)}` }),
          el("pre", { class: "plain", text: item.text }),
          el("button", {
            type: "button",
            class: "secondary",
            text: "Copy",
            onClick: async (event) => {
              await navigator.clipboard?.writeText(item.text).catch(() => {});
              event.currentTarget.textContent = "Copied";
            },
          }))));
        if (!ctx.state.clips.length) list.append(el("p", { class: "hint", text: "Received clipboard items show up here." }));
      };
      place(root, 
        el("h2", { text: "Clipboard" }),
        el("p", { class: "lede", text: "Send and receive text on purpose. This page does not watch the system clipboard." }),
        peerNote(ctx),
        box,
        el("button", {
          type: "button",
          text: "Send clipboard text",
          onClick: () => {
            const text = box.value.trim();
            if (!text || !ctx.peers().length) return;
            const id = crypto.randomUUID();
            seen.add(id);
            ctx.state.clips.unshift({ id, text, name: ctx.name(), ts: Date.now() });
            ctx.send({ t: "clip", id, text });
            box.value = "";
            render();
          },
        }),
        list,
      );
      render();
      return render;
    }),
    tool("broadcast", "Talk", "Broadcast", "A short announcement on every paired device.", (ctx) => {
      ctx.listen((message) => {
        if (message.t !== "announce" || !message.id || seen.has(message.id)) return;
        seen.add(message.id);
        ctx.state.announcements.unshift({ id: message.id, text: String(message.text || "").slice(0, 280), name: message.fromName, ts: Date.now() });
        ctx.changed("broadcast");
        ctx.showBanner(`${message.fromName}: ${message.text}`);
      });
    }, (root, ctx) => {
      const box = el("textarea", { rows: "3", maxlength: "280", placeholder: "Short announcement" });
      const list = el("ol", { class: "stack" });
      const render = () => {
        list.replaceChildren(...ctx.state.announcements.map((item) => el("li", { class: "card" },
          el("p", { class: "who", text: `${item.name} · ${when(item.ts)}` }),
          el("p", { text: item.text }))));
      };
      place(root, 
        el("h2", { text: "Broadcast" }),
        el("p", { class: "lede", text: "Use this for a one-line notice in a room, class, or house. It is separate from the chat log." }),
        peerNote(ctx),
        box,
        el("button", {
          type: "button",
          text: "Send announcement",
          onClick: () => {
            const text = box.value.trim();
            if (!text || !ctx.peers().length) return;
            const id = crypto.randomUUID();
            seen.add(id);
            ctx.state.announcements.unshift({ id, text, name: ctx.name(), ts: Date.now() });
            ctx.send({ t: "announce", id, text });
            box.value = "";
            ctx.showBanner(`${ctx.name()}: ${text}`);
            render();
          },
        }),
        list,
      );
      render();
      return render;
    }),
    tool("notes", "Talk", "Shared notes", "One temporary note everyone in the session can edit.", (ctx) => {
      ctx.listen((message) => {
        if (message.t !== "note") return;
        if (Number(message.rev) < ctx.state.note.rev) return;
        ctx.state.note = { text: String(message.text || "").slice(0, 100000), rev: Number(message.rev) || 0, name: message.fromName || "" };
        ctx.changed("notes");
        ctx.changed("workspace");
      });
    }, (root, ctx) => {
      const box = el("textarea", { id: "note-box", rows: "14", maxlength: "100000", "aria-label": "Shared note" });
      box.value = ctx.state.note.text;
      let timer = 0;
      const publish = () => {
        const rev = Date.now();
        ctx.state.note = { text: box.value, rev, name: ctx.name() };
        if (ctx.peers().length) ctx.send({ t: "note", text: box.value, rev });
      };
      place(root, 
        el("h2", { text: "Shared notes" }),
        el("p", { class: "lede", text: "Edits sync while you are paired. The newest edit wins. Nothing is stored after the page closes." }),
        peerNote(ctx),
        box,
        el("div", { class: "composer-actions" },
          el("button", { type: "button", class: "secondary", text: "Export text", onClick: () => saveText("note.txt", box.value, "text/plain") }),
          el("button", { type: "button", class: "secondary", text: "Export Markdown", onClick: () => saveText("note.md", box.value, "text/markdown") })),
      );
      box.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(publish, 250);
      });
      return () => {
        if (document.activeElement !== box) box.value = ctx.state.note.text;
      };
    }),
    tool("code", "Talk", "Code", "Share a snippet, log, or config for this session.", (ctx) => {
      ctx.listen((message) => {
        if (message.t !== "code" || !message.id || seen.has(message.id)) return;
        seen.add(message.id);
        ctx.state.snippets.unshift({
          id: message.id,
          title: String(message.title || "Snippet").slice(0, 80),
          lang: message.lang || "plain",
          text: String(message.text || "").slice(0, 100000),
          name: message.fromName,
          ts: Date.now(),
        });
        ctx.changed("code");
      });
    }, (root, ctx) => {
      const title = el("input", { maxlength: "80", placeholder: "router.conf" });
      const lang = el("select", {}, ...["plain", "javascript", "python", "json", "html", "css", "shell"].map((value) => el("option", { value, text: value })));
      const body = el("textarea", { rows: "8", maxlength: "100000", placeholder: "Paste code or terminal output" });
      const list = el("div", { class: "stack" });
      const render = () => {
        list.replaceChildren();
        for (const item of ctx.state.snippets) {
          const pre = el("pre", { class: "code" });
          paintCode(pre, item.text, item.lang);
          list.append(el("article", { class: "card" },
            el("p", { class: "who", text: `${item.title} · ${item.lang} · ${item.name}` }),
            pre,
            el("button", {
              type: "button",
              class: "secondary",
              text: "Copy",
              onClick: async (event) => {
                await navigator.clipboard?.writeText(item.text).catch(() => {});
                event.currentTarget.textContent = "Copied";
              },
            })));
        }
      };
      place(root, 
        el("h2", { text: "Code" }),
        el("p", { class: "lede", text: "Snippets stay in the session. Highlighting happens in this browser." }),
        peerNote(ctx),
        title,
        lang,
        body,
        el("button", {
          type: "button",
          text: "Share snippet",
          onClick: () => {
            const text = body.value;
            if (!text.trim() || !ctx.peers().length) return;
            const item = { t: "code", id: crypto.randomUUID(), title: title.value.trim() || "Snippet", lang: lang.value, text };
            seen.add(item.id);
            ctx.state.snippets.unshift({ ...item, name: ctx.name(), ts: Date.now() });
            ctx.send(item);
            body.value = "";
            render();
          },
        }),
        list,
      );
      render();
      return render;
    }),
    tool("workspace", "Talk", "Workspace", "A temporary table for messages, the shared note, files, and images.", (ctx) => {
      ctx.listen((message) => {
        if (message.t === "work-msg" && message.id && !seen.has(message.id)) {
          seen.add(message.id);
          ctx.state.work.push({ id: message.id, text: String(message.text || "").slice(0, 2000), name: message.fromName, ts: Date.now() });
          ctx.changed("workspace");
        }
        if (message.t === "workspace-clear") {
          ctx.state.work = [];
          ctx.state.note = { text: "", rev: Date.now(), name: "" };
          ctx.state.transfers = ctx.state.transfers.filter((item) => item.purpose !== "workspace");
          ctx.changed("workspace");
          ctx.changed("notes");
        }
      });
    }, (root, ctx) => {
      const note = el("textarea", { rows: "6" });
      note.value = ctx.state.note.text;
      const msg = el("input", { maxlength: "2000", placeholder: "Workspace message" });
      const log = el("div", { class: "stack" });
      const files = el("div", { class: "stack" });
      const render = () => {
        if (document.activeElement !== note) note.value = ctx.state.note.text;
        log.replaceChildren(...ctx.state.work.map((item) => el("p", { class: "card", text: `${item.name}: ${item.text}` })));
        files.replaceChildren(...ctx.state.transfers.filter((item) => item.purpose === "workspace").map((item) => fileCard(ctx, item)));
      };
      place(root, 
        el("h2", { text: "Workspace" }),
        el("p", { class: "lede", text: "One table for this session. Clearing it removes the shared note, workspace messages, and workspace files from paired devices." }),
        peerNote(ctx),
        el("h3", { text: "Messages" }),
        log,
        msg,
        el("button", {
          type: "button",
          text: "Add message",
          onClick: () => {
            const text = msg.value.trim();
            if (!text) return;
            const id = crypto.randomUUID();
            seen.add(id);
            ctx.state.work.unshift({ id, text, name: ctx.name(), ts: Date.now() });
            if (ctx.peers().length) ctx.send({ t: "work-msg", id, text });
            msg.value = "";
            render();
          },
        }),
        el("h3", { text: "Note" }),
        note,
        el("h3", { text: "Files and images" }),
        el("input", {
          type: "file",
          multiple: true,
          onChange: (event) => {
            const list = [...event.currentTarget.files];
            event.currentTarget.value = "";
            ctx.transfers.sendFiles(list, "workspace");
          },
        }),
        files,
        el("button", {
          type: "button",
          class: "ghost",
          text: "Clear workspace",
          onClick: () => {
            ctx.state.work = [];
            ctx.state.note = { text: "", rev: Date.now(), name: ctx.name() };
            ctx.state.transfers = ctx.state.transfers.filter((item) => item.purpose !== "workspace");
            if (ctx.peers().length) ctx.send({ t: "workspace-clear" });
            render();
          },
        }),
      );
      note.addEventListener("input", () => {
        const rev = Date.now();
        ctx.state.note = { text: note.value, rev, name: ctx.name() };
        if (ctx.peers().length) ctx.send({ t: "note", text: note.value, rev });
      });
      render();
      return render;
    }),
  ];
}

function fileCard(ctx, item) {
  return el("article", { class: "card" },
    el("p", { text: `${item.path || item.name} · ${item.status} · ${item.progress || 0}%` }),
    item.url ? el("a", { href: item.url, download: item.name, text: "Save" }) : null,
    item.ok === false ? el("p", { class: "field-error", text: "Checksum does not match." }) : null,
    item.ok === true ? el("p", { class: "ok", text: "Checksum matches." }) : null,
    item.status === "receiving" ? el("button", { type: "button", class: "secondary", text: "Resume", onClick: () => ctx.transfers.resume(item.id) }) : null);
}

function saveText(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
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
