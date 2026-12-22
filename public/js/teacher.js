// public/js/teacher.js
import { beginLoading, clearLoading } from "./loading-status.mjs";
import { initBoardUI } from "./board-ui.js?v=tool-settings-20260818c&draw-style=20260824&highlighter-settings=20260824&png-stamps=20260824&modal-tool-scope=20260824&session-recovery=20260824&eraser-hit=20260825&timer-tool=20260826&table-tool=20260901b&forms=20260830b&youtube=20260831b&camera-tool=20260902b&edit-selection=20260902&new-board=20260904&module-singleton=20260904&media-file=20260904&pdf-render=20260905&insert-auto-select=20260905&zoom-step=20261222b&media-background=20260910&media-upload=20260911&ruled-spacing=20260911&word-count=20260911b&text-live=20260929&tooltip=20260929&delete-sync=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&text-layout=20260916&redo-login=20260917&clear-blue=20260917&independent-controls=20260918&laser=20260922&compact-pages=20260923&shape-recognition=20260924c&stamp-refresh=20260924&monitor-recovery=20260929&camera-layout=20260930&individual-boards=20261221&classroom-ui=20261221&library=20261221&loading=20261222&ipad=20261222";
import { Whiteboard } from "./whiteboard.js?v=tool-settings-20260818c&draw-style=20260824&modal-highlighter-width=20260824&asset-lifecycle=20260824&session-recovery=20260824&eraser-hit=20260825&timer-tool=20260826&table-tool=20260901b&youtube=20260831b&multi-select=20260901b&edit-selection=20260902&new-board=20260904&module-singleton=20260904&media-file=20260904&pdf-render=20260905&media-background=20260910&media-upload=20260911&ruled-spacing=20260911&word-count=20260911&text-live=20260929&tooltip=20260929&delete-sync=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&text-layout=20260916&redo-login=20260917&clear-blue=20260917&laser=20260922&shape-recognition=20260924c&arrow-tip=20260924&stamp-refresh=20260924&monitor-recovery=20260929&individual-boards=20261221&classroom-ui=20261221&library=20261221&zoom-step=20261222b&ipad=20261222";
import { renderStampPalette } from "./stamps.js?v=png-reaction-stamps-20260824&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&stamp-refresh=20260924";
import { assignmentApi, authApi, boardApi, createRealtimeBridge, managementApi, supabaseEnabled } from "./supabase-api.js?v=monitor-sync-20260819&realtime-scale=20260902&realtime-duplex=20260824&session-recovery=20260824&student-delete=20260826&forms=20260830&assignments=20260831&history-delete=20260904&auth-singleton=20260904&mode-presence=20260905&auth-load=20260905&media-background=20260910&media-upload=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&management-delete=20260928&monitor-recovery=20260929&notebook-modal=20261023&individual-boards=20261221&classroom-ui=20261221&library=20261222-accounts1";
import {
  canAcceptTeacherBoardSnapshot,
  isMatchingMonitorRequest,
  createMonitorReceiver,
} from "./monitor-sync.js?v=monitor-sync-20260819&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&monitor-recovery=20260929";
import { recordDiagnostic } from "./diagnostics.mjs?v=monitor-recovery-20260929";
import { createStudentTileRegistry } from "./student-tile-registry.mjs?v=student-tiles-20260930&classroom-ui=20261221";
import {
  removeTeacherClassHints,
  saveTeacherClassHints,
  setSelectedTeacherClass,
} from "./teacher-class-storage.js?v=teacher-auth-split-20260712&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&management-delete=20260928";
import { initTeacherForms } from "./teacher-forms.js?v=forms-20260830b&form-privacy=20260831&form-excel-history=20260831&form-images=20260901&history-delete=20260904&auth-singleton=20260904&auth-load=20260905&media-upload=20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&individual-boards=20261221&classroom-ui=20261221&library=20261222-accounts1&loading=20261222";
import { replaceMaterialIcons } from "./ui-icons.js?v=forms-20260830b&assignments=20260831&camera-tool=20260902b&media-file=20260904&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915&redo-login=20260917&clear-blue=20260917&classroom-ui=20261221";
import { mergeAssignmentBoardRows } from "./assignment-utils.mjs?v=assignment-board-id-20260901&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import {
  parseStudentWorkbook,
  validateStudentImport,
} from "./student-bulk-import.js?v=student-bulk-import-20260831b&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import {
  createTeacherDraftKey,
  createTeacherDraftStore,
  normalizeTeacherDraftIdentity,
} from "./teacher-draft-store.mjs?v=teacher-draft-recovery-20260915&draft-recovery=20260915&management-delete=20260928";
import { initManagementDeletion } from "./management-deletion.js?v=20261222";
import { createClassLibrary } from "./class-library.mjs?v=20261222-accounts1&loading=20261222&ipad=20261222";

async function requireSupabaseTeacher() {
  if (!supabaseEnabled) return null;
  try {
    const profile = await authApi.getProfile();
    if (profile?.role === "teacher") return profile;
  } catch (error) {
    console.error("Failed to verify teacher session", error);
  }
  await authApi.signOut();
  window.location.replace("./teacher-login.html");
  throw new Error("Teacher login is required.");
}

const authenticatedTeacherProfile = await requireSupabaseTeacher().finally(() => {
  document.getElementById("loadingStatus").replaceChildren();
});
const authenticatedTeacherId = String(authenticatedTeacherProfile?.id || "").trim().toLowerCase();

const teacherBoard = initBoardUI();
window.teacherBoard = teacherBoard; // ★ デバッグ用にグローバル公開

// ★ ここから追加：ブラウザ離脱時の確認ダイアログ
window.addEventListener("beforeunload", (event) => {
  // board がなければ何もしない
  if (!teacherBoard) return;

  // 変更がなければ何もしない
  if (!teacherBoard.isBoardDirty) return;

  void persistTeacherDraftNow();

  // 変更アリ → 確認ダイアログを出す
  event.preventDefault();
  event.returnValue = ""; // Chrome 等で必須
});
// ★ ここまで追加

// === サーバー側のボード API ベースパス ===
const BOARD_API_BASE = "/api/board";

// ========= socket.io =========
const socket = createRealtimeBridge();
const realtimeRuntimeConfig = window.CLASS_WHITEBOARD_CONFIG || {};
const REALTIME_PAYLOAD_LIMIT_BYTES = Math.max(
  64000,
  Number(realtimeRuntimeConfig.maxRealtimePayloadBytes) || 180000
);
const MAX_REALTIME_FEEDBACK_IMAGE_BYTES = Math.min(
  120000,
  Math.max(48000, REALTIME_PAYLOAD_LIMIT_BYTES - 60000)
);

function estimateRealtimeStringBytes(value) {
  return new TextEncoder().encode(String(value || "")).byteLength;
}

function encodeFeedbackCanvasForRealtime(sourceCanvas, options = {}) {
  if (!sourceCanvas?.width || !sourceCanvas?.height) return null;

  const maxWidth = Math.min(sourceCanvas.width, Number(options.maxWidth) || 1280);
  const minWidth = Math.min(maxWidth, Number(options.minWidth) || 360);
  let targetWidth = maxWidth;
  let quality = Number(options.quality) || 0.82;

  for (let attempt = 0; attempt < 7; attempt += 1) {
    const scale = targetWidth / sourceCanvas.width;
    const output = document.createElement("canvas");
    output.width = Math.max(1, Math.round(targetWidth));
    output.height = Math.max(1, Math.round(sourceCanvas.height * scale));

    const outputContext = output.getContext("2d");
    outputContext.imageSmoothingEnabled = true;
    outputContext.imageSmoothingQuality = "high";
    outputContext.fillStyle = "#ffffff";
    outputContext.fillRect(0, 0, output.width, output.height);
    outputContext.drawImage(sourceCanvas, 0, 0, output.width, output.height);

    const dataUrl = output.toDataURL("image/jpeg", quality);
    if (estimateRealtimeStringBytes(dataUrl) <= MAX_REALTIME_FEEDBACK_IMAGE_BYTES) {
      return dataUrl;
    }

    targetWidth = Math.max(minWidth, Math.floor(targetWidth * 0.78));
    quality = Math.max(0.42, quality - 0.08);
  }

  console.warn("Feedback image could not be compressed within the realtime payload limit.");
  return null;
}

// 上部 UI
const classCodeInput = document.getElementById("teacherClassCodeInput");
const startClassBtn = document.getElementById("teacherStartClassBtn");
const statusLabel = document.getElementById("teacherStatus");

// ビュー切り替え関連
const boardContainer = document.getElementById("boardContainer");
const studentViewContainer = document.getElementById("studentViewContainer");
const notebookViewContainer = document.getElementById("notebookViewContainer");

const teacherModeWhiteboard = document.getElementById("teacherModeWhiteboard");
const teacherModeStudentView = document.getElementById("teacherModeStudentView");
const teacherModeNotebook = document.getElementById("teacherModeNotebook");
const teacherDefaultModeSwitcher = document.getElementById("teacherDefaultModeSwitcher");
const assignmentReviewSwitcher = document.getElementById("assignmentReviewSwitcher");
const assignmentPreviousStudentBtn = document.getElementById("assignmentPreviousStudentBtn");
const assignmentNextStudentBtn = document.getElementById("assignmentNextStudentBtn");
const assignmentStudentRosterWrap = document.getElementById("assignmentStudentRosterWrap");
const assignmentStudentRosterBtn = document.getElementById("assignmentStudentRosterBtn");
const assignmentStudentRoster = document.getElementById("assignmentStudentRoster");
const assignmentReviewStudentLabel = document.getElementById("assignmentReviewStudentLabel");
const assignmentReviewSubmissionStatus = document.getElementById("assignmentReviewSubmissionStatus");
const assignmentReviewExitBtn = document.getElementById("assignmentReviewExitBtn");

// 生徒画面確認タイル & モーダル
const studentsInfo = document.getElementById("studentsInfo");
const tileGrid = document.getElementById("tileGrid");

// ==============================
// 生徒画面モーダル関連（HTMLのIDに合わせる）
// ==============================
const modalBackdrop = document.getElementById("studentModalBackdrop");
const modalBoardContainer = document.getElementById("studentModalBoardContainer");
const modalZoomLevel = document.getElementById("modalZoomLevel");
const modalShareToStudentBtn = document.getElementById("modalShareToStudentBtn");
const modalRestoreFeedbackBtn = document.getElementById("modalRestoreFeedbackBtn");
const modalBoardLoadingOverlay = document.getElementById("studentModalBoardLoading");
const modalBoardLoadingMessage = document.getElementById("studentModalBoardLoadingMessage");
const modalBoardRetryBtn = document.getElementById("studentModalBoardRetryBtn");

// 下レイヤー：生徒の画面・ノート画像を描くキャンバス
let modalCanvas = document.getElementById("studentModalCanvas");
// 上レイヤー：先生の描画用（Whiteboardを紐づける）
let modalOverlayCanvas = null;

const modalTitle = document.getElementById("studentModalTitle");
const modalCloseBtn = document.getElementById("studentModalCloseBtn");
const modalPreviousStudentBtn = document.getElementById("studentModalPreviousBtn");
const modalNextStudentBtn = document.getElementById("studentModalNextBtn");

// 下レイヤー用の 2D コンテキスト（画像描画に使う）
let modalCtx = null;


// 左側ツールサイドバー
const modalWbSidebar = document.getElementById("studentModalSidebar");

// ツールボタン（teacher.html の ID に合わせる）
// ※ modalToolPanBtn（「移動」）は UI 上から削除しており、ツールボタンとしては使用しない
const modalToolPanBtn = document.getElementById("modalToolPan");
const modalToolPenBtn = document.getElementById("modalToolPen");
const modalToolHighlighterBtn = document.getElementById("modalToolHighlighter");
const modalToolEraserBtn = document.getElementById("modalToolEraser");
const modalToolStampBtn = document.getElementById("modalToolStamp");
const modalToolStickyBtn = document.getElementById("modalToolSticky");
const modalToolMenu = document.getElementById("modalToolMenu");
const modalDrawSettings = document.getElementById("modalDrawSettings");
const modalDrawSettingsTitle = document.getElementById("modalDrawSettingsTitle");
const modalDrawWidthSelect = document.getElementById("modalDrawWidthSelect");
const modalDrawColorButtons = Array.from(document.querySelectorAll("[data-modal-draw-color]"));
const modalStickySettings = document.getElementById("modalStickySettings");
const modalStickyColorButtons = Array.from(document.querySelectorAll("[data-modal-sticky-color]"));
const modalStampSettings = document.getElementById("modalStampSettings");
const modalStampItems = document.getElementById("modalStampItems");
const modalChatStudentName = document.getElementById("modalChatStudentName");
const modalChatMessagesEl = document.getElementById("modalChatMessages");
const modalChatInput = document.getElementById("modalChatInput");
const modalChatSendBtn = document.getElementById("modalChatSendBtn");

// 互換用エイリアス（古い処理がこれらを参照していても落ちないように）
// 「移動」ボタンを廃止したため、選択ツール用ボタンは存在しない
const modalToolSelectBtn = null;

// モーダル内ホワイトボード用の状態
let modalBoard = null;
let modalResizeObserver = null;
// デフォルトツールはペン
let modalCurrentTool = "pen";
let modalSettingsOpenTool = null;
let modalPenColor = "#111827";
let modalPenWidth = 3;
let modalHighlighterColor = "#facc15";
let modalHighlighterWidth = 30;
let modalStickyColor = "#FEF3C7";
let modalSelectedStamp = "star-yellow";

// ★ 生徒ごとの最新ボードデータを保持（初期同期 & 再描画用）
const latestBoardDataByStudent = {};
// 画面共有・ノート提出へ送ったフィードバックは、このブラウザを開いている間だけ保持する。
const sentFeedbackByStudent = new Map();
const pendingFeedbackByStudent = new Map();
let modalShowingSavedFeedback = false;
// ★ 生徒ごとの最新モード（"whiteboard" | "screen" | "notebook"）を保持
const latestModeByStudent = {};
const latestViewportByStudent = {};
// The latest teacher action sent to each student. Full board snapshots are
// accepted only after the student has applied that action, preventing an older
// in-flight Storage snapshot from rolling the modal back.
const latestTeacherSyncTokenByStudent = new Map();
const pendingTeacherSyncTokenByStudent = new Map();
const teacherSyncAckTimerByStudent = new Map();
const latestStudentBoardRevisionByStudent = new Map();
let modalTeacherSyncCounter = 0;
let currentModalMonitorRequestId = null;
let modalBoardLoadState = "idle";
let modalBoardLoadTimerId = null;
const MODAL_BOARD_LOAD_TIMEOUT_MS = 10000;
let modalGapTimer = null;
let modalRecoveryAttempts = 0;
const modalReceiver = createMonitorReceiver({ apply: action => modalBoard?.applyAction(action) });
const modalSnapshotLoads = new Map();
let modalAcceptedSnapshot = null;
// ★ 追加: モーダル内のボードに「初期同期済み」かどうか
let modalHasInitialBoardData = false;



// ノート確認ビュー用
const notebookInfo = document.getElementById("notebookInfo");
const notebookStudentGrid = document.getElementById("notebookStudentGrid");

// ノート個別フィードバック用モーダル
const feedbackModalBackdrop = document.getElementById("feedbackModalBackdrop");
const modalStudentLabel = document.getElementById("modalStudentLabel");
const feedbackCanvas = document.getElementById("feedbackCanvas");
const feedbackModalCloseBtn = document.getElementById("feedbackModalCloseBtn");
const shareToggleBtn = document.getElementById("shareToggleBtn");
const penColorInput = document.getElementById("penColorInput");
const penWidthInput = document.getElementById("penWidthInput");
const eraserToggleBtn = document.getElementById("eraserToggleBtn");
const clearAnnotationBtn = document.getElementById("clearAnnotationBtn");

const fbCtx = feedbackCanvas.getContext("2d");

// ★ 追加: ノートフィードバック用の状態変数
const annotationCanvas = document.createElement("canvas");
const annotationCtx = annotationCanvas.getContext("2d");
let baseImage = null;                   // 生徒ノート背景画像
let currentStudentId = null;
let drawing = false;
let lastX = 0;
let lastY = 0;                          // ★ 追加
let eraseMode = false;                  // ★ 追加（消しゴムON/OFF）
let currentHighQualityStudentId = null; // ★ 追加（高画質対象の生徒ID）

// チャット UI 要素（教員）
const chatToggleBtn = document.getElementById("chatToggleBtn");
const chatNotifyDot = document.getElementById("chatNotifyDot");
const chatPanel = document.getElementById("chatPanel");
const chatCloseBtn = document.getElementById("chatCloseBtn");
const chatHomeBtn = document.getElementById("chatHomeBtn");
const chatMessagesEl = document.getElementById("chatMessages");
const chatInput = document.getElementById("chatInput");
const chatSendBtn = document.getElementById("chatSendBtn");
const chatTargetSelect = document.getElementById("chatTargetSelect");
const chatReactionButtons = Array.from(document.querySelectorAll("[data-chat-reaction]"));
const modalChatReactionButtons = Array.from(document.querySelectorAll("[data-modal-chat-reaction]"));

// チャット状態
let chatPanelOpen = false;
let chatUnreadCount = 0;
const chatHistories = {}; // { [socketId]: [ { from, nickname, text, timestamp } ] }
// ★追加：生徒ID→ニックネーム
const studentNameMap = {};
// ★追加：未読メッセージがある生徒の socketId 一覧
const unreadStudentIds = new Set();
const unreadTemplateKindsByStudentId = new Map();
const CHAT_TEMPLATE_KINDS = ["question", "repeat", "check"];
const CHAT_REACTIONS = {
  thumbs_up: "👍",
  clap: "👏",
  ok: "👌",
  idea: "💡",
  question: "❓"
};
const CHAT_TEMPLATE_NOTICE = {
  question: { icon: "help", label: "質問があります" },
  repeat: { icon: "replay", label: "もう一度" },
  check: { icon: "fact_check", label: "確認お願いします" }
};
let activeChatTargetSocketId = null;

let studentListForBoardScope = []; // [{ socketId, nickname }, ...]

// ★ 生徒画面モーダルの現在モード（whiteboard / screen / notebook）
let modalCurrentStudentMode = "whiteboard";

// 画面共有・ノート画像も Whiteboard と同じビューポートで描画する。
// 画像だけをキャンバスへ固定表示すると、注釈レイヤーのズーム／パンと
// 座標系が分かれ、ペン幅も画像に対して不自然に太く見えてしまう。
let modalImageElement = null;
let modalImageViewportKey = "";
let modalImageLoadSequence = 0;

function clearModalImageViewport() {
  modalImageLoadSequence += 1;
  modalImageElement = null;
  modalImageViewportKey = "";
  if (!modalCanvas || !modalCtx) return;
  modalCtx.setTransform(1, 0, 0, 1, 0, 0);
  modalCtx.clearRect(0, 0, modalCanvas.width, modalCanvas.height);
}

function fitModalImageViewport(img) {
  if (!modalBoard || !modalCanvas || !img?.naturalWidth || !img?.naturalHeight) {
    return false;
  }

  const rect = modalCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const viewportWidth = rect.width || modalCanvas.width / dpr;
  const viewportHeight = rect.height || modalCanvas.height / dpr;
  if (!viewportWidth || !viewportHeight) return false;

  const scale = Math.min(
    viewportWidth / img.naturalWidth,
    viewportHeight / img.naturalHeight
  );
  modalBoard.fittedScale = scale;
  modalBoard.hasManualView = false;
  modalBoard.scale = scale;
  modalBoard.offsetX = (viewportWidth - img.naturalWidth * scale) / 2;
  modalBoard.offsetY = (viewportHeight - img.naturalHeight * scale) / 2;
  return true;
}

