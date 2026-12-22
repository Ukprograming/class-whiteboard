// Keep the live region outside the library and header, which are inert during navigation.
// A newer request with the same key supersedes the old one (e.g. switching answers).
const pending = new Map();
let visible;

function render() {
  const status = document.getElementById("loadingStatus");
  const current = [...pending.values()].at(-1);
  if (!status || current === visible) return;
  visible = current;
  status.classList.toggle("is-centered", !!current?.centered);
  status.replaceChildren();
  if (!current) return;
  const label = document.createElement("span");
  label.textContent = current.message;
  if (current.detail) {
    const detail = document.createElement("strong");
    detail.textContent = current.detail;
    label.prepend(detail);
  }
  status.append(label);
}

export function clearLoading(key) {
  if (pending.delete(key)) render();
}

export function beginLoading(message, { detail, centered = false, key = Symbol() } = {}) {
  const entry = { message, detail, centered };
  pending.delete(key);
  pending.set(key, entry);
  render();
  return () => {
    if (pending.get(key) !== entry) return;
    clearLoading(key);
  };
}

export async function withLoading(message, task, options) {
  const finish = beginLoading(message, options);
  try { return await task(); }
  finally { finish(); }
}
