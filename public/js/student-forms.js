import { formApi } from "./form-api.js?v=forms-20260830&form-history=20260831&form-images=20260901&history-delete=20260904&auth-singleton=20260904&auth-load=20260905&media-upload=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&individual-boards=20261221&classroom-ui=20261221&library=20261222-accounts1";

const QUESTION_LABELS = { text: "自由記述", single_choice: "1つ選択", multiple_choice: "複数選択可" };

function formatDate(value) {
  if (!value) return "";
  return new Date(value).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function createEmptyState(message, loading = false) {
  const empty = document.createElement("div");
  empty.className = "student-form-history-empty";
  if (loading) empty.classList.add("loading-inline");
  empty.setAttribute("role", "status");
  empty.textContent = message;
  return empty;
}

export function initStudentForms({ socket, getClassCode, onOpen } = {}) {
  const chip = document.getElementById("studentFormChip");
  const liveDot = document.getElementById("studentFormLiveDot");
  const backdrop = document.getElementById("studentFormBackdrop");
  const kicker = document.getElementById("studentFormKicker");
  const title = document.getElementById("studentFormTitle");
  const minimizeBtn = document.getElementById("studentFormMinimizeBtn");
  const activeTab = document.getElementById("studentFormActiveTab");
  const historyTab = document.getElementById("studentFormHistoryTab");
  const activeView = document.getElementById("studentFormActiveView");
  const historyView = document.getElementById("studentFormHistoryView");
  const progress = document.getElementById("studentFormProgress");
  const progressFill = document.getElementById("studentFormProgressFill");
  const jumpBtn = document.getElementById("studentFormJump");
  const remaining = document.getElementById("studentFormRemaining");
  const questionsEl = document.getElementById("studentFormQuestions");
  const statusEl = document.getElementById("studentFormStatus");
  const hint = document.getElementById("studentFormHint");
  const doneBtn = document.getElementById("studentFormDoneBtn");
  const sendAllBtn = document.getElementById("studentFormSendAll");
  const historyTools = document.getElementById("studentFormHistoryTools");
  const historySearch = document.getElementById("studentFormSearch");
  const historyCount = document.getElementById("studentFormHistoryCount");
  const historyList = document.getElementById("studentFormHistoryList");
  const historyDetail = document.getElementById("studentFormHistoryDetail");
  const imageBackdrop = document.getElementById("studentFormImageBackdrop");
  const imageDialogTitle = document.getElementById("studentFormImageTitle");
  const imageFull = document.getElementById("studentFormImageFull");
  const imageCloseBtn = document.getElementById("studentFormImageCloseBtn");

  if (!chip || !backdrop || !formApi.enabled) return { refreshActiveRun: async () => {} };

  let activeRun = null;
  let historyRuns = [];
  let historyLoading = null;
  let historyError = false;
  const answerFields = new Map();
  let minimized = false;
  let currentView = "active";
  let selectedHistoryRunId = "";
  let historyRequest = 0;
  let refreshToken = 0;
  let batch = null;
  let imageOpener = null;
  let historyScroll = 0;
  let resetQuestionScroll = false;

  function setStatus(message = "", isError = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle("is-error", !!isError);
  }

  function updateChip() {
    const hasForms = !!activeRun || historyRuns.length > 0 || historyError;
    chip.classList.toggle("hidden", !hasForms);
    liveDot?.classList.toggle("hidden", !activeRun);
    activeTab.disabled = !activeRun;
    activeTab.parentElement?.classList.toggle("hidden", !activeRun);
    chip.title = activeRun ? "回答中のフォームがあります" : "これまでのフォーム";
    chip.setAttribute("aria-label", activeRun ? "回答中のフォームを開く" : "これまでのフォームを開く");
  }

  function selectView(viewName) {
    currentView = viewName === "history" ? "history" : "active";
    activeTab?.classList.toggle("active", currentView === "active");
    activeTab?.setAttribute("aria-pressed", String(currentView === "active"));
    historyTab?.classList.toggle("active", currentView === "history");
    historyTab?.setAttribute("aria-pressed", String(currentView === "history"));
    activeView?.classList.toggle("hidden", currentView !== "active");
    historyView?.classList.toggle("hidden", currentView !== "history");
    if (currentView === "active") {
      historyRequest++;
      selectedHistoryRunId = "";
      kicker.textContent = "回答受付中";
      title.textContent = activeRun?.title || "回答中のフォーム";
      if (resetQuestionScroll && !backdrop.classList.contains("hidden")) {
        questionsEl.scrollTop = 0;
        resetQuestionScroll = false;
      }
    } else {
      kicker.textContent = "フォーム";
      title.textContent = "回答履歴";
      renderHistoryList();
    }
  }

  function setVisible(visible) {
    backdrop.classList.toggle("hidden", !visible);
    chip.setAttribute("aria-expanded", String(visible));
    minimized = !visible;
    if (!visible) {
      closeQuestionImageViewer();
      chip.focus?.({ preventScroll: true });
    }
    if (visible) {
      fitToKeyboard();
      onOpen?.();
      if (!activeRun && currentView === "active") selectView("history");
      else selectView(currentView);
      title.focus?.({ preventScroll: true });
    }
  }

  // Mobile keyboards can reduce the visible viewport without resizing the page.
  function fitToKeyboard() {
    const viewport = window.visualViewport;
    if (!viewport || backdrop.classList.contains("hidden")) return;
    const reduced = viewport.scale === 1 && viewport.height < window.innerHeight - 80;
    backdrop.style.top = reduced ? `${viewport.offsetTop}px` : "";
    backdrop.style.height = reduced ? `${viewport.height}px` : "";
  }
  window.visualViewport?.addEventListener("resize", fitToKeyboard);
  window.visualViewport?.addEventListener("scroll", fitToKeyboard);

  function closeQuestionImageViewer() {
    imageBackdrop?.classList.add("hidden");
    if (imageFull) imageFull.removeAttribute("src");
    imageOpener?.focus({ preventScroll: true });
    imageOpener = null;
  }

  function openQuestionImageViewer(question, imageUrl, opener) {
    if (!imageBackdrop || !imageFull || !imageUrl) return;
    imageOpener = opener;
    imageDialogTitle.textContent = question.prompt || "設問画像";
    imageFull.src = imageUrl;
    imageFull.alt = `${question.prompt || "設問"}の拡大画像`;
    imageBackdrop.classList.remove("hidden");
    requestAnimationFrame(() => imageCloseBtn?.focus());
  }

  function appendQuestionImage(card, question) {
    const imagePath = String(question.image_path || question.imagePath || "").trim();
    if (!imagePath) return;
    const figure = document.createElement("figure");
    figure.className = "student-form-question-image";
    const loading = document.createElement("div");
    loading.className = "student-form-question-image-status";
    loading.textContent = "画像を読み込んでいます…";
    const image = document.createElement("img");
    image.alt = `${question.prompt || "設問"}の画像`;
    image.hidden = true;
    const expand = document.createElement("button");
    expand.type = "button";
    expand.className = "form-secondary-btn student-form-image-expand";
    expand.textContent = "画像を拡大表示";
    expand.disabled = true;
    figure.append(loading, image, expand);
    card.appendChild(figure);
    void formApi.getQuestionImageUrl(imagePath).then((url) => {
      if (!figure.isConnected || String(question.image_path || question.imagePath || "").trim() !== imagePath) return;
      image.src = url;
      image.hidden = false;
      loading.remove();
      expand.disabled = false;
      const open = () => openQuestionImageViewer(question, url, expand);
      expand.addEventListener("click", open);
      image.addEventListener("click", open);
    }).catch((error) => {
      console.error("Failed to load student form image", error);
      loading.textContent = "設問画像を読み込めませんでした。";
      loading.classList.add("is-error");
    });
  }

  function clearActiveRun({ switchToHistory = false } = {}) {
    refreshToken += 1;
    batch = null;
    closeQuestionImageViewer();
    activeRun = null;
    answerFields.clear();
    questionsEl.innerHTML = "";
    progress.textContent = "現在、回答受付中のフォームはありません。";
    setStatus("");
    if (switchToHistory) selectView("history");
    updateChip();
  }

  function needsSubmission(field) {
    return !field.saved || field.dirty || field.sending;
  }

  function canSubmit(field) {
    return field.dirty && !field.sending && (field.textarea
      ? !!field.textarea.value.trim() : field.choices.some(input => input.checked));
  }

  function goToQuestion(field) {
    if (!field) return;
    field.card.focus({ preventScroll: true });
    field.card.scrollIntoView({ block: "start" });
  }

  function updateProgress() {
    const fields = [...answerFields.values()];
    const pending = fields.filter(needsSubmission);
    const required = pending.filter(field => field.question.required);
    const sent = fields.length - pending.length;
    const ready = fields.filter(canSubmit);
    const sending = !!batch || fields.some(field => field.sending);
    const complete = !sending && !required.length && !fields.some(field => field.dirty);
    const summary = `${sent} / ${fields.length}問を送信済み`;
    if (progress.textContent !== summary) progress.textContent = summary;
    progressFill.style.width = `${100 * sent / Math.max(1, fields.length)}%`;
    remaining.textContent = required.length ? `必須 あと${required.length}問`
      : pending.length ? `任意 あと${pending.length}問` : "すべて送信済み";
    jumpBtn.disabled = !pending.length;
    jumpBtn.setAttribute("aria-label", pending.length ? `${remaining.textContent}。未送信の問題へ移動` : remaining.textContent);

    doneBtn.textContent = complete ? (sent ? "回答完了" : "閉じる") : "あとで続ける";
    doneBtn.classList.toggle("form-primary-btn", complete);
    doneBtn.classList.toggle("form-secondary-btn", !complete);
    sendAllBtn.classList.toggle("hidden", !batch && (!ready.length || fields.length < 2));
    sendAllBtn.disabled = sending;
    sendAllBtn.textContent = batch ? `送信中… ${batch.index} / ${batch.total}`
      : ready.length === 1 ? `Q${fields.indexOf(ready[0]) + 1}を${ready[0].error ? "再送信" : "送信"}`
      : `${ready.length}問まとめて送信`;
    if (sending) hint.textContent = "回答を送信しています…";
    else if (complete && !sent) hint.textContent = "すべて任意の問題です。";
    else if (complete) hint.textContent = pending.length ? "回答を送信しました。残りは任意です。" : "すべての回答を送信しました。";
    else if (fields.some(field => field.dirty && !canSubmit(field))) hint.textContent = "空欄は送信できません。入力するか、元に戻してください。";
    else if (ready.length) hint.textContent = "未送信の内容は再読み込みすると消えます。";
    else hint.textContent = fields.length > 1 ? "1問ずつでもまとめても送れます。" : "回答を入力して送信してください。";
  }

  function readAnswer({ textarea, choices }) {
    return {
      answerText: textarea ? textarea.value.trim() : null,
      selectedOptionIds: choices.filter((input) => input.checked).map((input) => input.value),
    };
  }

  function hasChanges(field) {
    const { answerText, selectedOptionIds } = readAnswer(field);
    if (field.textarea) return answerText !== (field.saved?.answer_text || "");
    const selected = field.saved?.selected_option_ids || [];
    return selected.length !== selectedOptionIds.length || selectedOptionIds.some((id) => !selected.includes(id));
  }

  function updateAnswerState(field) {
    field.dirty = hasChanges(field);
    const answered = !needsSubmission(field);
    field.card.classList.toggle("is-answered", answered);
    field.card.classList.toggle("is-dirty", field.dirty);
    field.card.classList.toggle("is-sending", !!field.sending);
    field.card.classList.toggle("is-error", !!field.error);
    const state = field.sending ? "送信中…"
      : field.error ? "送信できませんでした"
      : field.dirty ? (field.saved ? "変更は未送信" : "未送信")
      : field.saved ? "送信済み" : "未回答";
    if (field.savedLabel.textContent !== state) field.savedLabel.textContent = state;
    field.submit.textContent = field.error ? "再送信" : field.saved ? "回答を更新" : "この回答を送信";
    field.submit.disabled = !!batch || !canSubmit(field);
    field.submit.classList.toggle("hidden", answered);
    field.restore.classList.toggle("hidden", !field.saved || !field.dirty || !!field.sending);
    if (field.counter) field.counter.textContent = `${field.textarea.value.length} / 5000`;
  }

  function restoreAnswer(field) {
    if (field.textarea) field.textarea.value = field.saved?.answer_text || "";
    const selected = field.saved?.selected_option_ids || [];
    field.choices.forEach(input => { input.checked = selected.includes(input.value); });
    field.error = false;
  }

  // Run questions are immutable. Keep their controls (and cursor positions)
  // when reconnecting, and only replace answers that have no local edits.
  function syncResponses(responses, previous) {
    const fetched = new Map(responses.map((response) => [response.run_question_id, response]));
    for (const [id, field] of answerFields) {
      if (field.sending || field.saved !== previous.get(id)) continue;
      const preserveInput = hasChanges(field);
      field.saved = fetched.get(id);
      if (!preserveInput && hasChanges(field)) restoreAnswer(field);
      if (!hasChanges(field)) field.error = false;
      updateAnswerState(field);
    }
    updateProgress();
  }

  function questionMeta(question, index) {
    const meta = document.createElement("p");
    meta.className = "student-form-question-meta";
    const number = document.createElement("b");
    number.textContent = `Q${index + 1}`;
    const required = document.createElement("strong");
    required.textContent = question.required ? "必須" : "任意";
    required.classList.toggle("is-required", !!question.required);
    meta.append(number, document.createTextNode(QUESTION_LABELS[question.question_type] || "回答"), required);
    return meta;
  }

  function renderQuestions() {
    batch = null;
    answerFields.clear();
    questionsEl.innerHTML = "";
    resetQuestionScroll = true;
    activeRun.questions.forEach((question, index) => {
      const card = document.createElement("article");
      card.className = "student-form-question";
      card.dataset.runQuestionId = question.id;
      card.tabIndex = -1;
      const heading = document.createElement("h3");
      heading.id = `studentFormPrompt${index}`;
      heading.textContent = question.prompt;
      const meta = questionMeta(question, index);
      meta.id = `studentFormMeta${index}`;
      card.setAttribute("aria-labelledby", `${meta.id} ${heading.id}`);
      card.append(meta, heading);
      appendQuestionImage(card, question);

      let textarea = null;
      let counter = null;
      const choices = [];
      if (question.question_type === "text") {
        textarea = document.createElement("textarea");
        textarea.maxLength = 5000;
        textarea.placeholder = "ここに回答を入力";
        textarea.setAttribute("aria-labelledby", heading.id);
        textarea.setAttribute("aria-describedby", meta.id);
        textarea.dataset.formAnswer = "text";
        counter = document.createElement("small");
        counter.className = "student-form-counter";
        card.append(textarea, counter);
      } else {
        const options = document.createElement("div");
        options.className = "student-form-options";
        options.setAttribute("role", question.question_type === "single_choice" ? "radiogroup" : "group");
        options.setAttribute("aria-labelledby", heading.id);
        options.setAttribute("aria-describedby", meta.id);
        question.options.forEach((option) => {
          const label = document.createElement("label");
          label.className = "student-form-option";
          const input = document.createElement("input");
          input.type = question.question_type === "single_choice" ? "radio" : "checkbox";
          input.name = `form-question-${question.id}`;
          input.value = option.id;
          choices.push(input);
          input.dataset.formAnswer = "choice";
          const text = document.createElement("span");
          text.textContent = option.label;
          label.append(input, text);
          options.appendChild(label);
        });
        card.appendChild(options);
      }

      const actions = document.createElement("div");
      actions.className = "student-form-question-actions";
      const savedLabel = document.createElement("span");
      savedLabel.className = "student-form-saved-label";
      savedLabel.setAttribute("role", "status");
      const submit = document.createElement("button");
      submit.type = "button";
      submit.className = "student-form-submit";
      submit.setAttribute("aria-describedby", heading.id);
      const restore = document.createElement("button");
      restore.type = "button";
      restore.className = "student-form-restore hidden";
      restore.textContent = "元に戻す";
      restore.setAttribute("aria-label", `${index + 1}問目を送信済みの回答に戻す`);
      const field = { question, card, textarea, choices, submit, savedLabel, restore, counter };
      answerFields.set(question.id, field);
      card.addEventListener("input", () => {
        if (field.error) setStatus("");
        field.error = false;
        updateAnswerState(field);
        updateProgress();
      });
      submit.addEventListener("click", () => void submitQuestion(field));
      restore.addEventListener("click", () => {
        restoreAnswer(field);
        setStatus("");
        updateAnswerState(field);
        updateProgress();
        field.card.focus({ preventScroll: true });
      });
      actions.append(savedLabel, submit, restore);
      card.appendChild(actions);
      questionsEl.appendChild(card);
    });
  }

  async function submitQuestion(field) {
    if (!canSubmit(field) || answerFields.get(field.question.id) !== field) return false;
    const { question } = field;
    const { answerText, selectedOptionIds } = readAnswer(field);
    field.sending = true;
    field.error = false;
    updateAnswerState(field);
    updateProgress();
    setStatus("");
    try {
      const response = await formApi.submitResponse({ classCode: getClassCode(), runId: activeRun.id, questionId: question.id, answerText, selectedOptionIds });
      if (answerFields.get(question.id) !== field) return false;
      field.saved = response;
      return true;
    } catch (error) {
      if (answerFields.get(question.id) !== field) return false;
      console.error("Failed to submit form response", error);
      field.error = true;
      const message = /row-level security|closed|0 rows/i.test(String(error?.message || ""))
        ? "回答受付が終了した可能性があります。先生に確認してください。"
        : error?.message || "回答を送信できませんでした。";
      setStatus(message, true);
      void refreshActiveRun({ openIfNew: false });
      return false;
    } finally {
      field.sending = false;
      if (answerFields.get(question.id) === field) {
        updateAnswerState(field);
        updateProgress();
      }
    }
  }

  async function submitReadyAnswers() {
    const fields = [...answerFields.values()];
    if (batch || fields.some(field => field.sending)) return;
    // The click authorizes only the answers visible at that point. Skip later edits.
    const queue = fields.filter(canSubmit).map(field => ({ field, answer: JSON.stringify(readAnswer(field)) }));
    if (!queue.length) return;
    const job = { index: 0, total: queue.length, classCode: getClassCode() };
    batch = job;
    fields.forEach(updateAnswerState);
    try {
      for (const { field, answer } of queue) {
        if (batch !== job || getClassCode() !== job.classCode) return;
        job.index++;
        if (!canSubmit(field) || JSON.stringify(readAnswer(field)) !== answer) continue;
        if (!await submitQuestion(field)) {
          if (batch === job && currentView === "active" && !minimized) goToQuestion(field);
          break;
        }
      }
    } finally {
      if (batch === job) {
        batch = null;
        fields.forEach(updateAnswerState);
        updateProgress();
      }
    }
  }

  function answerTextForHistory(question, response) {
    if (!response) return "未回答";
    if (question.question_type === "text") return response.answer_text || "未回答";
    const labelsById = new Map((question.options || []).map((option) => [String(option.id), option.label]));
    const labels = (response.selected_option_ids || []).map((id) => labelsById.get(String(id)) || String(id));
    return labels.length ? labels.join("、") : "未回答";
  }

  function renderHistoryList() {
    if (!historyList || currentView !== "history") return;
    historyRequest++;
    selectedHistoryRunId = "";
    historyList.innerHTML = "";
    historyDetail?.classList.add("hidden");
    historyTools.classList.toggle("hidden", !historyRuns.length);
    historyList.classList.remove("hidden");
    if (historyLoading && !historyRuns.length) {
      historyList.appendChild(createEmptyState("フォーム履歴を読み込んでいます…", true));
      return;
    }
    if (historyError) {
      const empty = createEmptyState("フォーム履歴を読み込めませんでした。");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "form-secondary-btn";
      retry.textContent = "もう一度読み込む";
      retry.addEventListener("click", () => void refreshHistory());
      empty.appendChild(retry);
      historyList.appendChild(empty);
      return;
    }
    if (!historyRuns.length) {
      historyList.appendChild(createEmptyState("これまでに配信されたフォームはありません。"));
      return;
    }
    const normalize = value => value.normalize("NFKC").trim().toLowerCase();
    const query = normalize(historySearch.value);
    const matches = historyRuns.filter(run => normalize(run.title).includes(query));
    historyCount.textContent = query ? `${matches.length} / ${historyRuns.length}件` : `${matches.length}件`;
    if (!matches.length) {
      const empty = createEmptyState("一致するフォームはありません。");
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "form-secondary-btn";
      clear.textContent = "検索をクリア";
      clear.addEventListener("click", () => {
        historySearch.value = "";
        renderHistoryList();
        historySearch.focus();
      });
      empty.appendChild(clear);
      historyList.appendChild(empty);
    }
    matches.forEach((run) => {
      const card = document.createElement("article");
      card.className = "student-form-history-card";
      card.classList.toggle("is-active", run.status === "open");
      const text = document.createElement("div");
      const heading = document.createElement("h3");
      heading.textContent = run.title;
      const meta = document.createElement("p");
      meta.textContent = `${run.status === "open" ? "回答受付中" : "受付終了"} ・ ${formatDate(run.started_at)}`;
      text.append(heading, meta);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "form-secondary-btn";
      button.textContent = run.status === "open" ? "回答する" : "回答を見る";
      button.dataset.runId = run.id;
      button.setAttribute("aria-label", `${run.title}　${run.status === "open" ? "回答する" : "自分の回答を見る"}`);
      button.addEventListener("click", () => void openHistoryRun(run));
      card.append(text, button);
      historyList.appendChild(card);
    });
  }

  function backToHistory() {
    const id = selectedHistoryRunId;
    renderHistoryList();
    historyList.scrollTop = historyScroll;
    const button = [...historyList.querySelectorAll("button")].find(item => item.dataset.runId === id);
    (button || historyTab).focus({ preventScroll: true });
  }

  async function openHistoryRun(runSummary) {
    if (runSummary.status === "open" && activeRun?.id === runSummary.id) {
      selectView("active");
      activeTab.focus();
      return;
    }
    const request = ++historyRequest;
    const classCode = getClassCode();
    const isCurrent = () => request === historyRequest && classCode === getClassCode() && currentView === "history";
    try {
      selectedHistoryRunId = runSummary.id;
      historyScroll = historyList.scrollTop;
      historyTools.classList.add("hidden");
      historyList.innerHTML = "";
      historyList.appendChild(createEmptyState("回答を読み込んでいます…", true));
      const [run, responses] = await Promise.all([formApi.getRun(runSummary.id), formApi.getMyResponses(runSummary.id, classCode)]);
      if (!isCurrent()) return;
      const responseMap = new Map(responses.map((response) => [response.run_question_id, response]));
      historyList.innerHTML = "";
      historyList.classList.add("hidden");
      historyDetail.innerHTML = "";
      const header = document.createElement("div");
      header.className = "student-form-history-detail-header";
      const back = document.createElement("button");
      back.type = "button";
      back.className = "form-secondary-btn";
      back.textContent = "一覧へ戻る";
      back.addEventListener("click", backToHistory);
      const heading = document.createElement("div");
      const runTitle = document.createElement("h3");
      runTitle.textContent = run.title;
      const meta = document.createElement("p");
      meta.textContent = `${run.status === "open" ? "回答受付中" : "受付終了"} ・ ${formatDate(run.started_at)}`;
      heading.append(runTitle, meta);
      header.append(heading, back);
      historyDetail.appendChild(header);
      (run.questions || []).forEach((question, index) => {
        const card = document.createElement("article");
        card.className = "student-form-history-answer";
        const questionText = document.createElement("h4");
        questionText.textContent = question.prompt;
        card.append(questionMeta(question, index), questionText);
        appendQuestionImage(card, question);
        const answer = document.createElement("div");
        answer.className = "student-form-history-answer-value";
        const response = responseMap.get(question.id);
        answer.textContent = answerTextForHistory(question, response);
        answer.classList.toggle("is-unanswered", !response);
        card.appendChild(answer);
        historyDetail.appendChild(card);
      });
      historyDetail.classList.remove("hidden");
      historyDetail.scrollTop = 0;
      back.focus({ preventScroll: true });
    } catch (error) {
      if (!isCurrent()) return;
      console.error("Failed to load student form history", error);
      historyList.innerHTML = "";
      historyList.classList.remove("hidden");
      const empty = createEmptyState(error?.message || "自分の回答を読み込めませんでした。");
      const back = document.createElement("button");
      back.type = "button";
      back.className = "form-secondary-btn";
      back.textContent = "一覧へ戻る";
      back.addEventListener("click", backToHistory);
      empty.appendChild(back);
      historyList.appendChild(empty);
    }
  }

  async function refreshHistory() {
    const request = Symbol();
    historyLoading = request;
    historyError = false;
    if (!historyRuns.length && !selectedHistoryRunId) renderHistoryList();
    let runs;
    try {
      runs = await formApi.listMyRunHistory(getClassCode());
    } catch (error) {
      if (request !== historyLoading) return historyRuns;
      historyLoading = null;
      console.error("Failed to load student form history list", error);
      historyRuns = [];
      historyError = true;
      updateChip();
      if (!selectedHistoryRunId) renderHistoryList();
      return [];
    }
    if (request !== historyLoading) return historyRuns;
    historyLoading = null;
    historyRuns = runs;
    updateChip();
    if (!selectedHistoryRunId) renderHistoryList();
    return historyRuns;
  }

  async function refreshActiveRun({ openIfNew = true, expectedRunId = "" } = {}) {
    const classCode = getClassCode?.();
    if (!classCode) return null;
    const token = ++refreshToken;
    try {
      const run = await formApi.getActiveRun(classCode);
      if (token !== refreshToken) return null;
      if (!run || (expectedRunId && run.id !== expectedRunId)) {
        if (!run && activeRun) clearActiveRun({ switchToHistory: !backdrop.classList.contains("hidden") });
        await refreshHistory();
        return run;
      }
      const isNew = run.id !== activeRun?.id;
      const previous = new Map([...answerFields].map(([id, field]) => [id, field.saved]));
      const responses = await formApi.getMyResponses(run.id, classCode);
      if (token !== refreshToken) return null;
      activeRun = run;
      if (isNew) {
        closeQuestionImageViewer();
        setStatus("");
        renderQuestions();
        previous.clear();
      }
      syncResponses(responses, previous);
      updateChip();
      void refreshHistory();
      if (isNew && openIfNew) {
        currentView = "active";
        minimized = false;
        setVisible(true);
      } else if (!minimized && currentView === "active" && !backdrop.classList.contains("hidden")) {
        selectView("active");
      }
      return run;
    } catch (error) {
      if (token !== refreshToken) return null;
      console.error("Failed to load active form", error);
      setStatus(error?.message || "フォームを読み込めませんでした。", true);
      await refreshHistory();
      return null;
    }
  }

  chip.addEventListener("click", () => {
    currentView = activeRun ? "active" : "history";
    setVisible(true);
  });
  minimizeBtn?.addEventListener("click", () => setVisible(false));
  doneBtn?.addEventListener("click", () => setVisible(false));
  sendAllBtn.addEventListener("click", () => void submitReadyAnswers());
  jumpBtn.addEventListener("click", () => {
    const pending = [...answerFields.values()].filter(field => !field.sending && needsSubmission(field));
    goToQuestion(pending.find(field => field.question.required) || pending[0]);
  });
  activeTab?.addEventListener("click", () => selectView("active"));
  historyTab?.addEventListener("click", () => selectView("history"));
  historySearch.addEventListener("input", renderHistoryList);
  imageCloseBtn?.addEventListener("click", closeQuestionImageViewer);
  imageBackdrop?.addEventListener("click", (event) => {
    if (event.target === imageBackdrop) closeQuestionImageViewer();
  });
  document.addEventListener("keydown", (event) => {
    if (backdrop.classList.contains("hidden")) return;
    event.stopPropagation();
    const imageOpen = !imageBackdrop.classList.contains("hidden");
    if (event.key === "Escape" && !event.isComposing) {
      if (imageOpen) closeQuestionImageViewer();
      else if (selectedHistoryRunId) backToHistory();
      else if (event.target !== historySearch || !historySearch.value) setVisible(false);
    }
    if (event.key === "Tab") {
      const dialog = imageOpen ? imageBackdrop : backdrop;
      const controls = [...dialog.querySelectorAll("button:enabled, input:enabled, textarea:enabled")]
        .filter(control => control.getClientRects().length);
      const first = controls[0];
      const last = controls.at(-1);
      if (!dialog.contains(event.target) || event.target === title || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  });

  socket?.on("teacher-form-opened", (payload = {}) => {
    const classCode = String(getClassCode?.() || "").trim().toUpperCase();
    const payloadClassCode = String(payload.classCode || "").trim().toUpperCase();
    if (!classCode || payloadClassCode !== classCode) return;
    void refreshActiveRun({ openIfNew: true, expectedRunId: payload.runId }).then((run) => {
      if (!run && payload.runId) setTimeout(() => void refreshActiveRun({ openIfNew: true, expectedRunId: payload.runId }), 500);
    });
  });
  socket?.on("teacher-form-closed", (payload = {}) => {
    if (!activeRun || payload.runId !== activeRun.id) return;
    clearActiveRun({ switchToHistory: true });
    void refreshHistory();
  });
  socket?.on("teacher-history-deleted", (payload = {}) => {
    const classCode = String(getClassCode?.() || "").trim().toUpperCase();
    const payloadClassCode = String(payload.classCode || "").trim().toUpperCase();
    if (payload.historyKind !== "form" || !classCode || payloadClassCode !== classCode) return;
    closeQuestionImageViewer();
    if (activeRun?.id === payload.historyId) clearActiveRun({ switchToHistory: true });
    if (selectedHistoryRunId === payload.historyId) {
      historyRequest++;
      selectedHistoryRunId = "";
      historyDetail.classList.add("hidden");
      historyList.classList.remove("hidden");
    }
    void refreshHistory();
  });
  socket?.on("join-success", () => void refreshActiveRun({ openIfNew: true }));
  socket?.on("realtime-reconnected", () => void refreshActiveRun({ openIfNew: true }));

  return { refreshActiveRun };
}