function renderModalImageLayer() {
  if (!modalCanvas || !modalCtx) return;

  modalCtx.setTransform(1, 0, 0, 1, 0, 0);
  modalCtx.clearRect(0, 0, modalCanvas.width, modalCanvas.height);
  if (
    modalCurrentStudentMode === "whiteboard" ||
    !modalImageElement ||
    !modalBoard
  ) {
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  modalCtx.imageSmoothingEnabled = true;
  modalCtx.setTransform(
    modalBoard.scale * dpr,
    0,
    0,
    modalBoard.scale * dpr,
    modalBoard.offsetX * dpr,
    modalBoard.offsetY * dpr
  );
  modalCtx.drawImage(modalImageElement, 0, 0);
  modalCtx.setTransform(1, 0, 0, 1, 0, 0);
}

// ★ 追加: ノート提出モード用に「socketId → 生徒ID（ここではニックネーム）」を取得するヘルパー
function getNotebookStudentIdForSocketId(socketId) {
  if (!socketId) return "";

  // まずはチャット用の名前マップを優先
  if (studentNameMap[socketId]) {
    return studentNameMap[socketId];
  }

  // student-list-update で受け取った一覧から探す
  const fromList = (studentListForBoardScope || []).find(
    (s) => s.socketId === socketId
  );
  if (fromList && fromList.nickname) {
    return fromList.nickname;
  }

  // 最後の保険として socketId をそのまま返す
  return socketId;
}

function applyStudentViewportToModalBoard(viewport) {
  if (!modalBoard || !viewport) return false;
  const targetCanvas = modalOverlayCanvas || modalCanvas;
  if (!targetCanvas) return false;

  const targetRect = targetCanvas.getBoundingClientRect();
  const targetWidth = targetRect.width || targetCanvas.width;
  const targetHeight = targetRect.height || targetCanvas.height;
  const sourceWidth = Number(viewport.width || viewport.canvasWidth || 0);
  const sourceHeight = Number(viewport.height || viewport.canvasHeight || 0);
  const sourceScale = Number(viewport.scale || 1);
  const sourceOffsetX = Number(viewport.offsetX || 0);
  const sourceOffsetY = Number(viewport.offsetY || 0);

  if (!targetWidth || !targetHeight || !sourceWidth || !sourceHeight || !sourceScale) {
    return false;
  }

  const fitRatio = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
  const nextScale = sourceScale * fitRatio;
  const sourceCenterWorldX = (sourceWidth / 2 - sourceOffsetX) / sourceScale;
  const sourceCenterWorldY = (sourceHeight / 2 - sourceOffsetY) / sourceScale;

  modalBoard.fittedScale = nextScale;
  modalBoard.hasManualView = false;
  modalBoard.scale = nextScale;
  modalBoard.offsetX = targetWidth / 2 - sourceCenterWorldX * nextScale;
  modalBoard.offsetY = targetHeight / 2 - sourceCenterWorldY * nextScale;
  return true;
}

function setModalImageLayerMode(mode) {
  if (!modalCanvas) return;
  const showImageLayer = mode !== "whiteboard";
  modalCanvas.style.visibility = showImageLayer ? "visible" : "hidden";

  if (!showImageLayer && modalCtx) {
    modalCtx.clearRect(0, 0, modalCanvas.width, modalCanvas.height);
  }
}

function destroyModalBoard() {
  if (modalResizeObserver) {
    modalResizeObserver.disconnect();
    modalResizeObserver = null;
  }
  if (modalBoard) {
    modalBoard.destroy?.();
    modalBoard = null;
  }
}

let currentClassCode = null;
let role = null;
// 今開いているボードの Drive ファイルID（なければ null）
let currentBoardFileId = null;
// 今開いているボードのファイル名（拡張子なし）
let currentBoardFileName = "";
let currentBoardOwnerKind = "teacher";
let currentBoardOwnerStudentId = "";
let boardFileSaveInFlight = false;
let assignmentReviewState = null;
let assignmentRequestRevision = 0;
const TEACHER_DRAFT_SAVE_DELAY_MS = 150;
const teacherDraftStore = createTeacherDraftStore({
  getSessionStorage: () => window.sessionStorage,
  getIndexedDB: () => window.indexedDB,
});
let teacherDraftSaveTimerId = null;
let teacherBoardLifecycleRevision = 0;

// 個別確認中の生徒
let currentMonitoringStudentSocketId = null;
let currentTeacherViewMode = "whiteboard";
let connectedStudentSocketIds = new Set();
const studentTileRegistry = createStudentTileRegistry();

// 生徒画面確認用サムネイル
let latestThumbnails = {}; // { socketId: { nickname, dataUrl } }

// ノート確認用の生徒情報
let notebookStudents = {}; // { studentId: { latestImageData } }

// ======== ホワイトボード保存/読み込みダイアログ関連 ========
const teacherOpenSaveDialogBtn = document.getElementById("teacherOpenSaveDialogBtn");
const teacherOpenLoadDialogBtn = document.getElementById("teacherOpenLoadDialogBtn");
const teacherNewBoardBtn = document.getElementById("teacherNewBoardBtn");
const teacherDistributeBoardBtn = document.getElementById("teacherDistributeBoardBtn");
const teacherAssignmentCheckBtn = document.getElementById("teacherAssignmentCheckBtn");
const teacherManageClassesBtn = document.getElementById("teacherManageClassesBtn");
const distributionDialogBackdrop = document.getElementById("distributionDialogBackdrop");
const distributionDialogCloseBtn = document.getElementById("distributionDialogCloseBtn");
const distributionDialogCancelBtn = document.getElementById("distributionDialogCancelBtn");
const distributionDialogSubmitBtn = document.getElementById("distributionDialogSubmitBtn");
const distributionTitleInput = document.getElementById("distributionTitleInput");
const distributionDialogStatus = document.getElementById("distributionDialogStatus");
const assignmentCheckBackdrop = document.getElementById("assignmentCheckBackdrop");
const assignmentCheckCloseBtn = document.getElementById("assignmentCheckCloseBtn");
const assignmentCheckList = document.getElementById("assignmentCheckList");
const assignmentCheckStatus = document.getElementById("assignmentCheckStatus");
const teacherForms = initTeacherForms({
  socket,
  getClassCode: () => currentClassCode,
  onOpen: () => setChatPanelOpen(false),
});
const classManagementBackdrop = document.getElementById("classManagementBackdrop");
const classManagementCloseBtn = document.getElementById("classManagementCloseBtn");
const classManagementStatus = document.getElementById("classManagementStatus");
const classManagementCreateClassForm = document.getElementById("classManagementCreateClassForm");
const classManagementCreateStudentForm = document.getElementById("classManagementCreateStudentForm");
const classManagementClassName = document.getElementById("classManagementClassName");
const classManagementClassCode = document.getElementById("classManagementClassCode");
const classManagementClassSelect = document.getElementById("classManagementClassSelect");
const classCodeJoinEnabled = document.getElementById("classCodeJoinEnabled");
const classManagementStudentLoginId = document.getElementById("classManagementStudentLoginId");
const classManagementStudentName = document.getElementById("classManagementStudentName");
const classManagementStudentPassword = document.getElementById("classManagementStudentPassword");
const classManagementStudentList = document.getElementById("classManagementStudentList");
const classManagementRefreshBtn = document.getElementById("classManagementRefreshBtn");
const classManagementSelectedCount = document.getElementById("classManagementSelectedCount");
const classManagementDeleteStudentsBtn = document.getElementById("classManagementDeleteStudentsBtn");
const classManagementStudentImportFile = document.getElementById("classManagementStudentImportFile");
const classManagementStudentImportResult = document.getElementById("classManagementStudentImportResult");
const classManagementStudentImportSummary = document.getElementById("classManagementStudentImportSummary");
const classManagementStudentImportErrors = document.getElementById("classManagementStudentImportErrors");
const classManagementStudentImportBtn = document.getElementById("classManagementStudentImportBtn");
const deleteStudentsBackdrop = document.getElementById("deleteStudentsBackdrop");
const deleteStudentsCloseBtn = document.getElementById("deleteStudentsCloseBtn");
const deleteStudentsForm = document.getElementById("deleteStudentsForm");
const deleteStudentsSummary = document.getElementById("deleteStudentsSummary");
const deleteStudentsTeacherPassword = document.getElementById("deleteStudentsTeacherPassword");
const deleteStudentsError = document.getElementById("deleteStudentsError");
const deleteStudentsCancelBtn = document.getElementById("deleteStudentsCancelBtn");
const deleteStudentsConfirmBtn = document.getElementById("deleteStudentsConfirmBtn");
let managedClasses = [];
let managedStudents = [];
let classManagementBusy = false;
const selectedManagedStudentIds = new Set();
let pendingStudentImportRows = [];
let pendingStudentImportFileName = "";

let boardDialogOverlay = null;
let boardDialogMode = "save";           // "save" or "load"
let boardDialogSelectedFolder = "";     // 選択中フォルダ
let boardDialogSelectedFileId = null;   // 選択中ファイルID
let lastUsedFolderPath = "";            // 直近に使ったフォルダ
let boardDialogAfterSave = null;
let boardDialogRevision = 0;
let boardStudentListRevision = 0;

// ★ 追加：どの領域を見ているか（先生 / 生徒○○）
let boardScopeMode = "teacher";         // "teacher" or "student"
let boardScopeStudentNickname = "";     // 生徒スコープ時のニックネーム


function getCurrentTeacherDraftIdentity(overrides = {}) {
  return normalizeTeacherDraftIdentity({
    teacherId: authenticatedTeacherId,
    classCode: currentClassCode,
    ownerKind: currentBoardOwnerKind,
    ownerStudentId: currentBoardOwnerStudentId,
    ...overrides,
  });
}

function createCurrentTeacherDraft() {
  const identity = getCurrentTeacherDraftIdentity();
  if (!identity || !teacherBoard?.isBoardDirty) return null;
  return {
    version: 1,
    ...identity,
    draftKey: createTeacherDraftKey(identity),
    savedAt: new Date().toISOString(),
    boardData: teacherBoard.exportBoardData(),
    currentBoardFileId,
    currentBoardFileName,
    lastUsedFolderPath,
    boardScopeMode: currentBoardOwnerKind,
    boardScopeStudentNickname: currentBoardOwnerStudentId,
  };
}

function persistTeacherDraftNow() {
  if (teacherDraftSaveTimerId) {
    clearTimeout(teacherDraftSaveTimerId);
    teacherDraftSaveTimerId = null;
  }
  const draft = createCurrentTeacherDraft();
  return draft ? teacherDraftStore.persist(draft) : Promise.resolve(false);
}

function beginTeacherBoardLifecycleChange() {
  teacherBoardLifecycleRevision += 1;
  if (teacherDraftSaveTimerId) {
    clearTimeout(teacherDraftSaveTimerId);
    teacherDraftSaveTimerId = null;
  }
  return teacherBoardLifecycleRevision;
}

function captureTeacherBoardLifecycle() {
  return {
    classCode: currentClassCode,
    revision: teacherBoard.getRevision?.(),
    lifecycleRevision: teacherBoardLifecycleRevision,
  };
}

function isTeacherBoardLifecycleCurrent(snapshot) {
  return Boolean(
    snapshot
    && currentClassCode === snapshot.classCode
    && teacherBoardLifecycleRevision === snapshot.lifecycleRevision
    && (
      typeof snapshot.revision !== "number"
      || teacherBoard.getRevision?.() === snapshot.revision
    )
  );
}

function isTeacherBoardContextCurrent(snapshot) {
  return Boolean(
    snapshot
    && currentClassCode === snapshot.classCode
    && teacherBoardLifecycleRevision === snapshot.lifecycleRevision
  );
}

function scheduleTeacherDraftSave() {
  if (!authenticatedTeacherId || !currentClassCode || !teacherBoard?.isBoardDirty) return;
  if (teacherDraftSaveTimerId) clearTimeout(teacherDraftSaveTimerId);
  teacherDraftSaveTimerId = setTimeout(() => {
    void persistTeacherDraftNow();
  }, TEACHER_DRAFT_SAVE_DELAY_MS);
}

async function clearTeacherDraft(identity = getCurrentTeacherDraftIdentity()) {
  if (teacherDraftSaveTimerId) {
    clearTimeout(teacherDraftSaveTimerId);
    teacherDraftSaveTimerId = null;
  }
  if (!identity) return false;
  return teacherDraftStore.clear(identity);
}

async function restoreTeacherDraft(classCode) {
  if (!authenticatedTeacherId || !classCode) return false;
  const restoreClassCode = String(classCode).trim().toUpperCase();
  const restoreLifecycle = captureTeacherBoardLifecycle();
  const draft = await teacherDraftStore.load({
    teacherId: authenticatedTeacherId,
    classCode: restoreClassCode,
  });
  if (
    !draft
    || restoreLifecycle.classCode !== restoreClassCode
    || !isTeacherBoardLifecycleCurrent(restoreLifecycle)
  ) return false;

  let restoredBoardData = draft.boardData;
  let failedAssetCount = 0;
  if (supabaseEnabled && typeof boardApi.hydrateDraftAssets === "function") {
    try {
      const hydratedDraft = await boardApi.hydrateDraftAssets(draft.boardData);
      restoredBoardData = hydratedDraft?.boardData || draft.boardData;
      failedAssetCount = hydratedDraft?.failedAssetPaths?.length || 0;
    } catch (error) {
      console.warn("Stored teacher board assets could not be restored.", error);
      failedAssetCount = 1;
    }
  }

  if (
    restoreLifecycle.classCode !== restoreClassCode
    || !isTeacherBoardLifecycleCurrent(restoreLifecycle)
  ) {
    return false;
  }

  beginTeacherBoardLifecycleChange();
  if (typeof teacherBoard.restoreBoardDraft === "function") {
    teacherBoard.restoreBoardDraft(restoredBoardData);
  } else {
    teacherBoard.importBoardData(restoredBoardData);
  }
  currentBoardFileId = draft.currentBoardFileId || null;
  currentBoardFileName = draft.currentBoardFileName || "";
  lastUsedFolderPath = draft.lastUsedFolderPath || "";
  currentBoardOwnerKind = draft.ownerKind === "student" ? "student" : "teacher";
  currentBoardOwnerStudentId = currentBoardOwnerKind === "student"
    ? String(draft.ownerStudentId || "").trim().toLowerCase()
    : "";
  boardScopeMode = currentBoardOwnerKind;
  boardScopeStudentNickname = currentBoardOwnerStudentId;
  if (statusLabel) {
    const savedAt = draft.savedAt ? new Date(draft.savedAt).toLocaleTimeString() : "直前";
    const ownerLabel = currentBoardOwnerKind === "student"
      ? `生徒 ${currentBoardOwnerStudentId}`
      : "先生";
    const assetWarning = failedAssetCount
      ? `（保存済みメディア${failedAssetCount}件を取得できませんでした。通信を確認して再読み込みすると再試行できます）`
      : "";
    statusLabel.textContent = `編集中の${ownerLabel}ボードを復元しました（${savedAt}）${assetWarning}`;
  }
  return true;
}

window.addEventListener("pagehide", () => {
  stopMonitoringStudent();
  void persistTeacherDraftNow();
});


if (teacherBoard) {
  teacherBoard.onDirtyChange = (isDirty) => {
    if (isDirty) scheduleTeacherDraftSave();
  };
  teacherBoard.onAction = scheduleTeacherDraftSave;
}

function resetTeacherClassView() {
  closeBoardDialog();
  resetAssignmentReview();
  if (currentMonitoringStudentSocketId) modalCloseBtn?.click();
  clearModalImageViewport();
  sentFeedbackByStudent.clear();
  pendingFeedbackByStudent.clear();
  latestStudentBoardRevisionByStudent.clear();
  latestTeacherSyncTokenByStudent.clear();
  for (const socketId of pendingTeacherSyncTokenByStudent.keys()) clearPendingTeacherSync(socketId);
  for (const cache of [chatHistories, studentNameMap, latestModeByStudent, latestViewportByStudent, latestBoardDataByStudent]) {
    for (const id of Object.keys(cache)) delete cache[id];
  }
  connectedStudentSocketIds.clear();
  studentTileRegistry.setScope(null);
  latestThumbnails = {};
  notebookStudents = {};
  studentListForBoardScope = [];
  if (studentsInfo) {
    studentsInfo.textContent = "0人が接続中";
    tileGrid.dataset.filter = "all";
    renderTiles();
  }
  renderNotebookTiles();
  updateNotebookInfo();
  unreadStudentIds.clear();
  unreadTemplateKindsByStudentId.clear();
  activeChatTargetSocketId = "";
  if (chatTargetSelect) chatTargetSelect.replaceChildren(new Option("生徒を選択", ""));
  if (chatInput) chatInput.value = "";
  if (modalChatInput) modalChatInput.value = "";
  renderChatMessagesForTarget("");
  renderModalChatMessagesForTarget("");
  updateChatBadge();
}

async function activateTeacherClass(classCode, options = {}) {
  const code = String(classCode || "").trim().toUpperCase();
  if (!code) return false;

  if (currentClassCode && currentClassCode !== code) {
    const previousDraftIdentity = getCurrentTeacherDraftIdentity();
    if (teacherBoard?.isBoardDirty) {
      const canSwitch = await confirmTeacherBoardChange(
        "別のクラスに切り替える前に、現在のホワイトボードを保存しますか？"
      );
      if (!canSwitch) return false;
    }
    resetTeacherClassView();
    // 退室完了を待つ間に届いた旧クラスの通知を新しい一覧へ混ぜない。
    currentClassCode = null;
    await socket.emit("leave-class");
    await resetTeacherBoardForNewFile({ draftIdentity: previousDraftIdentity });
  }

  currentClassCode = code;
  role = "teacher";
  setSelectedTeacherClass(code);
  if (statusLabel?.parentElement) statusLabel.parentElement.dataset.identity = code;
  if (classCodeInput) classCodeInput.value = code;
  if (statusLabel) statusLabel.textContent = `クラスコード ${code} で待機中…`;

  const joined = await socket.emit("join-teacher", { classCode: code });
  if (joined === false) {
    currentClassCode = null;
    throw new Error("クラスに参加できませんでした。");
  }
  await socket.emit("teacher-start-class", { classCode: code });
  await socket.emit("joinAsTeacher", { classCode: code });
  if (options.restoreDraft === true) await restoreTeacherDraft(code);
  await teacherForms.refreshForClass();
  return true;
}

socket.on("realtime-disconnected", () => {
  if (statusLabel && currentClassCode) {
    statusLabel.textContent = `再接続中: ${currentClassCode}`;
  }
});

socket.on("realtime-reconnected", () => {
  if (!currentClassCode) return;
  if (currentMonitoringStudentSocketId) {
    void socket.emit("request-highres", {
      classCode: currentClassCode,
      studentSocketId: currentMonitoringStudentSocketId,
    });
  }
  if (statusLabel) {
    statusLabel.textContent = `クラスコード ${currentClassCode} で待機中…`;
  }
});

let teacherLibrary;
async function autoJoinClassFromSession() {
  if (supabaseEnabled) {
    teacherLibrary = createClassLibrary({
      teacher: true, name: authenticatedTeacherProfile?.display_name,
      auth: authApi, board: teacherBoard, api: boardApi, management: managementApi,
      manage: openClassManagement,
      leave: leaveTeacherClass,
      async getClasses() {
        const classes = await managementApi.listClasses();
        saveTeacherClassHints(classes);
        return classes;
      },
      async enter(klass) {
        if (!await activateTeacherClass(klass.class_code, { restoreDraft: true })) return false;
        if (klass.name && statusLabel?.parentElement) {
          statusLabel.parentElement.dataset.identity = klass.name.match(/[0-9０-９]+年[^\s]+組$/u)?.[0] || klass.name;
        }
        return true;
      },
      open: (file, student) => teacherLoadBoardInternal(file.folderPath, file.fileId, { student, silent: true }),
      create: folder => createNewTeacherBoard(folder),
      accountId: authenticatedTeacherId,
      currentId: () => currentBoardFileId,
      syncBoard(index, originalId) {
        if (!originalId || currentBoardOwnerKind !== "teacher") return;
        if (currentBoardFileId && currentBoardFileId !== originalId) return;
        const file = index.byKey.get("f:" + originalId);
        if (file && !file.trashedAt) {
          currentBoardFileId = file.fileId;
          currentBoardFileName = file.fileName.replace(/\.json$/i,"");
          lastUsedFolderPath = file.folderPath || "";
        } else {
          // Retain any open content as a draft without reviving a deleted file on save.
          currentBoardFileId = null;
          currentBoardFileName = lastUsedFolderPath = "";
        }
        scheduleTeacherDraftSave();
      },
      boardMode: () => setTeacherViewMode("whiteboard"),
    });
    await teacherLibrary.home();
    return;
  }
  delete document.body.dataset.library;
  try {
    const res = await fetch("./api/teacher/session", {
      method: "GET",
      headers: { "Content-Type": "application/json" }
    });

    if (!res.ok) {
      console.warn("teacher session not available:", res.status);
      return;
    }

    const data = await res.json();
    if (!data.ok || !data.classCode) {
      console.log("No teacher session classCode");
      return;
    }

    const code = (data.classCode || "").trim();
    if (!code) return;

    currentClassCode = code;

    // 旧 UI の classCodeInput があれば反映
    if (typeof classCodeInput !== "undefined" && classCodeInput) {
      classCodeInput.value = code;
    }

    // 状態を UI に表示
    if (statusLabel) {
      statusLabel.textContent = `クラスコード ${code} で待機中…`;
    }

    // 教員としてクラスに参加（ホワイトボード用）
    socket.emit("join-teacher", { classCode: code });

    // ノート確認アプリ用
    socket.emit("joinAsTeacher", { classCode: code });

    console.log("Auto joined as teacher for class:", code);
  } catch (err) {
    console.error("Failed to auto join teacher session:", err);
  }
}

// ページ読み込み時に自動実行
autoJoinClassFromSession();


// ========= Explorer風 ボード保存/読み込み API ヘルパー =========

// ★★ 追加：Drive 上に保存されている「生徒のニックネーム一覧」を取得する ★★
//   → /api/board/students で action: "listStudents" を処理する想定
async function fetchStudentNicknameList() {
  if (!currentClassCode) {
    throw new Error("クラスコードが設定されていません。");
  }

  if (supabaseEnabled) {
    const classes = await managementApi.listClasses();
    const selectedClass = classes.find(
      (klass) => String(klass.class_code || "").toUpperCase() === String(currentClassCode).toUpperCase()
    );
    if (!selectedClass) return [];
    const students = await managementApi.listStudents(selectedClass.id);
    return students
      .filter((student) => student.active !== false)
      .map((student) => ({
        nickname: student.student_login_id || student.display_name || "",
      }))
      .filter((student) => student.nickname);
  }

  const res = await fetch(`${BOARD_API_BASE}/students`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "listStudents",
      classCode: currentClassCode
    })
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("students API error", res.status, text);
    throw new Error(`生徒一覧 API が失敗しました (status=${res.status})`);
  }

  const json = await res.json();
  if (!json.ok) {
    throw new Error(json.message || "生徒一覧の取得に失敗しました。");
  }

  // 形式は [ "Aさん", "Bさん" ] でも [{ nickname: "Aさん" }, ...] でも対応
  const raw = json.students || json.studentList || [];
  const list = raw
    .map((s) =>
      typeof s === "string"
        ? { nickname: s }
        : { nickname: s.nickname || "" }
    )
    .filter((s) => s.nickname && s.nickname.trim());

  return list;
}

async function fetchFolderList() {
  if (!currentClassCode) {
    throw new Error("クラスコードが設定されていません。");
  }

  // ★ スコープに応じて role / nickname を切り替える
  const isStudentScope =
    boardScopeMode === "student" && boardScopeStudentNickname.trim() !== "";

  const payload = {
    action: "listFolders",
    role: isStudentScope ? "student" : "teacher",
    classCode: currentClassCode
  };

  if (isStudentScope) {
    payload.nickname = boardScopeStudentNickname.trim();
  }

  if (boardApi.enabled) {
    const json = await boardApi.listFolders(payload);
    const folders = json.folders || [];
    return folders.map((f) => {
      const path = f.path || f.folderPath || "";
      const name = f.name || path || "(folder)";
      return { path, name };
    });
  }

  const res = await fetch(`${BOARD_API_BASE}/folders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const text = await res.text();
    console.error("folders API error", res.status, text);
    throw new Error(`フォルダ一覧 API が失敗しました (status=${res.status})`);
  }

  const json = await res.json();
  if (!json.ok) {
    throw new Error(json.message || "フォルダ一覧の取得に失敗しました。");
  }

  const folders = json.folders || [];
  return folders.map((f) => {
    const path = f.path || f.folderPath || "";
    const name = f.name || path || "(未命名フォルダ)";
    return { path, name };
  });
}


async function fetchFileList(folderPath) {
  if (!currentClassCode) {
    throw new Error("クラスコードが設定されていません。");
  }

  const isStudentScope =
    boardScopeMode === "student" && boardScopeStudentNickname.trim() !== "";

  const payload = {
    action: "listBoards",
    role: isStudentScope ? "student" : "teacher",
    classCode: currentClassCode,
    folderPath: folderPath || ""
  };

  if (isStudentScope) {
    payload.nickname = boardScopeStudentNickname.trim();
  }

  if (boardApi.enabled) {
    const json = await boardApi.listBoards(payload);
    if (!json.ok) throw new Error(json.message || "Failed to load board list.");
    return json.files || [];
  }

  const res = await fetch(`${BOARD_API_BASE}/list`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });

  const json = await res.json();
  if (!json.ok) {
    throw new Error(json.message || "ファイル一覧の取得に失敗しました。");
  }
  return json.files || [];
}



// ========= ボード保存/読み込みモーダル生成 =========

function createBoardDialogIfNeeded() {
  if (boardDialogOverlay) return;

  boardDialogOverlay = document.createElement("div");
  boardDialogOverlay.id = "boardDialogOverlay";
  boardDialogOverlay.className = "board-dialog-overlay";

  boardDialogOverlay.innerHTML = `
    <div class="board-dialog">
      <div class="board-dialog-header">
        <span id="boardDialogTitle"></span>
        <button id="boardDialogCloseBtn" class="board-dialog-close">×</button>
      </div>

      <!-- ★ 追加：どの領域を見ているかの切り替え（生徒はプルダウン） -->
      <div class="board-dialog-scope">
        <label>
          <input type="radio" name="boardScope" value="teacher" checked>
          教員用ボード
        </label>
        <label style="margin-left: 8px;">
          <input type="radio" name="boardScope" value="student">
          生徒ボード：
        </label>
        <select
          id="boardDialogStudentSelect"
          class="board-dialog-select-small"
        >
          <option value="">生徒を選択</option>
        </select>
      </div>

      <div class="board-dialog-body">
        <div class="board-dialog-left">
          <h3>フォルダ</h3>
          <ul id="boardDialogFolderList" class="board-dialog-list"></ul>
        </div>
        <div class="board-dialog-right">
          <h3>ファイル</h3>
          <ul id="boardDialogFileList" class="board-dialog-list"></ul>
        </div>
      </div>

      <div class="board-dialog-footer">
        <div id="boardDialogSaveArea">
          <label class="board-dialog-field">
            フォルダ名（新規も可）:
            <input id="boardDialogFolderInput" type="text" placeholder="例: 単元1/一次関数" />
          </label>
          <label class="board-dialog-field">
            ファイル名:
            <input id="boardDialogFileNameInput" type="text" placeholder="例: 第1回_授業" />
          </label>
          <button id="boardDialogSaveBtn" class="topbar-btn">保存</button>
        </div>

        <div id="boardDialogLoadArea">
          <span class="board-dialog-hint">読み込みたいファイルを選択してください。</span>
          <button id="boardDialogLoadBtn" class="topbar-btn">読み込み</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(boardDialogOverlay);

  // ★ 追加：スコープ切り替え＆生徒セレクトのイベント
  const scopeTeacherRadio = document.querySelector(
    'input[name="boardScope"][value="teacher"]'
  );
  const scopeStudentRadio = document.querySelector(
    'input[name="boardScope"][value="student"]'
  );
  const studentSelect = document.getElementById("boardDialogStudentSelect");

  // スコープ変更時に状態を更新してフォルダ一覧を再読込
  function updateBoardScopeFromUI() {
    boardDialogSelectedFolder = "";
    document.getElementById("boardDialogFolderInput").value = "";
    if (scopeStudentRadio && scopeStudentRadio.checked) {
      boardScopeMode = "student";
    } else {
      boardScopeMode = "teacher";
    }

    if (boardScopeMode === "student" && studentSelect) {
      boardScopeStudentNickname = studentSelect.value.trim();
    } else {
      boardScopeStudentNickname = "";
    }

    // スコープが変わったら、フォルダ/ファイルを再読み込み
    reloadFolderList();
  }

  if (scopeTeacherRadio) {
    scopeTeacherRadio.addEventListener("change", updateBoardScopeFromUI);
  }
  if (scopeStudentRadio) {
    scopeStudentRadio.addEventListener("change", updateBoardScopeFromUI);
  }
  if (studentSelect) {
    studentSelect.addEventListener("change", updateBoardScopeFromUI);
  }

  const closeBtn = document.getElementById("boardDialogCloseBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      closeBoardDialog();
    });
  }

  boardDialogOverlay.addEventListener("click", e => {
    if (e.target === boardDialogOverlay) {
      closeBoardDialog();
    }
  });

  const saveBtn = document.getElementById("boardDialogSaveBtn");
  if (saveBtn) {
    saveBtn.addEventListener("click", onClickSaveConfirm);
  }

  const loadBtn = document.getElementById("boardDialogLoadBtn");
  if (loadBtn) {
    loadBtn.addEventListener("click", onClickLoadConfirm);
  }
}

function openBoardDialog(mode, options = {}) {
  if (!currentClassCode) {
    alert("先にクラスコードを入力して「開始」してください。");
    return;
  }
  if (!teacherBoard || typeof teacherBoard.exportBoardData !== "function") {
    alert("ホワイトボードが初期化されていません。");
    return;
  }

  boardDialogMode = mode === "load" ? "load" : "save";
  boardDialogAfterSave = boardDialogMode === "save" && typeof options.onSaveSuccess === "function"
    ? options.onSaveSuccess
    : null;
  createBoardDialogIfNeeded();
  boardDialogRevision += 1;
  const revision = ++boardStudentListRevision;
  boardScopeMode = currentBoardOwnerKind;
  boardScopeStudentNickname = currentBoardOwnerStudentId;
  boardDialogOverlay.querySelector(`input[name="boardScope"][value="${boardScopeMode}"]`).checked = true;

  const titleEl = document.getElementById("boardDialogTitle");
  const saveArea = document.getElementById("boardDialogSaveArea");
  const loadArea = document.getElementById("boardDialogLoadArea");
  const folderInput = document.getElementById("boardDialogFolderInput");
  const fileNameInput = document.getElementById("boardDialogFileNameInput");

  if (titleEl) {
    titleEl.textContent =
      boardDialogMode === "save" ? "ホワイトボードを保存" : "ホワイトボードを開く";
  }

  if (saveArea && loadArea) {
    if (boardDialogMode === "save") {
      saveArea.style.display = "flex";
      loadArea.style.display = "none";
    } else {
      saveArea.style.display = "none";
      loadArea.style.display = "flex";
    }
  }

  boardDialogSelectedFileId = null;
  boardDialogSelectedFolder = lastUsedFolderPath || "";

  if (folderInput) {
    if (boardDialogMode === "save") {
      folderInput.value = boardDialogSelectedFolder;
    } else {
      folderInput.value = "";
    }
  }
  if (fileNameInput && boardDialogMode === "save") {
    fileNameInput.value = "";
  }

  boardDialogOverlay.classList.add("show");

  // ★★ ここで「Drive 上の生徒一覧」を読み込んでプルダウンを更新 ★★
  document.getElementById("boardDialogFolderList").innerHTML = '<li class="loading-inline" role="status">準備中…</li>';
  document.getElementById("boardDialogFileList").replaceChildren();
  reloadStudentListForBoardScope(revision).finally(() => {
    if (revision === boardStudentListRevision) reloadFolderList();
  });
}

function closeBoardDialog() {
  clearLoading("board");
  boardDialogRevision += 1;
  boardStudentListRevision += 1;
  boardDialogAfterSave = null;
  if (boardDialogOverlay) {
    boardDialogOverlay.classList.remove("show");
  }
}

// ★ 生徒一覧プルダウンを更新（Drive 上の情報ベース）
async function reloadStudentListForBoardScope(revision) {
  const studentSelect = document.getElementById("boardDialogStudentSelect");
  if (!studentSelect) return;

  // 一旦「読み込み中」にする
  studentSelect.innerHTML = "";
  const loadingOpt = document.createElement("option");
  loadingOpt.value = "";
  loadingOpt.textContent = "生徒一覧を取得中…";
  studentSelect.appendChild(loadingOpt);

  try {
    const list = await fetchStudentNicknameList();
    if (revision !== boardStudentListRevision) return;
    // 内部配列も更新しておく（他の処理でも使うかもしれないので）
    studentListForBoardScope = list.map((s) => ({
      socketId: "", // Drive ベースなので socketId は空でOK
      nickname: s.nickname
    }));

    updateBoardDialogStudentSelect();
  } catch (err) {
    if (revision !== boardStudentListRevision) return;
    console.error("reloadStudentListForBoardScope error", err);
    studentSelect.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "生徒一覧の取得に失敗しました";
    studentSelect.appendChild(opt);
  }
}

// ★ 生徒一覧プルダウンを、内部の studentListForBoardScope から作り直す
function updateBoardDialogStudentSelect() {
  const studentSelect = document.getElementById("boardDialogStudentSelect");
  if (!studentSelect) return;

  const currentValue = boardScopeStudentNickname;

  studentSelect.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "生徒を選択";
  studentSelect.appendChild(placeholder);

  studentListForBoardScope.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.nickname || "";
    opt.textContent = s.nickname || s.socketId;
    studentSelect.appendChild(opt);
  });

  // 以前選んでいた生徒がいれば維持
  if (currentValue) {
    const found = Array.from(studentSelect.options).find(
      o => o.value === currentValue
    );
    if (found) {
      found.selected = true;
    }
  }

  // 内部状態も同期
  if (studentSelect.value) {
    boardScopeStudentNickname = studentSelect.value.trim();
  } else {
    boardScopeStudentNickname = "";
  }
}


