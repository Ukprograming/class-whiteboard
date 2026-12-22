import { replaceMaterialIcons } from "./ui-icons.js?v=library-files-1";
import { mountExplorer } from "./library-explorer.mjs?v=loading-20261222&ipad=20261222";
import { forgetClipboard } from "./library-actions.mjs?v=loading-20261222";
import { node as element, icon, button } from "./library-controls.mjs";
import { withLoading } from "./loading-status.mjs";
import { titleOf } from "./library-model.mjs";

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
// Use a detached, non-interactive renderer. Nothing is imported into the live board.
async function drawPreview(board, api, file, target) {
  const canvas = document.createElement("canvas");
  const renderer = new board.constructor({ canvas, preview: true, allowVideoPlayback: false, allowYouTubePlayback: false });
  try {
    renderer.dpr = 1;
    const ratio = target.clientWidth / target.clientHeight;
    const width = target.closest(".lib-large") ? 1600 : 720;
    renderer.resize(width, Math.round(width / (ratio || 5/3)));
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
  // Reuse immutable covers across metadata changes. Changing owner always
  // clears the cache, even when two students received the same assignment.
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
      const key = file.fileId + ":" + (file.snapshotPath || file.lastUpdated);
      const cover = covers.get(key) || drawPreview(board, api, file, target);
      covers.delete(key);
      covers.set(key, cover);
      if (covers.size > 18) covers.delete(covers.keys().next().value);
      cover.then(canvas => {
        if (target.isConnected) target.replaceChildren(canvas);
      }).catch(() => {
        if (covers.get(key) === cover) covers.delete(key);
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
  let busy = false, explorer;
  let scope = teacher ? "teacher" : "student";

  function setScreen(name) {
    explorer?.abort();
    revision++;
    previews.reset();
    root.replaceChildren();
    root.hidden = !name;
    root.scrollTop = 0;
    if (name) document.body.dataset.library = name;
    else delete document.body.dataset.library;
  }
  function close() { if (!root.hidden) setScreen(""); }
  function message(text, loading = false) {
    const node = element("p", loading ? "lib-message loading-inline" : "lib-message", text);
    node.setAttribute("role", "status");
    return node;
  }
  function retry(container, action, text = "読み込めませんでした。") {
    container.replaceChildren(message(text), button("再読み込み", action));
  }
  async function run(task, { label, className, card } = {}) {
    if (busy) return;
    busy = true;
    card?.setAttribute("aria-busy", "true");
    root.inert = true;
    const header = document.querySelector(".floating-topbar");
    header.inert = true;
    root.setAttribute("aria-busy", "true");
    try {
      if (label) await withLoading(label, task, { detail: className, centered: true });
      else await task();
    } catch (error) {
      console.error(error);
      alert(className ? `「${className}」を開けませんでした。通信を確認して、もう一度クラスを選んでください。`
        : "操作を完了できませんでした。通信を確認してもう一度お試しください。");
    } finally {
      busy = false;
      root.inert = header.inert = false;
      root.removeAttribute("aria-busy");
      card?.removeAttribute("aria-busy");
      if (card?.isConnected) card.focus({ preventScroll: true });
    }
  }

  function addClass() {
    const dialog = element("dialog", "lib-link");
    const form = element("form");
    const guide = element("p");
    const credentials = element("div");
    form.append(element("h2", "", "クラスを追加"), guide);
    for (const [name, label] of [["classCode","クラスコード"],["studentLoginId","生徒ID"],["password","パスワード"]]) {
      const field = element("label", "", label);
      const input = element("input");
      input.name = name;
      input.required = name === "classCode";
      input.autocomplete = "off";
      input.autocapitalize = "none";
      if (name === "password") input.type = "password";
      field.append(input);
      (name === "classCode" ? form : credentials).append(field);
    }
    form.append(credentials);
    const status = message("");
    const actions = element("div", "lib-actions");
    const submit = element("button", "lib-action primary");
    let conflictCode = "";
    form.elements.classCode.addEventListener("input", () => {
      if (conflictCode) setLinkMode(false);
    });
    const cancel = button("キャンセル", () => dialog.close());
    const toggle = button("", () => {
      setLinkMode(credentials.hidden);
      (credentials.hidden ? form.elements.classCode : form.elements.studentLoginId).focus();
    }, "lib-switch");
    function setLinkMode(linking) {
      conflictCode = "";
      credentials.hidden = !linking;
      for (const field of credentials.querySelectorAll("input")) {
        field.required = linking;
        field.disabled = !linking;
        field.value = "";
      }
      guide.textContent = linking
        ? "自分の別の登録で使っていた情報を入力します。連携すると、どちらのログインでも双方のクラスのファイルを開けます。"
        : "先生から教わったクラスコードを入力してください。すでにそのクラスに自分のファイルがある場合は、別のアカウントを連携してください。";
      toggle.textContent = linking ? "クラスコードだけで参加" : "別のアカウントを連携";
      submit.textContent = linking ? "連携して追加" : "参加する";
      status.textContent = "";
    }
    setLinkMode(false);
    actions.append(cancel, submit);
    dialog.addEventListener("cancel", event => { if (submit.disabled) event.preventDefault(); });
    form.append(toggle, status, actions);
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (submit.disabled) return;
      toggle.disabled = cancel.disabled = submit.disabled = true;
      status.classList.add("loading-inline");
      status.textContent = credentials.hidden ? "クラスに参加しています…" : "アカウントを連携しています…";
      try {
        if (credentials.hidden) {
          const code = form.elements.classCode.value.trim();
          const result = await auth.joinStudentClass(code, Boolean(conflictCode && conflictCode === code));
          if (result === "conflict") {
            conflictCode = code;
            status.textContent = "同じIDの登録があります。自分の登録なら「別のアカウントを連携」を選んでください。別の生徒の登録なら、新しく参加できます。";
            submit.textContent = "新しく参加";
            return;
          }
        } else await auth.linkStudentClass(Object.fromEntries(new FormData(form)));
        dialog.close();
        await home();
      } catch (error) {
        form.elements.password.value = "";
        (credentials.hidden ? form.elements.classCode : form.elements.password).focus();
        status.textContent = error.message;
      } finally {
        status.classList.remove("loading-inline");
        toggle.disabled = cancel.disabled = submit.disabled = false;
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
    if (!teacher && options.loginId) actions.append(element("div", "lib-login-id", "生徒ID　" + options.loginId));
    actions.append(button("ログアウト", () => run(async () => {
      forgetClipboard();
      await auth.signOut();
      location.replace(teacher ? "./teacher-login.html" : "./student.html");
    }, { label: "ログアウトしています…" })));
    account.append(summary, actions);
    bar.append(brand, account);
    const title = element("div", "lib-title");
    title.append(element("h1", "", "参加中のクラス"),
      teacher ? button("クラス・生徒管理", options.manage, "lib-action", "group")
        : button("クラスを追加", addClass, "lib-action", "add"));
    const grid = element("div", "lib-grid lib-classes");
    grid.append(message("クラスを読み込み中…", true));
    root.append(bar, title, grid);
    if (!teacher && options.usedOldLogin) {
      title.after(element("p", "lib-login-notice", "次回からは生徒ID「" + options.loginId + "」とパスワードでログインできます。"));
      options.usedOldLogin = false;
    }
    replaceMaterialIcons(root);
    try {
      const classes = (await options.getClasses()).filter(c => !c.archived);
      if (token !== revision) return;
      grid.replaceChildren();
      if (!teacher && classes.some(klass => klass.linked)) {
        actions.prepend(button("このログインの連携を解除", () => run(async () => {
          if (!confirm("今回のログインと別のアカウントとの連携を解除します。各アカウントの参加クラスとファイルは残ります。")) return;
          await withLoading("連携を解除しています…", () => auth.unlinkStudentClass(), { centered: true });
          await home();
        })));
      }
      if (!classes.length) grid.append(message(teacher ? "「クラス・生徒管理」からクラスを作成できます。" : "参加中のクラスがありません。"));
      for (const klass of classes) {
        const card = button("", () => run(async () => {
          if (!await options.enter(klass)) return;
          selectedClass = klass;
          showFiles();
        }, { label: "クラスを開いています…", className: klass.name, card }), "lib-card lib-class");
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
    roster.replaceChildren(message("名簿を読み込み中…", true));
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
    explorer?.abort();
    explorer = new AbortController();
    previews.reset();
    const student = selectedStudent;
    const heading = element("div","lib-title");
    const name = student ? student.display_name + "さんのファイル" : "自分のファイル";
    const controls = element("div","lib-actions lib-file-actions");
    if (!teacher || student) {
      heading.append(element(teacher ? "h2" : "h1","",name), controls);
    } else {
      root.querySelector(".lib-tabs .lib-file-actions")?.remove();
      root.querySelector(".lib-tabs").append(controls);
    }
    const results = element("section","lib-results");
    results.append(message("ファイルを読み込み中…", true));
    filePanel.replaceChildren(...(heading.childElementCount ? [heading,results] : [results]));
    try {
      await mountExplorer({
        root, panel:filePanel, controls, api, previews, run, signal:explorer.signal,
        owner:{ classCode:selectedClass.class_code, role:scope, studentId:student?.id || (teacher ? undefined : selectedClass.studentId) },
        klass:selectedClass, canEdit:!student, getClasses:options.getClasses, accountId:options.accountId,
        syncBoard:options.syncBoard, currentId:options.currentId,
        renderPreview:(file,target) => drawPreview(board,api,file,target),
        async create(folder) {
          if (await options.create(folder)) { close(); options.boardMode(); }
        },
        async open(file) {
          const opened = await withLoading("ファイルを開いています…", () => options.open(file,student),
            { detail: titleOf(file), centered: true });
          if (!opened) return false;
          close();
          options.boardMode();
          return true;
        }
      });
    } catch (error) {
      console.error(error);
      if (token === revision) {
        explorer.abort();
        retry(results, loadFiles, "ファイル一覧を取得できませんでした。");
      }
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
