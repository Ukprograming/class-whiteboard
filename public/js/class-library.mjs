import { replaceMaterialIcons } from "./ui-icons.js?v=library-20261221";

const subjects = [
  [/物理|physics/i, "physics"], [/数学|算数|math/i, "math"],
  [/英語|英会話|english/i, "english"], [/国語|現代文|古典|言語|日本語/, "language"],
  [/化学|理科|生物|chem/i, "chemistry"], [/社会|地理|歴史|探究|地学|geo/i, "geography"],
];
function classArt(klass) {
  const match = subjects.find(([pattern]) => pattern.test(klass.name + " " + klass.class_code));
  const fallback = Array.from(klass.class_code).reduce((sum, ch) => sum + ch.codePointAt(0), 0);
  return match?.[1] || subjects[fallback % subjects.length][1];
}
function element(tag, cls, label) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (label != null) node.textContent = label;
  return node;
}
function icon(name) {
  const node = element("span", "material-symbols-rounded", name);
  node.setAttribute("aria-hidden", "true");
  return node;
}
function button(text, handler, cls = "lib-action", symbol) {
  const node = element("button", cls, text);
  node.type = "button";
  if (symbol) node.prepend(icon(symbol));
  node.addEventListener("click", handler);
  return node;
}
function search(placeholder, onChange) {
  const input = element("input", "lib-search");
  input.type = "search";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  input.addEventListener("input", () => onChange(input.value.trim()));
  return input;
}
function normalized(text) {
  return String(text).normalize("NFKC").toLowerCase();
}
function timestamp(value) {
  const date = new Date(value);
  return Number.isNaN(+date) ? "" : date.toLocaleString("ja-JP", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"
  });
}

export function folderContents(files, path, keyword) {
  const dirs = new Map();
  const prefix = path ? path + "/" : "";
  const visible = [];
  for (const file of files) {
    const dir = file.folderPath || "";
    if (path && dir !== path && !dir.startsWith(prefix)) continue;
    if (keyword) {
      if (normalized(dir + "/" + file.fileName).includes(normalized(keyword))) visible.push(file);
      continue;
    }
    if (dir !== path) {
      const child = dir.slice(prefix.length).split("/")[0];
      dirs.set(child, prefix + child);
    }
    if (!path || dir === path) visible.push(file);
  }
  return { dirs: [...dirs].sort(([a], [b]) => a.localeCompare(b, "ja", { numeric: true })), visible };
}

// Use a detached, non-interactive renderer. Nothing is imported into the live board.
async function drawPreview(board, api, file, target) {
  const canvas = document.createElement("canvas");
  const renderer = new board.constructor({ canvas, preview: true, allowVideoPlayback: false, allowYouTubePlayback: false });
  try {
    renderer.dpr = 1;
    const ratio = target.clientWidth / target.clientHeight;
    renderer.resize(720, Math.round(720 / (ratio || 5/3)));
    renderer.importBoardData(await api.previewPage(file));
    await renderer.waitForAssets();
    renderer.fitContent({ left: 28, top: 26, right: 28, bottom: 26 });
    return canvas;
  } finally {
    renderer.destroy();
  }
}

function makePreviewQueue(board, api) {
  let active = 0;
  const waiting = new Map();
  const items = new WeakMap();
  // Keep a small number of cover renders during folder navigation and search.
  // Each owner/list refresh gets new file objects and clears the cache.
  const covers = new Map();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) waiting.set(entry.target, items.get(entry.target));
      else waiting.delete(entry.target);
    }
    pump();
  }, { rootMargin: "140px" });
  function pump() {
    while (active < 3 && waiting.size) {
      const [target, file] = waiting.entries().next().value;
      waiting.delete(target);
      observer.unobserve(target);
      if (!target.isConnected) continue;
      active++;
      const cover = covers.get(file) || drawPreview(board, api, file, target);
      covers.delete(file);
      covers.set(file, cover);
      if (covers.size > 18) covers.delete(covers.keys().next().value);
      cover.then(canvas => {
        if (target.isConnected) target.replaceChildren(canvas);
      }).catch(() => {
        if (covers.get(file) === cover) covers.delete(file);
        target.textContent = "プレビューを表示できません";
      }).finally(() => { active--; pump(); });
    }
  }
  return {
    add(target, file) { items.set(target, file); observer.observe(target); },
    reset(keepCovers = false) {
      observer.disconnect();
      waiting.clear();
      if (!keepCovers) covers.clear();
    },
  };
}