// ========= フォルダ一覧の再読み込み =========
async function reloadFolderList() {
  clearLoading("board");
  const revision = ++boardDialogRevision;
  boardDialogSelectedFileId = null;
  const folderListEl = document.getElementById("boardDialogFolderList");
  const fileListEl = document.getElementById("boardDialogFileList");
  if (!folderListEl || !fileListEl) return;

  // ★ 生徒ボードモードで生徒未選択ならメッセージを出して return
  if (
    boardScopeMode === "student" &&
    (!boardScopeStudentNickname || !boardScopeStudentNickname.trim())
  ) {
    folderListEl.innerHTML =
      "<li>生徒ボードを開くには、上のプルダウンから生徒を選択してください。</li>";
    fileListEl.innerHTML = "";
    return;
  }

  folderListEl.innerHTML = `<li class="loading-inline" role="status">読み込み中…</li>`;
  fileListEl.innerHTML = "";

  try {
    const folders = await fetchFolderList();
    if (revision !== boardDialogRevision) return;

    folderListEl.innerHTML = "";

    const rootLi = document.createElement("li");
    rootLi.textContent =
      boardScopeMode === "student" ? "(生徒フォルダ直下)" : "(クラス直下)";
    rootLi.dataset.folderPath = "";
    rootLi.classList.add("board-dialog-folder-item");
    if (!boardDialogSelectedFolder) {
      rootLi.classList.add("selected");
    }
    rootLi.addEventListener("click", () => {
      selectFolder("");
    });
    folderListEl.appendChild(rootLi);

    folders.forEach((f) => {
      const li = document.createElement("li");
      li.textContent = f.name;
      li.dataset.folderPath = f.path;
      li.classList.add("board-dialog-folder-item");
      if (f.path === boardDialogSelectedFolder) {
        li.classList.add("selected");
      }
      li.addEventListener("click", () => {
        selectFolder(f.path);
      });
      folderListEl.appendChild(li);
    });

    reloadFileList(boardDialogSelectedFolder);
  } catch (err) {
    if (revision !== boardDialogRevision) return;
    console.error(err);
    alert("フォルダ一覧の取得中にエラーが発生しました。");
    folderListEl.innerHTML = `<li>フォルダ一覧の取得に失敗しました</li>`;
  }
}



async function reloadFileList(folderPath) {
  clearLoading("board");
  const revision = ++boardDialogRevision;
  const fileListEl = document.getElementById("boardDialogFileList");
  const fileNameInput = document.getElementById("boardDialogFileNameInput");
  if (!fileListEl) return;

  fileListEl.innerHTML = `<li class="loading-inline" role="status">読み込み中…</li>`;
  boardDialogSelectedFileId = null;

  try {
    const files = await fetchFileList(folderPath);
    if (revision !== boardDialogRevision) return;

    fileListEl.innerHTML = "";

    if (files.length === 0) {
      const li = document.createElement("li");
      li.textContent = "このフォルダにはまだファイルがありません。";
      li.classList.add("board-dialog-file-empty");
      fileListEl.appendChild(li);
      return;
    }

    files.forEach(file => {
      const li = document.createElement("li");
      li.classList.add("board-dialog-file-item");
      li.dataset.fileId = file.fileId;

      const dateStr = file.lastUpdated
        ? new Date(file.lastUpdated).toLocaleString()
        : "";

      li.textContent = dateStr
        ? `${file.fileName}（${dateStr}）`
        : file.fileName;

      li.addEventListener("click", () => {
        clearLoading("board");
        boardDialogRevision += 1;
        Array.from(fileListEl.querySelectorAll(".board-dialog-file-item")).forEach(el =>
          el.classList.remove("selected")
        );
        li.classList.add("selected");

        boardDialogSelectedFileId = file.fileId;

        if (boardDialogMode === "save" && fileNameInput) {
          fileNameInput.value = file.fileName;
        }
      });

      fileListEl.appendChild(li);
    });
  } catch (err) {
    if (revision !== boardDialogRevision) return;
    console.error(err);
    alert("ファイル一覧の取得中にエラーが発生しました。");
    fileListEl.innerHTML = `<li>ファイル一覧の取得に失敗しました</li>`;
  }
}

function selectFolder(folderPath) {
  boardDialogSelectedFolder = folderPath || "";

  const folderListEl = document.getElementById("boardDialogFolderList");
  const folderInput = document.getElementById("boardDialogFolderInput");

  if (folderListEl) {
    Array.from(folderListEl.querySelectorAll(".board-dialog-folder-item")).forEach(el =>
      el.classList.remove("selected")
    );
    const target = Array.from(folderListEl.querySelectorAll(".board-dialog-folder-item")).find(
      el => (el.dataset.folderPath || "") === boardDialogSelectedFolder
    );
    if (target) {
      target.classList.add("selected");
    }
  }

  if (folderInput && boardDialogMode === "save") {
    folderInput.value = boardDialogSelectedFolder;
  }

  reloadFileList(boardDialogSelectedFolder);

}

