export const keyOf = item => item.folderId ? "d:" + item.folderId : "f:" + item.fileId;
export const titleOf = item => item.folderId ? item.name : item.fileName.replace(/\.json$/i, "");
export const parentOf = item => item.folderId ? item.path.split("/").slice(0,-1).join("/") : item.folderPath || "";
export const joinPath = (dir, name) => dir ? dir + "/" + name : name;
export const inside = (path, dir) => !dir || path === dir || path.startsWith(dir + "/");
export const isRootTrash = item => item.trashedAt && (item.trashRoot === true || item.trashRoot === (item.folderId || item.fileId));
const normalize = value => value.normalize("NFKC").toLowerCase();
const byName = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });

// Older libraries have only file paths. Keep every ancestor navigable, including
// during the transition to empty, independently stored folders.
export function indexLibrary({ files, folders = [] }) {
  const active = new Map(folders.filter(f => !f.trashedAt).map(f => [f.path, f]));
  const counts = new Map();
  for (const item of [...files, ...folders]) {
    if (item.trashedAt) continue;
    const dir = parentOf(item);
    const parts = dir ? dir.split("/") : [];
    let path = "";
    for (const name of parts) {
      path = joinPath(path, name);
      if (!active.has(path)) active.set(path, { folderId: "path:" + path, path, name });
      if (item.fileId) counts.set(path, (counts.get(path) || 0) + 1);
    }
  }
  const items = [...active.values(), ...folders.filter(f => f.trashedAt), ...files];
  return { items, active, counts, byKey: new Map(items.map(item => [keyOf(item), item])) };
}

export function visibleItems(index, { folder = "", keyword = "", view = "files", sort = "lastUpdated", ascending = false }) {
  const term = normalize(keyword.trim());
  const visible = index.items.filter(item => {
    if (view === "trash" ? !isRootTrash(item) : item.trashedAt) return false;
    if (view === "favorites" && !item.favorite) return false;
    if (view === "recent" && (!item.fileId || !item.lastOpenedAt)) return false;
    const parent = parentOf(item);
    if (view === "files" && !(term ? inside(parent, folder) : parent === folder)) return false;
    return !term || normalize(joinPath(parent, titleOf(item))).includes(term);
  });
  const field = view === "recent" ? "lastOpenedAt" : view === "trash" ? "trashedAt" : sort;
  return visible.sort((a,b) => {
    const group = Number(!!b.folderId) - Number(!!a.folderId);
    const pin = view === "files" || view === "favorites" ? Number(!!b.pinned) - Number(!!a.pinned) : 0;
    const name = byName.compare(titleOf(a), titleOf(b));
    const delta = field === "name" ? name : (Date.parse(a[field]) || 0) - (Date.parse(b[field]) || 0);
    return group || pin || delta * (ascending && field === sort ? 1 : -1) || name;
  });
}

// Search results and favorites can contain a parent and one of its children.
export function topLevel(items) {
  const selectedFolders = new Set(items.filter(i => i.folderId && !i.trashedAt).map(i => i.path));
  return items.filter(item => {
    if (item.trashedAt) return true;
    let path = parentOf(item);
    while (path) {
      if (selectedFolders.has(path)) return false;
      path = path.split("/").slice(0,-1).join("/");
    }
    return true;
  });
}

export function validName(name) {
  return !!name.trim() && !/[/\\\u0000-\u001F]/.test(name) && !/^\.\.?$/.test(name.trim()) && Array.from(name.trim()).length <= 255;
}

export function availableFolder(index, path) {
  while (path && !index.active.has(path)) path = path.split("/").slice(0,-1).join("/");
  return path;
}