export function createClassLibrary(options) {
  const { teacher, auth, board, api, management } = options;
  const root = element("main", "class-library");
  root.id = "classLibrary";
  root.hidden = true;
  document.body.append(root);
  const previews = makePreviewQueue(board, api);
  let selectedClass, selectedStudent, filePanel, revision = 0;
  let busy = false;
  let scope = teacher ? "teacher" : "student";

  function setScreen(name) {
    revision++;
    previews.reset();
    root.replaceChildren();
    root.hidden = !name;
    root.scrollTop = 0;
    if (name) document.body.dataset.library = name;
    else delete document.body.dataset.library;
  }
  function close() { if (!root.hidden) setScreen(""); }
  function message(text) {
    const node = element("p", "lib-message", text);
    node.setAttribute("role", "status");
    return node;
  }
  function retry(container, action, text = "読み込めませんでした。") {
    container.replaceChildren(message(text), button("再読み込み", action));
  }
  async function run(task) {
    if (busy) return;
    busy = true;
    root.inert = true;
    const header = document.querySelector(".floating-topbar");
    header.inert = true;
    root.setAttribute("aria-busy", "true");
    try { await task(); }
    catch (error) { console.error(error); alert("操作を完了できませんでした。通信を確認してもう一度お試しください。"); }
    finally { busy = false; root.inert = false; header.inert = false; root.removeAttribute("aria-busy"); }
  }

  function addClass() {
    const dialog = element("dialog", "lib-link");
    const form = element("form");
    form.append(element("h2", "", "クラスを追加"),
      element("p", "", "自分の別のクラスのログイン情報を入力します。連携後は、どちらでログインしても両方のファイルを開けます。"));
    for (const [name, label] of [["classCode","クラスコード"],["studentLoginId","生徒ID"],["password","パスワード"]]) {
      const field = element("label", "", label);
      const input = element("input");
      input.name = name;
      input.required = true;
      input.autocomplete = "off";
      input.autocapitalize = "none";
      if (name === "password") input.type = "password";
      field.append(input);
      form.append(field);
    }
    const status = message("");
    const actions = element("div", "lib-actions");
    const submit = element("button", "lib-action primary", "連携して追加");
    const cancel = button("キャンセル", () => dialog.close());
    actions.append(cancel, submit);
    dialog.addEventListener("cancel", event => { if (submit.disabled) event.preventDefault(); });
    form.append(status, actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submit.disabled) return;
      cancel.disabled = submit.disabled = true;
      status.textContent = "確認中…";
      try {
        await auth.linkStudentClass(Object.fromEntries(new FormData(form)));
        dialog.close();
        await home();
      } catch (error) {
        form.elements.password.value = "";
        form.elements.password.focus();
        status.textContent = error.message;
        cancel.disabled = submit.disabled = false;
      }
    });
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener("close", () => { form.reset(); dialog.remove(); }, { once: true });
    dialog.showModal();
  }

  async function home() {
    setScreen("classes");
    const token = revision;
    const bar = element("div", "lib-mast");
    const brand = element("strong", "lib-brand", "Class Whiteboard");
    brand.prepend(icon("edit_note"));
    const account = element("details", "lib-account");
    const summary = element("summary", "lib-action", options.name || (teacher ? "教員" : "生徒"));
    summary.prepend(icon("group"));
    summary.append(icon("chevron_right"));
    const actions = element("div", "lib-account-actions");
    actions.append(button("ログアウト", () => run(async () => {
      await auth.signOut();
      location.replace(teacher ? "./teacher-login.html" : "./student.html");
    })));
    account.append(summary, actions);
    bar.append(brand, account);
    const title = element("div", "lib-title");
    title.append(element("h1", "", "参加中のクラス"),
      teacher ? button("クラス・生徒管理", options.manage, "lib-action", "group")
        : button("クラスを追加", addClass, "lib-action", "add"));
    const grid = element("div", "lib-grid lib-classes");
    grid.append(message("クラスを読み込み中…"));
    root.append(bar, title, grid);
    replaceMaterialIcons(root);
    try {
      const classes = (await options.getClasses()).filter(c => !c.archived);
      if (token !== revision) return;
      grid.replaceChildren();
      if (!teacher && classes.length > 1) {
        actions.prepend(button("このログインの連携を解除", () => run(async () => {
          if (!confirm("今回ログインしたクラスを連携から外します。ファイルは残り、元のログイン情報で開けます。")) return;
          await auth.unlinkStudentClass();
          await home();
        })));
      }
      if (!classes.length) grid.append(message(teacher ? "「クラス・生徒管理」からクラスを作成できます。" : "参加中のクラスがありません。"));
      for (const klass of classes) {
        const card = button("", () => run(async () => {
          if (!await options.enter(klass)) return;
          selectedClass = klass;
          showFiles();
        }), "lib-card lib-class");
        const image = element("img");
        image.loading = "lazy";
        image.decoding = "async";
        image.alt = "";
        image.src = "./images/classes/" + classArt(klass) + ".png";
        const caption = element("div", "lib-class-caption");
        const parts = klass.name.match(/^(.+?)\s*([0-9０-９]+年[^\s]+組)$/u);
        caption.append(element("strong", "", parts?.[1] || klass.name),
          element("small", "", parts?.[2] || klass.class_code), icon("chevron_right"));
        card.title = klass.name + " / " + klass.class_code;
        card.append(image, caption);
        grid.append(card);
      }
      replaceMaterialIcons(grid);
    } catch (error) {
      console.error(error);
      retry(grid, home, "クラスを取得できませんでした。");
    }
  }

  function showFiles() {
    if (!selectedClass) return;
    setScreen("files");
    const path = element("nav", "lib-path");
    path.append(button("クラス一覧", () => run(options.leave), "lib-back", "grid_view"), icon("chevron_right"),
      element("span", "", selectedClass.name + "　" + selectedClass.class_code));
    const body = element("section", "lib-body");
    root.append(path);
    if (teacher) {
      const tabs = element("div", "lib-tabs");
      for (const [role,label] of [["teacher","自分のファイル"], ["student","生徒のファイル"]]) {
        const tab = button(label, () => {
          if (scope === role) return;
          scope = role;
          showFiles();
        }, "lib-tab");
        tab.setAttribute("aria-pressed", String(scope === role));
        tabs.append(tab);
      }
      root.append(tabs);
    }
    if (board.isBoardDirty) {
      const draft = button("編集中のボードに戻る", () => { close(); options.boardMode(); }, "lib-action lib-resume", "edit_note");
      root.append(draft);
    }
    filePanel = element("div", "lib-files");
    if (teacher && scope === "student") {
      const roster = element("aside", "lib-roster");
      body.append(roster);
      void showRoster(roster);
    } else {
      selectedStudent = null;
      void loadFiles();
    }
    body.append(filePanel);
    root.append(body);
    replaceMaterialIcons(root);
  }

  async function showRoster(roster) {
    const token = ++revision;
    roster.replaceChildren(message("名簿を読み込み中…"));
    try {
      const students = (await management.listStudents(selectedClass.id)).filter(s => s.active)
        .sort((a,b) => a.student_login_id.localeCompare(b.student_login_id,"ja",{numeric:true}));
      if (token !== revision) return;
      const list = element("div", "lib-names");
      const mobile = element("select", "lib-select");
      mobile.setAttribute("aria-label", "生徒を選択");
      const query = search("生徒を検索", render);
      function select(student) {
        selectedStudent = student;
        const previousScroll = list.scrollTop;
        render(query.value.trim());
        list.scrollTop = previousScroll;
        void loadFiles();
      }
      function render(keyword) {
        list.replaceChildren();
        mobile.replaceChildren(new Option("生徒を選択",""));
        for (const student of students) {
          const label = student.student_login_id + "　" + student.display_name;
          if (!normalized(label).includes(normalized(keyword))) continue;
          const row = button("", () => select(student), "lib-student");
          row.append(element("small", "", student.student_login_id), element("strong","",student.display_name));
          row.setAttribute("aria-pressed", String(student === selectedStudent));
          if (student === selectedStudent) row.append(icon("check_box"));
          list.append(row);
          mobile.append(new Option(label, student.id));
        }
        mobile.value = selectedStudent?.id || "";
        if (!list.childElementCount) list.append(message("該当する生徒がいません。"));
        replaceMaterialIcons(list);
      }
      mobile.addEventListener("change", () => {
        const student = students.find(s => s.id === mobile.value);
        if (student) select(student);
        else mobile.value = selectedStudent?.id || "";
      });
      roster.replaceChildren(query, list, mobile);
      if (students.length) select(students.find(s => s.id === selectedStudent?.id) || students[0]);
      else roster.replaceChildren(message("登録された生徒がいません。"));
    } catch (error) {
      if (token === revision) retry(roster, () => showRoster(roster));
    }
  }

  async function loadFiles() {
    const token = ++revision;
    previews.reset();
    let folder = "", filter = "";
    const heading = element("div", "lib-title");
    const name = selectedStudent ? selectedStudent.display_name + "さんのファイル" : "自分のファイル";
    if (!teacher || selectedStudent) heading.append(element(teacher ? "h2" : "h1", "", name));
    const actions = element("div", "lib-actions");
    const results = element("section", "lib-results");
    results.append(message("ファイルを読み込み中…"));
    heading.append(actions);
    filePanel.replaceChildren(heading, results);
    try {
      const files = await api.listLibrary({
        classCode: selectedClass.class_code, role: scope, studentId: selectedStudent?.id || selectedClass.studentId,
      });
      if (token !== revision) return;
      const input = search("ファイルを検索", text => { filter = text; render(); });
      actions.append(input);
      if (teacher && !selectedStudent) {
        root.querySelector(".lib-tabs").append(actions);
        heading.remove();
      }
      if (!selectedStudent) actions.append(button("新規作成", () => run(async () => {
        if (await options.create(folder)) { close(); options.boardMode(); }
      }), "lib-action primary", "add"));
      replaceMaterialIcons(actions);
      function navigate(path) {
        folder = path;
        input.value = filter = "";
        render();
        root.scrollTop = 0;
      }
      function render() {
        previews.reset(true);
        results.replaceChildren();
        const { dirs, visible } = folderContents(files, folder, filter);
        if (folder) {
          const crumbs = element("nav", "lib-path lib-folders-path");
          crumbs.append(button("すべてのフォルダ", () => navigate(""), "lib-back", "folder_open"));
          const pieces = folder.split("/");
          pieces.forEach((part,i) => {
            const path = pieces.slice(0,i+1).join("/");
            crumbs.append(icon("chevron_right"), path === folder ? element("strong","",part) : button(part, () => navigate(path), "lib-back"));
          });
          results.append(crumbs);
        }
        if (dirs.length) {
          const folders = element("div", "lib-grid");
          for (const [label,path] of dirs) {
            const item = button(label, () => navigate(path), "lib-folder", "folder_open");
            item.append(icon("chevron_right"));
            folders.append(item);
          }
          results.append(element("h3", "", "フォルダ"), folders);
        }
        const grid = element("div", "lib-grid");
        if (!folder || filter) results.append(element("h3","",filter ? "検索結果" : "最近更新したファイル"));
        if (!visible.length && !dirs.length) results.append(message(filter ? "該当するファイルがありません。" : "ファイルはまだありません。"));
        for (const file of visible) {
          const card = button("", () => run(async () => {
            if (await options.open(file, selectedStudent)) { close(); options.boardMode(); }
          }), "lib-card lib-file");
          const preview = element("div", "lib-preview", "読み込み中…");
          preview.setAttribute("aria-hidden", "true");
          const caption = element("div", "lib-caption");
          caption.append(element("strong", "", file.fileName.replace(/\.json$/i,"")), element("time","",timestamp(file.lastUpdated)));
          if ((!folder || filter) && file.folderPath) {
            const location = element("small", "", file.folderPath.replaceAll("/", " › "));
            location.prepend(icon("folder_open"));
            caption.append(location);
          }
          card.append(preview, caption);
          grid.append(card);
          previews.add(preview,file);
        }
        results.append(grid);
        replaceMaterialIcons(results);
      }
      render();
    } catch (error) {
      console.error(error);
      if (token === revision) retry(results, loadFiles, "ファイル一覧を取得できませんでした。");
    }
  }
  const menu = document.getElementById("fileMenuDropdown");
  const classesButton = button("クラス一覧", () => {
    menu.classList.add("hidden");
    void run(options.leave);
  }, "", "grid_view");
  menu.prepend(classesButton);
  replaceMaterialIcons(menu);
  document.querySelector(".floating-topbar")?.addEventListener("click", event => {
    if (document.body.dataset.library === "files" && event.target.closest(".mode-btn")) close();
  }, true);
  return { home, close, showFiles, get inHome() { return document.body.dataset.library === "classes"; } };
}