async function teacherSaveBoardInternal(folderPath, fileName, overwriteFileId, options = {}) {
  const silent = options.silent === true;
  if (boardFileSaveInFlight) {
    if (!silent) alert("保存処理中です。完了するまでお待ちください。");
    return false;
  }
  boardFileSaveInFlight = true;
  const finishLoading = beginLoading("ボードを保存しています…");
  try {
    console.log("[teacherSaveBoardInternal] start", {
      folderPath,
      fileName,
      overwriteFileId,
      currentClassCode
    });

    if (!currentClassCode) {
      if (!silent) alert("先にクラスコードを入力して「開始」してください。");
      return false;
    }
    if (!teacherBoard || typeof teacherBoard.exportBoardData !== "function") {
      if (!silent) alert("ホワイトボードの状態を取得できません。");
      return false;
    }

    // 閲覧中の保存先はダイアログから確定した時だけ使う。
    const ownerKind = options.fromDialog ? boardScopeMode : currentBoardOwnerKind;
    const nickname = (options.fromDialog ? boardScopeStudentNickname : currentBoardOwnerStudentId).trim();
    const isStudentScope = ownerKind === "student";
    if (isStudentScope && !nickname) {
      if (!silent) alert("生徒ボードに保存するには、ニックネームを入力してください。");
      return false;
    }

    const draftIdentityBeforeSave = getCurrentTeacherDraftIdentity();
    const saveLifecycle = captureTeacherBoardLifecycle();
    const saveRevision = teacherBoard.getRevision?.();
    const boardData = teacherBoard.exportBoardData();
    console.log("[teacherSaveBoardInternal] boardData exported");

    let finalFileName = (fileName || "").trim();
    if (!finalFileName) {
      // ファイル名未入力時のデフォルト（ISO文字列）
      finalFileName = new Date()
        .toISOString()
        .slice(0, 16)
        .replace("T", "_")
        .replace(/:/g, "-");
    }

    const payload = {
      action: "saveBoard",
      role: isStudentScope ? "student" : "teacher",
      fromDialog: !!options.fromDialog,
      classCode: currentClassCode,
      folderPath: (folderPath || "").trim(),
      fileName: finalFileName,
      boardData
    };

    if (isStudentScope) {
      payload.nickname = nickname;
    }

    // ★ 上書き対象の fileId があれば付けて送る
    if (overwriteFileId) {
      payload.fileId = overwriteFileId;
    }

    console.log("[teacherSaveBoardInternal] sending fetch", {
      url: `${BOARD_API_BASE}/save`,
      payload
    });

    let res = { ok: true, status: 200 };
    let json = {};
    if (boardApi.enabled) {
      json = await boardApi.saveBoard(payload);
    } else {
      res = await fetch(`${BOARD_API_BASE}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      const text = await res.text();
      try {
        json = JSON.parse(text);
      } catch (e) {
        console.warn("[teacherSaveBoardInternal] response is not JSON", text);
      }
    }

    console.log("[teacherSaveBoardInternal] response", res.status, json);

    if (!res.ok || json.ok === false) {
      if (!silent) alert(
        (json && json.message) ||
        `ホワイトボードの保存に失敗しました。（status=${res.status}）`
      );
      return false;
    }

    if (!isTeacherBoardContextCurrent(saveLifecycle)) {
      return false;
    }
    teacherBoard.applyAssetReferences?.(json.assetReferences);

    const mode = json.mode || (overwriteFileId ? "update" : "create");

    // ★ 今保存したファイルの情報を覚えておく（上書き保存ボタン用）
    if (json.fileId) {
      currentBoardFileId = json.fileId;
    } else if (overwriteFileId) {
      currentBoardFileId = overwriteFileId;
    }

    // GAS 側から fileName が返ってくるならそれを元に拡張子なしを保存
    if (json.fileName) {
      currentBoardFileName = json.fileName.replace(/\.json$/i, "");
    } else {
      currentBoardFileName = finalFileName;
    }
    currentBoardOwnerKind = isStudentScope ? "student" : "teacher";
    currentBoardOwnerStudentId = isStudentScope ? nickname.toLowerCase() : "";

    lastUsedFolderPath = (json.folderPath ?? folderPath ?? "").trim();

    // ★ ここで「保存済み」にする（dirty フラグをリセット）
    const savedCurrentRevision = typeof teacherBoard.markSaved === "function"
      ? teacherBoard.markSaved(saveRevision)
      : true;
    if (savedCurrentRevision === false) {
      const latestDraftIdentity = getCurrentTeacherDraftIdentity();
      const latestDraftSaved = await persistTeacherDraftNow();
      if (
        latestDraftSaved
        && createTeacherDraftKey(latestDraftIdentity) !== createTeacherDraftKey(draftIdentityBeforeSave)
      ) {
        await teacherDraftStore.clear(draftIdentityBeforeSave);
      }
    } else {
      await clearTeacherDraft(draftIdentityBeforeSave);
    }

    const saveStayedCurrent = savedCurrentRevision !== false && !teacherBoard.isBoardDirty;
    if (!saveStayedCurrent) await persistTeacherDraftNow();

    const savedMessage = json.message ||
      (mode === "update"
        ? "ホワイトボードを上書き保存しました。"
        : "ホワイトボードを保存しました。");
    if (!silent) {
      alert(!saveStayedCurrent
        ? `${savedMessage}\n保存中に加えた変更はまだ未保存です。もう一度保存してください。`
        : savedMessage);
    }
    if (saveStayedCurrent) closeBoardDialog();
    return saveStayedCurrent;
  } catch (err) {
    console.error("[teacherSaveBoardInternal] error", err);
    if (!silent) alert("ホワイトボードの保存に失敗しました: " + err);
    return false;
  } finally {
    finishLoading();
    boardFileSaveInFlight = false;
  }
}





async function teacherLoadBoardInternal(folderPath, fileId, options = {}) {
  if (!currentClassCode) {
    alert("先にクラスコードを入力して「開始」してください。");
    return;
  }
  if (!teacherBoard || typeof teacherBoard.importBoardData !== "function") {
    alert("ホワイトボードに読み込めません。");
    return;
  }
  if (!fileId) {
    alert("読み込むファイルを選択してください。");
    return;
  }
  if (
    teacherBoard.isBoardDirty &&
    !window.confirm(
      "現在のホワイトボードには未保存の変更があります。\n" +
      "別のファイルを開くと、この変更は失われます。\n\n" +
      "保存せずにファイルを開きますか？"
    )
  ) {
    return;
  }

  const fromLibrary = Object.hasOwn(options, "student");
  const isStudentScope = fromLibrary ? !!options.student : boardScopeMode === "student";
  const studentLoginId = fromLibrary ? options.student?.student_login_id : boardScopeStudentNickname;
  if (isStudentScope && !studentLoginId?.trim()) {
    alert("生徒ボードを開くには、ニックネームを入力してください。");
    return;
  }
  const revision = ++boardDialogRevision;
  const lifecycle = captureTeacherBoardLifecycle();
  const isCurrent = () => revision === boardDialogRevision && isTeacherBoardLifecycleCurrent(lifecycle);
  const payload = {
    action: "loadBoard",
    role: isStudentScope ? "student" : "teacher",
    classCode: currentClassCode,
    folderPath: (folderPath || "").trim(),
    fileId,
  };
  if (isStudentScope) {
    payload.nickname = studentLoginId.trim();
    if (options.student) payload.studentId = options.student.id;
  }

  const finishLoading = options.silent ? null : beginLoading("ボードを開いています…", { key: "board" });
  try {
    let json;
    if (boardApi.enabled) {
      json = await boardApi.loadBoard(payload);
    } else {
      const res = await fetch(`${BOARD_API_BASE}/load`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      json = await res.json();
    }
    if (!isCurrent()) {
      releaseUnusedBoardImages(json?.boardData);
      return;
    }
    if (!json.ok || !json.boardData) {
      alert(json.message || "ホワイトボードの読み込みに失敗しました。");
      return;
    }
    applyTeacherBoardFile({
      boardData: json.boardData,
      fileId: json.fileId || fileId,
      fileName: json.fileName || "",
      ownerKind: payload.role,
      ownerStudentId: payload.nickname,
      folderPath: json.folderPath ?? payload.folderPath,
    });
    closeBoardDialog();
    if (!options.silent) alert("ホワイトボードを読み込みました。");
    return true;
  } catch (err) {
    if (revision !== boardDialogRevision) return;
    console.error(err);
    alert("ホワイトボードの読み込み中にエラーが発生しました: " + err);
  } finally {
    finishLoading?.();
  }
}

function releaseUnusedBoardImages(data) {
  for (const url of teacherBoard._collectAssetObjectUrls?.(data) || []) {
    URL.revokeObjectURL(url);
  }
}

// 画面と保存先を同時に切り替える。下書きの削除は保存キューで順番に実行される。
function applyTeacherBoardFile({ boardData, fileId, fileName, ownerKind, ownerStudentId, folderPath }) {
  const previousIdentity = getCurrentTeacherDraftIdentity();
  beginTeacherBoardLifecycleChange();
  teacherBoard.importBoardData(boardData);
  teacherBoard.markSaved?.();
  currentBoardFileId = fileId;
  currentBoardFileName = String(fileName || "").replace(/\.json$/i, "");
  currentBoardOwnerKind = ownerKind;
  currentBoardOwnerStudentId = String(ownerStudentId || "").trim().toLowerCase();
  lastUsedFolderPath = folderPath || "";
  void clearTeacherDraft(previousIdentity);
}

async function onClickSaveConfirm() {
  console.log("[BoardDialog] Save button clicked");

  const folderInput = document.getElementById("boardDialogFolderInput");
  const folderPath = folderInput ? folderInput.value.trim() : "";

  const fileNameInput = document.getElementById("boardDialogFileNameInput");
  const fileName = fileNameInput ? fileNameInput.value.trim() : "";

  // 既存ファイルを選択していれば boardDialogSelectedFileId に入っている
  if (boardDialogSelectedFileId && boardDialogSelectedFileId !== currentBoardFileId &&
      !window.confirm("選択したファイルの内容を上書きしますか？")) return;
  const afterSave = boardDialogAfterSave;
  const saved = await teacherSaveBoardInternal(folderPath, fileName, boardDialogSelectedFileId, { fromDialog: true });
  if (saved && afterSave) await afterSave();
}



function onClickLoadConfirm() {
  console.log("[BoardDialog] Load button clicked");

  if (!boardDialogSelectedFileId) {
    alert("読み込みたいファイルを選択してください。");
    return;
  }

  teacherLoadBoardInternal(boardDialogSelectedFolder, boardDialogSelectedFileId);
}

if (teacherOpenSaveDialogBtn) {
  teacherOpenSaveDialogBtn.addEventListener("click", () => {
    if (assignmentReviewState && currentBoardFileId && currentBoardFileName) {
      void teacherSaveBoardInternal(
        lastUsedFolderPath || "",
        currentBoardFileName,
        currentBoardFileId
      );
      return;
    }
    openBoardDialog("save");
  });
}

if (teacherOpenLoadDialogBtn) {
  teacherOpenLoadDialogBtn.addEventListener("click", () => {
    if (assignmentReviewState) {
      alert("別のファイルを開くには、先に課題チェックを終了してください。");
      return;
    }
    if (!teacherLibrary) return openBoardDialog("load");
    document.getElementById("fileMenuDropdown")?.classList.add("hidden");
    setTeacherViewMode("whiteboard");
    teacherLibrary.showFiles();
  });
}

let distributionInFlight = false;

function showBoardChangeSaveDecision(message, options = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "workflow-dialog-backdrop board-change-confirmation";
    const dialog = document.createElement("section");
    dialog.className = "workflow-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");

    const header = document.createElement("header");
    header.className = "workflow-dialog-header";
    const heading = document.createElement("div");
    const kicker = document.createElement("p");
    kicker.className = "workflow-dialog-kicker";
    kicker.textContent = "未保存の変更があります";
    const title = document.createElement("h2");
    title.textContent = "保存を確認";
    heading.append(kicker, title);
    header.appendChild(heading);

    const description = document.createElement("p");
    description.className = "workflow-dialog-description";
    description.textContent = message;

    const actions = document.createElement("footer");
    actions.className = "workflow-dialog-actions";
    const cancelButton = document.createElement("button");
    cancelButton.className = "form-secondary-btn";
    cancelButton.type = "button";
    cancelButton.textContent = "キャンセル";
    const discardButton = document.createElement("button");
    discardButton.className = "form-secondary-btn";
    discardButton.type = "button";
    discardButton.textContent = options.discardLabel || "保存せずに切り替える";
    const saveButton = document.createElement("button");
    saveButton.className = "form-primary-btn";
    saveButton.type = "button";
    saveButton.textContent = "保存する";
    actions.append(cancelButton, discardButton, saveButton);
    dialog.append(header, description, actions);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    const finish = (choice) => {
      backdrop.remove();
      resolve(choice);
    };
    cancelButton.addEventListener("click", () => finish("cancel"));
    discardButton.addEventListener("click", () => finish("discard"));
    saveButton.addEventListener("click", () => finish("save"));
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) finish("cancel");
    });
    saveButton.focus();
  });
}

async function resetTeacherBoardForNewFile(options = {}) {
  const previousDraftIdentity = options.draftIdentity || getCurrentTeacherDraftIdentity();
  beginTeacherBoardLifecycleChange();
  teacherBoard.newBoard();
  lastUsedFolderPath = "";
  currentBoardFileId = null;
  currentBoardFileName = "";
  currentBoardOwnerKind = "teacher";
  currentBoardOwnerStudentId = "";
  boardScopeMode = "teacher";
  boardScopeStudentNickname = "";
  if (previousDraftIdentity) await teacherDraftStore.clear(previousDraftIdentity);
}

async function createNewTeacherBoard(folder = "") {
  document.getElementById("fileMenuDropdown")?.classList.add("hidden");
  if (assignmentReviewState) {
    alert("新しいホワイトボードを作成するには、先に課題チェックを終了してください。");
    return;
  }

  if (teacherBoard?.isBoardDirty) {
    const choice = await showBoardChangeSaveDecision(
      "新しいホワイトボードを作成する前に、現在のホワイトボードを保存しますか？",
      { discardLabel: "保存せずに新規作成" }
    );
    if (choice === "cancel") return;
    if (choice === "save") {
      if (!currentBoardFileId || !currentBoardFileName) {
        openBoardDialog("save", { async onSaveSuccess() {
          await resetTeacherBoardForNewFile();
          lastUsedFolderPath = folder;
          teacherLibrary?.close();
          setTeacherViewMode("whiteboard");
        } });
        return;
      }
      const saved = await teacherSaveBoardInternal(
        lastUsedFolderPath || "",
        currentBoardFileName,
        currentBoardFileId,
        { silent: true }
      );
      if (!saved) return;
    }
  }

  await resetTeacherBoardForNewFile();
  lastUsedFolderPath = folder;
  return true;
}

teacherNewBoardBtn?.addEventListener("click", async () => {
  if (await createNewTeacherBoard()) {
    teacherLibrary?.close();
    setTeacherViewMode("whiteboard");
  }
});

async function confirmTeacherBoardChange(message) {
  if (!teacherBoard?.isBoardDirty) return true;
  const choice = await showBoardChangeSaveDecision(message);
  if (choice === "cancel") return false;
  if (choice === "discard") return true;
  if (!currentBoardFileId || !currentBoardFileName) {
    alert("このボードはまだ保存されていません。先にファイルメニューの「保存...」で保存してください。");
    openBoardDialog("save");
    return false;
  }
  return teacherSaveBoardInternal(
    lastUsedFolderPath || "",
    currentBoardFileName,
    currentBoardFileId,
    { silent: true }
  );
}

function defaultDistributionTitle() {
  if (currentBoardFileName) return currentBoardFileName;
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((value, index) => index === 0 ? String(value) : String(value).padStart(2, "0"))
    .join("-");
  const time = [now.getHours(), now.getMinutes()]
    .map(value => String(value).padStart(2, "0"))
    .join("-");
  return `配布資料_${date}_${time}`;
}

function setDistributionDialogOpen(open) {
  distributionDialogBackdrop?.classList.toggle("hidden", !open);
  if (!open && distributionDialogStatus) {
    distributionDialogStatus.textContent = "";
    distributionDialogStatus.classList.remove("error");
  }
}

function openDistributionDialog() {
  if (distributionInFlight) return;
  if (assignmentReviewState) {
    alert("一斉配布を行うには、先に課題チェックを終了してください。");
    return;
  }
  if (!supabaseEnabled || !boardApi.enabled) {
    alert("クラス一斉配布は Supabase 版で利用できます。");
    return;
  }
  if (!currentClassCode) {
    alert("先に配布先のクラスを開始してください。");
    return;
  }
  if (!teacherBoard || typeof teacherBoard.exportBoardData !== "function") {
    alert("現在のホワイトボードを取得できません。");
    return;
  }
  if (distributionTitleInput) distributionTitleInput.value = defaultDistributionTitle();
  const materialOption = document.querySelector('input[name="distributionKind"][value="material"]');
  if (materialOption) materialOption.checked = true;
  setDistributionDialogOpen(true);
  distributionTitleInput?.focus();
  distributionTitleInput?.select();
}

async function distributeCurrentBoardToClass(title, distributionKind) {
  if (distributionInFlight) return;
  if (!title) {
    if (distributionDialogStatus) {
      distributionDialogStatus.textContent = "生徒に表示する名前を入力してください。";
      distributionDialogStatus.classList.add("error");
    }
    return;
  }
  if (title.length > 120) {
    if (distributionDialogStatus) {
      distributionDialogStatus.textContent = "名前は120文字以内にしてください。";
      distributionDialogStatus.classList.add("error");
    }
    return;
  }

  distributionInFlight = true;
  teacherDistributeBoardBtn.disabled = true;
  teacherDistributeBoardBtn.innerHTML = '<span class="material-symbols-rounded">hourglass_top</span> 配布中…';
  if (distributionDialogSubmitBtn) {
    distributionDialogSubmitBtn.disabled = true;
    distributionDialogSubmitBtn.textContent = "配布中…";
  }

  try {
    const classes = await managementApi.listClasses();
    managedClasses = classes;
    saveTeacherClassHints(classes);
    const selectedClass = classes.find(
      klass => String(klass.class_code || "").toUpperCase() === currentClassCode.toUpperCase()
    );
    if (!selectedClass) {
      throw new Error("現在のクラスを教師アカウントから確認できませんでした。");
    }

    const draftIdentityBeforeSave = getCurrentTeacherDraftIdentity();
    const saveRevision = teacherBoard.getRevision?.();
    const boardData = teacherBoard.exportBoardData();
    const tracksCurrentTeacherFile = currentBoardOwnerKind === "teacher";
    const sourceFileName = tracksCurrentTeacherFile && currentBoardFileName
      ? currentBoardFileName
      : title;
    const savePayload = {
      action: "saveBoard",
      role: "teacher",
      classCode: currentClassCode,
      folderPath: tracksCurrentTeacherFile ? (lastUsedFolderPath || "") : "",
      fileName: sourceFileName,
      boardData,
    };
    if (tracksCurrentTeacherFile && currentBoardFileId) {
      savePayload.fileId = currentBoardFileId;
    }

    const savedSource = await boardApi.saveBoard(savePayload);
    teacherBoard.applyAssetReferences?.(savedSource.assetReferences);
    if (tracksCurrentTeacherFile) {
      currentBoardFileId = savedSource.fileId;
      currentBoardFileName = String(savedSource.fileName || sourceFileName).replace(/\.json$/i, "");
      lastUsedFolderPath = savedSource.folderPath ?? savePayload.folderPath;
      currentBoardOwnerKind = "teacher";
      currentBoardOwnerStudentId = "";
      const savedCurrentRevision = teacherBoard.markSaved?.(saveRevision);
      if (savedCurrentRevision === false) {
        const latestDraftIdentity = getCurrentTeacherDraftIdentity();
        const latestDraftSaved = await persistTeacherDraftNow();
        if (
          latestDraftSaved
          && createTeacherDraftKey(latestDraftIdentity) !== createTeacherDraftKey(draftIdentityBeforeSave)
        ) {
          await teacherDraftStore.clear(draftIdentityBeforeSave);
        }
      } else {
        await clearTeacherDraft(draftIdentityBeforeSave);
      }
    }

    const result = await managementApi.copyBoardToClass({
      sourceBoardId: savedSource.fileId,
      classId: selectedClass.id,
      title,
      targetFolderPath: "",
      distributionKind,
    });
    const copiedCount = Number(result.copiedCount) || 0;
    setDistributionDialogOpen(false);
    const kindLabel = distributionKind === "assignment" ? "課題" : "資料";
    alert(`「${title}」を${kindLabel}として ${copiedCount} 人の生徒に配布しました。\n${distributionKind === "assignment" ? "未提出の生徒には課題通知が表示されます。" : "生徒は「ファイルを開く」から開けます。"}`);
  } catch (error) {
    console.error("Failed to distribute the current board", error);
    if (distributionDialogStatus) {
      distributionDialogStatus.textContent = `配布に失敗しました: ${error?.message || error}`;
      distributionDialogStatus.classList.add("error");
    }
  } finally {
    distributionInFlight = false;
    teacherDistributeBoardBtn.disabled = false;
    teacherDistributeBoardBtn.innerHTML = '<span class="material-symbols-rounded">send</span> クラス全員に配布';
    if (distributionDialogSubmitBtn) {
      distributionDialogSubmitBtn.disabled = false;
      distributionDialogSubmitBtn.textContent = "配布する";
    }
  }
}

if (teacherDistributeBoardBtn) {
  teacherDistributeBoardBtn.addEventListener("click", openDistributionDialog);
}

distributionDialogCloseBtn?.addEventListener("click", () => setDistributionDialogOpen(false));
distributionDialogCancelBtn?.addEventListener("click", () => setDistributionDialogOpen(false));
distributionDialogBackdrop?.addEventListener("click", (event) => {
  if (event.target === distributionDialogBackdrop && !distributionInFlight) {
    setDistributionDialogOpen(false);
  }
});
distributionDialogSubmitBtn?.addEventListener("click", () => {
  const distributionKind = document.querySelector('input[name="distributionKind"]:checked')?.value || "material";
  const title = distributionTitleInput?.value.trim() || "";
  void distributeCurrentBoardToClass(title, distributionKind);
});

function setAssignmentCheckDialogOpen(open) {
  assignmentRequestRevision += 1;
  assignmentCheckBackdrop?.classList.toggle("hidden", !open);
  if (!open && assignmentCheckStatus) {
    assignmentCheckStatus.textContent = "";
    assignmentCheckStatus.classList.remove("error");
  }
}

async function getCurrentTeacherClass() {
  const classes = await managementApi.listClasses();
  managedClasses = classes;
  saveTeacherClassHints(classes);
  return classes.find(
    klass => String(klass.class_code || "").toUpperCase() === String(currentClassCode || "").toUpperCase()
  ) || null;
}

function renderAssignmentCheckList(assignments, classId) {
  if (!assignmentCheckList) return;
  assignmentCheckList.innerHTML = "";
  if (!assignments.length) {
    const empty = document.createElement("p");
    empty.className = "workflow-dialog-description";
    empty.textContent = "このクラスには、課題として配布したボードがまだありません。";
    assignmentCheckList.appendChild(empty);
    return;
  }

  for (const assignment of assignments) {
    const card = document.createElement("article");
    card.className = "assignment-check-row";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "assignment-check-item";
    const details = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = assignment.title;
    const date = document.createElement("small");
    date.textContent = `配布: ${new Date(assignment.created_at).toLocaleString()}`;
    details.append(title, date);
    const progress = document.createElement("span");
    progress.className = "assignment-progress";
    progress.textContent = `${assignment.submittedCount} / ${assignment.recipientCount} 提出`;
    button.append(details, progress);
    button.addEventListener("click", () => void startAssignmentReview(assignment, classId));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "assignment-history-delete";
    remove.title = "この課題履歴を削除";
    remove.setAttribute("aria-label", `${assignment.title}の課題履歴を削除`);
    const removeIcon = document.createElement("span");
    removeIcon.className = "material-symbols-rounded";
    removeIcon.textContent = "delete";
    const removeLabel = document.createElement("span");
    removeLabel.textContent = "削除";
    remove.append(removeIcon, removeLabel);
    remove.addEventListener("click", () => void deleteAssignmentHistory(assignment, classId, remove, assignments));
    card.append(button, remove);
    assignmentCheckList.appendChild(card);
  }
  replaceMaterialIcons(assignmentCheckList);
}

async function deleteAssignmentHistory(assignment, classId, button, assignments) {
  if (!window.confirm(
    `課題「${assignment.title}」を完全に削除しますか？\n生徒全員の課題ボード・提出内容と関連ファイルも削除されます。この操作は元に戻せません。`
  )) return;

  try {
    button.disabled = true;
    if (assignmentCheckStatus) {
      assignmentCheckStatus.textContent = "課題履歴と生徒側のデータを削除しています…";
      assignmentCheckStatus.classList.remove("error");
    }
    await managementApi.deleteTeacherHistory({
      historyKind: "assignment",
      historyId: assignment.id,
    });
    renderAssignmentCheckList(assignments.filter((item) => item.id !== assignment.id), classId);
    if (assignmentCheckStatus) {
      assignmentCheckStatus.textContent = "課題履歴を削除しました。生徒側の課題一覧にも反映されます。";
    }
    try {
      await socket.emit("teacher-history-deleted", {
        classCode: currentClassCode,
        historyKind: "assignment",
        historyId: assignment.id,
      });
    } catch (notificationError) {
      console.warn("Assignment deletion notification could not be broadcast", notificationError);
    }
  } catch (error) {
    console.error("Failed to delete assignment history", error);
    if (assignmentCheckStatus) {
      assignmentCheckStatus.textContent = `課題履歴を削除できませんでした: ${error?.message || error}`;
      assignmentCheckStatus.classList.add("error");
    }
    button.disabled = false;
  }
}

async function openAssignmentCheckDialog() {
  if (assignmentReviewState) {
    alert("現在の課題チェックを終了してから、別の課題を選択してください。");
    return;
  }
  if (!supabaseEnabled || !boardApi.enabled) {
    alert("課題チェックは Supabase 版で利用できます。");
    return;
  }
  if (!currentClassCode) {
    alert("先に確認するクラスを開始してください。");
    return;
  }
  setAssignmentCheckDialogOpen(true);
  const request = assignmentRequestRevision;
  if (assignmentCheckList) assignmentCheckList.innerHTML = "";
  if (assignmentCheckStatus) {
    assignmentCheckStatus.textContent = "課題一覧を読み込んでいます…";
    assignmentCheckStatus.classList.remove("error");
  }
  try {
    const selectedClass = await getCurrentTeacherClass();
    if (request !== assignmentRequestRevision) return;
    if (!selectedClass) throw new Error("現在のクラスを教師アカウントから確認できませんでした。");
    const assignments = await assignmentApi.listTeacherAssignments(selectedClass.id);
    if (request !== assignmentRequestRevision) return;
    renderAssignmentCheckList(assignments, selectedClass.id);
    if (assignmentCheckStatus) assignmentCheckStatus.textContent = "";
  } catch (error) {
    if (request !== assignmentRequestRevision) return;
    console.error("Failed to load assignments", error);
    if (assignmentCheckStatus) {
      assignmentCheckStatus.textContent = `課題一覧を読み込めませんでした: ${error?.message || error}`;
      assignmentCheckStatus.classList.add("error");
    }
  }
}

function assignmentStudentDisplayName(student) {
  return student.display_name
    ? `${student.display_name}（${student.student_login_id}）`
    : student.student_login_id;
}

function renderAssignmentStudentRoster() {
  if (!assignmentStudentRoster || !assignmentReviewState) return;
  assignmentStudentRoster.innerHTML = "";
  assignmentReviewState.students.forEach((student, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "assignment-roster-item";
    button.classList.toggle("active", index === assignmentReviewState.currentIndex);
    button.setAttribute("role", "menuitem");
    const label = document.createElement("span");
    label.textContent = assignmentStudentDisplayName(student);
    const status = document.createElement("span");
    status.className = `assignment-status-pill${student.assignment_submitted_at ? " submitted" : ""}`;
    status.textContent = student.assignment_submitted_at ? "提出済み" : "未提出";
    button.append(label, status);
    button.addEventListener("click", () => {
      assignmentStudentRosterWrap?.classList.remove("roster-pinned");
      void loadAssignmentStudentAt(index);
    });
    assignmentStudentRoster.appendChild(button);
  });
  replaceMaterialIcons(assignmentStudentRoster);
}

function updateAssignmentReviewControls() {
  if (!assignmentReviewState) return;
  const { students, currentIndex, assignment } = assignmentReviewState;
  const student = students[currentIndex];
  assignmentPreviousStudentBtn.disabled = currentIndex <= 0;
  assignmentNextStudentBtn.disabled = currentIndex < 0 || currentIndex >= students.length - 1;
  if (assignmentReviewStudentLabel) {
    assignmentReviewStudentLabel.textContent = student
      ? `${assignmentStudentDisplayName(student)} ・ ${currentIndex + 1}/${students.length}`
      : assignment.title;
  }
  if (assignmentReviewSubmissionStatus) {
    assignmentReviewSubmissionStatus.classList.toggle("hidden", !student);
    assignmentReviewSubmissionStatus.classList.toggle("submitted", !!student?.assignment_submitted_at);
    assignmentReviewSubmissionStatus.textContent = student?.assignment_submitted_at ? "提出済み" : "未提出";
  }
  assignmentStudentRosterBtn?.setAttribute("aria-expanded", assignmentStudentRosterWrap?.classList.contains("roster-pinned") ? "true" : "false");
  renderAssignmentStudentRoster();
}

async function loadAssignmentStudentAt(index, options = {}) {
  const review = assignmentReviewState;
  const student = review?.students[index];
  if (!student) return false;
  const request = ++assignmentRequestRevision;
  const isCurrent = () => request === assignmentRequestRevision && review === assignmentReviewState;
  if (!options.skipSavePrompt) {
    const canContinue = await confirmTeacherBoardChange(
      "別の生徒に切り替える前に、現在の課題ボードを保存しますか？"
    );
    if (!canContinue || !isCurrent()) return false;
  }
  const lifecycle = captureTeacherBoardLifecycle();

  const finishLoading = beginLoading("答案を読み込んでいます…", { key: "assignment" });
  try {
    const result = await boardApi.loadBoard({
      action: "loadBoard",
      role: "student",
      classCode: currentClassCode,
      studentId: student.student_id,
      nickname: student.student_login_id,
      folderPath: student.folder_path || "",
      fileId: student.board_file_id,
    });
    if (!isCurrent() || !isTeacherBoardLifecycleCurrent(lifecycle)) {
      releaseUnusedBoardImages(result?.boardData);
      if (isCurrent() && review.currentIndex < 0) resetAssignmentReview();
      return false;
    }
    if (!result?.boardData) throw new Error("答案データがありません。");
    applyTeacherBoardFile({
      boardData: result.boardData,
      fileId: result.fileId || student.board_file_id,
      fileName: result.fileName || student.name || review.assignment.title,
      ownerKind: "student",
      ownerStudentId: student.student_login_id,
      folderPath: student.folder_path,
    });
    review.currentIndex = index;
    if (statusLabel) {
      statusLabel.textContent = `課題チェック: ${assignmentReviewState.assignment.title} / ${assignmentStudentDisplayName(student)}`;
    }
    updateAssignmentReviewControls();
    return true;
  } catch (error) {
    if (!isCurrent()) return false;
    if (review.currentIndex < 0) resetAssignmentReview();
    console.error("Failed to load assignment student board", error);
    alert(`生徒の課題ボードを開けませんでした。\n${error?.message || error}`);
    return false;
  } finally {
    finishLoading();
  }
}

async function startAssignmentReview(assignment, classId) {
  const request = ++assignmentRequestRevision;
  const canContinue = await confirmTeacherBoardChange(
    "課題チェックを開く前に、現在のホワイトボードを保存しますか？"
  );
  if (!canContinue || request !== assignmentRequestRevision) return;
  const lifecycle = captureTeacherBoardLifecycle();

  if (assignmentCheckStatus) assignmentCheckStatus.textContent = "生徒の課題ボードを準備しています…";
  try {
    const [boardRows, roster] = await Promise.all([
      assignmentApi.listAssignmentStudentBoards(assignment.id),
      managementApi.listStudents(classId),
    ]);
    if (request !== assignmentRequestRevision || !isTeacherBoardLifecycleCurrent(lifecycle)) return;
    const students = mergeAssignmentBoardRows(boardRows, roster)
      .sort((a, b) => String(a.student_login_id || "").localeCompare(String(b.student_login_id || ""), "ja"));
    if (!students.length) throw new Error("この課題の生徒ボードがありません。");

    assignmentReviewState = {
      assignment,
      classId,
      students,
      currentIndex: -1,
      returnBoard: {
        boardData: teacherBoard.exportBoardData(),
        fileId: currentBoardFileId,
        fileName: currentBoardFileName,
        ownerKind: currentBoardOwnerKind,
        ownerStudentId: currentBoardOwnerStudentId,
        folderPath: lastUsedFolderPath,
        statusText: statusLabel?.textContent || "",
      },
    };
    setAssignmentCheckDialogOpen(false);
    teacherLibrary?.close();
    setTeacherViewMode("whiteboard");
    teacherDefaultModeSwitcher?.classList.add("hidden");
    assignmentReviewSwitcher?.classList.remove("hidden");
    await loadAssignmentStudentAt(0, { skipSavePrompt: true });
  } catch (error) {
    if (request !== assignmentRequestRevision) return;
    resetAssignmentReview();
    console.error("Failed to start assignment review", error);
    if (assignmentCheckStatus) {
      assignmentCheckStatus.textContent = `課題を開けませんでした: ${error?.message || error}`;
      assignmentCheckStatus.classList.add("error");
    }
  }
}

function resetAssignmentReview() {
  clearLoading("assignment");
  assignmentRequestRevision += 1;
  assignmentReviewState = null;
  assignmentStudentRosterWrap?.classList.remove("roster-pinned");
  assignmentReviewSwitcher?.classList.add("hidden");
  teacherDefaultModeSwitcher?.classList.remove("hidden");
}

async function exitAssignmentReview() {
  if (!assignmentReviewState) return;
  // 最初の答案を待つ間は、元の教材も保存先もまだ切り替わっていない。
  if (assignmentReviewState.currentIndex < 0) {
    resetAssignmentReview();
    return;
  }
  const request = ++assignmentRequestRevision;
  const canContinue = await confirmTeacherBoardChange(
    "課題チェックを終了する前に、現在の課題ボードを保存しますか？"
  );
  if (!canContinue || request !== assignmentRequestRevision) return;
  const lifecycle = captureTeacherBoardLifecycle();
  const previous = assignmentReviewState.returnBoard;
  let restoredBoardData = previous.boardData;
  if (previous.fileId && boardApi.enabled) {
    const finishLoading = beginLoading("元のボードを読み込んでいます…", { key: "assignment" });
    try {
      const loadPayload = {
        action: "loadBoard",
        role: previous.ownerKind === "student" ? "student" : "teacher",
        classCode: currentClassCode,
        folderPath: previous.folderPath || "",
        fileId: previous.fileId,
      };
      if (previous.ownerKind === "student" && previous.ownerStudentId) {
        loadPayload.nickname = previous.ownerStudentId;
      }
      const loaded = await boardApi.loadBoard(loadPayload);
      restoredBoardData = loaded?.boardData || previous.boardData;
    } catch (error) {
      console.warn("Failed to reload the board shown before assignment review; using the in-memory snapshot.", error);
    } finally {
      finishLoading();
    }
  }
  if (request !== assignmentRequestRevision || !isTeacherBoardLifecycleCurrent(lifecycle)) {
    if (restoredBoardData !== previous.boardData) releaseUnusedBoardImages(restoredBoardData);
    return;
  }
  applyTeacherBoardFile({ ...previous, boardData: restoredBoardData });
  resetAssignmentReview();
  if (statusLabel) statusLabel.textContent = previous.statusText;
}

teacherAssignmentCheckBtn?.addEventListener("click", () => void openAssignmentCheckDialog());
assignmentCheckCloseBtn?.addEventListener("click", () => setAssignmentCheckDialogOpen(false));
assignmentCheckBackdrop?.addEventListener("click", (event) => {
  if (event.target === assignmentCheckBackdrop) setAssignmentCheckDialogOpen(false);
});
assignmentPreviousStudentBtn?.addEventListener("click", () => {
  if (assignmentReviewState) void loadAssignmentStudentAt(assignmentReviewState.currentIndex - 1);
});
assignmentNextStudentBtn?.addEventListener("click", () => {
  if (assignmentReviewState) void loadAssignmentStudentAt(assignmentReviewState.currentIndex + 1);
});
assignmentStudentRosterBtn?.addEventListener("click", () => {
  assignmentStudentRosterWrap?.classList.toggle("roster-pinned");
  updateAssignmentReviewControls();
});
assignmentReviewExitBtn?.addEventListener("click", () => void exitAssignmentReview());

const teacherOverwriteSaveBtn = document.getElementById("teacherOverwriteSaveBtn");

if (teacherOverwriteSaveBtn) {
  teacherOverwriteSaveBtn.addEventListener("click", () => {
    console.log("[OverwriteSave] clicked", {
      currentBoardFileId,
      currentBoardFileName,
      lastUsedFolderPath
    });

    // まだ一度も保存していない or 読み込んでいない場合
    if (!currentBoardFileId || !currentBoardFileName) {
      alert("まだ保存されていないボードです。「保存」からファイル名を付けて保存してください。");
      openBoardDialog("save");
      return;
    }

    // 今開いているファイルに対して上書き保存
    teacherSaveBoardInternal(
      lastUsedFolderPath || "",
      currentBoardFileName,
      currentBoardFileId
    );
  });
}


function setClassManagementStatus(message, isError = false) {
  if (!classManagementStatus) return;
  classManagementStatus.classList.remove("loading-inline");
  classManagementStatus.textContent = message;
  classManagementStatus.classList.toggle("is-error", isError);
}

function setClassManagementBusy(isBusy, message) {
  classManagementBusy = isBusy;
  if (message) {
    setClassManagementStatus(message);
    classManagementStatus?.classList.add("loading-inline");
  }
  syncClassCodeJoin();
  document.getElementById("deleteClassBtn").disabled = isBusy || !managedClasses.length || !supabaseEnabled;
  document.getElementById("deleteTeacherAccountBtn").disabled = isBusy || !supabaseEnabled;
  [classManagementCreateClassForm, classManagementCreateStudentForm]
    .filter(Boolean)
    .forEach((form) => {
      form.querySelectorAll("input, select, button").forEach((element) => {
        element.disabled = isBusy;
      });
    });
  if (classManagementRefreshBtn) classManagementRefreshBtn.disabled = isBusy;
  if (classManagementStudentImportFile) classManagementStudentImportFile.disabled = isBusy;
  if (classManagementStudentList) {
    classManagementStudentList.querySelectorAll("input, button").forEach((element) => {
      element.disabled = isBusy;
    });
  }
  updateManagedStudentSelectionControls();
  updateStudentImportControls();
}

function updateStudentImportControls() {
  if (!classManagementStudentImportBtn) return;
  classManagementStudentImportBtn.disabled = classManagementBusy || pendingStudentImportRows.length === 0;
  classManagementStudentImportBtn.textContent = pendingStudentImportRows.length > 0
    ? `${pendingStudentImportRows.length}人を一括登録`
    : "一括登録";
}

function resetStudentImport() {
  pendingStudentImportRows = [];
  pendingStudentImportFileName = "";
  if (classManagementStudentImportFile) classManagementStudentImportFile.value = "";
  if (classManagementStudentImportResult) {
    classManagementStudentImportResult.hidden = true;
    classManagementStudentImportResult.classList.remove("is-error");
  }
  if (classManagementStudentImportSummary) classManagementStudentImportSummary.textContent = "";
  if (classManagementStudentImportErrors) classManagementStudentImportErrors.innerHTML = "";
  updateStudentImportControls();
}

function renderStudentImportResult({ summary, errors = [], allowRegistration = false }) {
  pendingStudentImportRows = allowRegistration ? pendingStudentImportRows : [];
  if (classManagementStudentImportResult) {
    classManagementStudentImportResult.hidden = false;
    classManagementStudentImportResult.classList.toggle("is-error", errors.length > 0);
  }
  if (classManagementStudentImportSummary) classManagementStudentImportSummary.textContent = summary;
  if (classManagementStudentImportErrors) {
    classManagementStudentImportErrors.innerHTML = errors.map((error) => {
      const prefix = error.rowNumber > 0 ? `${error.rowNumber}行目: ` : "";
      const studentId = error.studentLoginId ? `（${escapeHtml(error.studentLoginId)}）` : "";
      return `<li>${prefix}${escapeHtml(error.message)}${studentId}</li>`;
    }).join("");
  }
  updateStudentImportControls();
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>'\"]/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    "\"": "&quot;",
  }[char]));
}

function updateManagedStudentSelectionControls() {
  const count = selectedManagedStudentIds.size;
  if (classManagementSelectedCount) {
    classManagementSelectedCount.textContent = `${count}人選択中`;
  }
  if (classManagementDeleteStudentsBtn) {
    classManagementDeleteStudentsBtn.disabled = classManagementBusy || count === 0;
  }
}

function setDeleteStudentsError(message = "") {
  if (!deleteStudentsError) return;
  deleteStudentsError.textContent = message;
  deleteStudentsError.hidden = !message;
}

function setDeleteStudentsBusy(isBusy) {
  [deleteStudentsCloseBtn, deleteStudentsCancelBtn, deleteStudentsTeacherPassword]
    .filter(Boolean)
    .forEach((element) => {
      element.disabled = isBusy;
    });
  if (deleteStudentsConfirmBtn) {
    deleteStudentsConfirmBtn.disabled = isBusy;
    deleteStudentsConfirmBtn.textContent = isBusy ? "削除中…" : "完全に削除";
  }
}

function closeDeleteStudentsConfirmation() {
  if (!deleteStudentsBackdrop) return;
  const wasOpen = deleteStudentsBackdrop.getAttribute("aria-hidden") === "false";
  deleteStudentsBackdrop.classList.remove("show");
  deleteStudentsBackdrop.style.display = "none";
  deleteStudentsBackdrop.setAttribute("aria-hidden", "true");
  if (deleteStudentsTeacherPassword) deleteStudentsTeacherPassword.value = "";
  setDeleteStudentsError();
  setDeleteStudentsBusy(false);
  if (wasOpen && classManagementBackdrop?.getAttribute("aria-hidden") === "false") {
    classManagementDeleteStudentsBtn?.focus();
  }
}

function openDeleteStudentsConfirmation() {
  if (!deleteStudentsBackdrop || selectedManagedStudentIds.size === 0) return;
  const selectedStudents = managedStudents.filter((student) => selectedManagedStudentIds.has(student.id));
  if (selectedStudents.length === 0) return;
  if (deleteStudentsSummary) {
    deleteStudentsSummary.innerHTML = `
      <strong>${selectedStudents.length}人を削除します</strong>
      <ul>${selectedStudents.map((student) => `<li>${escapeHtml(student.display_name)}（${escapeHtml(student.student_login_id)}）</li>`).join("")}</ul>
    `;
  }
  if (deleteStudentsTeacherPassword) deleteStudentsTeacherPassword.value = "";
  setDeleteStudentsError();
  setDeleteStudentsBusy(false);
  deleteStudentsBackdrop.style.display = "flex";
  deleteStudentsBackdrop.classList.add("show");
  deleteStudentsBackdrop.setAttribute("aria-hidden", "false");
  window.setTimeout(() => deleteStudentsTeacherPassword?.focus(), 0);
}

function syncClassCodeJoin() {
  if (!classCodeJoinEnabled) return;
  const klass = managedClasses.find(item => item.id === classManagementClassSelect?.value);
  classCodeJoinEnabled.disabled = classManagementBusy || !klass || klass.archived;
  classCodeJoinEnabled.checked = Boolean(klass?.code_join_enabled);
}

classCodeJoinEnabled?.addEventListener("change", async () => {
  const klass = managedClasses.find(item => item.id === classManagementClassSelect.value);
  if (!klass || classManagementBusy) return;
  const enabled = classCodeJoinEnabled.checked;
  setClassManagementBusy(true, "参加設定を保存しています…");
  try {
    klass.code_join_enabled = await managementApi.setCodeJoin(klass.id, enabled);
    setClassManagementStatus(klass.code_join_enabled
      ? `「${klass.name}」への参加を受け付けています。クラスコードは ${klass.class_code} です。`
      : `「${klass.name}」のコード参加を終了しました。参加済みの生徒は引き続き利用できます。`);
  } catch (error) {
    setClassManagementStatus(error.message, true);
  } finally {
    setClassManagementBusy(false);
  }
});

async function renderManagedStudents() {
  syncClassCodeJoin();
  if (!classManagementStudentList || !classManagementClassSelect?.value) return;
  classManagementStudentList.innerHTML = '<p class="class-management-empty loading-inline" role="status">名簿を読み込み中…</p>';
  const classId = classManagementClassSelect.value;
  let students;
  try {
    students = await managementApi.listStudents(classId);
  } catch (error) {
    if (classId !== classManagementClassSelect.value) return;
    classManagementStudentList.innerHTML = '<p class="class-management-empty">名簿を取得できませんでした。「更新」で再試行してください。</p>';
    throw error;
  }
  if (classId !== classManagementClassSelect.value) return;
  managedStudents = students;
  const visibleIds = new Set(students.map((student) => student.id));
  for (const studentId of selectedManagedStudentIds) {
    if (!visibleIds.has(studentId)) selectedManagedStudentIds.delete(studentId);
  }
  updateManagedStudentSelectionControls();
  if (students.length === 0) {
    selectedManagedStudentIds.clear();
    updateManagedStudentSelectionControls();
    classManagementStudentList.innerHTML = '<p class="class-management-empty">このクラスには、まだ生徒がいません。</p>';
    return;
  }
  classManagementStudentList.innerHTML = students.map((student) => `
    <div class="class-management-student-row">
      <label class="class-management-student-identity">
        <input type="checkbox" data-managed-student-id="${student.id}" ${selectedManagedStudentIds.has(student.id) ? "checked" : ""} aria-label="${escapeHtml(student.display_name)}を選択" />
        <span><strong>${escapeHtml(student.display_name)}</strong><span>生徒ID　${escapeHtml(student.account_login_id || student.student_login_id)}</span></span>
      </label>
      <button type="button" class="icon-btn-text" data-reset-student-id="${student.id}" data-reset-student-name="${escapeHtml(student.display_name)}">パスワード再設定</button>
    </div>
  `).join("");
  if (classManagementBusy) setClassManagementBusy(true);
}

async function refreshClassManagement(preferredClassId) {
  if (!supabaseEnabled) {
    setClassManagementStatus("Supabase の公開設定を入力してから利用できます。", true);
    return;
  }
  setClassManagementBusy(true, "クラス一覧を読み込み中…");
  try {
    const previouslySelectedClassId = preferredClassId || classManagementClassSelect?.value;
    managedClasses = await managementApi.listClasses();
    saveTeacherClassHints(managedClasses);
    if (classManagementClassSelect) {
      classManagementClassSelect.innerHTML = managedClasses.length
        ? managedClasses.map((klass) => `<option value="${klass.id}">${escapeHtml(klass.class_code)} — ${escapeHtml(klass.name)}</option>`).join("")
        : '<option value="">先にクラスを作成してください</option>';
      if (previouslySelectedClassId && managedClasses.some((klass) => klass.id === previouslySelectedClassId)) {
        classManagementClassSelect.value = previouslySelectedClassId;
      }
    }
    if (managedClasses.length > 0) {
      setClassManagementStatus("");
      await renderManagedStudents();
      setClassManagementStatus("クラスと生徒を管理できます。");
    } else {
      if (classManagementStudentList) classManagementStudentList.innerHTML = '<p class="class-management-empty">まずクラスを作成してください。</p>';
      setClassManagementStatus("クラスを1つ作成すると、生徒を追加できます。");
    }
  } catch (error) {
    setClassManagementStatus(error.message || "管理情報を取得できませんでした。", true);
  } finally {
    setClassManagementBusy(false);
  }
}

function openClassManagement() {
  if (!classManagementBackdrop) return;
  classManagementBackdrop.style.display = "flex";
  classManagementBackdrop.classList.add("show");
  classManagementBackdrop.setAttribute("aria-hidden", "false");
  void refreshClassManagement();
}

function closeClassManagement() {
  if (classManagementBusy) return;
  if (!classManagementBackdrop) return;
  closeDeleteStudentsConfirmation();
  classManagementStudentPassword.value = "";
  resetStudentImport();
  selectedManagedStudentIds.clear();
  updateManagedStudentSelectionControls();
  classManagementBackdrop.classList.remove("show");
  classManagementBackdrop.style.display = "none";
  classManagementBackdrop.setAttribute("aria-hidden", "true");
  if (teacherLibrary?.inHome) void teacherLibrary.home();
}

if (teacherManageClassesBtn) teacherManageClassesBtn.addEventListener("click", openClassManagement);
initManagementDeletion({
  api: managementApi,
  getClasses: () => managedClasses,
  getSelectedClassId: () => classManagementClassSelect?.value,
  setBusy: setClassManagementBusy,
  onDeleted: async (target, result) => {
    const codes = target.classes.map(klass => klass.class_code);
    const leaving = target.kind === "teacher" || codes.includes(currentClassCode);
    if (leaving) {
      beginTeacherBoardLifecycleChange();
      if (teacherDraftSaveTimerId) clearTimeout(teacherDraftSaveTimerId);
      teacherBoard.isBoardDirty = false;
      currentClassCode = null;
      socket.disconnect?.();
    }
    if (target.kind === "teacher") await teacherDraftStore.clearContext({ teacherId: authenticatedTeacherId });
    else for (const code of codes) await teacherDraftStore.clearContext({ teacherId: authenticatedTeacherId, classCode: code });
    removeTeacherClassHints(codes);
    const message = result.completed
      ? "削除が完了しました。"
      : `クラス・アカウントの利用を停止しました。残りの保存ファイル・認証情報は自動再試行で削除します。受付ID: ${result.jobId}`;
    if (leaving) {
      window.alert(message);
      if (target.kind === "teacher") await authApi.signOut().catch(() => {});
      window.location.replace("./teacher-login.html");
    } else {
      await refreshClassManagement();
      document.getElementById("managementDeletionStatus").textContent = message;
    }
  },
});
if (classManagementCloseBtn) classManagementCloseBtn.addEventListener("click", closeClassManagement);
if (classManagementBackdrop) {
  classManagementBackdrop.addEventListener("click", (event) => {
    if (event.target === classManagementBackdrop) closeClassManagement();
  });
}
if (classManagementRefreshBtn) classManagementRefreshBtn.addEventListener("click", () => void refreshClassManagement());
if (classManagementClassSelect) classManagementClassSelect.addEventListener("change", () => {
  setClassManagementStatus("選択したクラスの参加設定と生徒を管理できます。");
  resetStudentImport();
  selectedManagedStudentIds.clear();
  updateManagedStudentSelectionControls();
  void renderManagedStudents().catch(error => setClassManagementStatus(error.message || "名簿を取得できませんでした。", true));
});
if (classManagementStudentImportFile) {
  classManagementStudentImportFile.addEventListener("change", async () => {
    const file = classManagementStudentImportFile.files?.[0];
    if (!file) return;
    const selectedClass = managedClasses.find((klass) => klass.id === classManagementClassSelect?.value);
    if (!selectedClass) {
      resetStudentImport();
      setClassManagementStatus("先に対象クラスを選択してください。", true);
      return;
    }

    pendingStudentImportRows = [];
    pendingStudentImportFileName = file.name;
    setClassManagementBusy(true, "Excelファイルを読み込んでいます…");
    try {
      const parsedWorkbook = await parseStudentWorkbook(file);
      const validation = validateStudentImport(parsedWorkbook, managedStudents);
      if (validation.errors.length > 0) {
        renderStudentImportResult({
          summary: `「${file.name}」を確認しました。${validation.dataRowCount}人分のうち、${validation.errors.length}件の修正が必要です。修正後のExcelを読み込み直してください。`,
          errors: validation.errors,
        });
        setClassManagementStatus("Excelの入力内容に修正が必要です。", true);
      } else {
        pendingStudentImportRows = validation.validRows;
        renderStudentImportResult({
          summary: `「${file.name}」から${validation.validRows.length}人分を読み込みました。対象クラス「${selectedClass.name}」（${selectedClass.class_code}）へ登録します。`,
          allowRegistration: true,
        });
        setClassManagementStatus("Excelの読込が完了しました。内容を確認して一括登録してください。");
      }
    } catch (error) {
      renderStudentImportResult({
        summary: `「${file.name}」を読み込めませんでした。`,
        errors: [{ rowNumber: 0, message: error.message || "Excelファイルを確認してください。" }],
      });
      setClassManagementStatus(error.message || "Excelファイルを読み込めませんでした。", true);
    } finally {
      setClassManagementBusy(false);
    }
  });
}
if (classManagementStudentImportBtn) {
  classManagementStudentImportBtn.addEventListener("click", async () => {
    const selectedClass = managedClasses.find((klass) => klass.id === classManagementClassSelect?.value);
    if (!selectedClass || pendingStudentImportRows.length === 0) return;

    const rowsToRegister = [...pendingStudentImportRows];
    const sourceFileName = pendingStudentImportFileName;
    pendingStudentImportRows = [];
    setClassManagementBusy(true);
    const failures = [];
    let registeredCount = 0;
    const assignedIds = [];

    for (let index = 0; index < rowsToRegister.length; index += 1) {
      const row = rowsToRegister[index];
      if (classManagementStudentImportSummary) {
        classManagementStudentImportSummary.textContent = `${rowsToRegister.length}人中 ${index + 1}人目を登録しています…`;
      }
      try {
        const result = await managementApi.createStudent({
          classCode: selectedClass.class_code,
          studentLoginId: row.studentLoginId,
          displayName: row.displayName,
          password: row.password,
        });
        if (result.student.account_login_id !== row.studentLoginId) {
          assignedIds.push(`${row.rowNumber}行目　${result.student.account_login_id}`);
        }
        registeredCount += 1;
      } catch (error) {
        failures.push({
          rowNumber: row.rowNumber,
          studentLoginId: row.studentLoginId,
          message: error.message || "登録できませんでした",
        });
      }
    }

    try {
      await renderManagedStudents();
    } catch (error) {
      failures.push({ rowNumber: 0, message: `登録済み一覧を更新できませんでした: ${error.message || "再読み込みしてください"}` });
    }

    pendingStudentImportFileName = "";
    if (classManagementStudentImportFile) classManagementStudentImportFile.value = "";
    if (failures.length > 0) {
      renderStudentImportResult({
        summary: `「${sourceFileName}」の一括登録が完了しました。成功 ${registeredCount}人 / 失敗 ${failures.length}件です。失敗した行を修正し、登録済みの生徒を除いて読み込み直してください。`,
        errors: failures,
      });
      setClassManagementStatus(`一括登録: ${registeredCount}人を追加し、${failures.length}件は登録できませんでした。`, true);
    } else {
      renderStudentImportResult({
        summary: `「${sourceFileName}」から${registeredCount}人を「${selectedClass.name}」へ登録しました。`,
      });
      setClassManagementStatus(`${registeredCount}人の生徒を一括登録しました。`);
    }
    if (assignedIds.length && classManagementStudentImportSummary) {
      classManagementStudentImportSummary.textContent += "　次の生徒には番号付きの生徒IDを伝えてください。 " + assignedIds.join("、");
    }
    setClassManagementBusy(false);
  });
}
if (classManagementDeleteStudentsBtn) {
  classManagementDeleteStudentsBtn.addEventListener("click", openDeleteStudentsConfirmation);
}
if (deleteStudentsCloseBtn) deleteStudentsCloseBtn.addEventListener("click", closeDeleteStudentsConfirmation);
if (deleteStudentsCancelBtn) deleteStudentsCancelBtn.addEventListener("click", closeDeleteStudentsConfirmation);
if (deleteStudentsBackdrop) {
  deleteStudentsBackdrop.addEventListener("click", (event) => {
    if (event.target === deleteStudentsBackdrop) closeDeleteStudentsConfirmation();
  });
}

if (classManagementCreateClassForm) {
  classManagementCreateClassForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setClassManagementBusy(true, "クラスを作成しています…");
    try {
      const result = await managementApi.createClass({
        name: classManagementClassName.value.trim(),
        classCode: classManagementClassCode.value.trim(),
      });
      classManagementClassName.value = "";
      classManagementClassCode.value = "";
      saveTeacherClassHints(result.class);
      if (!teacherLibrary) await activateTeacherClass(result.class.class_code);
      await refreshClassManagement(result.class.id);
      setClassManagementStatus(`「${result.class.name}」を作成しました。`);
    } catch (error) {
      setClassManagementStatus(error.message || "クラスを作成できませんでした。", true);
    } finally {
      setClassManagementBusy(false);
    }
  });
}

if (classManagementCreateStudentForm) {
  classManagementCreateStudentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const selectedClass = managedClasses.find((klass) => klass.id === classManagementClassSelect.value);
    if (!selectedClass) {
      setClassManagementStatus("先に対象クラスを選択してください。", true);
      return;
    }
    setClassManagementBusy(true, "生徒を追加しています…");
    try {
      const loginStudentId = classManagementStudentLoginId.value.trim();
      const initialPassword = classManagementStudentPassword.value;
      const result = await managementApi.createStudent({
        classCode: selectedClass.class_code,
        studentLoginId: loginStudentId,
        displayName: classManagementStudentName.value.trim(),
        password: initialPassword,
      });
      classManagementStudentLoginId.value = "";
      classManagementStudentName.value = "";
      classManagementStudentPassword.value = "";
      setClassManagementStatus(
        `「${result.student.display_name}」を追加しました。生徒ID「${result.student.account_login_id}」と設定した初期パスワードを伝えてください。`
      );
      await renderManagedStudents();
    } catch (error) {
      setClassManagementStatus(error.message || "生徒を追加できませんでした。", true);
    } finally {
      setClassManagementBusy(false);
    }
  });
}

if (classManagementStudentList) {
  classManagementStudentList.addEventListener("change", (event) => {
    const checkbox = event.target.closest("[data-managed-student-id]");
    if (!checkbox) return;
    if (checkbox.checked) {
      selectedManagedStudentIds.add(checkbox.dataset.managedStudentId);
    } else {
      selectedManagedStudentIds.delete(checkbox.dataset.managedStudentId);
    }
    updateManagedStudentSelectionControls();
  });

  classManagementStudentList.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-reset-student-id]");
    if (!button) return;
    const password = window.prompt(`${button.dataset.resetStudentName} さんの新しいパスワード（8文字以上）\n同じアカウントの全クラスに反映されます。別のアカウントとの連携は解除されます。`);
    if (!password) return;
    if (password.length < 8) {
      setClassManagementStatus("パスワードは8文字以上にしてください。", true);
      return;
    }
    setClassManagementBusy(true, "パスワードを再設定しています…");
    try {
      await managementApi.resetStudentPassword({ studentId: button.dataset.resetStudentId, password });
      setClassManagementStatus("生徒のパスワードを再設定しました。");
    } catch (error) {
      setClassManagementStatus(error.message || "パスワードを再設定できませんでした。", true);
    } finally {
      setClassManagementBusy(false);
    }
  });
}

if (deleteStudentsForm) {
  deleteStudentsForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const studentIds = Array.from(selectedManagedStudentIds);
    const teacherPassword = deleteStudentsTeacherPassword?.value || "";
    if (studentIds.length === 0) {
      closeDeleteStudentsConfirmation();
      return;
    }
    if (!teacherPassword) {
      setDeleteStudentsError("先生自身のパスワードを入力してください。");
      deleteStudentsTeacherPassword?.focus();
      return;
    }

    setDeleteStudentsError();
    setDeleteStudentsBusy(true);
    setClassManagementBusy(true);
    try {
      const result = await managementApi.deleteStudents({ studentIds, teacherPassword });
      const deletedCount = Number(result.deletedCount) || 0;
      const failedCount = Array.isArray(result.failed) ? result.failed.length : 0;
      selectedManagedStudentIds.clear();
      closeDeleteStudentsConfirmation();
      await renderManagedStudents();
      if (failedCount > 0) {
        setClassManagementStatus(
          `${deletedCount}人を削除しました。${failedCount}人は削除できなかったため、一覧を確認してもう一度お試しください。`,
          true
        );
      } else {
        setClassManagementStatus(`${deletedCount}人の生徒と、その生徒フォルダ内のデータを削除しました。`);
      }
    } catch (error) {
      setDeleteStudentsError(error.message || "生徒を削除できませんでした。");
    } finally {
      setDeleteStudentsBusy(false);
      setClassManagementBusy(false);
    }
  });
}


// ----- 退室ボタン処理（新規追加）-----
// ========= 退室ボタン（追加） =========
const leaveClassBtn = document.getElementById("leaveClassBtn");
async function leaveTeacherClass() {
  if (!currentClassCode) {
    alert("現在参加しているクラスはありません。");
    return;
  }

  const leavingDraftIdentity = getCurrentTeacherDraftIdentity();
  const canLeave = await confirmTeacherBoardChange(
    "退室する前に、現在のホワイトボードを保存しますか？"
  );
  if (!canLeave) return;

  // サーバ側に退室を通知
  const finishLoading = beginLoading("クラスから退室しています…");
  try {
    await socket.emit("leave-class");
    beginTeacherBoardLifecycleChange();
    currentClassCode = null;
    role = null;
    if (leavingDraftIdentity) await teacherDraftStore.clear(leavingDraftIdentity);
  } finally {
    finishLoading();
  }

  // クライアント側の状態リセット
  if (statusLabel) {
    statusLabel.textContent = "退室しました";
  }
  if (classCodeInput) {
    classCodeInput.value = "";
  }

  if (teacherLibrary) {
    teacherBoard.markSaved();
    location.reload();
  } else window.location.href = "./teacher-login.html";
}
leaveClassBtn?.addEventListener("click", leaveTeacherClass);



// ========= 入室ボタン（修正） =========
if (startClassBtn && classCodeInput) {
  startClassBtn.addEventListener("click", async () => {
    const code = classCodeInput.value.trim();
    if (!code) {
      alert("クラスコードを入力してください。");
      return;
    }

    await activateTeacherClass(code);
  });
}



socket.on("teacher-class-started", payload => {
  if (statusLabel && payload?.classCode) {
    statusLabel.textContent = `クラス開始中: ${payload.classCode}`;
  }
  void teacherForms.refreshForClass();
});

// ======== 生徒画面モーダル用ツール切り替え ========

const MODAL_PEN_WIDTH_PRESETS = Object.freeze({
  thin: 2,
  normal: 3,
  thick: 5,
  "extra-thick": 8
});
const MODAL_HIGHLIGHTER_WIDTH_PRESETS = Object.freeze({
  thin: 14,
  normal: 30,
  thick: 42,
  "extra-thick": 56
});

function getModalToolButton(tool) {
  return {
    select: modalToolSelectBtn,
    pen: modalToolPenBtn,
    highlighter: modalToolHighlighterBtn,
    eraser: modalToolEraserBtn,
    stamp: modalToolStampBtn,
    sticky: modalToolStickyBtn
  }[tool] || null;
}

function updateModalToolButtons() {
  [
    modalToolSelectBtn,
    modalToolPenBtn,
    modalToolHighlighterBtn,
    modalToolEraserBtn,
    modalToolStampBtn,
    modalToolStickyBtn
  ].forEach(btn => {
    if (!btn) return;
    const tool = btn.dataset.tool;
    const isActive = tool === modalCurrentTool;
    const hasMenu = ["pen", "highlighter", "stamp", "sticky"].includes(tool);
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
    if (hasMenu) {
      btn.setAttribute("aria-expanded", String(isActive && modalSettingsOpenTool === tool));
    }
  });
}

function positionModalToolMenu(trigger) {
  if (!modalToolMenu || !modalWbSidebar || !trigger) return;
  const sidebarRect = modalWbSidebar.getBoundingClientRect();
  const triggerRect = trigger.getBoundingClientRect();
  const menuRect = modalToolMenu.getBoundingClientRect();
  const margin = 12;
  const maxTop = Math.max(margin, sidebarRect.height - menuRect.height - margin);
  const triggerCenter = triggerRect.top - sidebarRect.top + triggerRect.height / 2;
  const top = Math.min(Math.max(margin, triggerCenter - menuRect.height / 2), maxTop);
  const arrowTop = Math.min(
    Math.max(18, triggerCenter - top - 8),
    Math.max(18, menuRect.height - 26)
  );
  modalToolMenu.style.top = `${top}px`;
  modalToolMenu.style.setProperty("--modal-tool-arrow-top", `${arrowTop}px`);
}

function closeModalToolMenu() {
  modalSettingsOpenTool = null;
  modalToolMenu?.classList.add("hidden");
  modalToolMenu?.classList.remove("stamp-open");
  modalDrawSettings?.classList.add("hidden");
  modalStickySettings?.classList.add("hidden");
  modalStampSettings?.classList.add("hidden");
  updateModalToolButtons();
}

function widthPresetForValue(tool, width) {
  const presets = tool === "highlighter"
    ? MODAL_HIGHLIGHTER_WIDTH_PRESETS
    : MODAL_PEN_WIDTH_PRESETS;
  return Object.entries(presets).find(([, value]) => value === width)?.[0] || "normal";
}

function updateModalDrawSettings() {
  if (!modalDrawWidthSelect) return;
  const isHighlighter = modalSettingsOpenTool === "highlighter";
  const color = isHighlighter ? modalHighlighterColor : modalPenColor;
  const width = isHighlighter ? modalHighlighterWidth : modalPenWidth;
  if (modalDrawSettingsTitle) {
    modalDrawSettingsTitle.textContent = isHighlighter ? "蛍光ペン" : "ペン";
  }
  modalDrawColorButtons.forEach(btn => {
    btn.classList.toggle("active", btn.dataset.modalDrawColor === color);
  });
  modalDrawWidthSelect.value = widthPresetForValue(
    isHighlighter ? "highlighter" : "pen",
    width
  );
}

function showModalToolMenu(tool) {
  if (!modalToolMenu) return;
  modalSettingsOpenTool = tool;
  if (tool === "stamp") refreshModalStampPalette();
  modalDrawSettings?.classList.toggle("hidden", !["pen", "highlighter"].includes(tool));
  modalStickySettings?.classList.toggle("hidden", tool !== "sticky");
  modalStampSettings?.classList.toggle("hidden", tool !== "stamp");
  modalToolMenu.classList.toggle("stamp-open", tool === "stamp");
  modalToolMenu.classList.remove("hidden");
  if (tool === "stamp" && modalStampItems) modalStampItems.scrollTop = 0;
  if (tool === "pen" || tool === "highlighter") updateModalDrawSettings();
  updateModalToolButtons();
  requestAnimationFrame(() => positionModalToolMenu(getModalToolButton(tool)));
}

function applyModalDrawColor(color) {
  if (!color || !["pen", "highlighter"].includes(modalSettingsOpenTool)) return;
  if (modalSettingsOpenTool === "highlighter") {
    modalHighlighterColor = color;
    modalBoard?.setHighlighterColor(color);
  } else {
    modalPenColor = color;
    modalBoard?.setPen(modalPenColor, modalPenWidth);
  }
  updateModalDrawSettings();
}

function applyModalDrawWidthPreset(preset) {
  if (!["pen", "highlighter"].includes(modalSettingsOpenTool)) return;
  if (modalSettingsOpenTool === "highlighter") {
    modalHighlighterWidth = MODAL_HIGHLIGHTER_WIDTH_PRESETS[preset] || 30;
    modalBoard?.setHighlighterWidth?.(modalHighlighterWidth);
  } else {
    modalPenWidth = MODAL_PEN_WIDTH_PRESETS[preset] || 3;
    modalBoard?.setPen(modalPenColor, modalPenWidth);
  }
}

function setModalTool(tool) {
  modalCurrentTool = tool;
  updateModalToolButtons();

  // modalBoard にツール設定を反映
  if (modalBoard) {
    if (tool === "select") {
      modalBoard.setTool("select");
    } else if (tool === "pen") {
      modalBoard.setTool("pen");
      modalBoard.setPen(modalPenColor, modalPenWidth);
    } else if (tool === "highlighter") {
      modalBoard.setTool("highlighter");
      modalBoard.setHighlighterColor(modalHighlighterColor);
      modalBoard.setHighlighterWidth?.(modalHighlighterWidth);
    } else if (tool === "eraser") {
      modalBoard.setTool("eraser");
    } else if (tool === "stamp") {
      modalBoard.setTool("stamp");
      modalBoard.setStampType?.(modalSelectedStamp);
    } else if (tool === "sticky") {
      modalBoard.setSelectedStickyColor?.(modalStickyColor);
      modalBoard.setTool("sticky");
    }
  }
}

function handleModalToolWithSettings(tool) {
  const shouldOpen = modalCurrentTool === tool && modalSettingsOpenTool !== tool;
  setModalTool(tool);
  if (shouldOpen) showModalToolMenu(tool);
  else closeModalToolMenu();
}

modalToolPenBtn?.addEventListener("click", () => handleModalToolWithSettings("pen"));
modalToolHighlighterBtn?.addEventListener("click", () => handleModalToolWithSettings("highlighter"));
modalToolStickyBtn?.addEventListener("click", () => handleModalToolWithSettings("sticky"));
modalToolEraserBtn?.addEventListener("click", () => {
  closeModalToolMenu();
  setModalTool("eraser");
});
modalToolStampBtn?.addEventListener("click", () => {
  const shouldOpen = modalCurrentTool !== "stamp" || modalSettingsOpenTool !== "stamp";
  setModalTool("stamp");
  if (shouldOpen) showModalToolMenu("stamp");
  else closeModalToolMenu();
});

modalDrawColorButtons.forEach(btn => {
  btn.addEventListener("click", () => applyModalDrawColor(btn.dataset.modalDrawColor));
});
modalDrawWidthSelect?.addEventListener("change", () => {
  applyModalDrawWidthPreset(modalDrawWidthSelect.value);
});
modalStickyColorButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    const color = btn.dataset.modalStickyColor;
    if (!color) return;
    modalStickyColor = color;
    modalBoard?.setSelectedStickyColor?.(color);
    modalStickyColorButtons.forEach(item => item.classList.toggle("active", item === btn));
  });
});

function refreshModalStampPalette() {
  if (!modalStampItems) return;
  renderStampPalette(modalStampItems, key => {
    modalSelectedStamp = key;
    modalBoard?.setStampType?.(key);
    closeModalToolMenu();
  }, modalSelectedStamp);
}
refreshModalStampPalette();

document.addEventListener("pointerdown", event => {
  if (!modalSettingsOpenTool || !modalToolMenu || modalToolMenu.classList.contains("hidden")) return;
  const target = event.target;
  if (modalToolMenu.contains(target) || target.closest?.(".modal-tool-strip")) return;
  closeModalToolMenu();
});

window.addEventListener("resize", () => {
  if (!modalSettingsOpenTool) return;
  positionModalToolMenu(getModalToolButton(modalSettingsOpenTool));
});

// 初期ツールはペン
setModalTool("pen");

// ========= ビュー切り替え：ホワイトボード / 生徒画面 / ノート確認 =========
function setTeacherViewMode(mode) {
  if (!boardContainer || !studentViewContainer || !notebookViewContainer) return;
  if (currentMonitoringStudentSocketId) modalCloseBtn?.click();
  currentTeacherViewMode = mode;

  const sidebar = document.getElementById("wbSidebar");
  const bottomTools = document.querySelector(".floating-bottom-right");
  const contextMenu = document.getElementById("contextMenu");
  const pageToolbar = document.querySelector(".page-toolbar");

  const show = (el) => {
    if (!el) return;
    el.classList.remove("hidden");
    el.style.display = "";
  };

  const hide = (el) => {
    if (!el) return;
    el.classList.add("hidden");
    el.style.display = "none";
  };

  // Keep the page controls' space in the header so the mode buttons do not
  // move when switching views. The controls themselves are unavailable there.
  const setPageToolbarAvailable = (available) => {
    if (!pageToolbar) return;
    show(pageToolbar);
    pageToolbar.classList.toggle("teacher-page-placeholder", !available);
    pageToolbar.inert = !available;
    if (available) pageToolbar.removeAttribute("aria-hidden");
    else pageToolbar.setAttribute("aria-hidden", "true");
  };

  const closeContextMenu = () => {
    if (!contextMenu) return;
    contextMenu.classList.add("hidden");
    contextMenu.style.display = "";
    contextMenu.querySelectorAll(".context-section").forEach(section => {
      section.classList.add("hidden");
    });
  };

  // タイルを表示する画面では、全モード共通の生徒サムネイルを受信する。
  // currentClassCode が入っているときだけサーバーに通知する
  if (currentClassCode) {
    if (mode === "student" || mode === "notebook") {
      socket.emit("student-view-start", { classCode: currentClassCode });
    } else {
      // 教員ホワイトボードでは生徒タイルを表示しないため停止する。
      socket.emit("student-view-stop", { classCode: currentClassCode });
    }
  }

  if (mode === "whiteboard") {
    // ホワイトボードを表示
    show(boardContainer);
    hide(studentViewContainer);
    hide(notebookViewContainer);

    teacherModeWhiteboard?.classList.add("active");
    teacherModeStudentView?.classList.remove("active");
    teacherModeNotebook?.classList.remove("active");

    // サイドバーを表示（通常モード）
    document.body.classList.remove("teacher-student-view");

    // ツールバーを表示
    if (sidebar) show(sidebar);
    if (bottomTools) show(bottomTools);
    setPageToolbarAvailable(true);
    closeContextMenu();
  } else if (mode === "student") {
    // 生徒画面タイルを表示
    hide(boardContainer);
    show(studentViewContainer);
    hide(notebookViewContainer);

    teacherModeWhiteboard?.classList.remove("active");
    teacherModeStudentView?.classList.add("active");
    teacherModeNotebook?.classList.remove("active");

    // サイドバーを隠して右側を広く
    document.body.classList.add("teacher-student-view");

    // ツールバーを隠す
    if (sidebar) hide(sidebar);
    if (bottomTools) hide(bottomTools);
    setPageToolbarAvailable(false);
    closeContextMenu();
  } else if (mode === "notebook") {
    // ノート確認ビューを表示
    hide(boardContainer);
    hide(studentViewContainer);
    show(notebookViewContainer);

    teacherModeWhiteboard?.classList.remove("active");
    teacherModeStudentView?.classList.remove("active");
    teacherModeNotebook?.classList.add("active");

    // サイドバーを隠して右側を広く（必要に応じて）
    document.body.classList.add("teacher-student-view");

    // ツールバーを隠す
    if (sidebar) hide(sidebar);
    if (bottomTools) hide(bottomTools);
    setPageToolbarAvailable(false);
    closeContextMenu();
  }
}

// ビューボタン押下時のハンドラ
if (teacherModeWhiteboard) {
  teacherModeWhiteboard.addEventListener("click", () => {
    setTeacherViewMode("whiteboard");
  });
}
if (teacherModeStudentView) {
  teacherModeStudentView.addEventListener("click", () => {
    setTeacherViewMode("student");
  });
}
if (teacherModeNotebook) {
  teacherModeNotebook.addEventListener("click", () => {
    setTeacherViewMode("notebook");
  });
}

// デフォルトはホワイトボード
setTeacherViewMode("whiteboard");

// ========= 生徒画面確認（タイル表示） =========

socket.on("student-list-update", (list) => {
  if (!currentClassCode) return;
  studentTileRegistry.setScope(currentClassCode);
  const normalizedList = studentTileRegistry.updatePresence(list);
  latestThumbnails = studentTileRegistry.getThumbnails();
  // Move the selected chat/history with the account when its connection changes.
  const previousChatSocketIds = new Set([
    ...studentListForBoardScope.map(student => student.socketId),
    ...Object.keys(chatHistories),
    ...unreadStudentIds,
    activeChatTargetSocketId,
  ].filter(Boolean));
  for (const previousId of previousChatSocketIds) {
    const nextId = studentTileRegistry.selectedSocketId(previousId);
    if (!nextId || nextId === previousId) continue;
    if (chatHistories[previousId]) {
      chatHistories[nextId] = [...(chatHistories[nextId] || []), ...chatHistories[previousId]]
        .sort((a, b) => a.timestamp - b.timestamp);
      delete chatHistories[previousId];
    }
    if (unreadStudentIds.delete(previousId)) unreadStudentIds.add(nextId);
    if (unreadTemplateKindsByStudentId.has(previousId)) {
      unreadTemplateKindsByStudentId.set(nextId, unreadTemplateKindsByStudentId.get(previousId));
      unreadTemplateKindsByStudentId.delete(previousId);
    }
    if (activeChatTargetSocketId === previousId) activeChatTargetSocketId = nextId;
  }
  const nextStudentSocketIds = new Set(
    normalizedList.map((student) => student?.socketId).filter(Boolean)
  );
  const newlyConnectedStudentSocketIds = Array.from(nextStudentSocketIds).filter(
    (socketId) => !connectedStudentSocketIds.has(socketId)
  );

  Object.keys(latestThumbnails).forEach((socketId) => {
    if (!nextStudentSocketIds.has(socketId)) {
      delete latestThumbnails[socketId];
    }
  });
  connectedStudentSocketIds = nextStudentSocketIds;

  // タイル表示中に参加した生徒だけに、private channel 経由で
  // 5秒更新の開始を伝える。クラス全体への再送と既存ループの再起動を避ける。
  if (
    newlyConnectedStudentSocketIds.length > 0 &&
    (currentTeacherViewMode === "student" || currentTeacherViewMode === "notebook") &&
    currentClassCode
  ) {
    if (supabaseEnabled) {
      newlyConnectedStudentSocketIds.forEach((studentSocketId) => {
        void socket.emit("student-view-start-targeted", {
          classCode: currentClassCode,
          targetStudentSocketId: studentSocketId,
        });
      });
    } else {
      // Legacy Socket.IO does not have the private-channel targeted event.
      socket.emit("student-view-start", { classCode: currentClassCode });
    }
  }

  if (studentsInfo) {
    studentsInfo.textContent = `${normalizedList.length}人が接続中`;
  }

  // これは「現在接続中の生徒一覧」。Drive 上の保存済み一覧とは別物だが、
  // 必要であれば内部に持っておく
  studentListForBoardScope = normalizedList;

  // ★ ソケットID → ニックネームのマップもここで更新（ノート提出モードで使用）
  normalizedList.forEach((s) => {
    if (!s || !s.socketId) return;
    studentNameMap[s.socketId] = s.nickname || s.socketId;
    latestModeByStudent[s.socketId] = s.mode || latestModeByStudent[s.socketId] || "whiteboard";
    if (studentTileRegistry.notebookPaused(s.socketId)) {
      delete notebookStudents[s.nickname || s.socketId];
      if (currentMonitoringStudentSocketId === s.socketId && !modalShowingSavedFeedback && modalBoardLoadState !== "waiting") {
        showNotebookWaiting();
      }
    } else if (currentMonitoringStudentSocketId === s.socketId && modalBoardLoadState === "waiting") {
      requestStudentModalBoardState(s.socketId);
    }
    const preview = latestThumbnails[s.socketId];
    if (preview?.viewport) latestViewportByStudent[s.socketId] = preview.viewport;
    if (preview?.mode === "notebook" && s.mode === "notebook") {
      notebookStudents[s.nickname || s.socketId] = { latestImageData: preview.dataUrl };
      updateNotebookTile(s.nickname || s.socketId);
      updateNotebookInfo();
    }
  });
  if (currentMonitoringStudentSocketId) {
    const nextId = studentTileRegistry.selectedSocketId(currentMonitoringStudentSocketId);
    if (nextId && nextId !== currentMonitoringStudentSocketId) {
      startMonitoringStudent(nextId, studentNameMap[nextId]);
    }
  }
  updateModalChatTargetLabel();
  renderTiles();

  // チャット宛先セレクト更新
  if (chatTargetSelect) {
    const current = activeChatTargetSocketId;
    chatTargetSelect.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "生徒を選択";
    chatTargetSelect.appendChild(placeholder);

    normalizedList.forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s.socketId;
      opt.textContent = s.nickname || s.socketId;
      chatTargetSelect.appendChild(opt);
    });

    if (current) {
      const found = Array.from(chatTargetSelect.options).find(
        (o) => o.value === current
      );
      if (found) {
        found.selected = true;
        activeChatTargetSocketId = current;
      } else {
        activeChatTargetSocketId = "";
        if (chatInput) chatInput.value = "";
        renderChatMessagesForTarget("");
      }
    }
  }
});


socket.on("student-thumbnail", ({ socketId, nickname, dataUrl, mode, viewport }) => {
  if (!currentClassCode || !socketId || !dataUrl) return;
  studentTileRegistry.setScope(currentClassCode);
  if (!studentTileRegistry.receiveThumbnail(socketId, { nickname, dataUrl, mode, viewport })) return;
  latestThumbnails = studentTileRegistry.getThumbnails();

  // ★ mode が来ていればそれを、来ていなければ latestModeByStudent を参照
  const currentMode = mode || latestModeByStudent[socketId] || "whiteboard";
  latestModeByStudent[socketId] = currentMode;
  if (viewport) {
    latestViewportByStudent[socketId] = viewport;
  }

  // ノート提出モードも、台形補正後の画像が通常サムネイル経路で届く。
  latestThumbnails[socketId].mode = currentMode;
  if (currentMode === "notebook") {
    const studentId = nickname || studentNameMap[socketId] || socketId;
    notebookStudents[studentId] = { latestImageData: dataUrl };
    updateNotebookTile(studentId);
    updateNotebookInfo();
  }
  updateStudentTilePreview(socketId);
});


// ★ ここを「Canvasベースのモーダル表示」に修正 ★
// ★ 高解像度画像受信時：今回は「モーダルを開く＋タイトル更新」だけ行う
socket.on("student-highres", ({ socketId, nickname, dataUrl }) => {
  if (!modalBackdrop || !modalTitle) return;
  if (!socketId || socketId !== currentMonitoringStudentSocketId) return;

  modalTitle.textContent = `${nickname || "生徒"} さんの画面`;
  modalBackdrop.style.display = "flex";
  modalBackdrop.classList.add("show");

  // 実際の描画・編集は startMonitoringStudent 内で初期化した modalBoard が担当する
});


/* ==== 個別確認用：生徒からのボード状態・操作を反映 ==== */

async function resolveRealtimeBoardData(boardData, boardSnapshotPath, snapshotVersion = "") {
  if (boardData) return boardData;
  if (!boardSnapshotPath || !boardApi.enabled) return null;
  try {
    return await boardApi.loadRealtimeBoardSnapshot(boardSnapshotPath, snapshotVersion);
  } catch (error) {
    console.error("Failed to load realtime board snapshot:", error);
    return null;
  }
}

function createMonitorRequestId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `monitor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function clearModalBoardLoadTimer() {
  if (!modalBoardLoadTimerId) return;
  clearTimeout(modalBoardLoadTimerId);
  modalBoardLoadTimerId = null;
}

function showNotebookWaiting() {
  clearModalBoardLoadTimer();
  clearModalImageViewport();
  modalHasInitialBoardData = false;
  modalCurrentStudentMode = "notebook";
  modalBoard?.newBoard?.({ emit: false });
  setModalImageLayerMode("notebook");
  setModalBoardLoadState("waiting", "生徒がノートの共有を開始すると、ここに表示されます。");
}

function updateModalBoardInteractionLock() {
  const isBlocked = modalBoardLoadState !== "ready" || modalShowingSavedFeedback;
  updateCorrectionControls();
  const editingControls = [
    modalToolPenBtn,
    modalToolHighlighterBtn,
    modalToolEraserBtn,
    modalToolStampBtn,
    modalToolStickyBtn,
    modalDrawWidthSelect,
    ...modalDrawColorButtons,
    ...modalStickyColorButtons,
    ...(modalStampItems ? Array.from(modalStampItems.querySelectorAll(".stamp-item")) : []),
  ].filter(Boolean);

  editingControls.forEach(control => {
    control.disabled = isBlocked;
  });
  if (modalShareToStudentBtn) {
    modalShareToStudentBtn.disabled = isBlocked || pendingFeedbackByStudent.has(currentMonitoringStudentSocketId);
  }
  if (modalOverlayCanvas) {
    modalOverlayCanvas.style.pointerEvents = isBlocked ? "none" : "auto";
  }
  modalBoardContainer?.setAttribute("aria-busy", String(modalBoardLoadState === "loading"));
}

function setModalBoardLoadState(state, message = "") {
  recordDiagnostic("monitor-state", { requestId: currentModalMonitorRequestId, state });
  modalBoardLoadState = state;
  const isBlocked = state === "loading" || state === "error" || state === "waiting";
  if (modalBoardLoadingOverlay) {
    modalBoardLoadingOverlay.hidden = !isBlocked;
    modalBoardLoadingOverlay.dataset.state = state;
  }
  if (modalBoardLoadingMessage) {
    modalBoardLoadingMessage.textContent = message || (
      state === "error"
        ? "生徒ボードを読み込めませんでした。"
        : "生徒ボードを読み込み中…"
    );
  }
  if (modalBoardRetryBtn) modalBoardRetryBtn.hidden = state !== "error";
  updateModalBoardInteractionLock();
}

function isCurrentMonitorResponse(studentSocketId, monitorRequestId) {
  return studentSocketId === currentMonitoringStudentSocketId &&
    isMatchingMonitorRequest(currentModalMonitorRequestId, monitorRequestId);
}

function completeStudentModalBoardLoad(studentSocketId, monitorRequestId) {
  if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return false;
  clearModalBoardLoadTimer();
  setModalBoardLoadState("ready");
  return true;
}

function requestStudentModalBoardState(studentSocketId, recovery = false) {
  if (!currentClassCode || !studentSocketId) return null;
  if (!recovery) modalRecoveryAttempts = 0;
  clearTimeout(modalGapTimer);
  modalGapTimer = null;
  modalReceiver.reset();
  modalSnapshotLoads.clear();
  modalAcceptedSnapshot = null;

  clearModalBoardLoadTimer();
  clearPendingTeacherSync(studentSocketId);
  latestTeacherSyncTokenByStudent.delete(studentSocketId);
  latestStudentBoardRevisionByStudent.delete(studentSocketId);

  const monitorRequestId = createMonitorRequestId();
  currentModalMonitorRequestId = monitorRequestId;
  setModalBoardLoadState("loading", "生徒の画面を読み込み中…");
  modalBoardLoadTimerId = setTimeout(() => {
    if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return;
    if (modalRecoveryAttempts < 2) {
      modalRecoveryAttempts += 1;
      requestStudentModalBoardState(studentSocketId, true);
      return;
    }
    setModalBoardLoadState(
      "error",
      "生徒の画面を読み込めませんでした。再読み込みしてください。"
    );
  }, MODAL_BOARD_LOAD_TIMEOUT_MS);

  void socket.emit("start-monitoring", {
    classCode: currentClassCode,
    studentSocketId,
    monitorRequestId,
  });
  return monitorRequestId;
}

function scheduleModalResync(reason) {
  if (modalGapTimer || !currentMonitoringStudentSocketId) return;
  const student = currentMonitoringStudentSocketId;
  const request = currentModalMonitorRequestId;
  recordDiagnostic("monitor-resync", { requestId: request, reason });
  modalGapTimer = setTimeout(() => {
    modalGapTimer = null;
    if (!isCurrentMonitorResponse(student, request)) return;
    if (modalRecoveryAttempts >= 2) {
      setModalBoardLoadState("error", "同期が途切れました。再読み込みしてください。");
      return;
    }
    modalRecoveryAttempts += 1;
    requestStudentModalBoardState(student, true);
  }, 1200);
}

function acknowledgeModalSnapshot() {
  const snapshot = modalAcceptedSnapshot;
  if (!snapshot || !modalReceiver.ready || modalReceiver.hasGap()) return;
  if (!isCurrentMonitorResponse(snapshot.studentSocketId, snapshot.monitorRequestId)) return;
  clearTimeout(modalGapTimer);
  modalGapTimer = null;
  completeStudentModalBoardLoad(snapshot.studentSocketId, snapshot.monitorRequestId);
  modalRecoveryAttempts = 0;
  void socket.emit("teacher-board-state-ack", { classCode: currentClassCode,
    targetStudentSocketId: snapshot.studentSocketId, monitorRequestId: snapshot.monitorRequestId,
    snapshotVersion: snapshot.snapshotVersion, boardRevision: snapshot.boardRevision });
  modalAcceptedSnapshot = null;
}

async function receiveStudentSnapshot({ studentSocketId, monitorRequestId, boardData,
  boardSnapshotPath, snapshotVersion, boardRevision, teacherSyncToken, viewport }) {
  if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return;
  if (!isCurrentTeacherBoardSync(studentSocketId, teacherSyncToken)) return;
  const key = `${monitorRequestId}:${snapshotVersion}`;
  // The first caller owns error reporting and recovery for this shared load.
  if (modalSnapshotLoads.has(key)) return modalSnapshotLoads.get(key).catch(() => {});
  const task = (async () => {
    const started = performance.now();
    recordDiagnostic("monitor-download", { requestId: monitorRequestId, version: snapshotVersion, revision: boardRevision });
    const resolved = await resolveRealtimeBoardData(boardData, boardSnapshotPath, snapshotVersion);
    if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return;
    if (!isCurrentTeacherBoardSync(studentSocketId, teacherSyncToken)) return;
    if (!resolved) { scheduleModalResync("snapshot-unavailable"); return; }
    // The path can be overwritten by a later save. Never label newer contents
    // with an older revision merely because its download returned HTTP 200.
    if (resolved.monitorSnapshot && (resolved.monitorSnapshot.version !== snapshotVersion ||
      resolved.monitorSnapshot.revision !== boardRevision)) {
      scheduleModalResync("snapshot-version-mismatch"); return;
    }
    if ((latestModeByStudent[studentSocketId] || "whiteboard") !== "whiteboard" || modalShowingSavedFeedback) return;
    if (modalReceiver.baseline != null && boardRevision < modalReceiver.baseline) return;
    const accepted = modalReceiver.accept(boardRevision, () =>
      importStudentBoardDataIntoModal(resolved, studentSocketId, viewport || latestViewportByStudent[studentSocketId]));
    if (!accepted) { scheduleModalResync("snapshot-history-gap"); return; }
    rememberStudentBoardRevision(studentSocketId, modalReceiver.revision);
    latestBoardDataByStudent[studentSocketId] = resolved;
    if (teacherSyncToken) latestTeacherSyncTokenByStudent.set(studentSocketId, teacherSyncToken);
    recordDiagnostic("monitor-applied", { requestId: monitorRequestId, version: snapshotVersion,
      revision: modalReceiver.revision, durationMs: Math.round(performance.now() - started) });
    modalAcceptedSnapshot = { studentSocketId, monitorRequestId, snapshotVersion, boardRevision };
    if (modalReceiver.hasGap()) { scheduleModalResync("revision-gap"); return; }
    acknowledgeModalSnapshot();
  })();
  modalSnapshotLoads.set(key, task);
  try { await task; }
  catch (error) {
    recordDiagnostic("monitor-error", { requestId: monitorRequestId, errorName: error?.name || "Error" });
    if (isCurrentMonitorResponse(studentSocketId, monitorRequestId)) scheduleModalResync("snapshot-apply-error");
  } finally { if (modalSnapshotLoads.get(key) === task) modalSnapshotLoads.delete(key); }
}

modalBoardRetryBtn?.addEventListener("click", () => {
  if (!currentMonitoringStudentSocketId) return;
  requestStudentModalBoardState(currentMonitoringStudentSocketId);
});

function isCurrentTeacherBoardSync(studentSocketId, teacherSyncToken) {
  const expectedToken = latestTeacherSyncTokenByStudent.get(studentSocketId);
  const pendingToken = pendingTeacherSyncTokenByStudent.get(studentSocketId);
  return canAcceptTeacherBoardSnapshot({
    expectedToken,
    pendingToken,
    snapshotToken: teacherSyncToken,
  });
}

function clearPendingTeacherSync(studentSocketId, teacherSyncToken = null) {
  const pendingToken = pendingTeacherSyncTokenByStudent.get(studentSocketId);
  if (teacherSyncToken && pendingToken !== teacherSyncToken) return false;
  pendingTeacherSyncTokenByStudent.delete(studentSocketId);
  const timerId = teacherSyncAckTimerByStudent.get(studentSocketId);
  if (timerId) clearTimeout(timerId);
  teacherSyncAckTimerByStudent.delete(studentSocketId);
  return true;
}

function parseBoardRevision(value) {
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : null;
}

function isStaleStudentBoardRevision(studentSocketId, boardRevision, allowEqual = true) {
  const revision = parseBoardRevision(boardRevision);
  const latest = latestStudentBoardRevisionByStudent.get(studentSocketId);
  if (revision == null || latest == null) return false;
  return allowEqual ? revision <= latest : revision < latest;
}

function rememberStudentBoardRevision(studentSocketId, boardRevision) {
  const revision = parseBoardRevision(boardRevision);
  if (!studentSocketId || revision == null) return;
  const latest = latestStudentBoardRevisionByStudent.get(studentSocketId);
  if (latest == null || revision > latest) {
    latestStudentBoardRevisionByStudent.set(studentSocketId, revision);
  }
}

async function sendTeacherWhiteboardAction(
  studentSocketId,
  action,
  teacherSyncToken,
  monitorRequestId
) {
  if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return false;
  clearPendingTeacherSync(studentSocketId);
  pendingTeacherSyncTokenByStudent.set(studentSocketId, teacherSyncToken);

  const sent = await socket.emit("teacher-whiteboard-action", {
    classCode: currentClassCode,
    targetStudentSocketId: studentSocketId,
    monitorRequestId,
    action: {
      ...action,
      boardBaseline: modalReceiver.baseline,
      teacherSyncToken,
    },
  });
  if (sent === false) {
    if (clearPendingTeacherSync(studentSocketId, teacherSyncToken)) {
      requestStudentModalBoardState(studentSocketId);
    }
    return false;
  }

  // 順番待ち中にACK済み、または新しい操作へ進んでいれば旧タイマーは作らない。
  if (pendingTeacherSyncTokenByStudent.get(studentSocketId) === teacherSyncToken) {
    const timerId = setTimeout(() => {
      if (!clearPendingTeacherSync(studentSocketId, teacherSyncToken)) return;
      requestStudentModalBoardState(studentSocketId);
    }, 8000);
    teacherSyncAckTimerByStudent.set(studentSocketId, timerId);
  }
  return true;
}

socket.on("student-teacher-action-ack", ({
  studentSocketId,
  teacherSyncToken,
  boardRevision,
  monitorRequestId,
}) => {
  if (!studentSocketId || !teacherSyncToken) return;
  if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return;
  // 生徒のファイル切替をまたいだ操作は適用されず、更新番号なしで応答が届く。
  if (boardRevision === null) {
    if (clearPendingTeacherSync(studentSocketId, teacherSyncToken)) {
      modalHasInitialBoardData = false;
      requestStudentModalBoardState(studentSocketId);
    }
    return;
  }
  if (clearPendingTeacherSync(studentSocketId, teacherSyncToken)) {
    latestTeacherSyncTokenByStudent.set(studentSocketId, teacherSyncToken);
  }
  const result = modalReceiver.receive(boardRevision, null);
  if (result === "gap" || result === "overflow") scheduleModalResync("teacher-ack-gap");
  rememberStudentBoardRevision(studentSocketId, boardRevision);
  acknowledgeModalSnapshot();
});

function importStudentBoardDataIntoModal(boardData, studentSocketId, viewport) {
  if (!boardData || !modalBoard || typeof modalBoard.importBoardData !== "function") {
    return false;
  }

  const previousModalView = modalHasInitialBoardData
    ? {
      scale: modalBoard.scale,
      offsetX: modalBoard.offsetX,
      offsetY: modalBoard.offsetY,
      fittedScale: modalBoard.fittedScale,
      hasManualView: modalBoard.hasManualView
    }
    : null;

  modalBoard.importBoardData(boardData);
  if (previousModalView) {
    // Full snapshots update the board model, not the teacher's viewport.
    // Otherwise a delayed Supabase response resets a pan/zoom in progress.
    Object.assign(modalBoard, previousModalView);
  } else if (!modalBoard.fitContent?.()) {
    applyStudentViewportToModalBoard(
      viewport || latestViewportByStudent[studentSocketId]
    );
  }
  modalBoard.render?.();
  modalHasInitialBoardData = true;
  setModalImageLayerMode("whiteboard");

  // Whiteboard mode is rendered exclusively from structured data. Keeping a
  // compressed screen capture underneath creates a blurry duplicate as soon as
  // the editable canvas is panned or zoomed.
  if (modalCtx && modalCanvas) {
    modalCtx.clearRect(0, 0, modalCanvas.width, modalCanvas.height);
  }
  return true;
}

// 生徒の現在のホワイトボード全体状態（セッション開始直後など）
socket.on("student-board-state", async payload => {
  await receiveStudentSnapshot(payload);
});

socket.on("student-whiteboard-action", ({ studentSocketId, action, boardRevision, monitorRequestId }) => {
  if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId) || !action || !modalBoard) return;
  try {
    const result = modalReceiver.receive(boardRevision, action);
    recordDiagnostic("monitor-delta", { requestId: monitorRequestId, revision: boardRevision, state: result });
    if (modalReceiver.revision != null) rememberStudentBoardRevision(studentSocketId, modalReceiver.revision);
    if (result === "gap" || result === "overflow" || result === "invalid") scheduleModalResync(result);
    else if (modalReceiver.ready && !modalReceiver.hasGap()) {
      clearTimeout(modalGapTimer);
      modalGapTimer = null;
      acknowledgeModalSnapshot();
    }
  } catch (error) {
    recordDiagnostic("monitor-error", { errorName: error?.name || "Error", stage: "delta" });
    scheduleModalResync("delta-apply-error");
  }
});

// ★ 生徒側からの「画面更新」（スクショ＋ボードデータ）
//   → 個別確認中の生徒のボードデータを定期的に上書きする用途
socket.on(
  "student-screen-update",
  async ({
    studentSocketId,
    nickname,
    classCode,
    dataUrl,
    notebookImagePath,
    notebookImageVersion,
    viewport,
    mode,
    boardData: incomingBoardData,
    boardSnapshotPath,
    teacherSyncToken,
    snapshotVersion,
    isSync,
    boardRevision,
    monitorRequestId,
  }) => {
    if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId)) return;
    const effectiveMode = mode || "whiteboard";
    if (!studentSocketId || studentTileRegistry.notebookPaused(studentSocketId)) return;

    // 画像更新だけが先に届いても、UUID の socketId ではなく認証済みの生徒IDを表示する。
    if (nickname) {
      studentNameMap[studentSocketId] = nickname;
    }

    // 生徒ごとの最新モードを記録
    latestModeByStudent[studentSocketId] = effectiveMode;
    if (viewport) {
      latestViewportByStudent[studentSocketId] = viewport;
    }
    const modeChanged = modalCurrentStudentMode !== effectiveMode;
    if (modeChanged) {
      modalShowingSavedFeedback = false;
      modalHasInitialBoardData = false;
      clearModalImageViewport();
      modalBoard?.newBoard?.({ emit: false });
      setModalBoardLoadState("loading");
    }
    modalCurrentStudentMode = effectiveMode;
    setModalImageLayerMode(effectiveMode);
    updateModalRestoreFeedbackButton();
    modalBoard?.setShowGrid(effectiveMode !== "notebook");

    // 保存済みフィードバックを表示中は、ライブ画面で下レイヤーを上書きしない。
    if (modalShowingSavedFeedback && currentMonitoringStudentSocketId === studentSocketId) {
      return;
    }

    // モーダルタイトルにモードを表示
    if (modalTitle) {
      const base =
        modalTitle.dataset.baseTitle ||
        modalTitle.textContent.replace(/（.*モード）$/, "");
      modalTitle.dataset.baseTitle = base;

      let modeLabel = "ホワイトボードモード";
      if (effectiveMode === "screen") modeLabel = "画面共有モード";
      else if (effectiveMode === "notebook") modeLabel = "ノート提出モード";

      modalTitle.textContent = `${base}（${modeLabel}）`;
    }

    // ===== モード別の扱い =====

    // --- 1. ホワイトボードモード ---
    if (effectiveMode === "whiteboard") {
      if (!modalBoard || typeof modalBoard.importBoardData !== "function") {
        return;
      }

      if (incomingBoardData || boardSnapshotPath) {
        await receiveStudentSnapshot({ studentSocketId, monitorRequestId,
          boardData: incomingBoardData, boardSnapshotPath, snapshotVersion,
          boardRevision, teacherSyncToken, viewport });
        if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId) ||
            modalCurrentStudentMode !== "whiteboard") return;
      } else if (modeChanged) {
        requestStudentModalBoardState(studentSocketId);
        return;
      }

      // whiteboardモードでは overlay 上に書きながら、生徒WBと同期（onActionで emit）
      updateModalBoardInteractionLock();

      // Never mix the low-resolution screen capture into whiteboard mode.
      // Initial state and later updates arrive as structured board data/actions.
      if (modalCtx && modalCanvas) {
        modalCtx.clearRect(0, 0, modalCanvas.width, modalCanvas.height);
      }

      return;
    }

    // --- 2. ノート提出モード & 3. 画面共有モード ---
    // どちらも「下レイヤーに画像を表示し、上レイヤーはローカル描画のみ」という動きに統一
    if (!dataUrl && !notebookImagePath) return;

    const imageLoadSequence = ++modalImageLoadSequence;
    let imageUrl = dataUrl;
    let objectUrl = null;
    if (effectiveMode === "notebook" && notebookImagePath) {
      try {
        const blob = await boardApi.loadNotebookMonitorImage(notebookImagePath, notebookImageVersion);
        if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId) ||
            imageLoadSequence !== modalImageLoadSequence || modalShowingSavedFeedback ||
            modalCurrentStudentMode !== effectiveMode) return;
        objectUrl = URL.createObjectURL(blob);
        imageUrl = objectUrl;
      } catch (error) {
        console.warn("Failed to load notebook image; the next monitoring update will retry.", error);
        return;
      }
    }

    const img = new Image();
    img.onerror = () => { if (objectUrl) URL.revokeObjectURL(objectUrl); };
    img.onload = () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      // Loading may finish after a reconnect or student switch.
      if (!isCurrentMonitorResponse(studentSocketId, monitorRequestId) ||
          imageLoadSequence !== modalImageLoadSequence || modalShowingSavedFeedback ||
          modalCurrentStudentMode !== effectiveMode ||
          studentTileRegistry.selectedSocketId(studentSocketId) !== studentSocketId) return;
      // ===== モーダル用の描画 =====
      if (modalCanvas && modalCtx && isCurrentMonitorResponse(studentSocketId, monitorRequestId)) {
        const cw = modalCanvas.width;
        const ch = modalCanvas.height;
        if (cw && ch) {
          const viewportKey = `${studentSocketId}:${effectiveMode}:${img.naturalWidth}x${img.naturalHeight}`;
          const shouldFitViewport = modalImageViewportKey !== viewportKey;
          modalImageElement = img;
          modalImageViewportKey = viewportKey;

          // 最初の画像だけ全体が収まる倍率へ合わせる。以後の定期更新では
          // 教員がズーム／パンした位置を維持する。
          if (shouldFitViewport) fitModalImageViewport(img);
          modalBoard?.render?.();
        }
      }
      completeStudentModalBoardLoad(studentSocketId, monitorRequestId);

      // ===== ノート提出モードのときは、タイル用サムネイルも更新 =====
      if (effectiveMode === "notebook") {
        // タイル用のサムネイルは、解像度を落とした小さい画像にする
        const thumbMaxWidth = 320;   // お好みで 200〜400px くらいに調整可
        const thumbMaxHeight = 240;

        const scaleThumb = Math.min(
          thumbMaxWidth / img.width,
          thumbMaxHeight / img.height,
          1
        );
        const tw = img.width * scaleThumb;
        const th = img.height * scaleThumb;

        const thumbCanvas = document.createElement("canvas");
        thumbCanvas.width = tw;
        thumbCanvas.height = th;
        const tctx = thumbCanvas.getContext("2d");
        if (tctx) {
          tctx.drawImage(img, 0, 0, tw, th);

          // JPEG で軽量化（品質0.7くらい）
          const thumbDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.7);

          const thumbnail = {
            nickname:
              nickname ||
              getNotebookStudentIdForSocketId(studentSocketId) ||
              studentNameMap[studentSocketId] ||
              "",
            dataUrl: thumbDataUrl,
            mode: effectiveMode,
            viewport,
          };
          if (!studentTileRegistry.receiveThumbnail(studentSocketId, thumbnail)) return;
          latestThumbnails = studentTileRegistry.getThumbnails();

          // 生徒画面確認モードのタイルを再描画
          renderTiles();
        }
      }
    };

    img.src = imageUrl;
  }
);






