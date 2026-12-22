import { authApi, supabaseEnabled } from "./supabase-api.js?v=monitor-sync-20260819&realtime-scale=20260902&realtime-duplex=20260824&session-recovery=20260824&student-delete=20260826&forms=20260830&assignments=20260831&history-delete=20260904&auth-singleton=20260904&mode-presence=20260905&auth-load=20260905&media-background=20260910&media-upload=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&management-delete=20260928&monitor-recovery=20260929&notebook-modal=20261023&individual-boards=20261221&classroom-ui=20261221&library=20261222-accounts1";
import {
  getSelectedTeacherClass,
  getTeacherClassHints,
  setSelectedTeacherClass,
} from "./teacher-class-storage.js?v=teacher-auth-split-20260712&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&management-delete=20260928";

const form = document.querySelector("[data-teacher-login-form]");
const emailInput = document.getElementById("teacherEmail");
const passwordInput = document.getElementById("teacherPassword");
const classSelect = document.getElementById("teacherClassSelect");
const classHelp = document.getElementById("teacherClassHelp");
const messageEl = document.getElementById("teacherLoginMessage");
const submitButton = form?.querySelector("button[type='submit']");
let loginInProgress = false;

function setMessage(message, isError = false) {
  if (!messageEl) return;
  messageEl.textContent = message || "";
  messageEl.classList.toggle("is-error", isError);
}

function setLoginPending(isPending) {
  loginInProgress = isPending;
  if (submitButton) {
    submitButton.disabled = isPending;
    submitButton.textContent = isPending ? "ログイン中…" : "ログイン";
    submitButton.setAttribute("aria-busy", String(isPending));
  }
  if (isPending) {
    form?.setAttribute("aria-busy", "true");
  } else {
    form?.removeAttribute("aria-busy");
  }
}

function renderSavedClasses() {
  if (!classSelect) return;
  const classes = getTeacherClassHints();
  const selectedClass = getSelectedTeacherClass();
  const classField = document.getElementById("teacherClassField");
  if (classField) classField.hidden = classes.length === 0;
  classSelect.innerHTML = '<option value="">ログイン後にクラスを作成・選択</option>';
  for (const item of classes) {
    const option = document.createElement("option");
    option.value = item.classCode;
    option.textContent = item.label || item.classCode;
    classSelect.append(option);
  }
  if (classes.some((item) => item.classCode === selectedClass)) {
    classSelect.value = selectedClass;
  }
  if (classHelp) {
    classHelp.textContent = classes.length > 0
      ? `${classes.length}件のクラスをこの端末に保存しています。`
      : "ログイン後にクラスを作成・選択できます。";
  }
}

setLoginPending(false);
if (!supabaseEnabled) renderSavedClasses();

if (new URLSearchParams(window.location.search).get("registered") === "1") {
  setMessage("教員アカウントを作成しました。通常ログインしてください。");
}

if (form && supabaseEnabled) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loginInProgress) return;

    setLoginPending(true);
    setMessage("");

    const email = emailInput?.value.trim();
    const password = passwordInput?.value || "";

    try {
      await authApi.signInTeacher(email, password, {
        onRateLimitRetry: ({ delayMs }) => {
          const seconds = Math.max(1, Math.ceil(delayMs / 1000));
          setMessage(`アクセスが集中しています。約${seconds}秒後に自動で再試行します…`);
        },
      });
      setSelectedTeacherClass("");
      // The local Express server keeps the legacy session gate. This marker
      // lets the Supabase path load the page; teacher.js verifies the session.
      window.location.href = "./teacher.html?auth=supabase";
    } catch (error) {
      console.error(error);
      setMessage(error.message || "ログインに失敗しました。", true);
      setLoginPending(false);
    }
  });
} else if (form && !supabaseEnabled) {
  form.action = "/teacher/login";
  if (emailInput) emailInput.required = false;
  setMessage("Supabase未設定のため、既存サーバーのログインを使います。");
  form.addEventListener("submit", (event) => {
    if (loginInProgress) {
      event.preventDefault();
      return;
    }
    setLoginPending(true);
    setMessage("");
  });
}
