import { replaceMaterialIcons } from "./ui-icons.js?v=library-files-1";
import { inside, parentOf, titleOf, validName } from "./library-model.mjs";

export function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
export function icon(name) {
  const el = node("span", "material-symbols-rounded", name);
  el.setAttribute("aria-hidden", "true");
  return el;
}
export function button(label, fn, cls = "lib-action", symbol) {
  const el = node("button", cls, label);
  el.type = "button";
  if (symbol) el.prepend(icon(symbol));
  el.addEventListener("click", fn);
  return el;
}
export function iconButton(label, fn, symbol, cls = "lib-icon") {
  const el = button("", fn, cls, symbol);
  el.title = label;
  el.setAttribute("aria-label", label);
  return el;
}

export function makePopup(signal) {
  let menu, anchor;
  function hide(refocus = false) {
    if (!menu) return;
    menu.remove();
    anchor?.removeAttribute("aria-expanded");
    if (refocus) anchor?.focus({ preventScroll: true });
    menu = anchor = null;
  }
  const outside = e => {
    if (menu && !menu.contains(e.target) && !anchor?.contains(e.target)) hide();
  };
  document.addEventListener("pointerdown", outside, { capture: true, signal });
  document.addEventListener("focusin", outside, { signal });
  window.addEventListener("resize", () => hide(), { signal });
  document.getElementById("classLibrary").addEventListener("scroll", () => hide(), { signal });
  signal.addEventListener("abort", () => hide());
  return {
    hide,
    get visible() { return !!menu; },
    show(target, rows, point) {
      const same = menu && anchor === target && !point;
      hide();
      if (same || !rows.length) return;
      anchor = target;
      anchor?.setAttribute("aria-expanded","true");
      menu = node("div", "lib-menu");
      menu.setAttribute("role","menu");
      for (const row of rows) {
        if (!row) { menu.append(node("hr")); continue; }
        const [text, symbol, action, hint, style] = row;
        const item = button(text, () => { hide(true); action(); }, style || "", symbol);
        if (hint) item.append(node("kbd","",hint));
        item.setAttribute("role","menuitem");
        item.disabled = !action;
        menu.append(item);
      }
      replaceMaterialIcons(menu);
      document.body.append(menu);
      const rect = target?.getBoundingClientRect();
      const x = point?.x ?? rect.right - menu.offsetWidth;
      let y = point?.y ?? rect.bottom + 5;
      if (!point && y + menu.offsetHeight > innerHeight && rect.top > menu.offsetHeight + 5) y = rect.top - menu.offsetHeight - 5;
      menu.style.left = Math.max(6, Math.min(x, innerWidth - menu.offsetWidth - 6)) + "px";
      menu.style.top = Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6)) + "px";
      const entries = [...menu.querySelectorAll("button:enabled")];
      menu.addEventListener("keydown", e => {
        if (e.key === "Escape") { e.preventDefault(); hide(true); return; }
        if (e.key === "Tab") { hide(true); return; }
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        entries[(entries.indexOf(document.activeElement) + step + entries.length) % entries.length]?.focus();
      });
      entries[0]?.focus({ preventScroll: true });
    }
  };
}

// Dialog content is built from text nodes. Escape and explicit cancellation
// always resolve the same promise and release the surrounding operation.
export function dialog(title, populate, cls = "") {
  return new Promise(resolve => {
    const el = node("dialog", "lib-dialog lib-link " + cls);
    el.setAttribute("aria-label", title);
    const form = node("form");
    const content = node("div", "lib-fields");
    const actions = node("div","lib-actions");
    let result;
    function done(value) { result = value; el.close(); }
    function add(label, value, style = "") {
      const option = button(label, () => done(value), "lib-action " + style);
      actions.append(option);
      return option;
    }
    function submit(label, read, danger = false) {
      const ok = node("button","lib-action primary" + (danger ? " danger" : ""), label);
      ok.type = "submit";
      actions.append(ok);
      form.addEventListener("submit", event => {
        event.preventDefault();
        const value = read();
        if (value !== undefined) done(value);
      });
      return ok;
    }
    form.append(node("h2","",title), content, actions);
    el.append(form);
    populate({ content, add, submit, done });
    form.addEventListener("submit", event => event.preventDefault());
    el.addEventListener("close", () => { el.remove(); resolve(result); }, { once:true });
    document.body.append(el);
    replaceMaterialIcons(el);
    el.showModal();
    el.querySelector("input[type=text]")?.select();
  });
}

export function askName(item, title) {
  return dialog(title || (item ? "名前を変更" : "新しいフォルダー"), ({ content, add, submit }) => {
    const field = node("label","",item?.fileId ? "ファイル名" : "フォルダー名");
    const input = node("input");
    input.type = "text";
    input.value = item ? titleOf(item) : "";
    input.required = input.autofocus = true;
    input.autocomplete = "off";
    input.addEventListener("input", () => input.setCustomValidity(""));
    field.append(input);
    if (title) content.append(node("p","lib-note","「" + titleOf(item) + "」を別の名前で復元できます。"));
    content.append(field);
    add("キャンセル");
    submit(title ? "復元" : item ? "変更" : "作成", () => {
      const name = input.value.trim();
      if (title && name === titleOf(item)) {
        input.setCustomValidity("別の名前を入力してください。");
        input.reportValidity();
        return;
      }
      if (validName(name) && !(item?.fileId && /^\.json$/i.test(name))) return name;
      input.setCustomValidity("名前は255文字以内で入力してください。空白のみ、/、\\、. や .. だけの名前は使えません。");
      input.reportValidity();
    });
  });
}