// ======== 生徒画面モーダル用：描画処理 ========

// 以前の Canvas 手書き実装は削除し、Whiteboard クラスに任せる
// modalBoard の初期化は startMonitoringStudent で行う

/* ===== 個別確認開始 / 終了ヘルパー ===== */

function getStudentModalNavigationEntries() {
  return visibleStudentEntries();
}

function updateStudentModalNavigation() {
  if (!modalPreviousStudentBtn || !modalNextStudentBtn) return;

  const entries = getStudentModalNavigationEntries();
  const currentIndex = entries.findIndex(
    ([socketId]) => socketId === currentMonitoringStudentSocketId
  );
  const previousEntry = currentIndex > 0 ? entries[currentIndex - 1] : null;
  const nextEntry =
    currentIndex >= 0 && currentIndex < entries.length - 1
      ? entries[currentIndex + 1]
      : null;

  const position = document.getElementById("modalPosition");
  position.textContent = currentIndex < 0 ? "" : [currentIndex + 1, entries.length].join(" / ");
  document.getElementById("modalNextName").textContent = nextEntry ? nextEntry[1].nickname + "へ" : "次の生徒";
  updateCorrectionControls();
  modalPreviousStudentBtn.disabled = !previousEntry;
  modalNextStudentBtn.disabled = !nextEntry;
  modalPreviousStudentBtn.title = previousEntry
    ? `前の生徒：${previousEntry[1].nickname || "生徒"}`
    : "前の生徒はいません";
  modalNextStudentBtn.title = nextEntry
    ? `次の生徒：${nextEntry[1].nickname || "生徒"}`
    : "次の生徒はいません";
  modalPreviousStudentBtn.setAttribute("aria-label", modalPreviousStudentBtn.title);
  modalNextStudentBtn.setAttribute("aria-label", modalNextStudentBtn.title);
}

