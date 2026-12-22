import { titleOf, keyOf, topLevel, parentOf, inside, joinPath, indexLibrary } from "./library-model.mjs";
import { askClasses, askName, askLocation, askConflict, confirmAction, fileInfo, describe, dialog, node, notify } from "./library-controls.mjs";
import { withLoading } from "./loading-status.mjs";

const clipboardKey = "classWhiteboard.library.clipboard.v1";
export function forgetClipboard() {
  try { sessionStorage.removeItem(clipboardKey); } catch { /* optional storage */ }
}
function readClipboard() {
  try { return JSON.parse(sessionStorage.getItem(clipboardKey)); } catch { return null; }
}
export function libraryActions({ state, api, owner, klass, canEdit, getClasses, reload, render, run,
  navigate, open, create, preview, currentId, signal }) {
  const ownerOf = k => ({ classCode:k.class_code, role:owner.role, studentId:owner.role === "student" ? k.studentId : undefined });
  let clipboard = canEdit ? readClipboard() : null;
  if (clipboard?.role !== owner.role || !Array.isArray(clipboard.keys)) clipboard = null;
  let inverse;
  const inThisClass = clip => clip?.classId === klass.id && clip?.studentId === owner.studentId;
  const isCut = item => clipboard?.cut && inThisClass(clipboard) && clipboard.keys.includes(keyOf(item));
  const inFolder = () => canEdit && state.view === "files";
  const exists = items => items.every(i => state.index.byKey.has(keyOf(i)));
  const refreshed = items => items.map(i => state.index.byKey.get(keyOf(i)));
  const movable = (items, path) => !items.some(i => i.folderId && inside(path,i.path));

  function attempt(task) {
    return run(async () => {
      try { await task(); }
      catch (error) {
        console.error(error);
        if (!signal.aborted) {
          notify(error.message || "操作できませんでした。もう一度お試しください。", null, 8500);
          await withLoading("ファイル一覧を更新しています…", reload).catch(err => console.error(err));
        }
      }
    });
  }

  function remember(items, cut) {
    clipboard = { role:owner.role, classId:klass.id, studentId:owner.studentId, keys:items.map(keyOf), cut };
    try { sessionStorage.setItem(clipboardKey,JSON.stringify(clipboard)); } catch { /* use memory in this class */ }
    notify(describe(items) + (cut ? "を切り取りました。移動先で貼り付けてください。" : "をコピーしました。"));
    render();
  }
  function release() { clipboard = null; forgetClipboard(); }

  async function mutate(action, items, options = {}) {
    const previous = items.map(i => ({ ...i }));
    await withLoading("変更を保存しています…", async () => {
      await api.manageLibrary(owner,action,items,options);
      inverse = null;
      await reload();
    });
    const labels = { mkdir:"フォルダーを作成しました", rename:"名前を変更しました", move:"移動しました",
      trash:"ゴミ箱に移動しました", restore:"復元しました", delete:"完全に削除しました", update:"変更を保存しました" };
    if (["move","rename","trash"].includes(action)) {
      inverse = { action, previous };
      notify(labels[action], () => execute("undo"));
    } else notify(labels[action]);
  }

  async function undo() {
    if (!inverse || !exists(inverse.previous)) return;
    const { action, previous } = inverse;
    const now = refreshed(previous);
    if (action === "trash" && !await restore(now,false)) return;
    if (action === "rename") await api.manageLibrary(owner,"rename",now,{ name:titleOf(previous[0]) });
    if (action === "move") {
      // A mixed selection from search results can have several original
      // parents. Restore all destinations in one database transaction.
      await api.manageLibrary(owner,"move",now,{folderPaths:previous.map(parentOf)});
    }
    inverse = null;
    await reload();
    notify("元に戻しました");
  }

  async function restore(items, refresh = true) {
    const slot = (item,name) => JSON.stringify([!!item.folderId,parentOf(item),name]);
    const taken = new Set(state.index.items.filter(i => !i.trashedAt).map(i => slot(i,titleOf(i))));
    const names = [];
    for (const item of items) {
      let name = titleOf(item);
      while (taken.has(slot(item,name))) {
        name = await askName(item,"復元先に同じ名前があります");
        if (!name) return false;
      }
      names.push(name === titleOf(item) ? undefined : name);
      taken.add(slot(item,name));
    }
    if (refresh) await mutate("restore",items,{names});
    else await api.manageLibrary(owner,"restore",items,{names});
    return true;
  }

  async function move(items, folderPath) {
    if (!movable(items,folderPath)) throw new Error("自分自身やその中のフォルダーには移動できません。");
    const changed = items.filter(i => parentOf(i) !== folderPath);
    if (changed.length) await mutate("move",changed,{ folderPath });
  }

  async function copy(source, items, targets, preservePath = false, duplicate = false) {
    let copied = 0, skipped = 0, cancelled = false;
    const failed = [];
    for (const [i, target] of targets.entries()) {
      const label = targets.length > 1 ? (i+1) + "/" + targets.length + " " + target.klass.name + "　" : "";
      notify(label + "コピーを準備中…", null, 0);
      try {
        const result = await api.copyLibrary(source,items,{ ...ownerOf(target.klass), folderPath:target.folderPath },{
          preservePath, conflict:"rename",
          onConflict:duplicate ? undefined : async info => {
            if (info.existing?.fileId && target.klass.id === klass.id && currentId() === info.existing.fileId) {
              notify("編集中のファイルは上書きせず別名で保存します。");
              return "rename";
            }
            return askConflict(info);
          },
          onProgress:({done,total,name}) => notify(label + "コピー中 " + done + "/" + total + "　" + name, null, 0)
        });
        copied += result.copied;
        skipped += result.skipped;
        if (result.cancelled) { cancelled = true; break; }
      } catch (error) {
        copied += error.partial?.copied || 0;
        skipped += error.partial?.skipped || 0;
        failed.push(target.klass.name + "　" + error.message);
      }
    }
    if (targets.some(t => t.klass.id === klass.id)) await reload();
    inverse = null;
    const summary = (cancelled ? "中止しました。 " : "") + copied + "件コピーしました" + (skipped ? "（" + skipped + "件スキップ）" : "");
    if (failed.length) {
      notify("");
      await dialog("コピーできなかった項目があります", ({ content,add }) => {
        content.append(node("p","",summary + "。完了したコピーは保存されています。"));
        for (const error of failed) content.append(node("p","lib-note",error));
        add("閉じる");
      });
    } else notify(summary);
  }

  async function paste(folderPath) {
    if (!clipboard) return;
    const local = inThisClass(clipboard);
    let source = owner, index = state.index;
    if (!local) {
      await withLoading("コピー元を確認しています…", async () => {
        const other = (await getClasses()).find(k => !k.archived && k.id === clipboard.classId &&
          (owner.role === "teacher" || k.studentId === clipboard.studentId));
        if (!other) { release(); throw new Error("コピー元のクラスにアクセスできません。"); }
        source = ownerOf(other);
        index = indexLibrary(await api.readLibrary(source));
      });
    }
    const items = clipboard.keys.map(key => index.byKey.get(key));
    if (!items.length || items.some(i => !i || i.trashedAt)) {
      release();
      throw new Error("コピー元が見つかりません。選び直してください。");
    }
    if (local && clipboard.cut) {
      await move(items,folderPath);
      release();
      render();
      return;
    }
    if (clipboard.cut && !await confirmAction("他のクラスへコピー","クラス間では元の項目を残してコピーします。","コピー")) return;
    await copy(source, items, [{klass,folderPath}]);
    if (clipboard.cut) { release(); render(); }
  }

  async function transfer(items) {
    const classes = (await withLoading("コピー先のクラスを読み込んでいます…", getClasses)).filter(k => !k.archived && k.id !== klass.id);
    const plan = await askClasses(classes, items, async k => indexLibrary(await api.readLibrary(ownerOf(k))).active.keys());
    if (plan) await copy(owner,items,plan.targets,plan.preservePath);
  }

  async function change(cmd, items, value) {
    const item = items[0];
    if (cmd === "mkdir") {
      const name = await askName();
      if (name) {
        if (state.index.active.has(joinPath(state.folder,name))) throw new Error("同じ名前のフォルダーがあります。");
        state.keyword = "";
        await mutate("mkdir",[],{path:joinPath(state.folder,name)});
      }
    } else if (cmd === "file") await create(state.folder);
    else if (cmd === "undo") await withLoading("変更を元に戻しています…", undo);
    else if (cmd === "paste") await paste(value ?? state.folder);
    else if (cmd === "copy" || cmd === "cut") remember(items,cmd === "cut");
    else if (cmd === "transfer") await transfer(items);
    else if (cmd === "duplicate") {
      const groups = new Map();
      for (const row of items) {
        const path = parentOf(row);
        if (!groups.has(path)) groups.set(path,[]);
        groups.get(path).push(row);
      }
      for (const [folderPath, rows] of groups) await copy(owner,rows,[{klass,folderPath}],false,true);
    } else if (cmd === "rename" && items.length === 1) {
      const name = await askName(item);
      if (name && name !== titleOf(item)) await mutate("rename",items,{ name });
    } else if (cmd === "move") {
      const destination = value === undefined ? await askLocation(state.index,items) : { folderPath:value };
      if (destination) await move(items,destination.folderPath);
    } else if (cmd === "copyTo") await copy(owner,items,[{klass,folderPath:value}]);
    else if (cmd === "trash") {
      if (items.some(row => row.distributionId)) throw new Error("配布されたファイルはゴミ箱に移動できません。");
      if (items.some(row => row.folderId) && !await confirmAction("ゴミ箱に移動",describe(items) + "を中身ごと移動します。30日後に完全に削除されます。","ゴミ箱に移動",true)) return;
      await mutate("trash",items);
    } else if (cmd === "delete") {
      if (await confirmAction("完全に削除",describe(items) + "を完全に削除します。中にあるファイルも復元できなくなります。","完全に削除",true)) await mutate("delete",items);
    } else if (cmd === "restore") await restore(items);
    else if (cmd === "favorite" || cmd === "pinned") await mutate("update",items,{ [cmd]:!items.every(i => i[cmd]) });
    else if (cmd === "color") await mutate("update",items,{ color:value });
  }

  function execute(cmd, raw = [], value) {
    if (signal.aborted) return;
    if (cmd === "parent") return navigate(state.view === "files" ? state.folder.split("/").slice(0,-1).join("/") : "");
    if (cmd === "escape") {
      if (clipboard?.cut) { release(); render(); }
      notify("");
      return;
    }
    const items = ["favorite","pinned","color"].includes(cmd) ? raw : topLevel(raw);
    if (!items.length && !["file","mkdir","undo","paste"].includes(cmd)) return;
    const item = items[0];
    if (cmd === "info") return fileInfo(item, state.index.counts.get(item.path) || 0);
    if (cmd === "preview" && item.fileId) return preview(item);
    if (cmd === "open" && items.length === 1 && !item.trashedAt) {
      if (item.folderId) return navigate(item.path);
      return attempt(async () => {
        if (await open(item) && canEdit) {
          void api.manageLibrary?.(owner,"open",[item]).catch(error => console.warn("最近使用したファイルを更新できませんでした。",error));
        }
      });
    }
    if (!canEdit || (state.view === "trash" && !["restore","delete","undo"].includes(cmd))) return;
    if (["file","mkdir","paste"].includes(cmd) && !inFolder() && value === undefined) return;
    return attempt(() => change(cmd,items,value));
  }

  return {
    execute, isCut, movable, hasClipboard:() => !!clipboard, canUndo:() => !!inverse,
    requestDrop:(items,path,copying) => {
      if (canEdit && movable(items,path)) execute(copying ? "copyTo" : "move",items,path);
    }
  };
}
