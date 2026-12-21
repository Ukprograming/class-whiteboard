import { inside, joinPath, keyOf, parentOf, titleOf, topLevel } from "./library-model.mjs";

// Copy the server's current tree, never client-supplied paths, snapshot URLs or
// descendants. Freeze the traversal before creating anything at the target.
export async function copyLibraryItems({ source, destination, items, folderPath, options, mkdir, save }) {
  const sameLibrary = source === destination;
  const active = library => [...library.folders, ...library.files].filter(item => !item.trashedAt);
  const byKey = new Map();
  const children = new Map();
  for (const item of active(source)) {
    const path = parentOf(item);
    if (!children.has(path)) children.set(path, []);
    children.get(path).push(item);
    byKey.set(keyOf(item), item);
  }
  const roots = topLevel([...new Set(items.map(keyOf))].map(key => {
    const item = byKey.get(key);
    if (!item) throw new Error("コピー元が見つかりません。一覧を更新して選び直してください。");
    return item;
  }));
  const originals = new Set();
  const scan = item => {
    originals.add(keyOf(item));
    const sub = item.folderId ? (children.get(item.path) || []).map(scan) : [];
    return { item, sub, count: 1 + sub.reduce((n, child) => n + child.count, 0) };
  };
  const plan = roots.map(item => {
    const dir = options.preservePath && parentOf(item) ? joinPath(folderPath, parentOf(item)) : folderPath;
    if (sameLibrary && item.folderId && inside(dir, item.path)) {
      throw new Error("フォルダーをその中のフォルダーにはコピーできません。");
    }
    return { ...scan(item), dir };
  });
  const result = { copied: 0, skipped: 0, cancelled: false };
  const total = originals.size;
  let currentName = "";
  function progress(name) {
    currentName = name;
    options.onProgress?.({ done: result.copied + result.skipped, total, name });
  }
  const targets = new Map();
  const location = (item, dir, name) => (item.folderId ? "d:" : "f:") + joinPath(dir, name);
  const remember = item => {
    const key = location(item, parentOf(item), titleOf(item));
    // Some old classes can have several identical names. Do not pick one
    // arbitrarily for an overwrite.
    const current = targets.get(key);
    targets.set(key, current && keyOf(current) !== keyOf(item) ? { ambiguous: true } : item);
  };
  active(destination).forEach(remember);

  function availableName(item, dir, name, extension) {
    for (let i = 1; ; i++) {
      const suffix = i === 1 ? " のコピー" : " のコピー (" + i + ")";
      const candidate = Array.from(name).slice(0, 255 - extension.length - suffix.length).join("") + suffix;
      if (!targets.has(location(item, dir, candidate))) return candidate;
    }
  }

  async function copy({ item, sub, count }, dir) {
    let name = titleOf(item);
    currentName = name;
    const extension = item.fileName?.match(/\.json$/i)?.[0] || "";
    let existing = targets.get(location(item, dir, name));
    if (existing) {
      const protectedItem = existing.ambiguous || originals.has(keyOf(existing)) || existing.distributionId;
      const choice = protectedItem ? "rename" :
        await options.onConflict?.({ name, path: dir, existing }) || options.conflict || "rename";
      if (choice === "cancel") { result.cancelled = true; return; }
      if (choice === "skip") {
        result.skipped += count;
        progress(name);
        return;
      }
      if (choice !== "overwrite") {
        name = availableName(item, dir, name, extension);
        existing = null;
      }
    }
    progress(name);
    let saved;
    if (item.folderId) {
      // An explicit folder overwrite is a merge. Never delete other children.
      saved = existing || await mkdir(dir, name, item.color);
    } else {
      saved = await save(item, dir, existing?.fileName || name + extension, existing);
    }
    remember(saved);
    if (item.folderId && existing) result.skipped++;
    else result.copied++;
    progress(name);
    for (const child of sub) {
      await copy(child, saved.path);
      if (result.cancelled) break;
    }
  }
  try {
    for (const root of plan) {
      await copy(root, root.dir);
      if (result.cancelled) break;
    }
  } catch (cause) {
    const error = new Error("「" + currentName + "」をコピーできませんでした。" + (cause?.message || ""), { cause });
    error.partial = result;
    throw error;
  }
  return result;
}
