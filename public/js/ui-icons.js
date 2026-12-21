const ICON_ALIASES = {
  add: "plus",
  add_reaction: "smile-plus",
  arrow_downward: "arrow-down",
  arrow_back: "arrow-left",
  arrow_forward: "arrow-right",
  arrow_selector_tool: "mouse-pointer-2",
  arrow_upward: "arrow-up",
  assignment: "clipboard-list",
  assignment_turned_in: "clipboard-check",
  chat: "message-circle",
  check_box: "square-check",
  check_box_outline_blank: "square",
  chevron_left: "chevron-left",
  chevron_right: "chevron-right",
  close: "x",
  delete: "trash-2",
  edit: "pencil",
  edit_note: "square-pen",
  fact_check: "clipboard-check",
  flip_to_back: "send-to-back",
  flip_to_front: "bring-to-front",
  folder_open: "folder-open",
  format_align_center: "align-center",
  format_align_left: "align-left",
  format_align_right: "align-right",
  format_bold: "bold",
  grid_4x4: "grid-3x3",
  grid_view: "layout-grid",
  group: "users-round",
  groups: "users-round",
  group_off: "ungroup",
  lock_open: "lock-open",
  note_add: "file-text",
  hourglass_top: "timer",
  group_work: "group",
  image: "image",
  ink_eraser: "eraser",
  ink_highlighter: "highlighter",
  highlight_mouse_cursor: "laser-pointer",
  lock: "lock",
  library_books: "files",
  menu: "menu",
  picture_as_pdf: "file-text",
  pending_actions: "clipboard-clock",
  perm_media: "images",
  photo_camera: "camera",
  present_to_all: "presentation",
  radio_button_checked: "circle-dot",
  radio_button_unchecked: "circle",
  remove: "minus",
  save: "save",
  screen_share: "screen-share",
  send: "send",
  shapes: "shapes",
  short_text: "text-lines",
  sticky_note_2: "sticky-note",
  table_chart: "table-2",
  timer: "timer",
  title: "type",
  undo: "undo-2",
  redo: "redo-2",
};