function navigateStudentModal(direction) {
  const entries = getStudentModalNavigationEntries();
  const currentIndex = entries.findIndex(
    ([socketId]) => socketId === currentMonitoringStudentSocketId
  );
  const targetIndex = currentIndex + direction;
  if (currentIndex < 0 || targetIndex < 0 || targetIndex >= entries.length) return;

  const [studentSocketId, info] = entries[targetIndex];
  if ((info.mode || latestModeByStudent[studentSocketId]) === "screen") {
    socket.emit("request-highres", {
      classCode: currentClassCode,
      studentSocketId
    });
  }
  startMonitoringStudent(studentSocketId, info.nickname);
}

modalPreviousStudentBtn?.addEventListener("click", () => {
  navigateStudentModal(-1);
});

modalNextStudentBtn?.addEventListener("click", () => {
  navigateStudentModal(1);
});

/**
 * 特定の生徒のタイルをクリックしたときに呼び出される。
 * - 以前監視していた生徒がいれば、そのセッションを終了
 * - 新しい生徒との「start-monitoring」セッションを開始
 * - ステータスラベルを更新
 */
function startMonitoringStudent(studentSocketId, nickname) {
  if (!currentClassCode) return;

  const previousStudentSocketId = currentMonitoringStudentSocketId;
  if (previousStudentSocketId !== studentSocketId && modalChatInput) modalChatInput.value = "";
  // The overlay canvas is reused between modal sessions. Remove the previous
  // Whiteboard listeners before attaching a new instance; otherwise an old pen
  // tool and the current highlighter tool both react to the same pointer input.
  closeModalToolMenu();
  destroyModalBoard();
  if (previousStudentSocketId) {
    delete latestBoardDataByStudent[previousStudentSocketId];
  }
  // Always request a fresh structured snapshot. A cached board can contain
  // blob: URLs owned by the destroyed Whiteboard instance and therefore no
  // longer valid in a new modal session.
  delete latestBoardDataByStudent[studentSocketId];

  // すでに別の生徒を監視していた場合は一旦終了
  if (
    currentMonitoringStudentSocketId &&
    currentMonitoringStudentSocketId !== studentSocketId
  ) {
    const previousStudentSocketId = currentMonitoringStudentSocketId;
    const previousMonitorRequestId = currentModalMonitorRequestId;
    socket.emit("stop-monitoring", {
      classCode: currentClassCode,
      studentSocketId: previousStudentSocketId,
      monitorRequestId: previousMonitorRequestId,
    });
    clearPendingTeacherSync(previousStudentSocketId);
  }

  // 今回選択した生徒を「現在監視中」として記録
  currentMonitoringStudentSocketId = studentSocketId;
  clearModalImageViewport();
  modalCurrentStudentMode = latestModeByStudent[studentSocketId] || "whiteboard";
  modalShowingSavedFeedback = false;
  updateModalRestoreFeedbackButton();
  updateStudentModalNavigation();

  // ★ 初期同期フラグをリセット
  modalHasInitialBoardData = false;

  // 最新状態の取得が完了するまで、モーダル内の編集をロックする。
  requestStudentModalBoardState(studentSocketId);

  // ★ ここでモーダルを開く
  if (modalBackdrop) {
    modalBackdrop.style.display = "flex";
    modalBackdrop.classList.add("show");
    studentViewContainer.inert = true;
  }
  if (modalTitle) {
    // Screen updates reuse this base title, so replace it for every selection.
    modalTitle.dataset.baseTitle = `${nickname || "生徒"} さんの画面`;
    modalTitle.textContent = modalTitle.dataset.baseTitle;
  }

  // キャンバスの準備と Whiteboard 初期化
  updateModalChatTargetLabel(studentSocketId);
  renderModalChatMessagesForTarget(studentSocketId);
  if (studentTileRegistry.notebookPaused(studentSocketId)) showNotebookWaiting();
  modalCloseBtn?.focus({ preventScroll: true });

  if (modalCanvas && modalBoardContainer) {
    const rect = modalBoardContainer.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    const dpr = window.devicePixelRatio || 1;

    // --- 下レイヤー（生徒画像） ---
    modalCanvas.width = w * dpr;
    modalCanvas.height = h * dpr;
    modalCanvas.style.width = w + "px";
    modalCanvas.style.height = h + "px";
    modalCanvas.style.pointerEvents = "none"; // 下レイヤーはマウス無効（上だけ受ける）

    modalCtx = modalCanvas.getContext("2d");
    setModalImageLayerMode(modalCurrentStudentMode);

    // --- 上レイヤー（先生の描画） ---
    if (!modalOverlayCanvas) {
      modalOverlayCanvas = document.createElement("canvas");
      modalOverlayCanvas.id = "studentModalOverlayCanvas";
      modalOverlayCanvas.style.position = "absolute";
      modalOverlayCanvas.style.left = "0";
      modalOverlayCanvas.style.top = "0";
      modalOverlayCanvas.style.width = "100%";
      modalOverlayCanvas.style.height = "100%";
      modalOverlayCanvas.style.pointerEvents = "auto"; // 描画イベントはここで受ける

      // 親コンテナは position: absolute なので、この子は重ねて表示される
      modalBoardContainer.appendChild(modalOverlayCanvas);
    }

    modalOverlayCanvas.width = w * dpr;
    modalOverlayCanvas.height = h * dpr;

    // Whiteboard は「上レイヤー」に紐づける
    modalBoard = new Whiteboard({
      canvas: modalOverlayCanvas,
      allowYouTubePlayback: false,
      allowVideoPlayback: false,
    });
    modalBoard.setTeacherMode(true);

    // Whiteboard がズーム／パン／ピンチ操作で再描画されるたびに、下の
    // ノート画像も同じ scale / offset で描き直す。
    const renderModalOverlay = modalBoard.render.bind(modalBoard);
    modalBoard.render = () => {
      const label = modalBoard.zoomLabel;
      if (modalZoomLevel.textContent !== label) modalZoomLevel.textContent = label;
      renderModalImageLayer();
      if (modalShowingSavedFeedback) {
        const overlayCtx = modalOverlayCanvas?.getContext("2d");
        overlayCtx?.setTransform(1, 0, 0, 1, 0, 0);
        overlayCtx?.clearRect(0, 0, modalOverlayCanvas.width, modalOverlayCanvas.height);
        return;
      }
      renderModalOverlay();
    };
    updateModalBoardInteractionLock();

    // ★ ノート提出モードならグリッド非表示
    if (modalCurrentStudentMode === "notebook") {
      modalBoard.setShowGrid(false);
    } else {
      modalBoard.setShowGrid(true);
    }

    // Whiteboard のスケール反映
    modalBoard.applyScale?.();
    modalBoard.render?.();

    // リサイズ対応
    modalResizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (!modalBoard || !modalCanvas || !modalOverlayCanvas) return;
        const dpr = window.devicePixelRatio || 1;

        // 下レイヤー更新
        modalCanvas.width = width * dpr;
        modalCanvas.height = height * dpr;
        modalCanvas.style.width = width + "px";
        modalCanvas.style.height = height + "px";

        // 手動で動かした後は、添削中の位置と倍率を維持する。
        modalBoard.resize(width, height);
        if (!modalBoard.hasManualView && (modalImageElement || modalHasInitialBoardData)) fitModalView();
      }
    });
    modalResizeObserver.observe(modalBoardContainer);

    // ツール初期化
    setModalTool(modalCurrentTool);

    // 線を書いたときのactionフック
    modalBoard.onAction = (action) => {
      if (!currentClassCode || !currentMonitoringStudentSocketId) return;
      if (modalBoardLoadState !== "ready" || !currentModalMonitorRequestId) return;

      // ★ notebook / screen モードのときは、生徒ホワイトボードを変更しない
      if (modalCurrentStudentMode !== "whiteboard") {
        // ローカル描画のみ（overlay上だけ）にするので emit しない
        return;
      }

      modalTeacherSyncCounter += 1;
      const teacherSyncToken = `${Date.now().toString(36)}-${modalTeacherSyncCounter.toString(36)}`;
      void sendTeacherWhiteboardAction(
        currentMonitoringStudentSocketId,
        action,
        teacherSyncToken,
        currentModalMonitorRequestId
      );
    };
  }


  if (statusLabel) {
    statusLabel.textContent = `個別確認中: ${nickname || "生徒"
      } さん（クラスコード ${currentClassCode}）`;
  }
}