export function confirmAction(title, text, action, danger = false) {
  return dialog(title, ({ content, add, submit }) => {
    content.append(node("p","",text));
    add("キャンセル");
    submit(action, () => true, danger);
  });
}
export function askConflict({ name, path, existing }) {
  const folder = !!existing?.folderId;
  return dialog("同じ名前の項目があります", ({ content, add }) => {
    content.append(node("p","", (path || "クラス直下") + " に「" + name + "」があります。"),
      node("p","lib-note",folder ? "まとめると、既存のフォルダーに中身を追加します。同名のファイルは個別に確認します。" : "上書きするとコピー先の以前の内容は失われます。"));
    add("キャンセル","cancel");
    add("スキップ","skip");
    add(folder ? "まとめる" : "上書き","overwrite",folder ? "" : "danger");
    add("別名で保存","rename","primary");
  },"lib-conflict").then(answer => answer || "cancel");
}

function destinations(paths, label) {
  const select = node("select","lib-destination");
  select.setAttribute("aria-label",label);
  select.append(new Option("クラス直下", ""));
  for (const path of [...paths].sort((a,b) => a.localeCompare(b, "ja",{ numeric:true }))) {
    select.append(new Option(path.replaceAll("/", " › "), path));
  }
  return select;
}
export function askLocation(index, items, title = "移動先を選択", action = "移動") {
  return dialog(title, ({ content, add, submit }) => {
    const available = [...index.active.keys()].filter(path => !items.some(i => i.folderId && inside(path,i.path)));
    const select = destinations(available, "移動先");
    content.append(node("p","", describe(items)), select);
    add("キャンセル");
    submit(action, () => ({ folderPath: select.value }));
  });
}
export function describe(items) {
  return items.length === 1 ? "「" + titleOf(items[0]) + "」" : items.length + "件の項目";
}

export function askClasses(classes, items, readFolders) {
  return dialog("他のクラスへコピー", ({ content, add, submit }) => {
    content.append(node("p","",describe(items) + "のコピー先を選択してください。"));
    const list = node("div","lib-class-list");
    const selected = new Map();
    const preserve = node("input");
    preserve.type = "checkbox";
    const maintain = node("label","lib-check","元のフォルダー構成を維持");
    maintain.prepend(preserve);
    if (!classes.length) {
      content.append(node("p","lib-note","コピーできる他のクラスがありません。"));
      add("閉じる");
      return;
    }
    add("キャンセル");
    const ok = submit("コピー", () => ({
      targets: [...selected].map(([klass, select]) => ({ klass, folderPath: select.value })),
      preservePath: preserve.checked
    }));
    const update = () => { ok.disabled = !selected.size || [...selected.values()].some(s => !s); };
    for (const klass of classes) {
      const row = node("div","lib-target");
      const label = node("label","lib-check",klass.name + "　" + klass.class_code);
      const check = node("input");
      check.type = "checkbox";
      label.prepend(check);
      const slot = node("div","lib-target-path");
      row.append(label,slot);
      list.append(row);
      check.addEventListener("change", async () => {
        slot.replaceChildren();
        if (!check.checked) { selected.delete(klass); update(); return; }
        selected.set(klass, null);
        update();
        check.disabled = true;
        slot.textContent = "フォルダーを確認中…";
        try {
          const dirs = await readFolders(klass);
          const select = destinations(dirs, klass.name + "の保存先");
          slot.replaceChildren(select);
          selected.set(klass,select);
        } catch {
          slot.textContent = "保存先を確認できませんでした。もう一度選択してください。";
          check.checked = false;
          selected.delete(klass);
        } finally { check.disabled = false; update(); }
      });
    }
    update();
    content.append(list, maintain, node("p","lib-note","各クラスの「自分のファイル」に保存します。配布や提出の記録はコピーしません。"));
  });
}

export function fileInfo(item, count) {
  return dialog("ファイル情報", ({ content, add }) => {
    const facts = node("dl","lib-info");
    const format = date => date && new Date(date).toLocaleString("ja-JP");
    const rows = [
      ["名前", titleOf(item)], ["保存場所",parentOf(item).replaceAll("/", " › ") || "クラス直下"],
      ["作成日時",format(item.createdAt)],["更新日時",format(item.lastUpdated)],
      ["最近開いた日時",format(item.lastOpenedAt)], ["ゴミ箱に移動",format(item.trashedAt)],
      ["ファイル数",item.folderId && !item.trashedAt ? count + "件" : ""],
      ["サイズ",item.sizeBytes ? Number(item.sizeBytes).toLocaleString("ja-JP") + " バイト" : ""]
    ];
    for (const [key,value] of rows) if (value) facts.append(node("dt","",key), node("dd","",value));
    content.append(facts);
    add("閉じる",true,"primary");
  });
}

export function notify(text, undo, duration = 5200) {
  document.querySelector(".lib-toast")?.remove();
  if (!text) return;
  const el = node("div","lib-toast");
  el.setAttribute("role","status");
  el.append(node("span","",text));
  if (undo) el.append(button("元に戻す", () => { el.remove(); undo(); }));
  document.body.append(el);
  if (duration) setTimeout(() => el.remove(),duration);
}
