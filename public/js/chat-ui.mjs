// Shared by the student, the teacher's inbox and the correction sidebar.
export const CHAT_REACTIONS = {
  thumbs_up: "👍", clap: "👏", ok: "👌", idea: "💡", question: "❓",
};

export function chatTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
}

export function updateChatCount(toggle, badge, count, unit) {
  toggle.classList.toggle("has-unread", count > 0);
  toggle.setAttribute("aria-label", count ? `チャット、未読${count}${unit}` : "チャット");
  badge.textContent = count > 99 ? "99+" : String(count);
  badge.hidden = !count;
}

export function bindChatPanel(panel, toggle, close) {
  const dismiss = () => {
    close();
    toggle.focus({ preventScroll: true });
  };
  panel.querySelector("#chatCloseBtn").addEventListener("click", dismiss);
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    if (event.target.type === "search" && event.target.value) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });

  // Keep the composer above a touch keyboard that only shrinks the visual viewport.
  const viewport = window.visualViewport;
  function fit() {
    if (!viewport || panel.inert || viewport.scale !== 1) return;
    panel.style.setProperty("--chat-top", viewport.offsetTop + "px");
    panel.style.setProperty("--chat-bottom", Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + "px");
    panel.classList.toggle("chat-short", viewport.height < 460);
  }
  viewport?.addEventListener("resize", fit);
  viewport?.addEventListener("scroll", fit);
  return open => {
    panel.inert = !open;
    panel.classList.toggle("collapsed", !open);
    toggle.setAttribute("aria-expanded", String(open));
    if (open) fit();
  };
}

export function focusChatField(field, fallback) {
  // Opening to read on a tablet should not summon the keyboard.
  const focus = field.disabled || matchMedia("(pointer: coarse)").matches ? fallback : field;
  focus.focus({ preventScroll: true });
}

export async function deliverChatMessage(message, send, refresh) {
  if (message.status === "sending") return;
  message.status = "sending";
  refresh(true);
  try {
    // The realtime bridge resolves false after retries. Legacy Socket.IO returns the socket.
    message.status = (await send()) === false ? "failed" : "";
  } catch {
    message.status = "failed";
  }
  refresh(false);
}

function messageRow(message, openImage) {
  const mine = message.from === "me";
  const row = document.createElement("div");
  row.className = "chat-message-row " + (mine ? "chat-message--me" : "chat-message--them");
  const meta = document.createElement("div");
  meta.className = "chat-message-meta";
  const time = document.createElement("time");
  time.textContent = chatTime(message.timestamp);
  meta.append(mine ? "自分" : message.nickname || "生徒", time);
  const bubble = document.createElement("div");
  bubble.className = "chat-message-bubble";
  if (message.kind === "image") {
    const image = document.createElement("img");
    image.alt = openImage ? "添削画像" : "送信した添削画像";
    image.src = message.imageData;
    if (openImage) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chat-correction";
      button.append(image, "添削画像を開く");
      button.addEventListener("click", () => openImage(message.imageData));
      bubble.append(button);
    } else {
      bubble.append(message.text, image);
    }
  } else {
    bubble.classList.toggle("chat-message-bubble--reaction", message.kind === "reaction");
    bubble.textContent = message.text;
  }
  row.append(meta, bubble);
  return row;
}

function setDeliveryStatus(row, message, retry) {
  row.querySelector(".chat-send-state")?.remove();
  if (message.status === "failed") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chat-send-state chat-retry";
    button.textContent = "送信できませんでした　再送";
    button.addEventListener("click", () => retry(message));
    row.append(button);
  } else if (message.status === "sending") {
    const pending = document.createElement("span");
    pending.className = "chat-send-state";
    pending.textContent = "送信中…";
    row.querySelector(".chat-message-meta").append(pending);
  }
}

export function createChatView({ log, input, sendButton, send, retry, openImage, onRead }) {
  const footer = input.closest("footer");
  const jump = log.parentElement.querySelector(".chat-jump");
  const drafts = new Map();
  let recipient = null;
  let following = true;
  let rendered = [];

  function resizeInput() {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + 2 + "px";
  }
  function syncInput() {
    sendButton.disabled = input.disabled || !input.value.trim();
    resizeInput();
    if (recipient) {
      if (input.value) drafts.set(recipient, input.value);
      else drafts.delete(recipient);
    }
  }
  input.addEventListener("input", syncInput);
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !sendButton.disabled) send();
  });
  sendButton.addEventListener("click", () => {
    send();
    input.focus({ preventScroll: true });
  });
  footer.querySelectorAll("[data-chat-template]").forEach(button => {
    button.title = button.dataset.chatTemplate;
    button.setAttribute("aria-label", button.title + " を送信");
  });

  function bottom() {
    following = true;
    jump.hidden = true;
    log.scrollTop = log.scrollHeight;
  }
  function readLatest() {
    bottom();
    onRead();
  }
  jump.addEventListener("click", readLatest);
  log.addEventListener("scroll", () => {
    if (!log.clientHeight) return;
    following = log.scrollHeight - log.clientHeight - log.scrollTop < 16;
    if (following && !jump.hidden) readLatest();
  });
  // The viewport, a growing textarea or a late image can change the visible end.
  let width = 0;
  new ResizeObserver(() => {
    if (width !== log.clientWidth) {
      width = log.clientWidth;
      if (width) resizeInput();
    }
    if (following && log.clientHeight) bottom();
  }).observe(log);
  log.addEventListener("load", () => { if (following) bottom(); }, true);

  function render(messages, { target, empty, disabled = false, latest = false }) {
    const changed = target !== recipient;
    if (changed) {
      recipient = target;
      input.value = drafts.get(target) || "";
      rendered = [];
      log.replaceChildren();
    }
    if (changed || input.disabled !== disabled) {
      input.disabled = disabled;
      footer.querySelectorAll("button:not(.icon-btn-primary)").forEach(btn => { btn.disabled = disabled; });
      syncInput();
    }
    if (!messages.length) {
      const hint = document.createElement("p");
      hint.className = "chat-empty-state";
      hint.textContent = empty;
      log.replaceChildren(hint);
      rendered = [];
      bottom();
      return;
    }

    // Append without recreating previous images or re-announcing the entire log.
    const added = messages.length > rendered.length;
    if (!rendered.length) log.replaceChildren();
    messages.forEach((msg, index) => {
      const previous = rendered[index];
      if (previous?.msg === msg) {
        if (previous.status !== msg.status) {
          previous.status = msg.status;
          setDeliveryStatus(previous.row, msg, retry);
        }
        return;
      }
      const row = messageRow(msg, openImage);
      if (msg.status) setDeliveryStatus(row, msg, retry);
      if (previous) previous.row.replaceWith(row);
      else log.append(row);
      rendered[index] = { msg, status: msg.status, row };
    });
    log.querySelectorAll(".chat-retry").forEach(btn => { btn.disabled = disabled; });
    if (latest || following || changed) bottom();
    else if (added) jump.hidden = false;
  }

  return {
    render,
    atLatest: () => following,
    clearInput() { input.value = ""; syncInput(); },
    reset() { drafts.clear(); recipient = null; input.value = ""; },
  };
}
