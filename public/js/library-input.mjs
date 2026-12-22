import { keyOf, topLevel } from "./library-model.mjs";
import { node } from "./library-controls.mjs";

// Keep file shortcuts scoped to a single visible owner. The listener is
// disposed even if a tab or roster changes while its file list is loading.
export function bindLibraryInput({ panel, results, signal, state, popup, canEdit, get, showActions, showBlank,
  execute, selectedChanged, navigate, requestDrop, folderForDrop }) {
  const selection = new Set();
  let anchor, cursor, press, dragged, hover, hoverTimer, box, suppressUntil = 0;
  let tappedCard = null;
  const cards = () => [...results.querySelectorAll(".lib-item")];
  const chosen = () => cards().filter(n => selection.has(n.dataset.key)).map(n => get(n.dataset.key));
  function paint() {
    for (const card of cards()) {
      const active = selection.has(card.dataset.key);
      card.classList.toggle("is-selected", active);
      card.querySelector(".lib-open").setAttribute("aria-pressed",String(active));
    }
    selectedChanged(chosen());
  }
  function clear() {
    cursor = anchor = null;
    selection.clear();
    paint();
  }
  function select(card, toggle = false, extend = false) {
    const key = card.dataset.key;
    if (extend && anchor) {
      const keys = cards().map(n => n.dataset.key);
      const a = keys.indexOf(anchor), b = keys.indexOf(key);
      if (!toggle) selection.clear();
      for (const value of keys.slice(Math.min(a,b), Math.max(a,b) + 1)) selection.add(value);
    } else {
      if (!toggle) selection.clear();
      if (toggle && selection.has(key)) selection.delete(key);
      else selection.add(key);
      anchor = key;
    }
    cursor = key;
    paint();
  }
  function menu(card, point) {
    if (!selection.has(card.dataset.key)) select(card);
    showActions(card.querySelector(".lib-more"), chosen(), point);
  }
  function on(type, fn, target = panel, capture = false) {
    target.addEventListener(type, fn, { signal, capture });
  }
  on("click", e => {
    const card = e.target.closest(".lib-item");
    // WebKit can report a touch-generated click as a mouse click.
    const touch = e.pointerType === "touch" || e.sourceCapabilities?.firesTouchEvents ||
      (tappedCard === card && card && e.detail > 0);
    tappedCard = null;
    if (Date.now() < suppressUntil) { e.preventDefault(); return; }
    if (!card) {
      if (!e.target.closest("button, input, select, a")) clear();
      return;
    }
    if (e.target.closest(".lib-more")) { menu(card); return; }
    const item = get(card.dataset.key);
    if ((touch && !selection.size && !item.trashedAt) || (!e.detail && !item.trashedAt)) {
      execute("open",[item]);
    } else select(card, e.ctrlKey || e.metaKey || touch, e.shiftKey);
  });
  on("dblclick", e => {
    const card = e.target.closest(".lib-item");
    if (!card || e.target.closest(".lib-more") || e.ctrlKey || e.metaKey || e.shiftKey || Date.now() < suppressUntil) return;
    execute("open",[get(card.dataset.key)]);
  });
  on("contextmenu", e => {
    if (!state.index || e.target.closest("input,select,textarea")) return;
    e.preventDefault();
    if (Date.now() < suppressUntil) return;
    clearTimeout(press?.timer);
    const card = e.target.closest(".lib-item");
    if (card) menu(card,{ x:e.clientX, y:e.clientY });
    else { clear(); showBlank({ x:e.clientX, y:e.clientY }); }
  });

  on("pointerdown", e => {
    tappedCard = null;
    if (e.button || e.target.closest(".lib-more")) return;
    const card = e.target.closest(".lib-item");
    if ((e.pointerType === "touch" || e.pointerType === "pen") && card) {
      const timer = setTimeout(() => {
        press = null;
        suppressUntil = Date.now() + 800;
        menu(card,{ x:e.clientX, y:e.clientY });
      }, 550);
      press = { x:e.clientX, y:e.clientY, timer, card, pointerId:e.pointerId };
    } else if (e.pointerType === "mouse" && !card && !e.target.closest("button,input,select,a")) {
      press = { x:e.clientX,y:e.clientY, keep:e.ctrlKey || e.metaKey ? [...selection] : [] };
    }
  });
  on("pointermove", e => {
    if (!press || Math.hypot(e.clientX - press.x,e.clientY - press.y) < 6) return;
    if (press.timer) { clearTimeout(press.timer); press = null; return; }
    if (!box) { box = node("div","lib-marquee"); document.body.append(box); }
    const x = Math.min(press.x,e.clientX), y = Math.min(press.y,e.clientY);
    const right = Math.max(press.x,e.clientX), bottom = Math.max(press.y,e.clientY);
    Object.assign(box.style, { left:x+"px",top:y+"px",width:right-x+"px",height:bottom-y+"px" });
    selection.clear();
    for (const key of press.keep) selection.add(key);
    for (const card of cards()) {
      const rect = card.getBoundingClientRect();
      if (rect.right >= x && rect.bottom >= y && rect.left <= right && rect.top <= bottom) selection.add(card.dataset.key);
    }
    paint();
  }, window);
  function stopPointer(e) {
    if (e?.type === "pointerup" && press?.card && e.pointerId === press.pointerId) {
      tappedCard = press.card;
    }
    clearTimeout(press?.timer);
    press = null;
    if (box) { box.remove(); box = null; suppressUntil = Date.now()+80; }
  }
  on("pointerup", stopPointer, window);
  on("pointercancel", stopPointer, window);

  function resetHover() {
    clearTimeout(hoverTimer);
    hover?.classList.remove("is-drop");
    hover = null;
  }
  function finishDrag() {
    resetHover();
    dragged = null;
    panel.classList.remove("is-dragging");
    panel.querySelector(".lib-drag-source")?.remove();
  }
  on("dragstart", e => {
    const card = e.target.closest(".lib-item");
    if (!canEdit || !card || state.view === "trash" || e.target.closest(".lib-more")) { e.preventDefault(); return; }
    if (!selection.has(card.dataset.key)) select(card);
    dragged = topLevel(chosen());
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("application/x-class-whiteboard", "selection");
    panel.classList.add("is-dragging");
  });
  on("dragover", e => {
    if (!dragged) return;
    const target = e.target.closest("[data-drop-path]") || (results.contains(e.target) && state.view === "files" ? results : null);
    if (!target) { resetHover(); return; }
    const path = target.dataset.dropPath ?? state.folder;
    if (!folderForDrop(dragged,path)) { resetHover(); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = e.ctrlKey || e.metaKey ? "copy" : "move";
    if (hover === target) return;
    resetHover();
    hover = target;
    target.classList.add("is-drop");
    if (target.matches(".lib-folder")) {
      hoverTimer = setTimeout(() => {
        // Retain the original drag source in the DOM until dragend.
        if (!panel.querySelector(".lib-drag-source")) {
          const parking = node("div","lib-drag-source");
          panel.append(parking);
          while (results.firstChild) parking.append(results.firstChild);
        }
        resetHover();
        navigate(path);
      }, 850);
    }
  });
  on("dragleave", e => { if (hover && !hover.contains(e.relatedTarget)) resetHover(); });
  on("drop", e => {
    if (!dragged) return;
    e.preventDefault();
    const target = e.target.closest("[data-drop-path]") || (results.contains(e.target) && state.view === "files" ? results : null);
    const items = dragged;
    finishDrag();
    if (target) requestDrop(items, target.dataset.dropPath ?? state.folder, e.ctrlKey || e.metaKey);
  });
  on("dragend",finishDrag,window);
  on("blur", () => { stopPointer(); finishDrag(); },window);
  signal.addEventListener("abort", () => { stopPointer(); finishDrag(); });

  function step(direction, extend) {
    const list = cards();
    if (!list.length) return;
    const from = list.findIndex(n => n.dataset.key === cursor);
    let next = 0;
    if (from >= 0) {
      if (direction === "ArrowLeft" || direction === "ArrowRight") next = from + (direction === "ArrowLeft" ? -1 : 1);
      else {
        const sign = direction === "ArrowUp" ? -1 : 1;
        const origin = list[from].getBoundingClientRect();
        let best = Infinity;
        next = from;
        list.forEach((candidate,i) => {
          const pos = candidate.getBoundingClientRect();
          const dy = (pos.top - origin.top) * sign;
          const score = dy * 100 + Math.abs(pos.left-origin.left);
          if (dy > 1 && score < best) { best = score; next = i; }
        });
      }
    }
    const card = list[Math.max(0,Math.min(next,list.length-1))];
    select(card,false,extend);
    card.querySelector(".lib-open").focus({preventScroll:true});
    card.scrollIntoView({ block:"nearest" });
  }
  on("keydown", e => {
    if (!state.index || e.isComposing || e.defaultPrevented || panel.closest("[inert]") || popup.visible ||
      e.target.closest("input,select,textarea,dialog,[contenteditable=true],.floating-topbar,.lib-roster") ||
      document.querySelector("dialog[open]")) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    let cmd;
    if (ctrl && !e.altKey) {
      cmd = e.shiftKey ? (key === "n" ? "mkdir" : null) :
        ({ c:"copy", x:"cut", v:"paste", a:"all", z:"undo", d:"duplicate" })[key];
    } else if (e.altKey && key === "arrowup") cmd = "parent";
    else if (!e.altKey) {
      if (["enter"," "].includes(key) && e.target.closest("button:not(.lib-open)")) return;
      cmd = ({ f2:"rename", delete:"trash", enter:"open", escape:"clear", " ":"preview" })[key];
      if (key.startsWith("arrow")) cmd = "step";
    }
    if (!cmd) return;
    e.preventDefault();
    if (cmd === "clear") { clear(); execute("escape"); }
    else if (cmd === "step") step(e.key, e.shiftKey);
    else if (cmd === "all") { for (const n of cards()) selection.add(n.dataset.key); paint(); }
    else {
      const items = chosen();
      const focus = e.target.closest(".lib-item");
      if (!items.length && focus && (cmd === "open" || cmd === "preview")) items.push(get(focus.dataset.key));
      execute(cmd,items);
    }
  },window,true);
  return { clear, chosen, selectAll() { for (const card of cards()) selection.add(card.dataset.key); paint(); } };
}
