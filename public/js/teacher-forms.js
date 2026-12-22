import { formApi } from "./form-api.js?v=forms-20260830&form-history=20260831&form-images=20260901&history-delete=20260904&auth-singleton=20260904&auth-load=20260905&media-upload=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&individual-boards=20261221&classroom-ui=20261221&library=20261222-accounts1";
import { replaceMaterialIcons } from "./ui-icons.js?v=forms-20260830b&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&classroom-ui=20261221";
import {
  buildResponseTableModel,
  exportFormQuestionsXlsx,
  exportFormResponsesXlsx,
  parseFormQuestionsWorkbook,
} from "./form-excel.js?v=form-excel-20260831&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";

const QUESTION_LABELS = {
  text: "自由記述",
  single_choice: "単一選択",
  multiple_choice: "複数選択",
};

const MAX_FORM_IMAGE_BYTES = 8 * 1024 * 1024;
const FORM_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

function localId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function escapeText(value) {
  return String(value ?? "");
}

function formatDate(value) {
  if (!value) return "";
  return new Date(value).toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function newQuestion(questionType = "text") {
  const isChoice = questionType !== "text";
  return {
    localId: localId("question"),
    questionType,
    prompt: "",
    required: true,
    imagePath: "",
    imageMimeType: "",
    imageWidth: 0,
    imageHeight: 0,
    imageFile: null,
    imagePreviewUrl: "",
    imagePreviewOwned: false,
    options: isChoice
      ? [
          { id: localId("option"), label: "選択肢1" },
          { id: localId("option"), label: "選択肢2" },
        ]
      : [],
  };
}

function normalizeEditorQuestion(question) {
  const questionType = question.questionType || question.question_type || "text";
  return {
    localId: localId("question"),
    questionType,
    prompt: question.prompt || "",
    required: question.required !== false,
    imagePath: question.imagePath || question.image_path || "",
    imageMimeType: question.imageMimeType || question.image_mime_type || "",
    imageWidth: Number(question.imageWidth || question.image_width) || 0,
    imageHeight: Number(question.imageHeight || question.image_height) || 0,
    imageFile: null,
    imagePreviewUrl: "",
    imagePreviewOwned: false,
    options: questionType === "text"
      ? []
      : (question.options || []).map((option) => ({
          id: String(option.id || localId("option")),
          label: String(option.label || ""),
        })),
  };
}

function releaseOwnedQuestionPreview(question) {
  if (question?.imagePreviewOwned && question.imagePreviewUrl) {
    URL.revokeObjectURL(question.imagePreviewUrl);
  }
  if (question) {
    question.imagePreviewUrl = "";
    question.imagePreviewOwned = false;
  }
}

function inspectQuestionImage(file) {
  return new Promise((resolve, reject) => {
    const mimeType = String(file?.type || "").toLowerCase();
    if (!file || !FORM_IMAGE_TYPES.has(mimeType)) {
      reject(new Error("画像はJPEG・PNG・WebP・GIF形式を選択してください。"));
      return;
    }
    if (!file.size || file.size > MAX_FORM_IMAGE_BYTES) {
      reject(new Error("画像は8MB以下にしてください。"));
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const width = Number(image.naturalWidth) || 0;
      const height = Number(image.naturalHeight) || 0;
      if (width < 1 || height < 1 || width > 12000 || height > 12000) {
        URL.revokeObjectURL(previewUrl);
        reject(new Error("画像の縦横は1〜12000pxの範囲にしてください。"));
        return;
      }
      resolve({ file, previewUrl, mimeType, width, height });
    };
    image.onerror = () => {
      URL.revokeObjectURL(previewUrl);
      reject(new Error("画像を読み込めませんでした。別の画像を選択してください。"));
    };
    image.src = previewUrl;
  });
}

function createEmptyMessage(message) {
  const empty = document.createElement("div");
  empty.className = "form-empty-state";
  const icon = document.createElement("span");
  icon.className = "material-symbols-rounded";
  icon.textContent = "assignment";
  const text = document.createElement("p");
  text.textContent = message;
  empty.append(icon, text);
  return empty;
}

export function initTeacherForms({ socket, getClassCode, onOpen } = {}) {
  const toggleBtn = document.getElementById("formToggleBtn");
  const liveDot = document.getElementById("formLiveDot");
  const panel = document.getElementById("formPanel");
  const closeBtn = document.getElementById("formCloseBtn");
  const statusEl = document.getElementById("formPanelStatus");
  const tabButtons = Array.from(document.querySelectorAll("[data-form-tab]"));
  const views = Array.from(document.querySelectorAll("[data-form-view]"));
  const liveOpenTemplatesBtn = document.getElementById("formLiveOpenTemplatesBtn");
  const welcomeHeading = document.getElementById("formWelcomeHeading");
  const welcomeHint = document.getElementById("formWelcomeHint");
  const welcomeAction = document.getElementById("formWelcomeAction");
  const activeNotice = document.getElementById("formActiveNotice");
  const recentSection = document.getElementById("formRecentSection");
  const recentList = document.getElementById("formRecentList");
  const liveEmpty = document.getElementById("formLiveEmpty");
  const liveContent = document.getElementById("formLiveContent");
  const liveTitle = document.getElementById("formLiveTitle");
  const responseCount = document.getElementById("formResponseCount");
  const rosterCount = document.getElementById("formRosterCount");
  const responseProgress = document.getElementById("formResponseProgress");
  const presentedCount = document.getElementById("formPresentedCount");
  const liveStudentNamesToggle = document.getElementById("formLiveStudentNamesToggle");
  const liveAggregateViewBtn = document.getElementById("formLiveAggregateViewBtn");
  const liveTableViewBtn = document.getElementById("formLiveTableViewBtn");
  const liveExportBtn = document.getElementById("formLiveExportBtn");
  const liveResults = document.getElementById("formLiveResults");
  const closeRunBtn = document.getElementById("formCloseRunBtn");
  const presentResultsBtn = document.getElementById("formPresentResultsBtn");
  const templateList = document.getElementById("formTemplateList");
  const templateSearch = document.getElementById("formTemplateSearch");
  const templateCount = document.getElementById("formTemplateCount");
  const excelBtn = document.getElementById("formExcelBtn");
  const excelTools = document.getElementById("formExcelTools");
  const createBtn = document.getElementById("formCreateBtn");
  const questionImportFile = document.getElementById("formQuestionImportFile");
  const historyList = document.getElementById("formHistoryList");
  const historySearch = document.getElementById("formHistorySearch");
  const historyCount = document.getElementById("formHistoryCount");
  const historyBrowser = document.getElementById("formHistoryBrowser");
  const historyBackBtn = document.getElementById("formHistoryBackBtn");
  const historyView = document.getElementById("formHistoryView");
  const historyDetail = document.getElementById("formHistoryDetail");
  const editorBackdrop = document.getElementById("formEditorBackdrop");
  const editorHeading = document.getElementById("formEditorHeading");
  const editorCloseBtn = document.getElementById("formEditorCloseBtn");
  const editorCancelBtn = document.getElementById("formEditorCancelBtn");
  const editorSaveBtn = document.getElementById("formEditorSaveBtn");
  const editorExportBtn = document.getElementById("formEditorExportBtn");
  const editorTitle = document.getElementById("formEditorTitle");
  const editorStatus = document.getElementById("formEditorStatus");
  const questionCount = document.getElementById("formQuestionCount");
  const questionEditorList = document.getElementById("formQuestionEditorList");
  const addQuestionButtons = Array.from(document.querySelectorAll("[data-add-form-question]"));
  const resultsBackdrop = document.getElementById("formResultsBackdrop");
  const resultsHeading = document.getElementById("formResultsHeading");
  const resultsCloseBtn = document.getElementById("formResultsCloseBtn");
  const presentedStudentNamesToggle = document.getElementById("formPresentedStudentNamesToggle");
  const presentedAggregateViewBtn = document.getElementById("formPresentedAggregateViewBtn");
  const presentedTableViewBtn = document.getElementById("formPresentedTableViewBtn");
  const presentedExportBtn = document.getElementById("formPresentedExportBtn");
  const presentedResults = document.getElementById("formPresentedResults");

  if (!toggleBtn || !panel || !formApi.enabled) {
    if (toggleBtn) {
      toggleBtn.disabled = true;
      toggleBtn.title = "フォーム機能にはSupabase接続が必要です";
    }
    return { refreshForClass: async () => {} };
  }

  let currentTab = "live";
  let tabRequest = 0;
  let templates = [];
  let templateRequest = 0;
  let startingRun = false;
  let history = [];
  let historyListRequest = 0;
  let historyRequest = 0;
  let loadingHistoryResult = false;
  let historyReturnButton = null;
  let historyScroll = 0;
  let activeRun = null;
  let activeResponses = [];
  let activeRoster = [];
  let unsubscribeResponses = null;
  let responseRefreshTimer = null;
  let activeRunRefreshToken = 0;
  let responseRequest = 0;
  let lastAppliedResponse = 0;
  let lastAppliedRoster = 0;
  let liveStudentNamesVisible = false;
  let presentedStudentNamesVisible = false;
  let liveResultView = "aggregate";
  let presentedResultView = "aggregate";
  let liveTableColumnWidths = {};
  let presentedTableColumnWidths = {};
  let historyResultState = null;
  let editorTemplateId = null;
  let editorQuestions = [];
  let editorOriginalImagePaths = [];
  let editorReturnButton = null;
  let editorChanged = false;

  function setStatus(message = "", isError = false) {
    if (!statusEl) return;
    statusEl.classList.remove("loading-inline");
    statusEl.textContent = message;
    statusEl.classList.toggle("is-error", !!isError);
  }

  function setEditorStatus(message = "", isError = false) {
    if (!editorStatus) return;
    editorStatus.textContent = message;
    editorStatus.classList.toggle("is-error", !!isError);
  }

  function setPanelOpen(open) {
    if (!open && panel.contains?.(document.activeElement)) toggleBtn.focus();
    panel.classList.toggle("collapsed", !open);
    panel.setAttribute("aria-hidden", open ? "false" : "true");
    toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      onOpen?.();
      void refreshVisibleTab();
      closeBtn.focus?.({ preventScroll: true });
    } else if (currentTab === "history") hideHistoryResult();
  }

  function selectTab(tabName, { refresh = true } = {}) {
    if (currentTab === "history") hideHistoryResult();
    currentTab = tabName;
    tabButtons.forEach((button) => {
      button.classList.toggle("active", button.dataset.formTab === tabName);
      button.setAttribute("aria-pressed", String(button.dataset.formTab === tabName));
    });
    views.forEach((view) => {
      view.classList.toggle("hidden", view.dataset.formView !== tabName);
    });
    if (refresh) void refreshVisibleTab();
    else {
      tabRequest++;
      setStatus("");
    }
  }

  async function refreshTemplates() {
    const request = ++templateRequest;
    const data = await formApi.listTemplates();
    if (request !== templateRequest) return;
    templates = data;
    renderTemplates();
    recentList.innerHTML = "";
    welcomeHeading.textContent = templates.length ? "フォームを配信する" : "フォームを作成する";
    welcomeHint.textContent = templates.length
      ? "現在、回答受付中のフォームはありません。"
      : "「新規作成」から問題を追加するか、Excelでまとめて入力できます。";
    welcomeAction.textContent = templates.length ? "保存済みから選ぶ" : "Excelから作成";
    recentSection.classList.toggle("hidden", !templates.length);
    templates.slice(0, 3).forEach(template => recentList.appendChild(templateCard(template, true)));
    replaceMaterialIcons(recentList);
  }

  async function refreshHistory() {
    const request = ++historyListRequest;
    const classCode = getClassCode?.();
    if (!classCode) {
      history = [];
      renderHistory("クラスに参加すると実施履歴を表示します。");
      return;
    }
    const data = await formApi.listRunHistory(classCode);
    if (request !== historyListRequest || classCode !== getClassCode?.()) return;
    history = data;
    renderHistory();
  }

  async function refreshVisibleTab() {
    const request = ++tabRequest;
    const tab = currentTab;
    const labels = { live: "実施中のフォーム", templates: "保存済みのフォーム", history: "実施履歴" };
    setStatus(labels[tab] + "を読み込んでいます…");
    statusEl?.classList.add("loading-inline");
    try {
      if (tab === "templates") await refreshTemplates();
      if (tab === "history") await refreshHistory();
      if (tab === "live") await refreshActiveRun();
    } catch (error) {
      if (request !== tabRequest) return;
      console.error("Failed to refresh form panel", error);
      setStatus(error?.message || "フォーム情報を読み込めませんでした。", true);
    } finally {
      if (request === tabRequest && statusEl?.classList.contains("loading-inline")) setStatus("");
    }
  }

  function actionButton(action, iconName, label, description, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = action;
    button.setAttribute("aria-label", description);
    button.title = description;
    const icon = document.createElement("span");
    icon.className = "material-symbols-rounded";
    icon.textContent = iconName;
    button.appendChild(icon);
    if (label) button.append(document.createTextNode(label));
    button.addEventListener("click", () => handler(button));
    return button;
  }

  function listCard(name, description, buttons, extras = []) {
    const card = document.createElement("article");
    card.className = "form-list-card";
    const title = document.createElement("h4");
    title.textContent = name;
    const meta = document.createElement("p");
    meta.textContent = description;
    const actions = document.createElement("div");
    actions.className = "form-card-actions";
    actions.append(...buttons);
    card.append(title, meta, actions);
    if (extras.length) {
      const details = document.createElement("div");
      details.className = "form-card-extras";
      details.hidden = true;
      details.append(...extras);
      const more = actionButton("more", "more", "", `${name}のその他の操作`, () => {
        details.hidden = !details.hidden;
        more.setAttribute("aria-expanded", String(!details.hidden));
        if (!details.hidden) details.scrollIntoView({ block: "nearest" });
      });
      more.setAttribute("aria-expanded", "false");
      actions.appendChild(more);
      card.appendChild(details);
    }
    return card;
  }

  function syncStartButtons() {
    document.querySelectorAll('#formPanel [data-action="start"]').forEach(button => {
      button.disabled = startingRun || !!activeRun;
    });
  }

  function templateCard(template, recent = false) {
    const { title, questions, updated_at } = template;
    const meta = `${questions.length}問　${formatDate(updated_at)} 更新`;
    const start = actionButton("start", "send", "配信", `${title}を配信`, () => startTemplateRun(template));
    start.disabled = startingRun || !!activeRun;
    if (recent) return listCard(title, meta, [start]);
    const edit = actionButton("edit", "edit", "編集", `${title}を編集`, () => openEditor(template));
    const exportExcel = actionButton("export", "table_chart", "Excel出力", `${title}をExcel出力`, () => {
      exportFormQuestionsXlsx({ title, questions });
      if (questions.some((question) => question.image_path || question.imagePath)) {
        setStatus("設問画像はExcelには含まれません。問題文と選択肢を出力しました。");
      }
    });
    const remove = actionButton("delete", "delete", "削除", `${title}を削除`, () => deleteTemplate(template));
    return listCard(title, meta, [start, edit], [exportExcel, remove]);
  }

  function filterList(items, search, count, list, label, emptyMessage) {
    const normalize = value => value.normalize("NFKC").trim().toLowerCase();
    const query = normalize(search.value);
    const matches = query ? items.filter(item => normalize(item.title).includes(query)) : items;
    count.textContent = query ? `検索結果　${matches.length} / ${items.length}件` : `${label}　${items.length}件`;
    list.innerHTML = "";
    if (!matches.length) {
      const empty = createEmptyMessage(query ? "一致するフォームはありません。" : emptyMessage);
      if (query) {
        const clear = document.createElement("button");
        clear.type = "button";
        clear.className = "form-secondary-btn";
        clear.textContent = "検索をクリア";
        clear.addEventListener("click", () => {
          search.value = "";
          search.dispatchEvent(new Event("input"));
          search.focus();
        });
        empty.appendChild(clear);
      }
      list.appendChild(empty);
    }
    return matches;
  }

  function renderTemplates() {
    const matches = filterList(templates, templateSearch, templateCount, templateList,
      "保存済み", "保存済みのフォームはありません。「新規作成」から作成できます。");
    matches.forEach(template => templateList.appendChild(templateCard(template)));
    replaceMaterialIcons(templateList);
  }

  function renderHistory(message = "") {
    hideHistoryResult();
    const matches = filterList(history, historySearch, historyCount, historyList,
      "このクラスの履歴（直近30件まで）", message || "このクラスの実施履歴はありません。");
    matches.forEach(run => {
      const meta = `${run.status === "open" ? "回答受付中" : "終了"}　${formatDate(run.started_at)}`;
      const view = actionButton("view", "eye", "結果を見る", `${run.title}の結果を見る`,
        button => showHistoryRun(run.id, button));
      const remove = actionButton("delete", "delete", "履歴を削除", `${run.title}のフォーム履歴を削除`,
        button => deleteRunHistory(run, button));
      historyList.appendChild(listCard(run.title, meta, [view], [remove]));
    });
    replaceMaterialIcons(historyList);
  }

  function getRespondentCount(responses) {
    return new Set((responses || []).map((response) => response.student_id)).size;
  }

  function syncStudentNamesToggle(button, visible) {
    if (!button) return;
    button.setAttribute("aria-checked", visible ? "true" : "false");
    button.title = visible ? "生徒名を非表示にする" : "生徒名を表示する";
    const state = button.querySelector(".form-name-toggle-state");
    if (state) state.textContent = visible ? "表示中" : "非表示";
  }

  function createStudentNamesToggle(visible, onChange) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "form-name-toggle";
    button.setAttribute("role", "switch");
    button.setAttribute("aria-label", "生徒名を表示");

    const label = document.createElement("span");
    label.className = "form-name-toggle-label";
    label.textContent = "生徒名";
    const track = document.createElement("span");
    track.className = "form-name-toggle-track";
    track.setAttribute("aria-hidden", "true");
    track.appendChild(document.createElement("span"));
    const state = document.createElement("span");
    state.className = "form-name-toggle-state";
    button.append(label, track, state);
    button.addEventListener("click", onChange);
    syncStudentNamesToggle(button, visible);
    return button;
  }

  function syncResultViewButtons(aggregateButton, tableButton, viewMode) {
    aggregateButton?.classList.toggle("active", viewMode === "aggregate");
    aggregateButton?.setAttribute("aria-pressed", viewMode === "aggregate" ? "true" : "false");
    tableButton?.classList.toggle("active", viewMode === "table");
    tableButton?.setAttribute("aria-pressed", viewMode === "table" ? "true" : "false");
  }

  function createResultViewSwitch(viewMode, onChange) {
    const group = document.createElement("div");
    group.className = "form-result-view-switch";
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "回答の表示形式");
    const aggregate = document.createElement("button");
    aggregate.type = "button";
    aggregate.textContent = "集計";
    aggregate.addEventListener("click", () => onChange("aggregate"));
    const table = document.createElement("button");
    table.type = "button";
    table.textContent = "一覧";
    table.addEventListener("click", () => onChange("table"));
    group.append(aggregate, table);
    syncResultViewButtons(aggregate, table, viewMode);
    return group;
  }

  function buildResponseTable(run, responses, roster, {
    showStudentNames = false,
    columnWidths = {},
    onColumnWidthChange,
  } = {}) {
    const model = buildResponseTableModel(run, responses, roster, { showStudentNames });
    const shell = document.createElement("div");
    shell.className = "form-response-table-shell";
    const hint = document.createElement("p");
    hint.className = "form-table-resize-hint";
    hint.textContent = "見出しの右端をドラッグすると列幅を変更できます。";
    const scroller = document.createElement("div");
    scroller.className = "form-response-table-scroll";
    const table = document.createElement("table");
    table.className = "form-response-table";
    const colgroup = document.createElement("colgroup");
    const widthForColumn = (column) => Math.max(64, Number(columnWidths[column.key]) || column.width);
    const cols = model.columns.map((column) => {
      const col = document.createElement("col");
      col.style.width = `${widthForColumn(column)}px`;
      colgroup.appendChild(col);
      return col;
    });
    table.style.width = `${model.columns.reduce((sum, column) => sum + widthForColumn(column), 0)}px`;

    const thead = document.createElement("thead");
    const headerRow = document.createElement("tr");
    model.columns.forEach((column, columnIndex) => {
      const th = document.createElement("th");
      th.scope = "col";
      const label = document.createElement("span");
      label.textContent = column.label;
      const resizer = document.createElement("span");
      resizer.className = "form-column-resizer";
      resizer.tabIndex = 0;
      resizer.setAttribute("role", "separator");
      resizer.setAttribute("aria-orientation", "vertical");
      resizer.setAttribute("aria-label", `${column.label}列の幅を変更`);

      const applyWidth = (width) => {
        const nextWidth = Math.max(64, Math.min(600, Math.round(width)));
        columnWidths[column.key] = nextWidth;
        cols[columnIndex].style.width = `${nextWidth}px`;
        table.style.width = `${model.columns.reduce(
          (sum, item) => sum + Math.max(64, Number(columnWidths[item.key]) || item.width),
          0
        )}px`;
        onColumnWidthChange?.(column.key, nextWidth);
      };
      resizer.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        resizer.focus({ preventScroll: true });
        const startX = event.clientX;
        const startWidth = widthForColumn(column);
        const pointerId = event.pointerId;
        resizer.classList.add("is-dragging");
        try {
          resizer.setPointerCapture?.(pointerId);
        } catch {
          // Window listeners below keep drag resizing available when capture is unsupported.
        }
        const move = (moveEvent) => {
          if (moveEvent.pointerId !== pointerId) return;
          applyWidth(startWidth + moveEvent.clientX - startX);
        };
        const end = (endEvent) => {
          if (endEvent?.pointerId !== undefined && endEvent.pointerId !== pointerId) return;
          resizer.classList.remove("is-dragging");
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          try {
            if (resizer.hasPointerCapture?.(pointerId)) resizer.releasePointerCapture(pointerId);
          } catch {
            // The pointer may already have been released by the browser.
          }
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
      });
      resizer.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        applyWidth(widthForColumn(column) + (event.key === "ArrowRight" ? 16 : -16));
      });
      th.append(label, resizer);
      headerRow.appendChild(th);
    });
    thead.appendChild(headerRow);

    const tbody = document.createElement("tbody");
    if (!model.rows.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = Math.max(1, model.columns.length);
      cell.className = "form-response-table-empty";
      cell.textContent = "このクラスに登録されている生徒はいません。";
      row.appendChild(cell);
      tbody.appendChild(row);
    } else {
      model.rows.forEach((item) => {
        const row = document.createElement("tr");
        row.dataset.studentId = item.studentId;
        item.values.forEach((value) => {
          const cell = document.createElement("td");
          cell.textContent = String(value ?? "");
          row.appendChild(cell);
        });
        tbody.appendChild(row);
      });
    }
    table.append(colgroup, thead, tbody);
    scroller.appendChild(table);
    shell.append(hint, scroller);
    return shell;
  }

  function renderResultContent(container, run, responses, roster, {
    viewMode = "aggregate",
    showStudentNames = false,
    columnWidths = {},
    onColumnWidthChange,
  } = {}) {
    // Live updates replace the result nodes. Keep the teacher's place in long answers.
    const scrollAreas = ".form-response-table-scroll, .form-text-response-list";
    const positions = Array.from(container.querySelectorAll?.(scrollAreas) || [],
      area => [area.scrollLeft, area.scrollTop]);
    container.innerHTML = "";
    if (viewMode === "table") {
      container.appendChild(buildResponseTable(run, responses, roster, {
        showStudentNames,
        columnWidths,
        onColumnWidthChange,
      }));
    } else {
      container.appendChild(buildResults(run, responses, { showStudentNames }));
    }
    container.querySelectorAll?.(scrollAreas).forEach((area, index) => {
      if (positions[index]) [area.scrollLeft, area.scrollTop] = positions[index];
    });
  }

  function buildResults(run, responses, { showStudentNames = false } = {}) {
    const fragment = document.createDocumentFragment();
    (run?.questions || []).forEach((question, index) => {
      const questionResponses = responses.filter(
        (response) => response.run_question_id === question.id
      );
      const card = document.createElement("article");
      card.className = "form-result-card";
      const heading = document.createElement("h5");
      heading.textContent = `${index + 1}. ${escapeText(question.prompt)}`;
      const meta = document.createElement("p");
      meta.className = "form-result-meta";
      meta.textContent = `${QUESTION_LABELS[question.question_type] || "回答"} ・ ${questionResponses.length}件`;
      card.append(heading, meta);

      if (question.question_type === "text") {
        const list = document.createElement("div");
        list.className = "form-text-response-list";
        if (!questionResponses.length) {
          const empty = document.createElement("p");
          empty.className = "form-result-meta";
          empty.textContent = "まだ回答はありません。";
          list.appendChild(empty);
        } else {
          questionResponses.forEach((response) => {
            const row = document.createElement("div");
            row.className = "form-text-response";
            if (showStudentNames) {
              const name = document.createElement("small");
              name.textContent = response.student?.display_name || response.student?.student_login_id || "生徒";
              row.appendChild(name);
            }
            const text = document.createElement("span");
            text.textContent = response.answer_text || "";
            row.appendChild(text);
            list.appendChild(row);
          });
        }
        card.appendChild(list);
      } else {
        const list = document.createElement("div");
        list.className = "form-bar-list";
        const denominator = Math.max(1, questionResponses.length);
        (question.options || []).forEach((option) => {
          const count = questionResponses.filter((response) =>
            (response.selected_option_ids || []).includes(option.id)
          ).length;
          const percent = questionResponses.length ? Math.round((count / denominator) * 100) : 0;
          const row = document.createElement("div");
          row.className = "form-bar-row";
          const label = document.createElement("div");
          label.className = "form-bar-label";
          label.textContent = option.label;
          const track = document.createElement("div");
          track.className = "form-bar-track";
          track.setAttribute("role", "progressbar");
          track.setAttribute("aria-valuemin", "0");
          track.setAttribute("aria-valuemax", "100");
          track.setAttribute("aria-valuenow", String(percent));
          track.setAttribute("aria-label", `${option.label} ${count}人 ${percent}%`);
          const fill = document.createElement("div");
          fill.className = "form-bar-fill";
          fill.style.width = `${percent}%`;
          track.appendChild(fill);
          const value = document.createElement("div");
          value.className = "form-bar-value";
          value.textContent = `${count}人 ${percent}%`;
          row.append(label, track, value);
          list.appendChild(row);
        });
        card.appendChild(list);
      }
      fragment.appendChild(card);
    });
    return fragment;
  }

  function renderLiveResults() {
    const hasRun = !!activeRun;
    liveEmpty?.classList.toggle("hidden", hasRun);
    liveContent?.classList.toggle("hidden", !hasRun);
    liveDot?.classList.toggle("hidden", !hasRun);
    if (hasRun !== panel.classList.contains("has-active-run")) {
      panel.classList.toggle("has-active-run", hasRun);
      syncStartButtons();
    }
    if (!hasRun) return;

    liveTitle.textContent = activeRun.title;
    const count = getRespondentCount(activeResponses);
    responseCount.textContent = String(count);
    rosterCount.textContent = `/ ${activeRoster.length}人`;
    responseProgress.style.width = activeRoster.length ? `${Math.min(100, 100 * count / activeRoster.length)}%` : "0%";
    syncStudentNamesToggle(liveStudentNamesToggle, liveStudentNamesVisible);
    syncResultViewButtons(liveAggregateViewBtn, liveTableViewBtn, liveResultView);
    renderResultContent(liveResults, activeRun, activeResponses, activeRoster, {
      viewMode: liveResultView,
      showStudentNames: liveStudentNamesVisible,
      columnWidths: liveTableColumnWidths,
      onColumnWidthChange: (key, width) => { liveTableColumnWidths[key] = width; },
    });

    if (presentedResults && !resultsBackdrop.classList.contains("hidden")) {
      renderPresentedResults();
    }
  }

  function renderPresentedResults() {
    if (!presentedResults || !activeRun) return;
    presentedCount.textContent = `回答受付中　${getRespondentCount(activeResponses)} / ${activeRoster.length}人が回答`;
    syncStudentNamesToggle(presentedStudentNamesToggle, presentedStudentNamesVisible);
    syncResultViewButtons(presentedAggregateViewBtn, presentedTableViewBtn, presentedResultView);
    renderResultContent(presentedResults, activeRun, activeResponses, activeRoster, {
      viewMode: presentedResultView,
      showStudentNames: presentedStudentNamesVisible,
      columnWidths: presentedTableColumnWidths,
      onColumnWidthChange: (key, width) => { presentedTableColumnWidths[key] = width; },
    });
  }

  function stopResponseSubscription() {
    if (responseRefreshTimer) {
      clearTimeout(responseRefreshTimer);
      responseRefreshTimer = null;
    }
    if (unsubscribeResponses) {
      void unsubscribeResponses();
      unsubscribeResponses = null;
    }
  }

  function subscribeToActiveResponses() {
    stopResponseSubscription();
    if (!activeRun) return;
    const runId = activeRun.id;
    const scheduleRefresh = () => {
      if (activeRun?.id !== runId || responseRefreshTimer) return;
      responseRefreshTimer = setTimeout(() => {
        responseRefreshTimer = null;
        void refreshResponses();
      }, 120);
    };
    unsubscribeResponses = formApi.subscribeToResponses(
      runId,
      scheduleRefresh,
      (status, error) => {
        if (activeRun?.id !== runId) return;
        // Changes between the initial read and subscription (or during an
        // outage) are not replayed by the channel.
        if (status === "SUBSCRIBED") scheduleRefresh();
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn("Form response subscription failed", error || status);
          setStatus("集計のリアルタイム接続を再確認しています。", true);
        }
      }
    );
  }

  // Live, presentation and Excel reads all share the same ordering.
  async function refreshResponses({ includeRoster = false } = {}) {
    if (!activeRun) return false;
    const runId = activeRun.id;
    const classCode = getClassCode?.();
    const request = ++responseRequest;
    const isCurrent = () => activeRun?.id === runId && getClassCode?.() === classCode;
    try {
      const [responses, roster] = await Promise.all([
        formApi.getResponses(runId),
        includeRoster ? formApi.getRoster(classCode) : null,
      ]);
      if (!isCurrent()) return false;
      if (roster && request > lastAppliedRoster) {
        activeRoster = roster;
        lastAppliedRoster = request;
      }
      if (request > lastAppliedResponse) {
        activeResponses = responses;
        lastAppliedResponse = request;
      } else if (!roster) {
        return true;
      }
      renderLiveResults();
      if (currentTab === "live") setStatus("");
      return true;
    } catch (error) {
      if (!isCurrent() || request < lastAppliedResponse) return false;
      console.error("Failed to refresh form responses", error);
      if (currentTab === "live") setStatus("回答集計を更新できませんでした。", true);
      return false;
    }
  }

  async function exportResponses(button, showStudentNames, historyState = null) {
    const run = historyState?.run || activeRun;
    if (!run || button.disabled) return;
    const classCode = getClassCode?.();
    button.disabled = true;
    try {
      if (historyState) {
        const [responses, roster] = await Promise.all([
          formApi.getResponses(run.id),
          formApi.getRoster(classCode),
        ]);
        if (historyResultState !== historyState || classCode !== getClassCode?.()) return;
        Object.assign(historyState, { responses, roster });
        renderHistoryResult();
        exportFormResponsesXlsx({ run, responses, roster, showStudentNames });
      } else {
        if (!await refreshResponses({ includeRoster: true }) || activeRun?.id !== run.id) return;
        exportFormResponsesXlsx({ run, responses: activeResponses, roster: activeRoster, showStudentNames });
      }
    } catch (error) {
      console.error("Failed to export form responses", error);
      setStatus("回答をExcelに出力できませんでした。もう一度お試しください。", true);
    } finally {
      button.disabled = false;
    }
  }

  async function refreshActiveRun() {
    const classCode = getClassCode?.();
    const token = ++activeRunRefreshToken;
    if (!classCode) {
      stopResponseSubscription();
      activeRun = null;
      activeResponses = [];
      activeRoster = [];
      liveStudentNamesVisible = false;
      presentedStudentNamesVisible = false;
      liveResultView = "aggregate";
      presentedResultView = "aggregate";
      liveTableColumnWidths = {};
      presentedTableColumnWidths = {};
      renderLiveResults();
      setStatus("クラスに参加するとフォームを配信できます。", false);
      return;
    }

    const nextRun = await formApi.getActiveRun(classCode);
    if (token !== activeRunRefreshToken) return;
    const changedRun = nextRun?.id !== activeRun?.id;
    if (changedRun) {
      stopResponseSubscription();
      activeResponses = [];
      activeRoster = [];
      resultsBackdrop?.classList.add("hidden");
      liveStudentNamesVisible = false;
      presentedStudentNamesVisible = false;
      liveResultView = "aggregate";
      presentedResultView = "aggregate";
      liveTableColumnWidths = {};
      presentedTableColumnWidths = {};
    }
    activeRun = nextRun;
    if (!activeRun) {
      stopResponseSubscription();
      activeResponses = [];
      activeRoster = [];
      liveStudentNamesVisible = false;
      presentedStudentNamesVisible = false;
      renderLiveResults();
      return;
    }

    if (changedRun) renderLiveResults();
    if (changedRun || !unsubscribeResponses) subscribeToActiveResponses();
    await refreshResponses({ includeRoster: true });
  }

  async function refreshForClass() {
    try {
      await refreshActiveRun();
      if (currentTab === "history") await refreshHistory();
    } catch (error) {
      console.error("Failed to refresh forms for class", error);
      setStatus(error?.message || "フォーム情報を読み込めませんでした。", true);
    }
  }

  socket?.on("realtime-reconnected", () => void refreshForClass());

  function releaseEditorQuestionPreviews() {
    editorQuestions.forEach(releaseOwnedQuestionPreview);
  }

  function fillQuestionImagePreview(preview, question, url) {
    preview.innerHTML = "";
    const image = document.createElement("img");
    image.src = url;
    image.alt = `${question.prompt || "設問"}の画像`;
    preview.appendChild(image);
  }

  function buildQuestionImageEditor(question, index) {
    const editor = document.createElement("div");
    editor.className = "form-question-image-editor";
    const preview = document.createElement("div");
    preview.className = "form-question-image-preview";
    const hasImage = !!(question.imageFile || question.imagePath || question.imagePreviewUrl);
    preview.classList.toggle("hidden", !hasImage);
    if (question.imagePreviewUrl) {
      fillQuestionImagePreview(preview, question, question.imagePreviewUrl);
    } else if (question.imagePath) {
      const loading = document.createElement("span");
      loading.textContent = "画像を読み込んでいます…";
      preview.appendChild(loading);
      const expectedPath = question.imagePath;
      void formApi.getQuestionImageUrl(expectedPath).then((url) => {
        if (!editorQuestions.includes(question) || question.imagePath !== expectedPath) return;
        question.imagePreviewUrl = url;
        question.imagePreviewOwned = false;
        fillQuestionImagePreview(preview, question, url);
      }).catch((error) => {
        console.error("Failed to load form question image", error);
        if (editorQuestions.includes(question) && question.imagePath === expectedPath) {
          preview.textContent = "画像を読み込めませんでした。";
        }
      });
    }

    const controls = document.createElement("div");
    controls.className = "form-question-image-controls";
    const picker = document.createElement("label");
    picker.className = "form-secondary-btn form-question-image-picker";
    const icon = document.createElement("span");
    icon.className = "material-symbols-rounded";
    icon.textContent = "image";
    const pickerText = document.createTextNode(hasImage ? "画像を変更" : "画像を追加");
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/jpeg,image/png,image/webp,image/gif";
    input.dataset.questionField = "image";
    input.setAttribute("aria-label", `${index + 1}問目の画像を選択`);
    picker.append(icon, pickerText, input);
    controls.appendChild(picker);
    if (hasImage) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "form-secondary-btn";
      remove.dataset.imageAction = "remove";
      remove.textContent = "画像を削除";
      controls.appendChild(remove);
    }
    const help = document.createElement("small");
    help.textContent = "JPEG・PNG・WebP・GIF（8MBまで）";
    controls.appendChild(help);
    editor.append(preview, controls);
    return editor;
  }

  async function setEditorQuestionImage(question, file) {
    const request = Symbol();
    question.imageRequest = request;
    try {
      setEditorStatus("画像を確認しています…");
      const inspected = await inspectQuestionImage(file);
      if (!editorQuestions.includes(question) || question.imageRequest !== request) {
        URL.revokeObjectURL(inspected.previewUrl);
        return;
      }
      releaseOwnedQuestionPreview(question);
      question.imagePath = "";
      question.imageMimeType = inspected.mimeType;
      question.imageWidth = inspected.width;
      question.imageHeight = inspected.height;
      question.imageFile = inspected.file;
      question.imagePreviewUrl = inspected.previewUrl;
      question.imagePreviewOwned = true;
      setEditorStatus("画像を追加しました。保存するとアップロードされます。");
      renderQuestionEditor();
    } catch (error) {
      if (!editorQuestions.includes(question) || question.imageRequest !== request) return;
      setEditorStatus(error?.message || "画像を追加できませんでした。", true);
    } finally {
      if (question.imageRequest === request) delete question.imageRequest;
    }
  }

  function openEditor(template = null, { imported = false } = {}) {
    editorReturnButton = document.activeElement;
    editorChanged = imported;
    releaseEditorQuestionPreviews();
    setEditorSaving(false);
    editorTemplateId = template?.id || null;
    editorHeading.textContent = template?.id
      ? "フォームを編集"
      : imported ? "Excelからフォームを作成" : "フォームを作成";
    editorTitle.value = template?.title || "";
    editorTitle.removeAttribute("aria-invalid");
    editorTitle.removeAttribute("aria-describedby");
    editorQuestions = template?.questions?.length
      ? template.questions.map(normalizeEditorQuestion)
      : [newQuestion("text")];
    editorOriginalImagePaths = Array.from(new Set(
      editorQuestions.map((question) => question.imagePath).filter(Boolean)
    ));
    setEditorStatus("");
    renderQuestionEditor();
    editorBackdrop.classList.remove("hidden");
    requestAnimationFrame(() => {
      editorTitle.closest(".form-editor-body").scrollTop = 0;
      editorTitle.focus({ preventScroll: true });
    });
  }

  async function importQuestionsFromExcel(file) {
    try {
      setStatus("Excelファイルを読み込んでいます…");
      const imported = await parseFormQuestionsWorkbook(file);
      openEditor(imported, { imported: true });
      setEditorStatus(`${imported.questions.length}問を読み込みました。内容を確認して保存してください。`);
      setStatus("");
    } catch (error) {
      console.error("Failed to import form questions", error);
      setStatus(error?.message || "フォーム設問を読み込めませんでした。", true);
    } finally {
      if (questionImportFile) questionImportFile.value = "";
    }
  }

  function exportEditorToExcel() {
    try {
      const title = validateEditor();
      exportFormQuestionsXlsx({ title, questions: editorQuestions });
      setEditorStatus(editorQuestions.some((question) => question.imagePath || question.imageFile)
        ? "問題文と選択肢を出力しました。設問画像はExcelには含まれません。"
        : "現在の設問をExcelファイルに出力しました。");
    } catch (error) {
      setEditorStatus(error?.message || "Excelファイルを出力できませんでした。", true);
    }
  }

  function dismissEditor() {
    if (editorChanged && !editorSaveBtn.disabled && !window.confirm("保存していない変更を破棄しますか？")) return;
    closeEditor();
  }

  function closeEditor() {
    editorBackdrop.classList.add("hidden");
    releaseEditorQuestionPreviews();
    editorTemplateId = null;
    editorQuestions = [];
    editorOriginalImagePaths = [];
    editorReturnButton?.focus?.({ preventScroll: true });
    editorReturnButton = null;
  }

  function setEditorSaving(saving) {
    editorSaveBtn.disabled = saving;
    editorTitle.disabled = saving;
    questionEditorList.inert = saving;
    addQuestionButtons.forEach((button) => { button.disabled = saving; });
  }

  function renderQuestionEditor() {
    questionEditorList.innerHTML = "";
    questionCount.textContent = `${editorQuestions.length} / 30問`;
    editorQuestions.forEach((question, index) => {
      const card = document.createElement("article");
      card.className = "form-question-editor-card";
      card.dataset.questionId = question.localId;

      const head = document.createElement("div");
      head.className = "form-question-editor-head";
      const number = document.createElement("strong");
      number.textContent = `問題 ${index + 1}`;
      const actions = document.createElement("div");
      actions.className = "form-question-editor-actions";
      [["arrow_upward", "up", "上へ"], ["arrow_downward", "down", "下へ"], ["delete", "remove", "削除"]]
        .forEach(([iconName, actionName, label]) => {
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.questionAction = actionName;
          button.title = label;
          button.setAttribute("aria-label", `${index + 1}問目を${label}`);
          button.disabled = (actionName === "up" && index === 0)
            || (actionName === "down" && index === editorQuestions.length - 1)
            || (actionName === "remove" && editorQuestions.length === 1);
          const icon = document.createElement("span");
          icon.className = "material-symbols-rounded";
          icon.textContent = iconName;
          button.appendChild(icon);
          actions.appendChild(button);
        });

      const fields = document.createElement("div");
      fields.className = "form-question-fields";
      const promptLabel = document.createElement("label");
      promptLabel.className = "form-field";
      const promptTitle = document.createElement("span");
      promptTitle.textContent = "問題文";
      const prompt = document.createElement("textarea");
      prompt.maxLength = 1000;
      prompt.value = question.prompt;
      prompt.placeholder = "生徒に尋ねる内容を入力";
      prompt.dataset.questionField = "prompt";
      promptLabel.append(promptTitle, prompt);

      const typeLabel = document.createElement("label");
      typeLabel.className = "form-field";
      const typeTitle = document.createElement("span");
      typeTitle.textContent = "回答形式";
      const type = document.createElement("select");
      type.dataset.questionField = "questionType";
      Object.entries(QUESTION_LABELS).forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.selected = question.questionType === value;
        type.appendChild(option);
      });
      typeLabel.append(typeTitle, type);
      fields.append(promptLabel, typeLabel);

      const requiredLabel = document.createElement("label");
      requiredLabel.className = "form-required-check";
      const required = document.createElement("input");
      required.type = "checkbox";
      required.checked = question.required;
      required.dataset.questionField = "required";
      requiredLabel.append(required, document.createTextNode("必須回答"));

      head.append(number, requiredLabel, actions);
      card.append(head, fields);
      if (question.questionType !== "text") {
        card.appendChild(buildOptionsEditor(question));
      }
      card.appendChild(buildQuestionImageEditor(question, index));
      questionEditorList.appendChild(card);
    });
    replaceMaterialIcons(questionEditorList);
  }

  function buildOptionsEditor(question) {
    const editor = document.createElement("div");
    editor.className = "form-options-editor";
    question.options.forEach((option, index) => {
      const row = document.createElement("div");
      row.className = "form-option-row";
      row.dataset.optionId = option.id;
      const marker = document.createElement("span");
      marker.className = "form-option-marker material-symbols-rounded";
      marker.textContent = question.questionType === "single_choice"
        ? "radio_button_unchecked"
        : "check_box_outline_blank";
      const input = document.createElement("input");
      input.type = "text";
      input.maxLength = 300;
      input.value = option.label;
      input.placeholder = `選択肢${index + 1}`;
      input.setAttribute("aria-label", input.placeholder);
      input.dataset.optionField = "label";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "form-option-remove";
      remove.dataset.optionAction = "remove";
      remove.disabled = question.options.length <= 2;
      remove.title = "選択肢を削除";
      remove.setAttribute("aria-label", `${index + 1}番目の選択肢を削除`);
      const icon = document.createElement("span");
      icon.className = "material-symbols-rounded";
      icon.textContent = "close";
      remove.appendChild(icon);
      row.append(marker, input, remove);
      editor.appendChild(row);
    });
    if (question.options.length < 10) {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "form-secondary-btn form-add-option";
      add.dataset.optionAction = "add";
      add.textContent = "選択肢を追加";
      editor.appendChild(add);
    }
    return editor;
  }

  function findEditorQuestion(element) {
    const card = element.closest("[data-question-id]");
    if (!card) return null;
    return editorQuestions.find((question) => question.localId === card.dataset.questionId) || null;
  }

  function validateEditor() {
    function invalid(field, message) {
      field?.setAttribute("aria-invalid", "true");
      field?.setAttribute("aria-describedby", "formEditorStatus");
      field?.focus();
      throw new Error(message);
    }
    const title = editorTitle.value.trim();
    if (!title) invalid(editorTitle, "フォーム名を入力してください。");
    if (!editorQuestions.length) throw new Error("問題を1問以上追加してください。");
    editorQuestions.forEach((question, index) => {
      if (question.imageRequest) throw new Error("画像の確認が終わるまでお待ちください。");
      const card = questionEditorList.children[index];
      if (!question.prompt.trim()) invalid(card.querySelector("textarea"), `${index + 1}問目の問題文を入力してください。`);
      if (question.questionType !== "text") {
        if (question.options.length < 2) throw new Error(`${index + 1}問目には選択肢が2つ以上必要です。`);
        const blank = question.options.findIndex(option => !option.label.trim());
        if (blank >= 0) {
          invalid(card.querySelectorAll("[data-option-field]")[blank], `${index + 1}問目の空の選択肢を入力してください。`);
        }
      }
    });
    return title;
  }

  async function saveEditor() {
    if (editorSaveBtn.disabled) return;
    // Opening/closing the editor replaces the question list. A pending upload
    // must never use the ID, questions or images of a later editor session.
    const session = editorQuestions;
    const save = {
      id: editorTemplateId,
      questions: session.map((question) => ({
        ...question,
        options: question.options.map((option) => ({ ...option })),
      })),
      editorOriginalImagePaths,
    };
    const uploadedPaths = [];
    let saveAttempted = false;
    try {
      const title = validateEditor();
      setEditorSaving(true);
      const imagesToUpload = save.questions.filter((question) => question.imageFile);
      for (let index = 0; index < imagesToUpload.length; index += 1) {
        const question = imagesToUpload[index];
        setEditorStatus(`画像をアップロードしています…（${index + 1}/${imagesToUpload.length}）`);
        const uploaded = await formApi.uploadQuestionImage(question.imageFile, {
          width: question.imageWidth,
          height: question.imageHeight,
        });
        uploadedPaths.push(uploaded.imagePath);
        if (editorQuestions !== session) throw new Error("フォームの編集を終了しました。");
        question.imagePath = uploaded.imagePath;
        question.imageMimeType = uploaded.imageMimeType;
        question.imageWidth = uploaded.imageWidth;
        question.imageHeight = uploaded.imageHeight;
      }
      setEditorStatus("保存中…");
      saveAttempted = true;
      await formApi.saveTemplate({ id: save.id, title, questions: save.questions });
      const retainedPaths = new Set(save.questions.map((question) => question.imagePath).filter(Boolean));
      const supersededPaths = save.editorOriginalImagePaths.filter((path) => !retainedPaths.has(path));
      if (supersededPaths.length) {
        void formApi.requestQuestionImageCleanup(supersededPaths, "form_template_update").catch((cleanupError) => {
          console.warn("Failed to queue replaced form images for cleanup", cleanupError);
        });
      }
      const sameSession = editorQuestions === session;
      if (sameSession) {
        closeEditor();
        templateSearch.value = "";
        selectTab("templates", { refresh: false });
        templateList.parentElement.scrollTop = 0;
      }
      try {
        await refreshTemplates();
        if (sameSession) setStatus("フォームを保存しました。");
      } catch (refreshError) {
        console.error("Form template saved but list refresh failed", refreshError);
        if (sameSession) setStatus("フォームは保存されましたが、一覧を更新できませんでした。再読み込みしてください。", true);
      }
    } catch (error) {
      if (uploadedPaths.length) {
        try {
          if (saveAttempted) {
            await formApi.requestQuestionImageCleanup(uploadedPaths, "form_template_save_uncertain");
          } else {
            await formApi.removeQuestionImages(uploadedPaths);
          }
        } catch (cleanupError) {
          console.warn("Failed to clean up unsaved form images", cleanupError);
        }
      }
      if (editorQuestions !== session) return;
      console.error("Failed to save form template", error);
      setEditorStatus(saveAttempted
        ? "保存結果を確認できませんでした。画像は保持しています。再読み込みして確認してください。"
        : error?.message || "フォームを保存できませんでした。", true);
    } finally {
      if (editorQuestions === session) setEditorSaving(false);
    }
  }

  async function startTemplateRun(template) {
    if (startingRun) return;
    const classCode = getClassCode?.();
    if (!classCode) {
      setStatus("先にクラスへ参加してください。", true);
      return;
    }
    try {
      startingRun = true;
      syncStartButtons();
      setStatus("フォームを配信しています…");
      const runId = await formApi.startRun(template.id, classCode);
      activeRunRefreshToken += 1;
      activeRun = await formApi.getRun(runId);
      activeResponses = [];
      liveStudentNamesVisible = false;
      presentedStudentNamesVisible = false;
      liveResultView = "aggregate";
      presentedResultView = "aggregate";
      liveTableColumnWidths = {};
      presentedTableColumnWidths = {};
      activeRoster = await formApi.getRoster(classCode);
      subscribeToActiveResponses();
      renderLiveResults();
      await socket?.emit("teacher-form-opened", {
        classCode,
        runId,
        title: activeRun?.title || template.title,
      });
      selectTab("live");
      setStatus("生徒にフォームを配信しました。");
    } catch (error) {
      console.error("Failed to start form run", error);
      const message = /duplicate|form_runs_one_open/i.test(String(error?.message || ""))
        ? "このクラスでは別のフォームが回答受付中です。先に受付を終了してください。"
        : error?.message || "フォームを配信できませんでした。";
      setStatus(message, true);
    } finally {
      startingRun = false;
      syncStartButtons();
    }
  }

  async function closeActiveRun() {
    if (!activeRun) return;
    if (!window.confirm(`「${activeRun.title}」の回答受付を終了しますか？`)) return;
    try {
      closeRunBtn.disabled = true;
      setStatus("回答受付を終了しています…");
      const classCode = getClassCode?.();
      const runId = activeRun.id;
      activeRunRefreshToken += 1;
      await formApi.closeRun(runId);
      await socket?.emit("teacher-form-closed", { classCode, runId });
      stopResponseSubscription();
      activeRun = null;
      activeResponses = [];
      activeRoster = [];
      liveStudentNamesVisible = false;
      presentedStudentNamesVisible = false;
      liveResultView = "aggregate";
      presentedResultView = "aggregate";
      liveTableColumnWidths = {};
      presentedTableColumnWidths = {};
      renderLiveResults();
      await refreshHistory();
      setStatus("回答受付を終了し、結果を履歴に保存しました。");
    } catch (error) {
      console.error("Failed to close form run", error);
      setStatus(error?.message || "回答受付を終了できませんでした。", true);
    } finally {
      closeRunBtn.disabled = false;
    }
  }

  async function deleteTemplate(template) {
    if (!window.confirm(`保存済みフォーム「${template.title}」を削除しますか？\n過去の実施結果は削除されません。`)) return;
    try {
      setStatus("フォームを削除しています…");
      const imagePaths = template.questions
        .map((question) => question.image_path || question.imagePath)
        .filter(Boolean);
      await formApi.deleteTemplate(template.id, imagePaths);
      await refreshTemplates();
      setStatus("保存済みフォームを削除しました。");
    } catch (error) {
      console.error("Failed to delete form template", error);
      setStatus(error?.message || "フォームを削除できませんでした。", true);
    }
  }

  async function deleteRunHistory(run, button) {
    const activeWarning = run.status === "open"
      ? "\n現在の回答受付も終了し、生徒は回答できなくなります。"
      : "";
    if (!window.confirm(
      `フォーム履歴「${run.title}」を完全に削除しますか？${activeWarning}\n生徒の回答履歴・設問データと、ほかで使われていない画像も削除されます。この操作は元に戻せません。`
    )) return;

    try {
      button.disabled = true;
      setStatus("フォーム履歴と関連データを削除しています…");
      await formApi.deleteRunHistory(run.id);
      const classCode = getClassCode?.();
      if (activeRun?.id === run.id) {
        activeRunRefreshToken += 1;
        stopResponseSubscription();
        activeRun = null;
        activeResponses = [];
        activeRoster = [];
        liveStudentNamesVisible = false;
        presentedStudentNamesVisible = false;
        liveResultView = "aggregate";
        presentedResultView = "aggregate";
        liveTableColumnWidths = {};
        presentedTableColumnWidths = {};
        resultsBackdrop?.classList.add("hidden");
        renderLiveResults();
      }
      history = history.filter((item) => item.id !== run.id);
      renderHistory();
      setStatus("フォーム履歴を削除しました。生徒側の履歴にも反映されます。");
      try {
        await socket?.emit("teacher-history-deleted", {
          classCode,
          historyKind: "form",
          historyId: run.id,
        });
      } catch (notificationError) {
        console.warn("Form deletion notification could not be broadcast", notificationError);
      }
    } catch (error) {
      console.error("Failed to delete form history", error);
      setStatus(error?.message || "フォーム履歴を削除できませんでした。", true);
      button.disabled = false;
    }
  }

  function hideHistoryResult(restoreFocus = false) {
    historyRequest++;
    if (loadingHistoryResult) {
      loadingHistoryResult = false;
      setStatus("");
    }
    historyResultState = null;
    historyDetail.innerHTML = "";
    historyDetail.classList.add("hidden");
    historyBackBtn.classList.add("hidden");
    historyBrowser.classList.remove("hidden");
    if (historyReturnButton) {
      historyView.scrollTop = historyScroll;
      if (restoreFocus) historyReturnButton.focus({ preventScroll: true });
      historyReturnButton = null;
    }
  }

  async function showHistoryRun(runId, button) {
    const request = ++historyRequest;
    const classCode = getClassCode?.();
    const isCurrent = () => request === historyRequest && classCode === getClassCode?.() && currentTab === "history";
    try {
      loadingHistoryResult = true;
      setStatus("結果を読み込んでいます…");
      statusEl.classList.add("loading-inline");
      const [run, responses, roster] = await Promise.all([
        formApi.getRun(runId),
        formApi.getResponses(runId),
        formApi.getRoster(classCode),
      ]);
      if (!isCurrent()) return;
      historyScroll = historyView.scrollTop;
      historyReturnButton = button;
      historyResultState = {
        run,
        responses,
        roster,
        studentNamesVisible: false,
        viewMode: "aggregate",
        columnWidths: {},
      };
      renderHistoryResult();
      historyBrowser.classList.add("hidden");
      historyBackBtn.classList.remove("hidden");
      historyDetail.classList.remove("hidden");
      historyView.scrollTop = 0;
      historyBackBtn.focus({ preventScroll: true });
      setStatus("");
    } catch (error) {
      if (!isCurrent()) return;
      console.error("Failed to show form history", error);
      setStatus(error?.message || "実施結果を読み込めませんでした。", true);
    } finally {
      if (request === historyRequest) loadingHistoryResult = false;
    }
  }

  function renderHistoryResult() {
    if (!historyResultState || !historyDetail) return;
    const { run, responses, roster, studentNamesVisible, viewMode, columnWidths } = historyResultState;
    const focusedControl = Array.from(historyDetail.querySelectorAll("button")).indexOf(document.activeElement);
    historyDetail.innerHTML = "";
    const summary = document.createElement("div");
    summary.className = "form-live-summary";
    const text = document.createElement("div");
    const kicker = document.createElement("p");
    kicker.className = "form-panel-kicker";
    kicker.textContent = `${formatDate(run.started_at)}　${getRespondentCount(responses)}人が回答`;
    const title = document.createElement("h4");
    title.textContent = run.title;
    text.append(kicker, title);
    const toolbar = document.createElement("div");
    toolbar.className = "form-result-toolbar";
    toolbar.appendChild(createResultViewSwitch(viewMode, (nextView) => {
      historyResultState.viewMode = nextView;
      renderHistoryResult();
    }));
    const exportExcel = document.createElement("button");
    exportExcel.type = "button";
    exportExcel.className = "form-compact-action";
    exportExcel.textContent = "Excel出力";
    exportExcel.addEventListener("click", () => {
      void exportResponses(exportExcel, studentNamesVisible, historyResultState);
    });
    const toggle = createStudentNamesToggle(studentNamesVisible, () => {
      historyResultState.studentNamesVisible = !historyResultState.studentNamesVisible;
      renderHistoryResult();
    });
    toolbar.append(exportExcel, toggle);
    summary.append(text);
    const content = document.createElement("div");
    content.className = "form-live-results";
    renderResultContent(content, run, responses, roster, {
      viewMode,
      showStudentNames: studentNamesVisible,
      columnWidths,
      onColumnWidthChange: (key, width) => { historyResultState.columnWidths[key] = width; },
    });
    historyDetail.append(summary, toolbar, content);
    if (focusedControl >= 0) toolbar.querySelectorAll("button")[focusedControl]?.focus({ preventScroll: true });
  }

  toggleBtn.addEventListener("click", () => setPanelOpen(panel.classList.contains("collapsed")));
  closeBtn?.addEventListener("click", () => setPanelOpen(false));
  tabButtons.forEach((button) => button.addEventListener("click", () => selectTab(button.dataset.formTab)));
  liveOpenTemplatesBtn?.addEventListener("click", () => {
    templateSearch.value = "";
    selectTab("templates");
    templateList.parentElement.scrollTop = 0;
    if (!templates.length && excelTools.classList.contains("hidden")) excelBtn.click();
  });
  activeNotice.addEventListener("click", () => selectTab("live"));
  createBtn?.addEventListener("click", () => openEditor());
  templateSearch.addEventListener("input", renderTemplates);
  historySearch.addEventListener("input", () => renderHistory());
  historyBackBtn.addEventListener("click", () => hideHistoryResult(true));
  excelBtn.addEventListener("click", () => {
    const open = excelTools.classList.contains("hidden");
    excelTools.classList.toggle("hidden", !open);
    excelBtn.setAttribute("aria-expanded", String(open));
  });
  questionImportFile?.addEventListener("change", () => {
    const file = questionImportFile.files?.[0];
    if (file) void importQuestionsFromExcel(file);
  });
  closeRunBtn?.addEventListener("click", () => void closeActiveRun());
  editorCloseBtn?.addEventListener("click", dismissEditor);
  editorCancelBtn?.addEventListener("click", dismissEditor);
  editorExportBtn?.addEventListener("click", exportEditorToExcel);
  editorSaveBtn?.addEventListener("click", () => void saveEditor());
  function closeResults() {
    resultsBackdrop.classList.add("hidden");
    presentResultsBtn.focus();
  }
  resultsCloseBtn?.addEventListener("click", closeResults);
  liveStudentNamesToggle?.addEventListener("click", () => {
    liveStudentNamesVisible = !liveStudentNamesVisible;
    renderLiveResults();
  });
  liveAggregateViewBtn?.addEventListener("click", () => {
    liveResultView = "aggregate";
    renderLiveResults();
  });
  liveTableViewBtn?.addEventListener("click", () => {
    liveResultView = "table";
    renderLiveResults();
  });
  liveExportBtn?.addEventListener("click", () => {
    void exportResponses(liveExportBtn, liveStudentNamesVisible);
  });
  presentedStudentNamesToggle?.addEventListener("click", () => {
    presentedStudentNamesVisible = !presentedStudentNamesVisible;
    renderPresentedResults();
  });
  presentedAggregateViewBtn?.addEventListener("click", () => {
    presentedResultView = "aggregate";
    renderPresentedResults();
  });
  presentedTableViewBtn?.addEventListener("click", () => {
    presentedResultView = "table";
    renderPresentedResults();
  });
  presentedExportBtn?.addEventListener("click", () => {
    void exportResponses(presentedExportBtn, presentedStudentNamesVisible);
  });
  presentResultsBtn?.addEventListener("click", () => {
    if (!activeRun) return;
    resultsHeading.textContent = activeRun.title;
    presentedStudentNamesVisible = false;
    presentedResultView = "aggregate";
    presentedTableColumnWidths = {};
    renderPresentedResults();
    resultsBackdrop.classList.remove("hidden");
    presentedResults.scrollTop = 0;
    resultsCloseBtn.focus();
  });

  editorBackdrop.addEventListener("input", event => {
    editorChanged = true;
    if (event.target.hasAttribute("aria-invalid")) {
      event.target.removeAttribute("aria-invalid");
      event.target.removeAttribute("aria-describedby");
      setEditorStatus("");
    }
  });
  editorBackdrop?.addEventListener("click", (event) => {
    if (event.target === editorBackdrop) dismissEditor();
    if (event.target.closest("[data-image-action], [data-option-action], [data-question-action]")) editorChanged = true;
  });
  resultsBackdrop?.addEventListener("click", (event) => {
    if (event.target === resultsBackdrop) closeResults();
  });

  addQuestionButtons.forEach((button) => {
    button.addEventListener("click", () => {
      if (editorQuestions.length >= 30) {
        setEditorStatus("1つのフォームに追加できる問題は30問までです。", true);
        return;
      }
      editorQuestions.push(newQuestion(button.dataset.addFormQuestion));
      editorChanged = true;
      renderQuestionEditor();
      questionEditorList.lastElementChild.querySelector("textarea").focus();
    });
  });

  questionEditorList?.addEventListener("input", (event) => {
    const question = findEditorQuestion(event.target);
    if (!question) return;
    if (event.target.dataset.questionField === "prompt") question.prompt = event.target.value;
    if (event.target.dataset.optionField === "label") {
      const row = event.target.closest("[data-option-id]");
      const option = question.options.find((item) => item.id === row?.dataset.optionId);
      if (option) option.label = event.target.value;
    }
  });

  questionEditorList?.addEventListener("change", (event) => {
    const question = findEditorQuestion(event.target);
    if (!question) return;
    if (event.target.dataset.questionField === "image") {
      const file = event.target.files?.[0];
      if (file) void setEditorQuestionImage(question, file);
      return;
    }
    if (event.target.dataset.questionField === "required") question.required = event.target.checked;
    if (event.target.dataset.questionField === "questionType") {
      question.questionType = event.target.value;
      if (question.questionType === "text") {
        // A temporary switch to free text should not erase choices during editing.
        question.previousOptions = question.options;
        question.options = [];
      } else if (question.previousOptions?.length) {
        question.options = question.previousOptions;
        delete question.previousOptions;
      } else if (question.options.length < 2) {
        question.options = [
          { id: localId("option"), label: "選択肢1" },
          { id: localId("option"), label: "選択肢2" },
        ];
      }
      renderQuestionEditor();
      questionEditorList.children[editorQuestions.indexOf(question)].querySelector("select").focus();
    }
  });

  questionEditorList?.addEventListener("click", (event) => {
    const question = findEditorQuestion(event.target);
    if (!question) return;
    const imageAction = event.target.closest("[data-image-action]")?.dataset.imageAction;
    if (imageAction === "remove") {
      delete question.imageRequest;
      releaseOwnedQuestionPreview(question);
      question.imagePath = "";
      question.imageMimeType = "";
      question.imageWidth = 0;
      question.imageHeight = 0;
      question.imageFile = null;
      setEditorStatus("設問画像を削除しました。保存すると反映されます。");
      renderQuestionEditor();
      return;
    }
    const questionAction = event.target.closest("[data-question-action]")?.dataset.questionAction;
    const index = editorQuestions.indexOf(question);
    if (questionAction === "up" && index > 0) {
      [editorQuestions[index - 1], editorQuestions[index]] = [editorQuestions[index], editorQuestions[index - 1]];
      renderQuestionEditor();
    }
    if (questionAction === "down" && index < editorQuestions.length - 1) {
      [editorQuestions[index + 1], editorQuestions[index]] = [editorQuestions[index], editorQuestions[index + 1]];
      renderQuestionEditor();
    }
    if (questionAction === "remove" && editorQuestions.length > 1) {
      releaseOwnedQuestionPreview(question);
      editorQuestions.splice(index, 1);
      renderQuestionEditor();
    }

    const optionAction = event.target.closest("[data-option-action]")?.dataset.optionAction;
    if (optionAction === "add" && question.options.length < 10) {
      question.options.push({ id: localId("option"), label: `選択肢${question.options.length + 1}` });
      renderQuestionEditor();
      const inputs = questionEditorList.children[index].querySelectorAll("[data-option-field]");
      inputs[inputs.length - 1].select();
    }
    if (optionAction === "remove" && question.options.length > 2) {
      const row = event.target.closest("[data-option-id]");
      const optionIndex = question.options.findIndex((item) => item.id === row?.dataset.optionId);
      if (optionIndex >= 0) question.options.splice(optionIndex, 1);
      renderQuestionEditor();
    }
  });

  document.addEventListener("keydown", (event) => {
    const dialog = !editorBackdrop.classList.contains("hidden") ? editorBackdrop
      : !resultsBackdrop.classList.contains("hidden") ? resultsBackdrop : null;
    // Keep form keystrokes out of the whiteboard's window-level shortcuts.
    if (dialog || panel.contains(event.target)) event.stopPropagation();
    if (dialog && event.key === "Tab") {
      const controls = Array.from(dialog.querySelectorAll(
        "button:enabled, input:enabled, select:enabled, textarea:enabled, [tabindex='0']"
      )).filter(el => el.getClientRects().length && !el.closest("[inert]"));
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!dialog.contains(event.target) || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
      return;
    }
    if (event.key !== "Escape" || event.isComposing) return;
    if (dialog === resultsBackdrop) closeResults();
    else if (dialog === editorBackdrop) dismissEditor();
    else if (event.target.type === "search" && event.target.value) return;
    else if (historyResultState && !panel.classList.contains("collapsed")) hideHistoryResult(true);
    else if (!panel.classList.contains("collapsed")) setPanelOpen(false);
  });

  void refreshTemplates().catch((error) => {
    console.error("Failed to initialize forms", error);
    setStatus(error?.message || "フォーム機能を初期化できませんでした。", true);
  });

  return {
    refreshForClass,
    closePanel: () => setPanelOpen(false),
  };
}