/**
 * 教員が現在監視している生徒との個別確認セッションを終了する。
 * - モーダルを閉じるタイミングなどから呼び出される想定。
 */
function stopMonitoringStudent() {
  if (!currentClassCode || !currentMonitoringStudentSocketId) return;

  const stoppedStudentSocketId = currentMonitoringStudentSocketId;

  socket.emit("stop-monitoring", {
    classCode: currentClassCode,
    studentSocketId: stoppedStudentSocketId,
    monitorRequestId: currentModalMonitorRequestId,
  });

  clearPendingTeacherSync(stoppedStudentSocketId);
  delete latestBoardDataByStudent[stoppedStudentSocketId];
  clearModalBoardLoadTimer();
  clearTimeout(modalGapTimer);
  modalGapTimer = null;
  modalReceiver.reset();
  modalSnapshotLoads.clear();
  modalAcceptedSnapshot = null;
  currentModalMonitorRequestId = null;
  currentMonitoringStudentSocketId = null;
  setModalBoardLoadState("idle");

  if (statusLabel) {
    statusLabel.textContent = `クラスコード ${currentClassCode} で待機中…`;
  }
}

function updateModalRestoreFeedbackButton() {
  if (!modalRestoreFeedbackBtn) return;

  updateModalBoardInteractionLock();
  const canRestore =
    !!currentMonitoringStudentSocketId &&
    modalCurrentStudentMode !== "whiteboard" &&
    sentFeedbackByStudent.has(currentMonitoringStudentSocketId);

  modalRestoreFeedbackBtn.hidden = !canRestore;
  modalRestoreFeedbackBtn.textContent = modalShowingSavedFeedback
    ? "ライブ画面に戻る"
    : "送ったフィードバックを表示";
}

function drawSavedFeedbackInModal(imageData) {
  if (!modalCanvas || !modalCtx || !imageData) return;

  const sequence = ++modalImageLoadSequence;
  const student = currentMonitoringStudentSocketId;
  const request = currentModalMonitorRequestId;
  const img = new Image();
  img.onload = () => {
    if (!modalShowingSavedFeedback || sequence !== modalImageLoadSequence ||
        !isCurrentMonitorResponse(student, request)) return;
    modalImageElement = img;
    modalImageViewportKey = `saved:${currentMonitoringStudentSocketId}:${img.naturalWidth}x${img.naturalHeight}`;
    fitModalView();
  };
  img.src = imageData;
}

if (modalRestoreFeedbackBtn) {
  modalRestoreFeedbackBtn.addEventListener("click", () => {
    const studentSocketId = currentMonitoringStudentSocketId;
    if (!studentSocketId) return;

    if (modalShowingSavedFeedback) {
      modalShowingSavedFeedback = false;
      updateModalRestoreFeedbackButton();
      clearModalImageViewport();
      if (studentTileRegistry.notebookPaused(studentSocketId)) showNotebookWaiting();
      else requestStudentModalBoardState(studentSocketId);
      return;
    }

    const feedback = sentFeedbackByStudent.get(studentSocketId);
    if (!feedback) return;
    modalShowingSavedFeedback = true;
    setModalBoardLoadState("ready");
    drawSavedFeedbackInModal(feedback.imageData);
    updateModalRestoreFeedbackButton();
  });
}

/**
 * 生徒一覧タイルを描画。
 * - サムネイル画像クリックで:
 *   1) 高解像度画像のリクエスト
 *   2) 個別確認セッション開始（startMonitoringStudent）
 */
function renderTiles() {
  if (!tileGrid) return;

  const selected = document.activeElement?.closest?.(".tile")?.dataset.studentSocketId;
  const entries = visibleStudentEntries();
  const filter = tileGrid.dataset.filter || "all";
  const counts = {all: studentListForBoardScope.length, notebook: 0, whiteboard: 0, screen: 0};
  for (const student of studentListForBoardScope) counts[latestModeByStudent[student.socketId] || "whiteboard"]++;
  const count = document.getElementById("studentCount");
  if (count) count.textContent = counts.all;
  document.querySelectorAll("#studentFilters button").forEach(button => {
    button.setAttribute("aria-pressed", String(filter === button.dataset.filter));
    button.querySelector("b").textContent = counts[button.dataset.filter];
  });
  tileGrid.innerHTML = "";
  tileGrid.dataset.density = entries.length > 6 ? "many" : "few";
  tileGrid.dataset.empty = counts.all ? "このモードの生徒はいません" : "生徒の参加を待っています";
  entries.forEach(([socketId, info]) => {
    const tile = document.createElement("div");
    tile.className = "tile";
    tile.dataset.studentSocketId = socketId;
    tile.dataset.mode = info.mode;

    const img = document.createElement("img");
    img.hidden = !info.dataUrl;
    if (info.dataUrl) img.src = info.dataUrl;
    img.alt = info.nickname + " さんの画面プレビュー";
    tile.appendChild(img);
    const waiting = document.createElement("span");
    waiting.className = "tile-waiting";
    waiting.hidden = !!info.dataUrl;
    waiting.textContent = studentTileRegistry.notebookPaused(socketId) ? "ノートの共有待ち" : "画面を読み込み中…";
    tile.appendChild(waiting);

    const meta = document.createElement("div");
    meta.className = "meta";
    const name = document.createElement("strong");
    name.textContent = info.nickname;
    meta.appendChild(name);
    const badge = document.createElement("span");
    badge.className = "student-mode-badge";
    setModeBadge(badge, info.mode);
    meta.appendChild(badge);
    const open = document.createElement("button");
    open.className = "tile-open";
    open.type = "button";
    open.setAttribute("aria-label", info.nickname + "・" + badge.textContent + "の画面を開く");
    tile.appendChild(open);

    if (unreadStudentIds.has(socketId)) {
      const chatAlertBtn = document.createElement("button");
      chatAlertBtn.type = "button";
      chatAlertBtn.className = "student-tile-chat-alert";
      const templateKind = normalizeChatTemplateKind(
        unreadTemplateKindsByStudentId.get(socketId) || ""
      );
      if (templateKind) {
        chatAlertBtn.classList.add(`chat-template-notice--${templateKind}`);
      }
      const dotClass = templateKind ? ` chat-template-notice--${templateKind}` : "";
      const notice = CHAT_TEMPLATE_NOTICE[templateKind] || null;
      chatAlertBtn.title = `${info.nickname || "生徒"}のチャットを開く`;
      chatAlertBtn.setAttribute("aria-label", `${info.nickname || "生徒"}のチャットを開く`);
      chatAlertBtn.innerHTML = `<span class="material-symbols-rounded">${notice?.icon || "chat"}</span>${notice ? `<span class="chat-notice-label">${notice.label}</span>` : ""}<span class="chat-notify-dot show${dotClass}"></span>`;
      chatAlertBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        openChatForStudent(socketId);
      });
      tile.appendChild(chatAlertBtn);
    }

    tile.appendChild(meta);

    open.addEventListener("click", () => {
      if (!currentClassCode) return;
      const currentInfo = latestThumbnails[socketId] || info;

      // Whiteboard monitoring uses structured snapshots/actions only. The
      // high-resolution request is an image path and is unnecessary here.
      if ((currentInfo.mode || latestModeByStudent[socketId]) === "screen") {
        socket.emit("request-highres", {
          classCode: currentClassCode,
          studentSocketId: socketId
        });
      }

      startMonitoringStudent(socketId, currentInfo.nickname);
    });

    tileGrid.appendChild(tile);
    if (selected === socketId) open.focus({preventScroll: true});
  });
  updateStudentModalNavigation();
}

function updateStudentTilePreview(socketId) {
  if (!tileGrid || !socketId) return;
  const info = latestThumbnails[socketId];
  if (!info) return;
  const tile = Array.from(tileGrid.children).find(
    (element) => element?.dataset?.studentSocketId === socketId
  );
  if (!tile || tile.dataset.mode !== info.mode) {
    // An excluded student's regular preview should not rebuild visible cards.
    if (!tile && tileGrid.dataset.filter && tileGrid.dataset.filter !== "all" &&
        tileGrid.dataset.filter !== info.mode && studentListForBoardScope.find(s => s.socketId === socketId)?.mode === info.mode) return;
    renderTiles();
    return;
  }

  const img = tile.querySelector("img");
  if (img) {
    if (img.src !== info.dataUrl) img.src = info.dataUrl;
    img.alt = `${info.nickname} さんの画面プレビュー`;
  }
  if (img) img.hidden = false;
  tile.querySelector(".tile-waiting").hidden = true;
  updateStudentModalNavigation();
}

function visibleStudentEntries() {
  const filter = tileGrid.dataset.filter || "all";
  return studentListForBoardScope.map(student => {
    const id = student.socketId;
    const mode = latestModeByStudent[id] || student.mode || "whiteboard";
    const preview = latestThumbnails[id];
    return [id, { nickname: student.nickname || id, mode, dataUrl: preview?.mode === mode ? preview.dataUrl : null }];
  }).filter(([, info]) => filter === "all" || info.mode === filter);
}

function setModeBadge(badge, mode) {
  if (badge.dataset.mode === mode) return;
  badge.dataset.mode = mode;
  badge.textContent = mode === "screen" ? "画面共有" : mode === "notebook" ? "ノート" : "ボード";
  const icon = document.createElement("span");
  icon.className = "material-symbols-rounded";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = mode === "screen" ? "screen_share" : mode === "notebook" ? "assignment" : "edit_note";
  badge.prepend(icon);
  replaceMaterialIcons(badge);
}

/**
 * 生徒画面拡大モーダルを閉じたときの処理。
 */
document.getElementById("studentFilters")?.addEventListener("click", event => {
  const filter = event.target.closest("button")?.dataset.filter;
  if (!filter) return;
  tileGrid.dataset.filter = filter;
  tileGrid.scrollTop = 0;
  renderTiles();
});

function updateCorrectionControls() {
  const student = currentMonitoringStudentSocketId;
  if (!student) return;
  const name = getStudentDisplayName(student);
  document.getElementById("modalToggleChat").classList.toggle("has-unread", unreadStudentIds.has(student));
  const boardMode = modalCurrentStudentMode === "whiteboard";
  document.getElementById("modalStudentName").textContent = name;
  setModeBadge(document.getElementById("modalModeBadge"), modalCurrentStudentMode);
  document.getElementById("modalEditHint").textContent = modalShowingSavedFeedback
    ? "送信済みの画像を表示中"
    : boardMode ? "書き込みは生徒のボードに反映されます" : "添削画像は生徒のチャットに届きます";
  modalShareToStudentBtn.textContent = pendingFeedbackByStudent.has(student) ? "送信中…" : name + "に画像を送る";
  const follow = document.getElementById("modalFollow");
  follow.hidden = !boardMode;
  follow.disabled = !latestViewportByStudent[student];
}

document.getElementById("modalBackToList").addEventListener("click", () => modalCloseBtn.click());
document.getElementById("modalZoomOut").addEventListener("click", () => modalBoard?.zoomByStep(-1));
document.getElementById("modalZoomIn").addEventListener("click", () => modalBoard?.zoomByStep(1));
function fitModalView() {
  if (!modalBoard) return;
  if (modalImageElement) {
    fitModalImageViewport(modalImageElement);
    modalBoard.render();
  } else {
    modalBoard.fitContent();
  }
}
modalZoomLevel.addEventListener("click", fitModalView);
document.getElementById("modalFit").addEventListener("click", fitModalView);
document.getElementById("modalFollow").addEventListener("click", () => {
  if (applyStudentViewportToModalBoard(latestViewportByStudent[currentMonitoringStudentSocketId])) modalBoard.render();
});
document.getElementById("modalToggleChat").addEventListener("click", event => {
  const opened = modalWbSidebar.classList.toggle("chat-open");
  event.currentTarget.setAttribute("aria-expanded", String(opened));
  event.currentTarget.textContent = opened ? "閉じる" : "チャット";
  if (opened) renderModalChatMessagesForTarget(currentMonitoringStudentSocketId);
});
if (modalBackdrop && modalCloseBtn) {
  const hideModal = () => {
    modalBackdrop.classList.remove("show");
    modalBackdrop.style.display = "none";
    closeModalToolMenu();

    studentViewContainer.inert = false;
    const source = Array.from(tileGrid.children).find(tile => tile.dataset.studentSocketId === currentMonitoringStudentSocketId);
    (source?.querySelector(".tile-open") || teacherModeStudentView)?.focus({ preventScroll: true });
    modalWbSidebar.classList.remove("chat-open");
    const chatButton = document.getElementById("modalToggleChat");
    chatButton.setAttribute("aria-expanded", "false");
    chatButton.textContent = "チャット";
    // 監視を終了してから対象の生徒IDをリセットする。
    stopMonitoringStudent();
    updateStudentModalNavigation();
    modalShowingSavedFeedback = false;
    updateModalRestoreFeedbackButton();
    if (modalChatInput) modalChatInput.value = "";
    renderModalChatMessagesForTarget("");

    clearModalImageViewport();
    if (modalOverlayCanvas) {
      const octx = modalOverlayCanvas.getContext("2d");
      if (octx) {
        octx.clearRect(0, 0, modalOverlayCanvas.width, modalOverlayCanvas.height);
      }
    }

    destroyModalBoard();
    modalHasInitialBoardData = false;
  };

  modalCloseBtn.addEventListener("click", hideModal);


  modalBackdrop.addEventListener("click", e => {
    if (e.target === modalBackdrop) {
      hideModal();
    }
  });
}



// ========= チャット機能 =========

// ★ バッジ表示/非表示を一元管理
function normalizeChatTemplateKind(kind) {
  return CHAT_TEMPLATE_KINDS.includes(kind) ? kind : "";
}

function getCurrentUnreadTemplateKind() {
  const kinds = [...unreadTemplateKindsByStudentId.values()]
    .map(normalizeChatTemplateKind)
    .filter(Boolean);
  return kinds[kinds.length - 1] || "";
}

function updateChatTemplateNoticeClass(kind) {
  if (!chatToggleBtn || !chatNotifyDot) return;
  const normalizedKind = normalizeChatTemplateKind(kind);
  CHAT_TEMPLATE_KINDS.forEach(templateKind => {
    const className = `chat-template-notice--${templateKind}`;
    chatToggleBtn.classList.remove(className);
    chatNotifyDot.classList.remove(className);
  });
  if (normalizedKind) {
    const className = `chat-template-notice--${normalizedKind}`;
    chatToggleBtn.classList.add(className);
    chatNotifyDot.classList.add(className);
  }
}

function updateChatBadge() {
  if (!chatToggleBtn || !chatNotifyDot) return;

  if (unreadStudentIds.size > 0) {
    chatToggleBtn.classList.add("has-unread");
    updateChatTemplateNoticeClass(getCurrentUnreadTemplateKind());
    chatNotifyDot.classList.remove("hidden");
    chatNotifyDot.style.display = "block";
  } else {
    chatToggleBtn.classList.remove("has-unread");
    updateChatTemplateNoticeClass("");
    chatNotifyDot.classList.add("hidden");
    chatNotifyDot.style.display = "none";
  }

  // chatUnreadCount は「未読の生徒数」として扱う
  chatUnreadCount = unreadStudentIds.size;
  document.getElementById("modalToggleChat").classList.toggle("has-unread", unreadStudentIds.has(currentMonitoringStudentSocketId));
  renderTiles();
}

function updateChatHomeButton() {
  if (!chatHomeBtn) return;
  const show = !!activeChatTargetSocketId;
  chatHomeBtn.classList.toggle("hidden", !show);
  chatHomeBtn.setAttribute("aria-hidden", show ? "false" : "true");
}

function setChatPanelOpen(open) {
  chatPanelOpen = open;
  if (!chatPanel || !chatToggleBtn) return;

  if (open) teacherForms.closePanel();

  chatPanel.classList.toggle("collapsed", !open);
  updateChatHomeButton();
  // ★ ここでは未読をリセットしない（誰を既読にしたかは render 側で管理）
}

function appendChatMessageToHistory(targetSocketId, msg) {
  if (!chatHistories[targetSocketId]) {
    chatHistories[targetSocketId] = [];
  }
  chatHistories[targetSocketId].push(msg);
}

function getStudentDisplayName(socketId) {
  if (!socketId) return "生徒";
  return (
    studentNameMap[socketId] ||
    latestThumbnails[socketId]?.nickname ||
    socketId
  );
}

