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
    if (p.role === "student" && rows.length) rows.at(-1).distributionId = "fixture-assignment";
    for (const file of [...rows]) addFolder(rows, file.folderPath);
    commit(p, rows);
    return rows;
  }
  function subtree(rows, item) {
    return item.folderId ? [item, ...rows.filter(r => !r.trashedAt &&
      (parent(r) === item.path || parent(r).startsWith(item.path + "/")))] : [item];
  }
  function lookup(rows, folder, label) {
    return rows.find(r => !r.trashedAt && parent(r) === folder && name(r) === label);
  }
  const catalogue = rows => ({ files: rows.filter(r => r.fileId), folders: rows.filter(r => r.folderId) });
  return {
    async readLibrary(p) { return catalogue(read(p)); },
    async listLibrary(p) { return read(p).filter(r => r.fileId && !r.trashedAt); },
    async listFolders(p) { return { ok: true, folders: read(p).filter(r => r.folderId && !r.trashedAt) }; },
    async listBoards(p) { return { ok: true, files: read(p).filter(r => r.fileId && !r.trashedAt && r.folderPath === p.folderPath) }; },
    async previewPage(file) { return file.boardData?.pages?.[0]?.boardData || file.boardData || render(file); },
    async loadBoard(p) {
      const file = read(p).find(f => f.fileId === p.fileId && !f.trashedAt);
      return { ok: true, ...file, boardData: file.boardData || render(file) };
    },
    async saveBoard(p) {
      const rows = read(p);
      const file = rows.find(r => r.fileId && r.fileId === p.fileId) ||
        { ...fresh(), fileId: crypto.randomUUID(), fileName: p.fileName, folderPath: p.folderPath };
      if (!rows.includes(file)) {
        addFolder(rows, p.folderPath);
        rows.push(file);
      }
      Object.assign(file, { boardData: p.boardData, lastUpdated: now() });
      commit(p, rows);
      return { ok: true, ...file, assetReferences: [] };
    },
    async manageLibrary(p, action, items, options = {}) {
      let rows = read(p);
      const result = [];
      if (action === "mkdir") {
        const folder = addFolder(rows, options.path);
        if (!folder) throw new Error("同名のフォルダーがあります。");
        result.push(folder);
      }
      for (const [index,request] of items.entries()) {
        const item = rows.find(r => id(r) === id(request));
        if (!item) throw new Error("対象が見つかりません。");
        if (action === "update") Object.assign(item, options);
        else if (action === "open") item.lastOpenedAt = now();
        else if (action === "trash") {
          for (const r of subtree(rows, item)) Object.assign(r, { trashedAt: now(), trashRoot: id(item) });
        } else if (action === "delete") {
          rows = rows.filter(r => r.trashRoot !== id(item));
          continue;
        } else if (["rename", "move", "restore"].includes(action)) {
          const dir = options.folderPaths?.[index] ?? options.folderPath ?? parent(item);
          const label = options.names?.[index] ?? options.name ?? name(item);
          const existing = lookup(rows, dir, label);
          if (existing && existing !== item) throw new Error("同じ名前の項目があります。");
          const group = action === "restore" ? rows.filter(r => r.trashRoot === id(item)) : subtree(rows, item);
          if (action === "restore") {
            addFolder(rows, dir);
            for (const r of group) Object.assign(r, { trashedAt: null, trashRoot: null });
          }
          if (item.folderId) {
            const path = join(dir, label);
            for (const child of group.filter(r => r !== item)) {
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
      // Exercise the production traversal, naming and conflict choices. Only
      // storage and snapshot rendering are replaced by the local fixture.
      const { copyLibraryItems } = await import("./library-transfer.mjs");
      const rows = read(target), destination = catalogue(rows);
      const result = await copyLibraryItems({
        source: key(p) === key(target) ? destination : catalogue(read(p)),
        destination, items, folderPath: target.folderPath || "", options,
        mkdir(dir, label, color) {
          return Object.assign(addFolder(rows, join(dir, label)), { color });
        },
        save(item, folderPath, fileName, existing) {
          addFolder(rows, folderPath);
          const file = { ...item, ...fresh(), fileId: existing?.fileId || crypto.randomUUID(),
            fileName, folderPath, lastOpenedAt: null, distributionId: null };
          if (existing) rows.splice(rows.indexOf(existing), 1);
          rows.push(file);
          return file;
        },
      });
      commit(target, rows);
      return result;
    },
  };
};
