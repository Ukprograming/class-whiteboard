import { authApi, supabaseEnabled } from "./supabase-api.js?v=monitor-sync-20260819&realtime-scale=20260902&realtime-duplex=20260824&session-recovery=20260824&student-delete=20260826&forms=20260830&assignments=20260831&history-delete=20260904&auth-singleton=20260904&mode-presence=20260905&auth-load=20260905&media-background=20260910&media-upload=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&management-delete=20260928&monitor-recovery=20260929&notebook-modal=20261023&individual-boards=20261221&classroom-ui=20261221&library=20261222-accounts1";

const form = document.querySelector("[data-teacher-signup-form]");
const emailInput = document.getElementById("teacherEmail");
const passwordInput = document.getElementById("teacherPassword");
const inviteInput = document.getElementById("teacherInviteCode");
const displayNameInput = document.getElementById("teacherDisplayName");
const messageEl = document.getElementById("teacherSignupMessage");
const teacherSignupEnabled = window.CLASS_WHITEBOARD_CONFIG?.teacherSignupEnabled === true;

function setMessage(message, isError = false) {
  if (!messageEl) return;
  messageEl.textContent = message || "";
  messageEl.classList.toggle("is-error", isError);
}

if (!supabaseEnabled) {
  form?.querySelectorAll("input, button").forEach((element) => {
    element.disabled = true;
  });
  setMessage("Supabase未設定のため、教員アカウントを作成できません。", true);
} else if (!teacherSignupEnabled) {
  form?.querySelectorAll("input, button").forEach((element) => {
    element.disabled = true;
  });
  setMessage("現在、この環境では教員アカウントの新規作成を停止しています。", true);
} else if (form) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector("button[type='submit']");
    if (submit.disabled) return;
    submit.disabled = true;
    submit.setAttribute("aria-busy", "true");
    setMessage("アカウントを作成しています…");

    try {
      await authApi.signUpTeacher({
        email: emailInput?.value.trim(),
        password: passwordInput?.value || "",
        displayName: displayNameInput?.value.trim(),
        inviteCode: inviteInput?.value.trim(),
      });
      window.location.href = "./teacher-login.html?registered=1";
    } catch (error) {
      submit.disabled = false;
      submit.removeAttribute("aria-busy");
      console.error(error);
      setMessage(error.message || "アカウントを作成できませんでした。", true);
    }
  });
}