function createChatMessageRow(message) {
  const row = document.createElement("div");
  row.className =
    "chat-message-row " +
    (message.from === "me" ? "chat-message--me" : "chat-message--them");

  const meta = document.createElement("div");
  meta.className = "chat-message-meta";

  const time = new Date(message.timestamp || Date.now());
  const timeStr = time.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });

  if (message.from === "me") {
    meta.textContent = `自分 • ${timeStr}`;
  } else {
    meta.textContent = `${message.nickname || "生徒"} • ${timeStr}`;
  }

  const bubble = document.createElement("div");
  bubble.className = "chat-message-bubble" + (message.kind === "reaction" ? " chat-message-bubble--reaction" : "");
  bubble.textContent = message.text;
  if (message.kind === "image") {
    const image = document.createElement("img");
    image.src = message.imageData;
    image.alt = "送信した添削画像";
    bubble.appendChild(image);
  }

  row.appendChild(meta);
  row.appendChild(bubble);
  return row;
}

function updateModalChatTargetLabel(targetSocketId = currentMonitoringStudentSocketId) {
  if (!modalChatStudentName) return;
  modalChatStudentName.textContent = targetSocketId
    ? getStudentDisplayName(targetSocketId)
    : "生徒を選択中";
}

function isStudentModalChatOpenFor(socketId) {
  return !!(
    socketId &&
    modalBackdrop &&
    modalBackdrop.classList.contains("show") &&
    modalChatMessagesEl?.getClientRects().length &&
    currentMonitoringStudentSocketId === socketId
  );
}

function renderModalChatMessagesForTarget(targetSocketId = currentMonitoringStudentSocketId, options = {}) {
  if (!modalChatMessagesEl) return;
  modalChatMessagesEl.innerHTML = "";
  updateModalChatTargetLabel(targetSocketId);

  if (isStudentModalChatOpenFor(targetSocketId) && options.markRead !== false) {
    unreadStudentIds.delete(targetSocketId);
    unreadTemplateKindsByStudentId.delete(targetSocketId);
    updateChatBadge();
  }

  if (!targetSocketId) {
    const empty = document.createElement("div");
    empty.className = "chat-message-row chat-empty-state";
    empty.textContent = "生徒を選択してください。";
    modalChatMessagesEl.appendChild(empty);
    return;
  }

  const history = chatHistories[targetSocketId] || [];
  if (!history.length) {
    const empty = document.createElement("div");
    empty.className = "chat-message-row chat-empty-state";
    empty.textContent = "まだメッセージはありません。";
    modalChatMessagesEl.appendChild(empty);
    return;
  }

  history.forEach(message => {
    modalChatMessagesEl.appendChild(createChatMessageRow(message));
  });
  modalChatMessagesEl.scrollTop = modalChatMessagesEl.scrollHeight;
}

function renderChatMessagesForTarget(targetSocketId) {
  if (!chatMessagesEl) return;
  chatMessagesEl.innerHTML = "";
  updateChatHomeButton();

  // ★ 宛先が指定されているときは「その生徒を既読扱い」にする
  if (targetSocketId) {
    unreadStudentIds.delete(targetSocketId);
    unreadTemplateKindsByStudentId.delete(targetSocketId);
    updateChatBadge();
  }

  if (!targetSocketId || !chatHistories[targetSocketId]) {
    const empty = document.createElement("div");
    empty.className = "chat-message-row";
    empty.textContent = "宛先の生徒を選択してください。";
    chatMessagesEl.appendChild(empty);

    const unreadList = createUnreadChatSummary([...unreadStudentIds], "新着メッセージ");
    if (unreadList) chatMessagesEl.appendChild(unreadList);

    return;
  }

  chatHistories[targetSocketId].forEach(message => {
    chatMessagesEl.appendChild(createChatMessageRow(message));
  });

  // ★現在表示している生徒「以外」に未読がある場合、その一覧を下に表示
  const otherUnreadIds = [...unreadStudentIds].filter(
    id => id !== targetSocketId
  );

  const otherUnreadList = createUnreadChatSummary(otherUnreadIds, "他の生徒からの新着");
  if (otherUnreadList) chatMessagesEl.appendChild(otherUnreadList);

  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  if (isStudentModalChatOpenFor(targetSocketId)) {
    renderModalChatMessagesForTarget(targetSocketId, { markRead: false });
  }
}

function openChatForStudent(socketId) {
  if (!socketId) return;
  if (activeChatTargetSocketId !== socketId && chatInput) chatInput.value = "";
  activeChatTargetSocketId = socketId;
  if (chatTargetSelect) {
    let option = Array.from(chatTargetSelect.options).find(
      opt => opt.value === socketId
    );
    if (!option) {
      option = document.createElement("option");
      option.value = socketId;
      option.textContent =
        studentNameMap[socketId] ||
        latestThumbnails[socketId]?.nickname ||
        socketId;
      chatTargetSelect.appendChild(option);
    }
    if (option) {
      option.selected = true;
    }
  }
  setChatPanelOpen(true);
  renderChatMessagesForTarget(socketId);
  if (chatInput) chatInput.focus();
}

function createUnreadChatSummary(studentIds, titleText) {
  const ids = (studentIds || []).filter(Boolean);
  if (!ids.length) return null;

  const wrap = document.createElement("div");
  wrap.className = "chat-unread-summary chat-unread-summary--actions";

  const title = document.createElement("div");
  title.className = "chat-unread-summary-title";
  title.textContent = titleText;
  wrap.appendChild(title);

  ids.forEach(id => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chat-unread-item";

    const templateKind = normalizeChatTemplateKind(
      unreadTemplateKindsByStudentId.get(id) || ""
    );
    if (templateKind) {
      btn.classList.add(`chat-template-notice--${templateKind}`);
    }

    const name = document.createElement("span");
    name.className = "chat-unread-name";
    name.textContent =
      studentNameMap[id] ||
      latestThumbnails[id]?.nickname ||
      "生徒";

    const history = chatHistories[id] || [];
    const last = history[history.length - 1];
    const preview = document.createElement("span");
    preview.className = "chat-unread-preview";
    preview.textContent = last?.text || "チャットを開く";

    const notice = CHAT_TEMPLATE_NOTICE[templateKind] || null;
    if (notice) {
      const icon = document.createElement("span");
      icon.className = "material-symbols-rounded chat-template-notice-icon";
      icon.textContent = notice.icon;
      name.prepend(icon);
      preview.textContent = notice.label;
    }

    btn.appendChild(name);
    btn.appendChild(preview);
    btn.addEventListener("click", () => openChatForStudent(id));
    wrap.appendChild(btn);
  });

  return wrap;
}

if (chatHomeBtn) {
  chatHomeBtn.addEventListener("click", () => {
    activeChatTargetSocketId = "";
    if (chatInput) chatInput.value = "";
    if (chatTargetSelect) {
      chatTargetSelect.value = "";
    }
    renderChatMessagesForTarget("");
  });
  updateChatHomeButton();
}


if (chatToggleBtn && chatPanel) {
  chatToggleBtn.addEventListener("click", () => {
    setChatPanelOpen(!chatPanelOpen);
    if (chatPanelOpen) {
      renderChatMessagesForTarget(activeChatTargetSocketId);
      if (chatInput) chatInput.focus();
    }
  });
}

if (chatCloseBtn) {
  chatCloseBtn.addEventListener("click", () => {
    setChatPanelOpen(false);
  });
}

if (chatTargetSelect) {
  chatTargetSelect.addEventListener("change", () => {
    if (chatInput && activeChatTargetSocketId !== chatTargetSelect.value) chatInput.value = "";
    activeChatTargetSocketId = chatTargetSelect.value || "";
    // ★ 既読処理＋未読表示の更新は render 側に任せる
    renderChatMessagesForTarget(activeChatTargetSocketId);
  });
}


function teacherSendChat() {
  if (!currentClassCode) {
    alert("クラスを開始してからチャットを送信してください。");
    return;
  }
  if (!activeChatTargetSocketId) {
    alert("宛先の生徒を選択してください。");
    return;
  }
  if (!chatInput) return;

  const text = chatInput.value.trim();
  if (!text) return;

  socket.emit("teacher-chat-to-student", {
    classCode: currentClassCode,
    targetSocketId: activeChatTargetSocketId,
    message: text
  });

  appendChatMessageToHistory(activeChatTargetSocketId, {
    from: "me",
    nickname: null,
    text,
    timestamp: Date.now()
  });
  renderChatMessagesForTarget(activeChatTargetSocketId);

  chatInput.value = "";
}

function teacherSendModalChat() {
  if (!currentClassCode) {
    alert("クラスを開始してからチャットを送信してください。");
    return;
  }
  const targetSocketId = currentMonitoringStudentSocketId;
  if (!targetSocketId) {
    alert("対象の生徒を選択してください。");
    return;
  }
  if (!modalChatInput) return;

  const text = modalChatInput.value.trim();
  if (!text) return;

  socket.emit("teacher-chat-to-student", {
    classCode: currentClassCode,
    targetSocketId,
    message: text
  });

  appendChatMessageToHistory(targetSocketId, {
    from: "me",
    nickname: null,
    text,
    timestamp: Date.now()
  });

  modalChatInput.value = "";
  renderModalChatMessagesForTarget(targetSocketId, { markRead: false });

  if (chatPanelOpen && activeChatTargetSocketId === targetSocketId) {
    renderChatMessagesForTarget(targetSocketId);
  }
}

function teacherSendReaction(reaction, targetSocketId = activeChatTargetSocketId, fromModal = false) {
  if (!currentClassCode || !targetSocketId) return;
  if (!Object.prototype.hasOwnProperty.call(CHAT_REACTIONS, reaction)) return;

  const text = CHAT_REACTIONS[reaction];
  socket.emit("teacher-chat-to-student", {
    classCode: currentClassCode,
    targetSocketId,
    message: text,
    kind: "reaction",
    reaction
  });

  appendChatMessageToHistory(targetSocketId, {
    from: "me",
    nickname: null,
    text,
    kind: "reaction",
    reaction,
    timestamp: Date.now()
  });

  if (fromModal) {
    renderModalChatMessagesForTarget(targetSocketId, { markRead: false });
    if (chatPanelOpen && activeChatTargetSocketId === targetSocketId) {
      renderChatMessagesForTarget(targetSocketId);
    }
  } else {
    renderChatMessagesForTarget(targetSocketId);
  }
}

if (chatSendBtn && chatInput) {
  chatSendBtn.addEventListener("click", teacherSendChat);
  chatInput.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      teacherSendChat();
    }
  });
}

if (modalChatSendBtn && modalChatInput) {
  modalChatSendBtn.addEventListener("click", teacherSendModalChat);
  modalChatInput.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      teacherSendModalChat();
    }
  });
}

chatReactionButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    teacherSendReaction(btn.dataset.chatReaction || "");
  });
});

modalChatReactionButtons.forEach(btn => {
  btn.addEventListener("click", () => {
    teacherSendReaction(btn.dataset.modalChatReaction || "", currentMonitoringStudentSocketId, true);
  });
});

socket.on("chat-message", payload => {
  if (!payload) return;
  if (!currentClassCode || (payload.classCode && payload.classCode !== currentClassCode)) return;
  if (payload.toRole !== "teacher") return;

  const fromId = studentTileRegistry.selectedSocketId(payload.fromSocketId) || payload.fromSocketId;
  const fromNickname = payload.fromNickname || "生徒";
  const text = payload.message;
  const timestamp = payload.timestamp || Date.now();
  const templateKind = normalizeChatTemplateKind(payload.templateKind || "");
  const kind = payload.kind === "reaction" ? "reaction" : "text";

  // ★ニックネームを記録（未読一覧表示に使う）
  studentNameMap[fromId] = fromNickname;

  appendChatMessageToHistory(fromId, {
    from: "them",
    nickname: fromNickname,
    text,
    kind,
    reaction: payload.reaction || "",
    templateKind,
    timestamp
  });

  const isMainChatActive = chatPanelOpen && activeChatTargetSocketId === fromId;
  const isModalChatActive = isStudentModalChatOpenFor(fromId);

  if (isMainChatActive || isModalChatActive) {
    // 今見ている生徒からのメッセージなら、そのまま表示更新＆既読扱い
    unreadStudentIds.delete(fromId);
    unreadTemplateKindsByStudentId.delete(fromId);
    updateChatBadge();
    if (isMainChatActive) {
      renderChatMessagesForTarget(fromId);
    }
    if (isModalChatActive) {
      renderModalChatMessagesForTarget(fromId, { markRead: false });
    }
  } else {
    // ★別の生徒 or パネル閉じている → 未読扱い
    unreadStudentIds.add(fromId);
    if (templateKind) {
      unreadTemplateKindsByStudentId.set(fromId, templateKind);
    } else {
      unreadTemplateKindsByStudentId.delete(fromId);
    }
    updateChatBadge();

    // パネルが開いている場合は、現在表示中の画面に
    // 「誰から未読があるか」を反映
    if (chatPanelOpen) {
      renderChatMessagesForTarget(activeChatTargetSocketId);
    }
  }
});




// ========= ノート確認ビュー（ノート点検アプリ統合部分） =========

// 生徒接続（ノート用）
socket.on("studentJoined", ({ studentId, classCode }) => {
  if (!currentClassCode || classCode !== currentClassCode) return;
  if (!notebookStudents[studentId]) {
    notebookStudents[studentId] = { latestImageData: null };
    renderNotebookTiles();
    updateNotebookInfo();
  }
});

// 生徒ノート画像更新（サムネイル）
socket.on("studentImageUpdated", ({ studentId, imageData, classCode }) => {
  if (!currentClassCode) return;
  if (classCode && classCode !== currentClassCode) return;

  if (!notebookStudents[studentId]) {
    notebookStudents[studentId] = { latestImageData: imageData };
  } else {
    notebookStudents[studentId].latestImageData = imageData;
  }
  updateNotebookTile(studentId);
  updateNotebookInfo();
});

function updateNotebookInfo() {
  if (!notebookInfo) return;
  const ids = Object.keys(notebookStudents);
  notebookInfo.textContent = `ノート提出中の生徒: ${ids.length}人`;
}

function renderNotebookTiles() {
  if (!notebookStudentGrid) return;

  notebookStudentGrid.innerHTML = "";

  const studentIds = Object.keys(notebookStudents);
  if (studentIds.length === 0) {
    const info = document.createElement("div");
    info.className = "notebook-empty-info";
    info.textContent = "まだノート提出した生徒がいません。";
    notebookStudentGrid.appendChild(info);
    return;
  }

  studentIds.forEach(studentId => {
    const tile = document.createElement("div");
    tile.className = "student-tile";
    tile.dataset.studentId = studentId;

    const header = document.createElement("div");
    header.className = "student-tile-header";

    const nameSpan = document.createElement("span");
    nameSpan.textContent = `生徒：${studentId}`;

    const statusSpan = document.createElement("span");
    const hasImage = !!notebookStudents[studentId].latestImageData;
    statusSpan.textContent = hasImage ? "画像受信中" : "画像未受信";

    header.appendChild(nameSpan);
    header.appendChild(statusSpan);

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    canvas.width = 320;
    canvas.height = 240;

    if (hasImage) {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(
          canvas.width / img.width,
          canvas.height / img.height
        );
        const w = img.width * scale;
        const h = img.height * scale;
        const x = (canvas.width - w) / 2;
        const y = (canvas.height - h) / 2;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, x, y, w, h);
      };
      img.src = notebookStudents[studentId].latestImageData;
    } else {
      ctx.fillStyle = "#111827";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#9ca3af";
      ctx.font = "14px sans-serif";
      ctx.fillText("画像なし", 8, 20);
    }

    tile.appendChild(header);
    tile.appendChild(canvas);

    tile.addEventListener("click", () => {
      openFeedbackModal(studentId);
    });

    notebookStudentGrid.appendChild(tile);
  });
}

function updateNotebookTile(studentId) {
  if (!notebookStudentGrid || !studentId) return;
  const student = notebookStudents[studentId];
  if (!student) return;
  const tile = Array.from(notebookStudentGrid.children).find(
    (element) => element?.dataset?.studentId === studentId
  );
  if (!tile) {
    renderNotebookTiles();
    return;
  }

  const hasImage = !!student.latestImageData;
  const statusSpan = tile.querySelector(".student-tile-header span:last-child");
  if (statusSpan) statusSpan.textContent = hasImage ? "画像受信中" : "画像未受信";
  const canvas = tile.querySelector("canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!hasImage) {
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#9ca3af";
    ctx.font = "14px sans-serif";
    ctx.fillText("画像なし", 8, 20);
    return;
  }

  const expectedImageData = student.latestImageData;
  const img = new Image();
  img.onload = () => {
    if (
      !tile.isConnected ||
      notebookStudents[studentId]?.latestImageData !== expectedImageData
    ) return;
    const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
    const width = img.width * scale;
    const height = img.height * scale;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(
      img,
      (canvas.width - width) / 2,
      (canvas.height - height) / 2,
      width,
      height
    );
  };
  img.src = expectedImageData;
}

/** ★ 追加: 生徒モーダル内の「下（画像）＋上（描画）」を合成して返す */
function mergeStudentModalCanvases() {
  if (!modalCanvas || !modalOverlayCanvas) return null;

  const dpr = window.devicePixelRatio || 1;
  const w = modalOverlayCanvas.width;
  const h = modalOverlayCanvas.height;
  if (!w || !h) return null;

  // 合成用オフスクリーン
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");

  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  // 1) 下レイヤー（ノート画像）
  ctx.drawImage(modalCanvas, 0, 0, w, h);
  // 2) 上レイヤー（先生の書き込み）
  ctx.drawImage(modalOverlayCanvas, 0, 0, w, h);

  // 3) Realtime の payload 上限を超えない JPEG に変換して返す。
  // 画面共有画像は PNG のままだと数百 KB～数 MB になり、Supabase 側で送信拒否される。
  return encodeFeedbackCanvasForRealtime(out, {
    maxWidth: 1280,
    minWidth: 360,
    quality: 0.84,
  });
}

/** 生徒画面モーダル上での添削結果を、そのまま生徒に送り返す */
async function sendAnnotatedImageToStudentFromModal() {
  if (!currentClassCode || !currentMonitoringStudentSocketId) {
    alert("クラスまたは対象の生徒が選択されていません。");
    return;
  }

  const merged = mergeStudentModalCanvases();
  if (!merged) {
    alert("送信する画像を作成できませんでした。");
    return;
  }

  const studentSocketId = currentMonitoringStudentSocketId;
  const classCode = currentClassCode;
  const mode = modalCurrentStudentMode;
  const request = currentModalMonitorRequestId;
  if (pendingFeedbackByStudent.has(studentSocketId)) return;
  const feedback = { imageData: merged, mode, sentAt: Date.now() };
  pendingFeedbackByStudent.set(studentSocketId, feedback);
  updateModalBoardInteractionLock();
  let sent = false;
  try {
    sent = await socket.emit("teacherShareToStudent", { classCode, studentSocketId, imageData: merged });
  } catch (error) {
    console.error("[teacher] failed to send modal feedback", error);
  }

  // 生徒を切り替えても送信元の履歴に保存。クラスを離れた後の応答は破棄する。
  if (pendingFeedbackByStudent.get(studentSocketId) !== feedback) return;
  pendingFeedbackByStudent.delete(studentSocketId);
  if (classCode !== currentClassCode) return;
  if (sent !== false) {
    if (mode !== "whiteboard") sentFeedbackByStudent.set(studentSocketId, feedback);
    appendChatMessageToHistory(studentSocketId, {
      from: "me", kind: "image", text: "添削画像", imageData: merged, timestamp: feedback.sentAt
    });
    if (activeChatTargetSocketId === studentSocketId) renderChatMessagesForTarget(studentSocketId);
    if (currentMonitoringStudentSocketId === studentSocketId) renderModalChatMessagesForTarget(studentSocketId);
  }
  if (currentMonitoringStudentSocketId !== studentSocketId) return;
  updateModalBoardInteractionLock();
  if (sent === false) {
    alert("フィードバックを生徒へ送信できませんでした。通信状態を確認して、もう一度送信してください。");
    return;
  }
  if (request === currentModalMonitorRequestId && mode === modalCurrentStudentMode) {
    modalShowingSavedFeedback = false;
  }
  updateModalRestoreFeedbackButton();
}

if (modalShareToStudentBtn) {
  modalShareToStudentBtn.addEventListener("click", () => {
    void sendAnnotatedImageToStudentFromModal();
  });
}


// ===== ノート個別フィードバックモーダル =====

function redrawFeedbackCanvas() {
  fbCtx.clearRect(0, 0, feedbackCanvas.width, feedbackCanvas.height);

  if (baseImage) {
    fbCtx.drawImage(
      baseImage,
      0,
      0,
      feedbackCanvas.width,
      feedbackCanvas.height
    );
  }

  fbCtx.drawImage(
    annotationCanvas,
    0,
    0,
    feedbackCanvas.width,
    feedbackCanvas.height
  );
}

function resizeFeedbackCanvasToImage() {
  const data = notebookStudents[currentStudentId]?.latestImageData;
  if (!data) {
    const w = 800;
    const h = 600;
    feedbackCanvas.width = w;
    feedbackCanvas.height = h;
    feedbackCanvas.style.width = w + "px";
    feedbackCanvas.style.height = h + "px";

    annotationCanvas.width = w;
    annotationCanvas.height = h;
    annotationCtx.clearRect(0, 0, w, h);
    baseImage = null;

    fbCtx.fillStyle = "#000";
    fbCtx.fillRect(0, 0, w, h);
    fbCtx.fillStyle = "#fff";
    fbCtx.font = "20px sans-serif";
    fbCtx.fillText("まだ画像がありません", 20, 40);
    return;
  }

  const img = new Image();
  img.onload = () => {
    const maxWidth = 1100;
    const maxHeight = 700;
    const scale = Math.min(maxWidth / img.width, maxHeight / img.height, 1);
    const displayWidth = img.width * scale;
    const displayHeight = img.height * scale;

    feedbackCanvas.width = displayWidth;
    feedbackCanvas.height = displayHeight;
    feedbackCanvas.style.width = displayWidth + "px";
    feedbackCanvas.style.height = displayHeight + "px";

    annotationCanvas.width = displayWidth;
    annotationCanvas.height = displayHeight;
    annotationCtx.clearRect(0, 0, displayWidth, displayHeight);

    baseImage = img;
    redrawFeedbackCanvas();
  };
  img.src = data;
}

function openFeedbackModal(studentId) {
  // Notebook tiles use the same monitored modal as the student-view tiles.
  // This also avoids retaining the old preview when a higher-detail frame arrives.
  const connectedStudent = studentListForBoardScope.find(student =>
    (student.nickname || student.socketId) === studentId &&
    studentTileRegistry.selectedSocketId(student.socketId) === student.socketId
  );
  if (connectedStudent) {
    startMonitoringStudent(connectedStudent.socketId, connectedStudent.nickname);
    return;
  }
  currentStudentId = studentId;
  if (modalStudentLabel) {
    modalStudentLabel.textContent = `生徒：${studentId}`;
  }

  if (feedbackModalBackdrop) {
    feedbackModalBackdrop.style.display = "flex";
  }

  // 高画質モード切り替え
  if (currentClassCode) {
    if (currentHighQualityStudentId && currentHighQualityStudentId !== studentId) {
      socket.emit("teacherSetHighQuality", {
        classCode: currentClassCode,
        studentId: currentHighQualityStudentId,
        enabled: false
      });
    }
    socket.emit("teacherSetHighQuality", {
      classCode: currentClassCode,
      studentId,
      enabled: true
    });
    currentHighQualityStudentId = studentId;
  }

  resizeFeedbackCanvasToImage();
}

function closeFeedbackModal() {
  // 高画質OFF
  if (currentClassCode && currentHighQualityStudentId) {
    socket.emit("teacherSetHighQuality", {
      classCode: currentClassCode,
      studentId: currentHighQualityStudentId,
      enabled: false
    });
    currentHighQualityStudentId = null;
  }

  if (feedbackModalBackdrop) {
    feedbackModalBackdrop.style.display = "none";
  }
  currentStudentId = null;
}

if (feedbackModalCloseBtn) {
  feedbackModalCloseBtn.addEventListener("click", () => {
    closeFeedbackModal();
  });
}

if (feedbackModalBackdrop) {
  feedbackModalBackdrop.addEventListener("click", e => {
    if (e.target === feedbackModalBackdrop) {
      closeFeedbackModal();
    }
  });
}

// 手書きイベント
feedbackCanvas.addEventListener("mousedown", e => {
  drawing = true;
  const rect = feedbackCanvas.getBoundingClientRect();
  lastX = e.clientX - rect.left;
  lastY = e.clientY - rect.top;
});

feedbackCanvas.addEventListener("mousemove", e => {
  if (!drawing) return;
  const rect = feedbackCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  annotationCtx.lineCap = "round";
  annotationCtx.lineJoin = "round";
  annotationCtx.lineWidth = Number(penWidthInput.value) || 3;

  if (eraseMode) {
    annotationCtx.globalCompositeOperation = "destination-out";
    annotationCtx.strokeStyle = "rgba(0,0,0,1)";
  } else {
    annotationCtx.globalCompositeOperation = "source-over";
    annotationCtx.strokeStyle = penColorInput.value || "#ff0000";
  }

  annotationCtx.beginPath();
  annotationCtx.moveTo(lastX, lastY);
  annotationCtx.lineTo(x, y);
  annotationCtx.stroke();

  lastX = x;
  lastY = y;

  redrawFeedbackCanvas();
});

window.addEventListener("mouseup", () => {
  drawing = false;
});

// 消しゴム切り替え
if (eraserToggleBtn) {
  eraserToggleBtn.addEventListener("click", () => {
    eraseMode = !eraseMode;
    eraserToggleBtn.textContent = eraseMode ? "消しゴムON" : "消しゴムOFF";
    eraserToggleBtn.className = eraseMode ? "share-on" : "share-off";
  });
}

// 手書きクリア（背景はそのまま）
if (clearAnnotationBtn) {
  clearAnnotationBtn.addEventListener("click", () => {
    if (!baseImage) {
      annotationCtx.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
      redrawFeedbackCanvas();
      return;
    }
    annotationCtx.clearRect(0, 0, annotationCanvas.width, annotationCanvas.height);
    redrawFeedbackCanvas();
  });
}

// 添削画像は、教員が送信ボタンを押したときだけ1回送る。
if (shareToggleBtn) {
  shareToggleBtn.addEventListener("click", sendFeedbackImageOnce);
}

async function sendFeedbackImageOnce() {
  if (!currentStudentId || !currentClassCode) return;
  const targetStudentId = currentStudentId;
  const data = encodeFeedbackCanvasForRealtime(feedbackCanvas, {
    maxWidth: 960,
    minWidth: 320,
    quality: 0.72,
  });
  if (!data) {
    alert("添削画像を送信用のサイズに変換できませんでした。");
    return;
  }

  shareToggleBtn.disabled = true;
  shareToggleBtn.textContent = "送信中…";
  try {
    const sent = await socket.emit("teacherShareToStudent", {
      classCode: currentClassCode,
      studentId: targetStudentId,
      imageData: data,
    });
    if (sent === false) {
      alert("添削画像を送信できませんでした。通信状態を確認して、もう一度送信してください。");
    }
  } catch (error) {
    console.error("[teacher] failed to send notebook feedback", error);
    alert("添削画像を送信できませんでした。通信状態を確認して、もう一度送信してください。");
  } finally {
    shareToggleBtn.disabled = false;
    shareToggleBtn.textContent = "送信";
    shareToggleBtn.className = "share-off";
  }
}