const LUCIDE_ICONS = {
  blank: "<g/>",
  check: '<path d="m5 12 4 4L19 6"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></g>',
  sliders: '<path d="M3 6h4m4 0h10M3 18h10m4 0h4M9 4v4m6 8v4M3 12h14m3-2v4"/>',
  star: '<path d="m12 2 3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1Z"/>',
  pin: '<path d="m14 3 7 7-3 1-4 4-1 5-9-9 5-1 4-4Z M8 16l-5 5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.1"/>',
  eye: '<path d="M2 12q10-16 20 0-10 16-20 0Z"/><circle cx="12" cy="12" r="3"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 2"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><rect x="9" y="2" width="6" height="4" rx="1" fill="white"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M8 8l12 12M8 16 20 4"/>',
  palette: '<path d="M12 21a9 9 0 1 1 9-9q0 3-3 3h-3q-2 0-1 3t-2 3Z"/><path d="M7 10h.1m4-3h.1m5 2h.1"/>',
  "folder-plus": '<path d="M2 6q0-2 2-2h6l2 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM9 13h6m-3-3v6"/>',
  "folder-solid": '<path fill="currentColor" stroke="none" d="M1 6q0-3 3-3h6l2.8 3H20q3 0 3 3v9q0 3-3 3H4q-3 0-3-3Z"/><path d="M4 9h16" stroke="white" opacity=".6" stroke-width="1.5"/>',
  "lock-open": `<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>`,
  group: `<rect x="3" y="3" width="18" height="18" rx="2" stroke-dasharray="3 3"/><rect x="7" y="7" width="6" height="6" rx="1"/><path d="M13 11h4v6h-6v-4"/>`,
  ungroup: `<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/><path d="M15 4h5v5M4 15v5h5"/>`,
  "laser-pointer": `<path d="m4 17 8-8 3 3-8 8H4Z"/><path d="m16 8 2-2M13 5V2M19 11h3M18 3l1-1"/><circle cx="15" cy="8" r="1"/>`,
  "align-center": `<path d="M17 12H7"/><path d="M19 18H5"/><path d="M21 6H3"/>`,
  "align-left": `<path d="M15 12H3"/><path d="M17 18H3"/><path d="M21 6H3"/>`,
  "align-right": `<path d="M21 12H9"/><path d="M21 18H7"/><path d="M21 6H3"/>`,
  "arrow-down": `<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>`,
  "arrow-right": `<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>`,
  "arrow-left": `<path d="M19 12H5"/><path d="m12 5-7 7 7 7"/>`,
  "arrow-up": `<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>`,
  bold: `<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/>`,
  camera: `<path d="M14.5 4 16 7h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h3l1.5-3Z"/><circle cx="12" cy="13" r="3"/>`,
  "bring-to-front": `<rect x="8" y="8" width="8" height="8" rx="2"/><path d="M4 10V7a3 3 0 0 1 3-3h3"/><path d="M14 4h3a3 3 0 0 1 3 3v3"/><path d="M20 14v3a3 3 0 0 1-3 3h-3"/><path d="M10 20H7a3 3 0 0 1-3-3v-3"/>`,
  "chevron-left": `<path d="m15 18-6-6 6-6"/>`,
  "chevron-right": `<path d="m9 18 6-6-6-6"/>`,
  "clipboard-list": `<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>`,
  "clipboard-check": `<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>`,
  "clipboard-clock": `<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v5"/><path d="M9 20H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><circle cx="16" cy="16" r="5"/><path d="M16 13v3l2 1"/>`,
  circle: `<circle cx="12" cy="12" r="9"/>`,
  "circle-dot": `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>`,
  eraser: `<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4L13.4 2.6c1-1 2.5-1 3.4 0l4.6 4.6c1 1 1 2.5 0 3.4L11 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>`,
  files: `<path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10l5 5v9a2 2 0 0 1-2 2h-2"/><path d="M9 12h6"/><path d="M9 8h1"/><rect width="7" height="5" x="8.5" y="17" rx="1"/>`,
  "file-text": `<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>`,
  "grid-3x3": `<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>`,
  "folder-open": `<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6A2 2 0 0 1 18.46 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>`,
  highlighter: `<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/><path d="m14 4 7 7"/><path d="M7.5 16.5 13 22"/>`,
  image: `<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>`,
  images: `<rect x="3" y="5" width="14" height="14" rx="2"/><path d="m3 15 3.4-3.4a2 2 0 0 1 2.8 0L17 19"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M7 5V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-2"/><path d="m13 13 1.4-1.4a2 2 0 0 1 2.8 0L21 15.4"/>`,
  "layout-grid": `<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>`,
  lock: `<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>`,
  menu: `<path d="M4 12h16"/><path d="M4 18h16"/><path d="M4 6h16"/>`,
  "message-circle": `<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>`,
  minus: `<path d="M5 12h14"/>`,
  "mouse-pointer-2": `<path d="M4 4 13 21l1.8-7.2L22 12Z"/>`,
  pencil: `<path d="M21.2 6.8a2.8 2.8 0 0 0-4-4L4 16v4h4Z"/><path d="m14.5 5.5 4 4"/>`,
  presentation: `<path d="M2 3h20"/><path d="M4 3v13h16V3"/><path d="m8 21 4-5 4 5"/>`,
  plus: `<path d="M5 12h14"/><path d="M12 5v14"/>`,
  save: `<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8A2 2 0 0 1 21 8.8V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>`,
  "screen-share": `<path d="M13 3H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-3"/><path d="M8 21h8"/><path d="M12 17v4"/><path d="m17 8 5-5"/><path d="M17 3h5v5"/>`,
  send: `<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>`,
  "send-to-back": `<rect x="8" y="8" width="8" height="8" rx="2"/><path d="M4 4h.01"/><path d="M8 4h.01"/><path d="M12 4h.01"/><path d="M16 4h.01"/><path d="M20 4h.01"/><path d="M4 8h.01"/><path d="M4 12h.01"/><path d="M4 16h.01"/><path d="M4 20h.01"/><path d="M8 20h.01"/><path d="M12 20h.01"/><path d="M16 20h.01"/><path d="M20 20h.01"/><path d="M20 8h.01"/><path d="M20 12h.01"/><path d="M20 16h.01"/>`,
  shapes: `<path d="M8.3 10a.7.7 0 0 1-.6-1.1l2.2-3.5a.7.7 0 0 1 1.2 0l2.2 3.5a.7.7 0 0 1-.6 1.1Z"/><rect x="3" y="14" width="7" height="7" rx="1"/><circle cx="17.5" cy="17.5" r="3.5"/>`,
  "smile-plus": `<path d="M22 11v1a10 10 0 1 1-9-10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01"/><path d="M15 9h.01"/><path d="M16 5h6"/><path d="M19 2v6"/>`,
  "square-pen": `<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4Z"/>`,
  "sticky-note": `<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/>`,
  square: `<rect x="3" y="3" width="18" height="18" rx="3"/>`,
  "square-check": `<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/>`,
  "table-2": `<path d="M9 3v18M3 9h18M3 15h18"/><rect x="3" y="3" width="18" height="18" rx="2"/>`,
  timer: `<line x1="10" x2="14" y1="2" y2="2"/><line x1="12" x2="15" y1="14" y2="11"/><circle cx="12" cy="14" r="8"/>`,
  "text-lines": `<path d="M4 7h16"/><path d="M4 12h11"/><path d="M4 17h8"/>`,
  "trash-2": `<path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>`,
  type: `<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" x2="15" y1="20" y2="20"/><line x1="12" x2="12" y1="4" y2="20"/>`,
  "undo-2": `<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>`,
  "redo-2": `<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>`,
  "users-round": `<path d="M18 21a8 8 0 0 0-16 0"/><circle cx="10" cy="8" r="5"/><path d="M22 20c0-3.4-2-6.5-4-8a5 5 0 0 0-.5-8.3"/>`,
  x: `<path d="M18 6 6 18"/><path d="m6 6 12 12"/>`,
};

function makeIconSvg(name) {
  const lucideName = ICON_ALIASES[name] || name;
  const paths = LUCIDE_ICONS[lucideName] || LUCIDE_ICONS.menu;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.dataset.lucide = lucideName;
  svg.classList.add("app-icon", "lucide-icon");
  svg.innerHTML = paths;
  return svg;
}

export function replaceMaterialIcons(root = document) {
  root
    .querySelectorAll(".material-symbols-rounded, .material-symbols-outlined")
    .forEach((el) => {
      if (el.dataset.iconReady === "true") return;
      const iconName = (el.textContent || "").trim();
      const lucideName = ICON_ALIASES[iconName] || iconName;
      el.textContent = "";
      el.appendChild(makeIconSvg(iconName));
      el.dataset.iconReady = "true";
      el.dataset.iconName = iconName;
      el.dataset.lucide = lucideName;
    });
}
