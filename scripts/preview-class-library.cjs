// This function runs inside the local preview page. The mock catalogue lives only in
// that tab, keeping the same data across the page reload used to change classes.
module.exports = function previewLibrary(samples, render) {
  const id = item => item.folderId || item.fileId;
  const name = item => item.name || item.fileName;
  const parent = item => item.folderId ? item.path.split("/").slice(0, -1).join("/") : item.folderPath;
  const join = (dir, leaf) => [dir, leaf].filter(Boolean).join("/");
  const now = () => new Date().toISOString();
  const fresh = () => ({ createdAt: now(), lastUpdated: now(), favorite: false, pinned: false });
  const key = p => ["mock.library", p.classCode, p.role === "student" ? p.studentId || "student-4" : "teacher"].join(".");
  const commit = (p, rows) => sessionStorage.setItem(key(p), JSON.stringify(rows));

  function addFolder(rows, path) {
    if (!path || rows.some(r => !r.trashedAt && r.path === path)) return;
    const parts = path.split("/");
    const folder = { folderId: crypto.randomUUID(), path, name: parts.pop(), ...fresh() };
    addFolder(rows, parts.join("/"));
    rows.push(folder);
    return folder;
  }
  function read(p) {
    const saved = sessionStorage.getItem(key(p));
    if (saved) return JSON.parse(saved);
    const rows = p.classCode === "DEMO"
      ? samples.map(f => ({ createdAt: f.lastUpdated, sizeBytes: 2048, ...f })) : [];
    for (const file of [...rows]) addFolder(rows, file.folderPath);
    commit(p, rows);
    return rows;
  }
  function children(rows, item) {
    return item.folderId ? rows.filter(r => !r.trashedAt && parent(r) === item.path) : [];
  }
  function subtree(rows, item) {
    return [item, ...children(rows, item).flatMap(child => subtree(rows, child))];
  }
  function lookup(rows, folder, label) {
    return rows.find(r => !r.trashedAt && parent(r) === folder && name(r) === label);
  }
  return {
    async readLibrary(p) {
      const rows = read(p);
      return { files: rows.filter(r => r.fileId), folders: rows.filter(r => r.folderId) };
    },
    async listLibrary(p) { return read(p).filter(r => r.fileId && !r.trashedAt); },
    async previewPage(file) { return render(file); },
    async loadBoard(p) {
      const file = read(p).find(f => f.fileId === p.fileId && !f.trashedAt);
      return { ok: true, ...p, fileName: file.fileName, boardData: render(file) };
    },
    async manageLibrary(p, action, items, options = {}) {
      let rows = read(p);
      const result = [];
      if (action === "mkdir") {
        const folder = addFolder(rows, options.path);
        if (!folder) throw new Error("同名のフォルダーがあります。");
        result.push(folder);
      }
      for (const request of items) {
        const item = rows.find(r => id(r) === id(request));
        if (!item) throw new Error("対象が見つかりません。");
        if (action === "update") Object.assign(item, options);
        else if (action === "open") item.lastOpenedAt = now();
        else if (action === "trash") {
          for (const r of subtree(rows, item)) Object.assign(r, { trashedAt: now(), trashRoot: id(item) });
        } else if (action === "restore") {
          for (const r of rows.filter(r => r.trashRoot === id(item))) Object.assign(r, { trashedAt: null, trashRoot: null });
        } else if (action === "delete") {
          rows = rows.filter(r => r.trashRoot !== id(item));
          continue;
        } else if (action === "rename" || action === "move") {
          const dir = action === "move" ? options.folderPath : parent(item);
          const label = action === "rename" ? options.name : name(item);
          const existing = lookup(rows, dir, label);
          if (existing && existing !== item) throw new Error("同じ名前の項目があります。");
          if (item.folderId) {
            const path = join(dir, label);
            for (const child of subtree(rows, item).slice(1)) {
              const field = child.folderId ? "path" : "folderPath";
              child[field] = path + child[field].slice(item.path.length);
            }
            Object.assign(item, { path, name: label });
          } else Object.assign(item, { fileName: label, folderPath: dir });
        } else throw new Error("未対応の操作 " + action);
        result.push(item);
      }
      commit(p, rows);
      return result;
    },
    async copyLibrary(p, items, target, options = {}) {
      const source = read(p), dest = read(target);
      const result = { copied: 0, skipped: 0, cancelled: false };
      const total = items.reduce((n, item) => n + subtree(source, item).length, 0);
      async function copy(item, dir) {
        if (result.cancelled) return;
        let label = name(item);
        const existing = lookup(dest, dir, label);
        if (existing) {
          const choice = id(item) === id(existing) ? "rename" :
            await options.onConflict?.({ name: label, path: dir }) || options.conflict || "rename";
          if (choice === "cancel") { result.cancelled = true; return; }
          if (choice === "skip") { result.skipped++; return; }
          if (choice === "rename") {
            let index = 1;
            label = name(item) + " のコピー";
            while (lookup(dest, dir, label)) label = name(item) + " のコピー (" + (++index) + ")";
          } else if (existing.fileId) dest.splice(dest.indexOf(existing), 1);
        }
        if (item.folderId) {
          const path = join(dir, label);
          addFolder(dest, path);
          for (const child of children(source, item)) await copy(child, path);
        } else {
          dest.push({ ...item, ...fresh(), fileId: crypto.randomUUID(), fileName: label, folderPath: dir,
            lastOpenedAt: null, distributionId: null });
        }
        result.copied++;
        options.onProgress?.({ done: result.copied + result.skipped, total, name: label });
      }
      for (const request of items) {
        const item = source.find(r => id(r) === id(request));
        const dir = join(target.folderPath, options.preservePath && parent(item));
        addFolder(dest, dir);
        await copy(item, dir);
      }
      commit(target, dest);
      return result;
    },
  };
};
