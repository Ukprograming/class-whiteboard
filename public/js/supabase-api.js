import { recordDiagnostic } from "./diagnostics.mjs?v=monitor-recovery-20260929";
import { copyLibraryItems } from "./library-transfer.mjs";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.110.2";
import { assertMediaSize, RESUMABLE_UPLOAD_THRESHOLD } from "./media-limits.mjs?v=media-upload-20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import { uploadResumable } from "./resumable-upload.mjs?v=media-upload-20260911&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import { isNotebookImagePath } from "./notebook-image.mjs?v=20261023";
import { createRealtimeJoinCoordinator } from "./realtime-join-coordinator.js?v=realtime-join-20260819&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import { createOrderedRetryQueue } from "./realtime-send-queue.js?v=stroke-delivery-20260818&realtime-scale=20260824&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";
import {
  deterministicSpreadDelay,
  isRateLimitError,
  runWithRateLimitRetry,
  waitForRealtimeSpread,
} from "./realtime-load-control.js?v=realtime-scale-20260824&burst-control=20260905&security-reliability=20260912&production-fixes=20260915&draft-recovery=20260915";

const config = window.CLASS_WHITEBOARD_CONFIG || {};
const SUPABASE_URL = (config.supabaseUrl || "").trim();
const SUPABASE_ANON_KEY = (config.supabaseAnonKey || "").trim();
const STORAGE_BUCKET = (config.storageBucket || "class-whiteboard").trim();
const MAX_REALTIME_PAYLOAD_BYTES = Math.max(
  64000,
  Number(config.maxRealtimePayloadBytes) || 180000
);
const EDGE_FUNCTION_BASE_URL = (
  config.edgeFunctionBaseUrl ||
  (SUPABASE_URL ? `${SUPABASE_URL}/functions/v1` : "")
).replace(/\/$/, "");
const TEACHER_REALTIME_EVENTS = new Set([
  "teacher-start-class",
  "student-view-start",
  "student-view-start-targeted",
  "student-view-stop",
  "teacher-form-opened",
  "teacher-form-closed",
  "teacher-history-deleted",
  "teacher-chat-to-student",
  "request-highres",
  "start-monitoring",
  "stop-monitoring",
  "teacher-whiteboard-action",
  "teacher-board-state-ack",
  "teacher-annotation-update",
  "teacherSetHighQuality",
  "teacherShareToStudent",
]);
const TEACHER_ANNOUNCEMENT_EVENTS = new Set([
  "teacher-start-class",
  "student-view-start",
  "student-view-stop",
  "teacher-form-opened",
  "teacher-form-closed",
  "teacher-history-deleted",
]);
const TEACHER_STUDENT_EVENTS = new Set(
  Array.from(TEACHER_REALTIME_EVENTS).filter(
    (eventName) => !TEACHER_ANNOUNCEMENT_EVENTS.has(eventName)
  )
);
const STUDENT_REALTIME_EVENTS = new Set([
  "student-mode-change",
  "student-chat-to-teacher",
  "student-thumbnail",
  "student-highres",
  "student-board-state",
  "student-screen-update",
  "student-whiteboard-action",
  "studentImageUpdate",
  "student-screen-share-started",
  "student-screen-share-stopped",
  "student-teacher-action-ack",
]);
const TEACHER_INBOX_EVENTS = new Set(STUDENT_REALTIME_EVENTS);
const ORDERED_RETRY_EVENTS = new Set([
  "student-whiteboard-action",
  "teacher-whiteboard-action",
]);
const RELIABLE_CONTROL_EVENTS = new Set([
  "teacher-start-class",
  "student-view-start",
  "student-view-start-targeted",
  "student-view-stop",
  "teacher-form-opened",
  "teacher-form-closed",
  "teacher-history-deleted",
  "teacher-chat-to-student",
  "request-highres",
  "start-monitoring",
  "stop-monitoring",
  "teacher-annotation-update",
  "teacherSetHighQuality",
  "teacherShareToStudent",
  "student-mode-change",
  "student-chat-to-teacher",
  "student-board-state",
  "student-screen-share-started",
  "student-screen-share-stopped",
  "student-teacher-action-ack",
  "teacher-board-state-ack",
]);
const REALTIME_INITIAL_JOIN_TIMEOUT_MS = 30000;
const STUDENT_JOIN_SPREAD_WINDOW_MS = 3000;
// Keep a 30-student mode-change wave below the Free-plan Presence limit (20/s).
const STUDENT_MODE_PRESENCE_SPREAD_WINDOW_MS = 5000;
// Password sign-in allows a 30-request burst; a short spread leaves refill margin
// without adding a long delay to an ordinary single-student login.
const STUDENT_AUTH_SPREAD_WINDOW_MS = 3000;
const AUTH_RATE_LIMIT_MAX_ATTEMPTS = 4;
const AUTH_RATE_LIMIT_RETRY_BASE_MS = 2500;
const AUTH_RATE_LIMIT_RETRY_SPREAD_WINDOW_MS = 2000;
const RETRYABLE_REALTIME_JOIN_ERRORS = [
  "MissingPartition",
  "InitializingProjectConnection",
  "IncreaseConnectionPool",
  "DatabaseLackOfConnections",
  "UnableToConnectToProject",
  "RealtimeRestarting",
];

export const supabaseEnabled = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

function getAuthStorage() {
  try {
    return window.sessionStorage;
  } catch (error) {
    console.warn("Session storage is unavailable; the login session will not persist.", error);
    return undefined;
  }
}

function getAuthStorageKey() {
  const pageName = String(window.location.pathname || "")
    .split("/")
    .pop()
    .toLowerCase();
  const roleScope = pageName.startsWith("student") ? "student" : "teacher";
  return `class-whiteboard-${roleScope}-auth`;
}

export const supabase = supabaseEnabled
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storage: getAuthStorage(),
      storageKey: getAuthStorageKey(),
    },
    realtime: {
      // バックグラウンドタブでも heartbeat がブラウザのタイマー抑制を
      // 受けにくいよう、Realtime の heartbeat を Web Worker で動かす。
      worker: true,
    },
  })
  : null;

function assertSupabase() {
  if (!supabase) {
    throw new Error("Supabase is not configured.");
  }
}

function normalizeClassCode(value) {
  return String(value || "").trim().toUpperCase();
}

function normalizeStudentLoginId(value) {
  return String(value || "").trim().toLowerCase();
}

function isValidStudentLoginId(value) {
  return /^[a-z0-9_-]{1,24}(?:\.[0-9]{1,10})?$/.test(normalizeStudentLoginId(value));
}

export function createRealtimeBridge() {
  if (supabaseEnabled) {
    return createSupabaseRealtimeBridge();
  }

  if (typeof window.io === "function") {
    return window.io();
  }

  const handlers = new Map();
  return {
    emit(eventName, payload) {
      console.info("[realtime disabled]", eventName, payload || "");
    },
    on(eventName, handler) {
      if (!handlers.has(eventName)) handlers.set(eventName, new Set());
      handlers.get(eventName).add(handler);
    },
    off(eventName, handler) {
      if (!handler) {
        handlers.delete(eventName);
        return;
      }
      handlers.get(eventName)?.delete(handler);
    },
    disconnect() {
      handlers.clear();
    },
  };
}

function createSupabaseRealtimeBridge() {
  assertSupabase();

  const handlers = new Map();
  const socketId = createSocketId();
  const privateChannels = config.realtimePrivateChannels !== false;
  const notebookStudentsSeen = new Set();
  const channelStatuses = new WeakMap();
  const coordinateRealtimeJoin = createRealtimeJoinCoordinator(performJoinRealtime);
  const whiteboardActionQueue = createOrderedRetryQueue(sendRealtimeEvent, {
    maxAttempts: 3,
    retryDelayMs: 800,
    retryBackoffFactor: 2,
    retryJitterMs: 400,
    onRetry: ({ eventName, attempt, delayMs }) => {
      console.warn(`[realtime] retrying ${eventName} after attempt ${attempt} in ${delayMs}ms.`);
    },
  });
  const reliableControlQueue = createOrderedRetryQueue(sendRealtimeEvent, {
    maxAttempts: 3,
    retryDelayMs: 800,
    retryBackoffFactor: 2,
    retryJitterMs: 400,
    onRetry: ({ eventName, attempt, delayMs }) => {
      console.warn(`[realtime] retrying ${eventName} after attempt ${attempt} in ${delayMs}ms.`);
    },
  });

  const state = {
    role: "",
    classCode: "",
    classId: "",
    studentRecordId: "",
    nickname: "",
    presenceChannel: null,
    announcementChannel: null,
    teacherInboxChannel: null,
    studentInboxChannel: null,
    studentOutboxChannels: new Map(),
    studentOutboxReady: new Map(),
    studentIdByLoginId: new Map(),
    studentRecordIdBySocketId: new Map(),
    reconnectTimerId: null,
    modePresenceTimerId: null,
    modePresenceGeneration: 0,
    ready: null,
    mode: "whiteboard",
    online: false,
  };

  function on(eventName, handler) {
    if (!handlers.has(eventName)) handlers.set(eventName, new Set());
    handlers.get(eventName).add(handler);
  }

  function off(eventName, handler) {
    if (!handler) {
      handlers.delete(eventName);
      return;
    }
    handlers.get(eventName)?.delete(handler);
  }

  function dispatch(eventName, payload) {
    const listeners = handlers.get(eventName);
    if (!listeners) return;
    for (const handler of Array.from(listeners)) {
      try {
        handler(payload);
      } catch (err) {
        console.error(`[realtime] handler failed for ${eventName}`, err);
      }
    }
  }

  function rememberStudentSocketRoute(socketIdValue, ...loginIdCandidates) {
    const targetSocketId = String(socketIdValue || "").trim();
    if (!targetSocketId || state.role !== "teacher") return "";

    for (const candidate of loginIdCandidates) {
      const loginId = normalizeStudentLoginId(candidate);
      if (!loginId) continue;
      const studentRecordId = state.studentIdByLoginId.get(loginId);
      if (!studentRecordId) continue;
      state.studentRecordIdBySocketId.set(targetSocketId, studentRecordId);
      return studentRecordId;
    }
    return "";
  }

  function refreshStudentSocketRoutesFromPresence(presenceState) {
    if (state.role !== "teacher") return;
    for (const item of Object.values(presenceState || {}).flat()) {
      if (item?.role !== "student") continue;
      const studentRecordId = rememberStudentSocketRoute(
        item.socketId,
        item.nickname,
        item.studentId
      );
      if (state.online) {
        void Promise.resolve(
          studentRecordId || resolveTargetStudentRecordId({
            targetSocketId: item.socketId,
            studentId: item.studentId || item.nickname,
          })
        )
          .then((resolvedStudentRecordId) => resolvedStudentRecordId
            ? getStudentOutboxChannel(resolvedStudentRecordId)
            : null)
          .catch((error) => {
            console.warn("[realtime] failed to subscribe a newly active student channel.", error);
          });
      }
    }
  }

  function emit(eventName, payload = {}) {
    switch (eventName) {
      case "join-class":
      case "join-student":
      case "joinAsStudent":
        return joinRealtime("student", payload);
      case "join-teacher":
      case "joinAsTeacher":
        return joinRealtime("teacher", payload);
      case "leave-class":
        return leaveRealtime();
      case "student-mode-change":
        {
          const nextMode = payload.mode || state.mode;
          const sharing = nextMode === "notebook" && payload.notebookSharing === true;
          const modeChanged = nextMode !== state.mode || sharing !== state.notebookSharing;
          state.notebookSharing = sharing;
          state.mode = nextMode;
          if (modeChanged) scheduleModePresenceSync();
        }
        return reliableControlQueue.enqueue(eventName, payload);
      default:
        if (ORDERED_RETRY_EVENTS.has(eventName)) {
          return whiteboardActionQueue.enqueue(eventName, payload);
        }
        if (RELIABLE_CONTROL_EVENTS.has(eventName)) {
          return reliableControlQueue.enqueue(eventName, payload);
        }
        return sendRealtimeEvent(eventName, payload);
    }
  }

  function scheduleModePresenceSync() {
    if (state.modePresenceTimerId) clearTimeout(state.modePresenceTimerId);
    const generation = ++state.modePresenceGeneration;
    const studentKey = state.studentRecordId || state.nickname || socketId;
    const delayMs = deterministicSpreadDelay(
      `mode:${state.classCode}:${studentKey}`,
      STUDENT_MODE_PRESENCE_SPREAD_WINDOW_MS
    );
    state.modePresenceTimerId = setTimeout(() => {
      if (generation !== state.modePresenceGeneration) return;
      state.modePresenceTimerId = null;
      void trackPresence().catch((error) => {
        console.warn("[realtime] failed to synchronize the latest student mode to Presence.", error);
      });
    }, delayMs);
  }

  async function resolveRealtimeMembership(role, classCode, userId) {
    const { data: klass, error: classError } = await supabase
      .from("classes")
      .select("id, class_code, teacher_id")
      .eq("class_code", classCode)
      .maybeSingle();
    if (classError) throw classError;
    if (!klass) throw new Error("Class not found.");

    if (role === "teacher") {
      if (klass.teacher_id !== userId) {
        throw new Error("This teacher does not own the selected class.");
      }
      const { data: students, error: studentsError } = await supabase
        .from("students")
        .select("id, student_login_id")
        .eq("class_id", klass.id)
        .eq("active", true);
      if (studentsError) throw studentsError;
      return {
        classId: klass.id,
        studentRecordId: "",
        studentIdByLoginId: new Map(
          (students || []).map((student) => [
            normalizeStudentLoginId(student.student_login_id),
            student.id,
          ])
        ),
      };
    }

    const { data: student, error: studentError } = await supabase
      .from("students")
      .select("id, student_login_id")
      .eq("class_id", klass.id)
      .eq("active", true)
      .maybeSingle();
    if (studentError) throw studentError;
    if (!student) throw new Error("Active student membership was not found.");
    return {
      classId: klass.id,
      studentRecordId: student.id,
      studentIdByLoginId: new Map([
        [normalizeStudentLoginId(student.student_login_id), student.id],
      ]),
    };
  }

  function isRetryableRealtimeJoinError(status, message) {
    if (status === "TIMED_OUT") return true;
    return RETRYABLE_REALTIME_JOIN_ERRORS.some((code) =>
      String(message || "").includes(code)
    );
  }

  function subscribeChannel(channel, label) {
    let subscribedOnce = false;
    let settled = false;
    let lastRetryableError = "";
    return new Promise((resolve, reject) => {
      const initialJoinTimerId = setTimeout(() => {
        if (settled || subscribedOnce) return;
        settled = true;
        const message = lastRetryableError || `${label} did not subscribe in time.`;
        dispatch("join-error", message);
        reject(new Error(message));
      }, REALTIME_INITIAL_JOIN_TIMEOUT_MS);

      const failInitialJoin = (message) => {
        if (settled || subscribedOnce) return;
        settled = true;
        clearTimeout(initialJoinTimerId);
        dispatch("join-error", message);
        reject(new Error(message));
      };

      channel.subscribe((status, err) => {
        channelStatuses.set(channel, status);
        if (status === "SUBSCRIBED") {
          if (!subscribedOnce) {
            subscribedOnce = true;
            settled = true;
            clearTimeout(initialJoinTimerId);
            resolve();
          } else {
            scheduleReconnectRefresh();
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          const message = err?.message || `${label} ${status.toLowerCase()}.`;
          if (!subscribedOnce && isRetryableRealtimeJoinError(status, message)) {
            lastRetryableError = message;
            console.warn(`[realtime] ${label} will retry after a transient join error.`, err || message);
            dispatch("realtime-disconnected", { channel: label, transient: true });
            return;
          }
          if (!subscribedOnce) {
            failInitialJoin(message);
            return;
          }
          state.online = false;
          dispatch("realtime-disconnected", { channel: label });
        } else if (status === "CLOSED") {
          state.online = false;
          if (!subscribedOnce) {
            failInitialJoin(`${label} closed before it subscribed.`);
            return;
          }
          dispatch("realtime-disconnected", { channel: label });
        }
      });
    });
  }

  function scheduleReconnectRefresh() {
    if (state.reconnectTimerId) clearTimeout(state.reconnectTimerId);
    state.reconnectTimerId = setTimeout(async () => {
      state.reconnectTimerId = null;
      if (!state.presenceChannel || !state.ready) return;
      state.online = true;
      try {
        await trackPresence();
      } catch (error) {
        console.warn("[realtime] failed to restore presence after reconnect.", error);
      }
      dispatch("realtime-reconnected", { classCode: state.classCode });
    }, 500 + deterministicSpreadDelay(socketId, 1500));
  }

  function getJoinRequestKey(role, payload = {}) {
    const classCode = normalizeClassCode(payload.classCode || state.classCode);
    const nickname = String(
      payload.nickname ||
      payload.studentId ||
      state.nickname ||
      (role === "teacher" ? "teacher" : "")
    ).trim();
    return `${role}:${classCode}:${nickname}`;
  }

  async function joinRealtime(role, payload = {}) {
    const requestedJoinKey = getJoinRequestKey(role, payload);
    return coordinateRealtimeJoin(requestedJoinKey, role, payload);
  }

  async function performJoinRealtime(role, payload = {}) {
    const classCode = normalizeClassCode(payload.classCode || state.classCode);
    if (!classCode) {
      dispatch("join-error", "Class code is required.");
      return;
    }

    let { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData.session) {
      dispatch("join-error", sessionError?.message || "Login is required.");
      return false;
    }
    if (sessionData.session.user?.app_metadata?.role !== role) {
      const refreshed = await supabase.auth.refreshSession();
      if (refreshed.error || refreshed.data.session?.user?.app_metadata?.role !== role) {
        dispatch("join-error", "The signed-in account is not authorized for this role.");
        return false;
      }
      sessionData = refreshed.data;
    }

    const nickname = String(
      payload.nickname ||
      payload.studentId ||
      state.nickname ||
      (role === "teacher" ? "teacher" : "")
    ).trim();

    if (
      state.presenceChannel &&
      state.role === role &&
      state.classCode === classCode &&
      state.nickname === nickname
    ) {
      return state.ready;
    }

    await leaveRealtime();

    let membership;
    try {
      membership = await resolveRealtimeMembership(
        role,
        classCode,
        sessionData.session.user.id
      );
    } catch (error) {
      dispatch("join-error", error?.message || "Class membership could not be verified.");
      return false;
    }

    if (role === "student" && membership.studentIdByLoginId.get(normalizeStudentLoginId(nickname)) !== membership.studentRecordId) {
      dispatch("join-error", "このクラスの生徒IDを確認できませんでした。");
      return false;
    }
    state.role = role;
    state.classCode = classCode;
    state.classId = membership.classId;
    state.studentRecordId = membership.studentRecordId;
    state.studentIdByLoginId = membership.studentIdByLoginId;
    state.nickname = nickname;
    if (role === "student") {
      state.mode = String(payload.mode || "whiteboard");
      state.notebookSharing = state.mode === "notebook" && payload.notebookSharing === true;
    }
    state.online = false;

    const presenceChannel = supabase.channel(`class:${classCode}:presence`, {
      config: {
        private: privateChannels,
        presence: { key: socketId },
      },
    });
    const announcementChannel = supabase.channel(`class:${classCode}:announcements`, {
      config: {
        private: privateChannels,
        broadcast: { self: false, ack: true },
      },
    });
    const teacherInboxChannel = role === "teacher"
      ? supabase.channel(`class:${classCode}:teacher-inbox`, {
        config: {
          private: privateChannels,
          broadcast: { self: false, ack: true },
        },
      })
      : null;
    const studentInboxChannel = role === "student"
      ? supabase.channel(`class:${classCode}:student:${membership.studentRecordId}`, {
        config: {
          private: privateChannels,
          broadcast: { self: false, ack: true },
        },
      })
      : null;
    state.presenceChannel = presenceChannel;
    state.announcementChannel = announcementChannel;
    state.teacherInboxChannel = teacherInboxChannel;
    state.studentInboxChannel = studentInboxChannel;

    const handlePresenceUpdate = () => {
      if (state.role !== "teacher") return;
      const presenceState = presenceChannel.presenceState();
      refreshStudentSocketRoutesFromPresence(presenceState);
      dispatch("student-list-update", getStudentPresenceList(
        presenceState,
        state.studentIdByLoginId
      ));
    };
    presenceChannel
      .on("presence", { event: "sync" }, handlePresenceUpdate)
      .on("presence", { event: "join" }, handlePresenceUpdate)
      .on("presence", { event: "leave" }, handlePresenceUpdate);

    announcementChannel.on(
      "broadcast",
      { event: "socket-event" },
      ({ payload: eventPayload }) => handleRemoteEvent(eventPayload, "announcement")
    );

    if (role === "teacher") {
      teacherInboxChannel.on(
        "broadcast",
        { event: "socket-event" },
        ({ payload: eventPayload }) => {
          handleRemoteEvent(eventPayload, "teacher-inbox");
        }
      );
    } else if (studentInboxChannel) {
      studentInboxChannel.on(
        "broadcast",
        { event: "socket-event" },
        ({ payload: eventPayload }) => {
          handleRemoteEvent(eventPayload, "student-inbox");
        }
      );
    }

    // The first WebSocket channel after a paused project is restored creates
    // the rolling realtime.messages partitions. Join Presence first so the
    // remaining private-channel authorization checks do not race that setup.
    const initialSpreadDelayMs = role === "student"
      ? deterministicSpreadDelay(`${classCode}:${socketId}`, STUDENT_JOIN_SPREAD_WINDOW_MS)
      : 0;
    state.ready = waitForRealtimeSpread(initialSpreadDelayMs)
      .then(() => {
        if (state.presenceChannel !== presenceChannel) return false;
        return subscribeChannel(presenceChannel, "Presence channel");
      })
      .then(async (presenceReady) => {
        if (presenceReady === false || state.presenceChannel !== presenceChannel) return false;
        await subscribeChannel(announcementChannel, "Announcement channel");
        if (state.announcementChannel !== announcementChannel) return false;
        if (role === "teacher") {
          await subscribeChannel(teacherInboxChannel, "Teacher inbox");
        } else if (studentInboxChannel) {
          // Student traffic uses the same per-student private topic in both
          // directions. This keeps classmates isolated while allowing all
          // messages to remain on the subscribed WebSocket channel.
          await subscribeChannel(studentInboxChannel, "Student inbox");
        }
        return true;
      })
      .then(async (channelsReady) => {
        if (channelsReady === false) return false;
        if (
          state.presenceChannel !== presenceChannel ||
          state.announcementChannel !== announcementChannel ||
          state.teacherInboxChannel !== teacherInboxChannel ||
          state.studentInboxChannel !== studentInboxChannel
        ) {
          return false;
        }
        state.online = true;
        await trackPresence();
        if (role === "student") {
          dispatch("join-success", {
            classCode,
            nickname,
            studentRecordId: membership.studentRecordId,
          });
          dispatch("join-student", {
            classCode,
            nickname,
            socketId,
            studentRecordId: membership.studentRecordId,
          });
        } else {
          dispatch("student-list-update", getStudentPresenceList(
            presenceChannel.presenceState(),
            state.studentIdByLoginId
          ));
          dispatch("teacher-class-started", { classCode });
        }
        return true;
      })
      .catch(async (error) => {
        if (
          state.presenceChannel === presenceChannel ||
          state.teacherInboxChannel === teacherInboxChannel
        ) {
          await leaveRealtime();
        }
        throw error;
      });

    return state.ready;
  }

  async function leaveRealtime() {
    if (state.modePresenceTimerId) clearTimeout(state.modePresenceTimerId);
    state.modePresenceTimerId = null;
    state.modePresenceGeneration += 1;
    const channels = [
      state.presenceChannel,
      state.announcementChannel,
      state.teacherInboxChannel,
      state.studentInboxChannel,
      ...state.studentOutboxChannels.values(),
    ].filter(Boolean);
    if (!channels.length) return;
    state.presenceChannel = null;
    state.announcementChannel = null;
    state.teacherInboxChannel = null;
    state.studentInboxChannel = null;
    state.studentOutboxChannels = new Map();
    state.studentOutboxReady = new Map();
    state.studentIdByLoginId = new Map();
    state.studentRecordIdBySocketId = new Map();
    if (state.reconnectTimerId) clearTimeout(state.reconnectTimerId);
    state.reconnectTimerId = null;
    state.classId = "";
    state.studentRecordId = "";
    state.ready = null;
    state.online = false;
    await Promise.all(Array.from(new Set(channels)).map(
      (channel) => supabase.removeChannel(channel)
    ));
  }

  async function trackPresence() {
    if (!state.presenceChannel || !state.online) return;
    await state.presenceChannel.track({
      socketId,
      role: state.role,
      classCode: state.classCode,
      nickname: state.nickname,
      studentId: state.role === "student" ? state.nickname : "",
      studentRecordId: state.role === "student" ? state.studentRecordId : "",
      mode: state.mode || "whiteboard",
      notebookSharing: state.notebookSharing,
      onlineAt: new Date().toISOString(),
    });
  }

  async function resolveTargetStudentRecordId(payload = {}) {
    const targetSocketId = payload.targetSocketId ||
      payload.targetStudentSocketId ||
      payload.studentSocketId ||
      "";
    const routedStudentRecordId = state.studentRecordIdBySocketId.get(targetSocketId);
    if (routedStudentRecordId) return routedStudentRecordId;

    let loginId = normalizeStudentLoginId(payload.studentId || "");
    if (!loginId && targetSocketId && state.presenceChannel) {
      const presence = Object.values(state.presenceChannel.presenceState() || {})
        .flat()
        .find((item) => item?.role === "student" && item.socketId === targetSocketId);
      loginId = normalizeStudentLoginId(presence?.nickname || presence?.studentId || "");
    }
    const cached = state.studentIdByLoginId.get(loginId);
    if (cached) {
      if (targetSocketId) state.studentRecordIdBySocketId.set(targetSocketId, cached);
      return cached;
    }
    if (!loginId || !state.classId) return "";

    const { data: student, error } = await supabase
      .from("students")
      .select("id, student_login_id")
      .eq("class_id", state.classId)
      .eq("student_login_id", loginId)
      .eq("active", true)
      .maybeSingle();
    if (error) throw error;
    if (!student) return "";
    state.studentIdByLoginId.set(loginId, student.id);
    if (targetSocketId) state.studentRecordIdBySocketId.set(targetSocketId, student.id);
    return student.id;
  }

  async function getStudentOutboxChannel(studentRecordId) {
    if (state.studentOutboxChannels.has(studentRecordId)) {
      await state.studentOutboxReady.get(studentRecordId);
      return state.studentOutboxChannels.get(studentRecordId);
    }
    const channel = supabase.channel(
      `class:${state.classCode}:student:${studentRecordId}`,
      {
        config: {
          private: privateChannels,
          broadcast: { self: false, ack: true },
        },
      }
    );
    channel.on(
      "broadcast",
      { event: "socket-event" },
      ({ payload: eventPayload }) => handleRemoteEvent(eventPayload, "teacher-inbox")
    );
    state.studentOutboxChannels.set(studentRecordId, channel);
    const ready = subscribeChannel(channel, `Student outbox ${studentRecordId}`);
    state.studentOutboxReady.set(studentRecordId, ready);
    try {
      await ready;
    } catch (error) {
      state.studentOutboxChannels.delete(studentRecordId);
      state.studentOutboxReady.delete(studentRecordId);
      await supabase.removeChannel(channel);
      throw error;
    }
    return channel;
  }

  async function sendRealtimeEvent(eventName, payload = {}) {
    if (!state.presenceChannel && payload.classCode) {
      await joinRealtime(state.role || inferRoleFromEvent(eventName), payload);
    }
    if (state.ready) {
      try {
        await state.ready;
      } catch {
        return false;
      }
    }
    const isTeacherInboxEvent = TEACHER_INBOX_EVENTS.has(eventName);
    const isAnnouncementEvent = TEACHER_ANNOUNCEMENT_EVENTS.has(eventName);
    const isStudentInboxEvent = TEACHER_STUDENT_EVENTS.has(eventName);
    let targetChannel = null;

    try {
      if (isTeacherInboxEvent && state.role === "student") {
        targetChannel = state.studentInboxChannel;
      } else if (isAnnouncementEvent && state.role === "teacher") {
        targetChannel = state.announcementChannel;
      } else if (isStudentInboxEvent && state.role === "teacher") {
        const studentRecordId = await resolveTargetStudentRecordId(payload);
        if (!studentRecordId) {
          console.warn(`[realtime] target student could not be resolved for ${eventName}.`);
          dispatch("realtime-send-failed", { eventName, reason: "student-not-found" });
          return false;
        }
        targetChannel = await getStudentOutboxChannel(studentRecordId);
      }
    } catch (error) {
      console.error(`[realtime] ${eventName} channel setup failed.`, error);
      dispatch("realtime-send-failed", { eventName, error });
      return false;
    }

    if (!targetChannel) {
      console.warn(`[realtime] rejected ${eventName} from role ${state.role || "unknown"}.`);
      return false;
    }
    if (channelStatuses.get(targetChannel) !== "SUBSCRIBED") {
      console.warn(`[realtime] ${eventName} skipped while its channel is reconnecting.`);
      recordDiagnostic("realtime-send-failed", { event: eventName, reason: "channel-not-subscribed" });
      dispatch("realtime-send-failed", { eventName, reason: "channel-not-subscribed" });
      return false;
    }

    const enriched = {
      ...(payload || {}),
      classCode: normalizeClassCode(payload?.classCode || state.classCode),
    };

    const outboundPayload = {
      eventName,
      payload: enriched,
      senderSocketId: socketId,
      senderRole: state.role,
      senderNickname: state.nickname,
      timestamp: Date.now(),
    };
    const outboundBytes = new TextEncoder().encode(JSON.stringify(outboundPayload)).byteLength;
    if (outboundBytes > MAX_REALTIME_PAYLOAD_BYTES) {
      console.warn(
        `[realtime] ${eventName} was not sent because it exceeds the staging payload limit ` +
        `(${outboundBytes} > ${MAX_REALTIME_PAYLOAD_BYTES} bytes).`
      );
      dispatch("realtime-payload-too-large", { eventName, bytes: outboundBytes });
      return false;
    }

    try {
      const result = await targetChannel.send({
        type: "broadcast",
        event: "socket-event",
        payload: outboundPayload,
      });
      if (result && result !== "ok") {
        console.warn(`[realtime] ${eventName} send returned ${result}.`);
        dispatch("realtime-send-failed", { eventName, result });
        return false;
      }
      return true;
    } catch (error) {
      console.error(`[realtime] ${eventName} send failed.`, error);
      dispatch("realtime-send-failed", { eventName, error });
      return false;
    }
  }

  function handleRemoteEvent(message, source) {
    if (!message || message.senderSocketId === socketId) return;
    if (normalizeClassCode(message.payload?.classCode || state.classCode) !== state.classCode) return;

    const eventName = message.eventName;
    const sourceAllowed =
      (source === "teacher-inbox" &&
        state.role === "teacher" &&
        TEACHER_INBOX_EVENTS.has(eventName)) ||
      (source === "student-inbox" &&
        state.role === "student" &&
        TEACHER_STUDENT_EVENTS.has(eventName)) ||
      (source === "announcement" &&
        TEACHER_ANNOUNCEMENT_EVENTS.has(eventName));
    if (!sourceAllowed) {
      console.warn(`[realtime] rejected ${eventName || "unknown"} on ${source || "unknown"} topic.`);
      return;
    }
    const payload = message.payload || {};
    if (state.role === "teacher") {
      if (source === "teacher-inbox") {
        rememberStudentSocketRoute(
          message.senderSocketId,
          message.senderNickname,
          payload.nickname,
          payload.studentId
        );
      }
      handleTeacherInbound(eventName, payload, message);
    } else if (state.role === "student") {
      handleStudentInbound(eventName, payload, message);
    }
  }

  function handleTeacherInbound(eventName, payload, message) {
    switch (eventName) {
      case "student-chat-to-teacher":
        dispatch("chat-message", {
          fromRole: "student",
          fromSocketId: message.senderSocketId,
          fromNickname: payload.nickname || message.senderNickname || "student",
          toRole: "teacher",
          toSocketId: socketId,
          classCode: payload.classCode,
          message: payload.message || payload.text || "",
          kind: payload.kind === "reaction" ? "reaction" : "text",
          reaction: payload.reaction || "",
          templateKind: payload.templateKind || "",
          timestamp: message.timestamp || Date.now(),
        });
        break;
      case "student-thumbnail":
        dispatch("student-thumbnail", {
          socketId: message.senderSocketId,
          nickname: payload.nickname || message.senderNickname || "student",
          dataUrl: payload.dataUrl,
          mode: payload.mode,
          viewport: payload.viewport,
        });
        break;
      case "student-highres":
        dispatch("student-highres", {
          socketId: message.senderSocketId,
          nickname: payload.nickname || message.senderNickname || "student",
          dataUrl: payload.dataUrl,
        });
        break;
      case "student-board-state":
        if (payload.targetTeacherSocketId && payload.targetTeacherSocketId !== socketId) return;
        dispatch("student-board-state", {
          studentSocketId: message.senderSocketId,
          boardData: payload.boardData,
          boardSnapshotPath: payload.boardSnapshotPath,
          teacherSyncToken: payload.teacherSyncToken,
          snapshotVersion: payload.snapshotVersion,
          boardRevision: payload.boardRevision ?? payload.syncRevision,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      case "student-whiteboard-action":
        if (payload.targetTeacherSocketId && payload.targetTeacherSocketId !== socketId) return;
        dispatch("student-whiteboard-action", {
          studentSocketId: message.senderSocketId,
          action: payload.action,
          boardRevision: payload.boardRevision,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      case "student-teacher-action-ack":
        if (payload.targetTeacherSocketId && payload.targetTeacherSocketId !== socketId) return;
        dispatch("student-teacher-action-ack", {
          studentSocketId: message.senderSocketId,
          teacherSyncToken: payload.teacherSyncToken,
          boardRevision: payload.boardRevision,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      case "student-screen-update":
        if (payload.teacherSocketId && payload.teacherSocketId !== socketId) return;
        dispatch("student-screen-update", {
          studentSocketId: message.senderSocketId,
          nickname: message.senderNickname,
          classCode: payload.classCode,
          dataUrl: payload.dataUrl,
          notebookImagePath: payload.notebookImagePath,
          notebookImageVersion: payload.notebookImageVersion,
          viewport: payload.viewport,
          mode: payload.mode,
          boardData: payload.boardData,
          boardSnapshotPath: payload.boardSnapshotPath,
          teacherSyncToken: payload.teacherSyncToken,
          snapshotVersion: payload.snapshotVersion,
          isSync: payload.isSync,
          boardRevision: payload.boardRevision,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      case "studentImageUpdate": {
        const studentId = message.senderNickname || payload.studentId || message.senderSocketId;
        const seenKey = `${payload.classCode}:${studentId}`;
        if (!notebookStudentsSeen.has(seenKey)) {
          notebookStudentsSeen.add(seenKey);
          dispatch("studentJoined", { studentId, classCode: payload.classCode });
        }
        dispatch("studentImageUpdated", {
          studentId,
          imageData: payload.imageData,
          classCode: payload.classCode,
        });
        break;
      }
      default:
        dispatch(eventName, payload);
    }
  }

  function handleStudentInbound(eventName, payload, message) {
    switch (eventName) {
      case "teacher-chat-to-student":
        if (payload.targetSocketId && payload.targetSocketId !== socketId) return;
        dispatch("chat-message", {
          fromRole: "teacher",
          fromSocketId: message.senderSocketId,
          fromNickname: "先生",
          toRole: "student",
          toSocketId: socketId,
          classCode: payload.classCode,
          message: payload.message || "",
          kind: payload.kind === "reaction" ? "reaction" : "text",
          reaction: payload.reaction || "",
          timestamp: message.timestamp || Date.now(),
        });
        break;
      case "student-view-start":
      case "student-view-stop":
        dispatch(eventName, { classCode: payload.classCode });
        break;
      case "student-view-start-targeted":
        if (
          payload.targetStudentSocketId &&
          payload.targetStudentSocketId !== socketId
        ) return;
        dispatch(eventName, { classCode: payload.classCode });
        break;
      case "request-highres":
        if (payload.studentSocketId && payload.studentSocketId !== socketId) return;
        dispatch("request-highres", {});
        break;
      case "start-monitoring":
        if (payload.studentSocketId && payload.studentSocketId !== socketId) return;
        dispatch("start-monitoring", {
          classCode: payload.classCode,
          teacherSocketId: message.senderSocketId,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      case "stop-monitoring":
        if (payload.studentSocketId && payload.studentSocketId !== socketId) return;
        dispatch("stop-monitoring", {
          classCode: payload.classCode,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      case "teacher-board-state-ack":
        if (payload.targetStudentSocketId !== socketId) return;
        dispatch(eventName, { ...payload, teacherSocketId: message.senderSocketId });
        break;
      case "teacher-whiteboard-action": {
        const target = payload.targetSocketId || payload.targetStudentSocketId;
        if (target && target !== socketId) return;
        dispatch("teacher-whiteboard-action", {
          action: payload.action,
          teacherSocketId: message.senderSocketId,
          monitorRequestId: payload.monitorRequestId,
        });
        break;
      }
      case "teacherShareToStudent":
        if (!isForCurrentStudent(payload)) return;
        dispatch("teacherSharedImage", { imageData: payload.imageData });
        break;
      case "teacherSetHighQuality":
        if (payload.studentId && payload.studentId !== state.nickname) return;
        dispatch("setHighQualityMode", { enabled: !!payload.enabled });
        break;
      default:
        dispatch(eventName, payload);
    }
  }

  function isForCurrentStudent(payload) {
    if (payload.studentSocketId && payload.studentSocketId !== socketId) return false;
    if (payload.targetSocketId && payload.targetSocketId !== socketId) return false;
    if (payload.studentId && payload.studentId !== state.nickname) return false;
    return true;
  }

  return {
    id: socketId,
    emit,
    on,
    off,
    disconnect() {
      handlers.clear();
      void leaveRealtime();
    },
  };
}

function createSocketId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `cw-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function inferRoleFromEvent(eventName) {
  return eventName.startsWith("student") || eventName === "join-class"
    ? "student"
    : "teacher";
}

function getStudentPresenceList(presenceState, studentIdByLoginId = new Map()) {
  const studentsBySocketId = new Map();
  Object.values(presenceState || {})
    .flat()
    .filter((item) => item?.role === "student")
    .forEach((item) => {
      const nickname = item.nickname || item.studentId || item.socketId;
      if (!item.socketId) return;
      studentsBySocketId.set(item.socketId, {
        socketId: item.socketId,
        nickname,
        studentRecordId:
          item.studentRecordId ||
          studentIdByLoginId.get(normalizeStudentLoginId(nickname)) ||
          "",
        mode: item.mode || "whiteboard",
        notebookSharing: item.notebookSharing,
      });
    });
  return Array.from(studentsBySocketId.values());
}

async function getSessionOrThrow() {
  assertSupabase();
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) {
    throw new Error(error?.message || "Login is required.");
  }
  return data.session;
}

async function signInWithPasswordWithRateLimitRetry(credentials, options = {}) {
  const retryKey = String(options.retryKey || credentials.email || "auth");
  return runWithRateLimitRetry(
    async () => {
      if (!options.studentClient) return supabase.auth.signInWithPassword(credentials);
      const { access_token, refresh_token } = await callFunction("student-login", credentials, { requireAuth: false });
      if (!access_token || !refresh_token) throw new Error("ログイン情報を取得できませんでした。");
      return options.studentClient.auth.setSession({ access_token, refresh_token });
    },
    {
      maxAttempts: AUTH_RATE_LIMIT_MAX_ATTEMPTS,
      getDelayMs: (attempt) =>
        AUTH_RATE_LIMIT_RETRY_BASE_MS * attempt +
        deterministicSpreadDelay(
          `auth-retry:${retryKey}:${attempt}`,
          AUTH_RATE_LIMIT_RETRY_SPREAD_WINDOW_MS
        ),
      onRetry: options.onRateLimitRetry,
    }
  );
}

async function studentAccount(session) {
  if (session?.user?.app_metadata?.role !== "student") return null;
  const { data, error } = await supabase.from("students")
    .select("id,account_login_id,display_name,classes!inner(class_code)")
    .eq("auth_user_id", session.user.id).eq("active", true)
    .order("created_at").order("id").limit(1).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    session, classCode: data.classes.class_code, studentLoginId: data.account_login_id,
    displayName: data.display_name,
  };
}

export const authApi = {
  async signInTeacher(email, password, options = {}) {
    assertSupabase();
    const { data, error } = await signInWithPasswordWithRateLimitRetry(
      { email, password },
      { retryKey: `teacher:${email}`, onRateLimitRetry: options.onRateLimitRetry }
    );
    if (error) throw error;
    return data;
  },

  async signUpTeacher({ email, password, displayName, inviteCode }) {
    const result = await callFunction("teacher-signup", {
      email,
      password,
      displayName,
      inviteCode,
    }, { requireAuth: false });
    return result;
  },

  async signInStudent({ classCode, studentLoginId, password, onInitialDelay, onRateLimitRetry }) {
    assertSupabase();
    const code = normalizeClassCode(classCode);
    const login = normalizeStudentLoginId(studentLoginId);
    if (!isValidStudentLoginId(login)) throw new Error("生徒IDの形式を確認してください。");
    const loginKey = code ? `${code}:${login}` : login;
    const initialDelayMs = deterministicSpreadDelay(`auth:${loginKey}`, STUDENT_AUTH_SPREAD_WINDOW_MS);
    onInitialDelay?.({ delayMs: initialDelayMs });
    await waitForRealtimeSpread(initialDelayMs);
    const credentials = { studentLoginId: login, password };
    if (code) credentials.classCode = code;
    const { data, error } = await signInWithPasswordWithRateLimitRetry(credentials, {
      studentClient: supabase, retryKey: loginKey, onRateLimitRetry,
    });
    if (error) throw new Error("ログインできませんでした。もう一度お試しください。");
    try {
      const account = await studentAccount(data.session);
      if (!account) throw new Error("有効な生徒登録がありません。先生に確認してください。");
      saveStudentLoginHint({ studentLoginId: account.studentLoginId, previousCode: code, previousId: login });
      return { ...account, usedOldLogin: Boolean(code) };
    } catch (error) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => {});
      throw error;
    }
  },

  async getStudentSession() {
    assertSupabase();
    const { data, error } = await supabase.auth.getSession();
    if (error) throw error;
    return studentAccount(data.session);
  },

  async listStudentClasses() {
    const { user } = await getSessionOrThrow();
    // RLS returns only the signed-in student's memberships and verified links.
    const { data, error } = await supabase.from("students")
      .select("id,auth_user_id,student_login_id,display_name,classes!inner(id,class_code,name,archived)")
      .eq("active", true).eq("classes.archived", false).order("created_at");
    if (error) throw error;
    return data.map(row => ({
      ...row.classes, studentId: row.id, studentLoginId: row.student_login_id, displayName: row.display_name,
      linked: row.auth_user_id !== user.id,
    }));
  },

  async joinStudentClass(classCode, separate = false) {
    const { data, error } = await supabase.rpc("join_student_class", {
      p_code: normalizeClassCode(classCode), p_separate: separate,
    });
    if (error) throw new Error("クラスに参加できませんでした。もう一度ログインしてください。");
    if (data === "already_joined") throw new Error("このクラスにはすでに参加しています。");
    if (data === "reset_pending") throw new Error("パスワードを再設定中です。少し待ってからお試しください。");
    if (data === "conflict") return "conflict";
    if (data !== "joined") throw new Error("クラスコードを確認し、先生にコードでの参加を許可してもらってください。");
  },

  async linkStudentClass({ classCode, studentLoginId, password }) {
    const main = await getSessionOrThrow();
    const code = normalizeClassCode(classCode);
    const login = normalizeStudentLoginId(studentLoginId);
    if (!code || !isValidStudentLoginId(login) || !password) throw new Error("追加するクラスのログイン情報を確認してください。");
    // Verify the other login in a disposable client. Never replace the main session.
    const second = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { storageKey: crypto.randomUUID(), persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    let result;
    try {
      result = await signInWithPasswordWithRateLimitRetry(
        { classCode: code, studentLoginId: login, password }, { studentClient: second, retryKey: code + ":" + login });
    } catch {
      throw new Error("追加するクラスのクラスコード、生徒ID、パスワードを確認してください。");
    }
    if (result.error || !result.data?.user) throw new Error("ログイン情報を確認してください。");
    try {
      const { data: registration, error: registrationError } = await second.from("students")
        .select("id,account_login_id,student_login_id,classes!inner(class_code)")
        .eq("auth_user_id", result.data.user.id).eq("active", true)
        .eq("classes.class_code", code).eq("classes.archived", false).maybeSingle();
      if (registrationError || !registration || ![registration.student_login_id, registration.account_login_id].includes(login)) {
        throw new Error("追加できる生徒登録を確認できませんでした。");
      }
      const issued = await second.rpc("student_class_link", { action: "issue", proof: main.user.id });
      if (issued.error || !issued.data) throw new Error("連携を開始できません。クラスの登録状況を確認してください。");
      const joined = await supabase.rpc("student_class_link", { action: "join", proof: issued.data });
      if (joined.error) throw new Error("すでに連携済みのアカウントや同じクラスは追加できません。");
      saveStudentLoginHint({ studentLoginId: registration.account_login_id, previousCode: code, previousId: login });
    } finally {
      await second.auth.signOut({ scope: "local" }).catch(() => {});
    }
  },

  async unlinkStudentClass() {
    const { error } = await supabase.rpc("student_class_link", { action: "leave" });
    if (error) throw new Error("連携を解除できませんでした。");
  },

  async signOut() {
    if (!supabase) return;
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) throw error;
  },

  async getProfile() {
    assertSupabase();
    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) return null;
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", userData.user.id)
      .maybeSingle();
    if (error) throw error;
    return data;
  },
};

async function callFunction(name, body, options = {}) {
  assertSupabase();
  if (!EDGE_FUNCTION_BASE_URL) {
    throw new Error("Edge Function base URL is not configured.");
  }

  const headers = { "Content-Type": "application/json" };
  if (options.requireAuth !== false) {
    const session = await getSessionOrThrow();
    headers.Authorization = `Bearer ${session.access_token}`;
  }

  const response = await fetch(`${EDGE_FUNCTION_BASE_URL}/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body || {}),
  });

  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.ok === false) {
    const error = new Error(json.message || `Function ${name} failed.`);
    error.status = response.status;
    throw error;
  }
  return json;
}

export const managementApi = {
  createClass(payload) {
    return callFunction("create-class", payload);
  },
  async listClasses() {
    assertSupabase();
    const { data, error } = await supabase
      .from("classes")
      .select("id, class_code, name, archived, created_at, code_join_enabled")
      .order("created_at", { ascending: false });
    if (error) throw error;
    return data || [];
  },
  async setCodeJoin(classId, enabled) {
    const { data, error } = await supabase.from("classes").update({ code_join_enabled: enabled })
      .eq("id", classId).select("code_join_enabled").single();
    if (error) throw new Error("コード参加の設定を保存できませんでした。");
    return data.code_join_enabled;
  },
  createStudent(payload) {
    return callFunction("create-student", payload);
  },
  async listStudents(classId) {
    assertSupabase();
    const { data, error } = await supabase
      .from("students")
      .select("id, student_login_id, account_login_id, display_name, active")
      .eq("class_id", classId)
      .order("student_login_id", { ascending: true });
    if (error) throw error;
    return data || [];
  },
  resetStudentPassword(payload) {
    return callFunction("reset-student-password", payload);
  },
  async deleteStudents(payload) {
    const result = await callFunction("delete-students", payload);
    void callFunction("process-storage-cleanup", { limit: 25 }).catch(() => {});
    return result;
  },
  deleteManagementTarget(payload) {
    return callFunction("delete-management-target", payload);
  },
  copyBoardToClass(payload) {
    return callFunction("copy-board-to-class", payload);
  },
  async deleteTeacherHistory(payload) {
    const result = await callFunction("delete-teacher-history", payload);
    void callFunction("process-storage-cleanup", { limit: 25 }).catch(() => {});
    return result;
  },
};

export const assignmentApi = {
  async listTeacherAssignments(classId) {
    assertSupabase();
    const { data: distributions, error: distributionError } = await supabase
      .from("board_distributions")
      .select("id, class_id, title, created_at")
      .eq("class_id", classId)
      .eq("distribution_kind", "assignment")
      .order("created_at", { ascending: false });
    if (distributionError) throw distributionError;
    if (!distributions?.length) return [];

    const distributionIds = distributions.map((item) => item.id);
    const { data: boardRows, error: boardError } = await supabase
      .from("board_files")
      .select("distribution_id, assignment_submitted_at")
      .in("distribution_id", distributionIds);
    if (boardError) throw boardError;

    const counts = new Map();
    for (const row of boardRows || []) {
      const current = counts.get(row.distribution_id) || { total: 0, submitted: 0 };
      current.total += 1;
      if (row.assignment_submitted_at) current.submitted += 1;
      counts.set(row.distribution_id, current);
    }

    return distributions.map((distribution) => ({
      ...distribution,
      recipientCount: counts.get(distribution.id)?.total || 0,
      submittedCount: counts.get(distribution.id)?.submitted || 0,
    }));
  },

  async listAssignmentStudentBoards(distributionId) {
    assertSupabase();
    const { data, error } = await supabase
      .from("board_files")
      .select("id, student_id, name, folder_path, updated_at, assignment_submitted_at")
      .eq("distribution_id", distributionId)
      .eq("owner_kind", "student")
      .order("created_at", { ascending: true });
    if (error) throw error;
    return data || [];
  },

  async listPendingStudentAssignments(payload) {
    assertSupabase();
    const owner = await resolveOwner({ ...payload, role: "student" });
    const { data: boardRows, error: boardError } = await supabase
      .from("board_files")
      .select("id, distribution_id, name, folder_path, created_at, updated_at")
      .eq("owner_kind", "student")
      .eq("student_id", owner.studentId)
      .not("distribution_id", "is", null)
      .is("assignment_submitted_at", null);
    if (boardError) throw boardError;
    if (!boardRows?.length) {
      return { studentId: owner.studentId, assignments: [] };
    }

    const distributionIds = [...new Set(boardRows.map((row) => row.distribution_id))];
    const { data: distributions, error: distributionError } = await supabase
      .from("board_distributions")
      .select("id, title, created_at")
      .in("id", distributionIds)
      .eq("distribution_kind", "assignment");
    if (distributionError) throw distributionError;
    const distributionById = new Map((distributions || []).map((item) => [item.id, item]));

    const assignments = boardRows
      .map((board) => {
        const distribution = distributionById.get(board.distribution_id);
        if (!distribution) return null;
        return {
          boardFileId: board.id,
          distributionId: board.distribution_id,
          title: distribution.title || board.name,
          folderPath: board.folder_path || "",
          distributedAt: distribution.created_at,
          updatedAt: board.updated_at,
        };
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.distributedAt) - new Date(a.distributedAt));
    return { studentId: owner.studentId, assignments };
  },

  subscribeStudentAssignments(studentId, onChange) {
    assertSupabase();
    const normalizedStudentId = String(studentId || "").trim();
    if (!normalizedStudentId) throw new Error("Student ID is required.");
    const channel = supabase
      .channel(`student-assignment-files:${normalizedStudentId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "board_files",
          filter: `student_id=eq.${normalizedStudentId}`,
        },
        () => onChange?.()
      )
      .subscribe((status) => {
        // Reconcile changes between the initial fetch and subscription, and
        // changes missed while this assignment channel was disconnected.
        if (status === "SUBSCRIBED") onChange?.();
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  },
};

async function getClassByCode(classCode) {
  assertSupabase();
  const { data, error } = await supabase
    .from("classes")
    .select("id, class_code, name, teacher_id")
    .eq("class_code", normalizeClassCode(classCode))
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Class not found.");
  return data;
}

async function getCurrentUserId() {
  assertSupabase();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error(error?.message || "Login is required.");
  return data.user.id;
}

async function resolveOwner(payload) {
  const role = payload.role === "student" ? "student" : "teacher";
  const klass = await getClassByCode(payload.classCode);

  if (role === "teacher") {
    const userId = await getCurrentUserId();
    return {
      ownerKind: "teacher",
      teacherId: userId,
      studentId: null,
      classId: klass.id,
    };
  }

  let query = supabase
    .from("students")
    .select("id, auth_user_id, student_login_id, display_name")
    .eq("class_id", klass.id)
    .eq("active", true);

  if (payload.studentId) {
    query = query.eq("id", String(payload.studentId).trim());
  } else if (payload.nickname) {
    query = query.eq("student_login_id", normalizeStudentLoginId(payload.nickname));
  }

  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Student account not found.");

  return {
    ownerKind: "student",
    teacherId: null,
    studentId: data.id,
    classId: klass.id,
  };
}

function normalizeFolderPath(value) {
  return String(value || "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

function applyOwnerFilter(query, owner) {
  if (owner.ownerKind === "teacher") {
    return query.eq("owner_kind", "teacher").eq("teacher_id", owner.teacherId);
  }
  return query.eq("owner_kind", "student").eq("student_id", owner.studentId);
}

function boardPageDataList(boardData) {
  if (Array.isArray(boardData?.pages) && boardData.pages.length) {
    return boardData.pages.map(page => page?.boardData).filter(Boolean);
  }
  return boardData ? [boardData] : [];
}

function collectBoardAssetRecords(boardData) {
  const records = [];
  for (const pageData of boardPageDataList(boardData)) {
    for (const object of pageData.objects || []) {
      if (object?.kind === "image") {
        records.push({ record: object, embeddedField: "imageDataUrl", objectUrlField: "imageObjectUrl" });
      } else if (object?.kind === "video" || object?.kind === "audio") {
        records.push({ record: object, embeddedField: "videoDataUrl", objectUrlField: "videoObjectUrl" });
      }
    }
    if (pageData.background) {
      records.push({ record: pageData.background, embeddedField: "dataUrl", objectUrlField: "objectUrl" });
    }
  }
  return records;
}

function normalizeAssetKey(value) {
  const normalized = String(value || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (normalized) return normalized.slice(0, 120);
  return crypto.randomUUID();
}

function assetExtension(mimeType) {
  switch (String(mimeType || "").toLowerCase().split(";")[0].trim()) {
    case "image/png": return "png";
    case "image/webp": return "webp";
    case "image/gif": return "gif";
    case "image/svg+xml": return "svg";
    case "audio/mpeg": return "mp3";
    case "audio/mp4":
    case "audio/x-m4a": return "m4a";
    case "audio/wav":
    case "audio/wave":
    case "audio/x-wav": return "wav";
    case "audio/aac": return "aac";
    case "audio/ogg": return "ogg";
    case "audio/flac": return "flac";
    case "audio/webm": return "webm";
    case "video/webm": return "webm";
    case "video/ogg": return "ogv";
    case "video/quicktime": return "mov";
    case "video/mp4": return "mp4";
    case "image/jpeg":
    case "image/jpg":
    default:
      return "jpg";
  }
}

function boardAssetPrefix(snapshotPath) {
  return String(snapshotPath || "").replace(/(?:\/revisions\/[0-9a-f-]+)?\.json$/i, "") + "/assets";
}

function isAllowedBoardAssetPath(path) {
  return /^(teachers|students|shared)\/[0-9a-f-]+\//i.test(String(path || ""));
}

async function recordToBlob(record, embeddedField, objectUrlField) {
  const embedded = record?.[embeddedField];
  if (typeof embedded === "string" && embedded.startsWith("data:")) {
    const response = await fetch(embedded);
    if (!response.ok) throw new Error("Failed to decode an embedded board asset.");
    return response.blob();
  }

  const objectUrl = String(record?.[objectUrlField] || "").trim();
  if (objectUrl) {
    try {
      const response = await fetch(objectUrl);
      if (response.ok) return response.blob();
    } catch (error) {
      console.warn("Failed to reuse the in-memory board asset.", error);
    }
  }

  const sourcePath = String(record?.assetPath || "").trim();
  if (!sourcePath || !isAllowedBoardAssetPath(sourcePath)) return null;
  const download = await supabase.storage.from(STORAGE_BUCKET).download(sourcePath);
  if (download.error) throw download.error;
  return download.data;
}

async function storageObjectExists(path) {
  const normalizedPath = String(path || "").trim();
  const separator = normalizedPath.lastIndexOf("/");
  if (separator < 1 || separator === normalizedPath.length - 1) return false;
  const folder = normalizedPath.slice(0, separator);
  const name = normalizedPath.slice(separator + 1);
  const listing = await supabase.storage.from(STORAGE_BUCKET).list(folder, {
    limit: 10,
    search: name,
  });
  if (listing.error) throw listing.error;
  return (listing.data || []).some((item) => item?.name === name);
}

function isAssetAlreadyStored(error) {
  const message = String(error?.message || error || "");
  return /already exists|resource exists|duplicate/i.test(message);
}

const immutableAssetUploads = new Map();
async function uploadImmutableBoardAsset(path, blob, mimeType, fileName = "メディア") {
  const pending = immutableAssetUploads.get(path);
  if (pending) {
    await pending;
    return false;
  }
  const task = (async () => {
    // assetKey identifies immutable content. Check the target even when the
    // current assetPath belongs to the other (saved/monitoring) destination.
    if (await storageObjectExists(path)) {
      recordDiagnostic("asset-reused", { bytes: blob.size });
      return false;
    }
    return performImmutableBoardAssetUpload(path, blob, mimeType, fileName);
  })();
  immutableAssetUploads.set(path, task);
  try { return await task; }
  finally { if (immutableAssetUploads.get(path) === task) immutableAssetUploads.delete(path); }
}

async function performImmutableBoardAssetUpload(path, blob, mimeType, fileName = "メディア") {
  if (blob.size > RESUMABLE_UPLOAD_THRESHOLD) {
    const id = crypto.randomUUID();
    const notify = detail => window.dispatchEvent(new CustomEvent("board-asset-upload", {
      detail: { id, fileName, total: blob.size, ...detail },
    }));
    notify({ state: "uploading", sent: 0 });
    try {
      await uploadResumable({
        baseUrl: SUPABASE_URL, bucket: STORAGE_BUCKET, path, blob, mimeType,
        getToken: async () => {
          const { data, error } = await supabase.auth.getSession();
          if (error) throw error;
          return data?.session?.access_token;
        },
        onProgress: progress => notify({ state: "uploading", ...progress }),
      });
      notify({ state: "complete", sent: blob.size });
      return true;
    } catch (error) {
      const status = error?.originalResponse?.getStatus?.();
      // Concurrent immutable uploads may finish the same path. Only treat an
      // explicit conflict as success after confirming the completed object.
      if ((status === 409 || isAssetAlreadyStored(error)) && await storageObjectExists(path).catch(() => false)) {
        notify({ state: "complete", sent: blob.size });
        return false;
      }
      notify({ state: "error" });
      throw new Error("ファイルを送信できませんでした。ボードは保存されていません。接続を確認して、もう一度保存してください。", { cause: error });
    }
  }
  const upload = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(path, blob, {
      contentType: mimeType,
      cacheControl: "31536000",
      upsert: false,
    });
  if (upload.error) {
    if (isAssetAlreadyStored(upload.error) && await storageObjectExists(path).catch(() => false)) return false;
    throw upload.error;
  }
  return true;
}

async function externalizeBoardAssets(boardData, snapshotPath, assetPrefix = boardAssetPrefix(snapshotPath), uploadedPaths = [], keepObjectUrls = true) {
  const prefix = assetPrefix;
  const references = [];
  const copied = keepObjectUrls ? null : new Map();
  // Fail before any upload when a restored/older board contains oversized media.
  for (const { record } of collectBoardAssetRecords(boardData)) {
    if (["video", "audio"].includes(record.kind) && Number(record.assetSizeBytes) > 0) {
      assertMediaSize({ size: record.assetSizeBytes }, record.fileName || "メディア");
    }
  }

  for (const entry of collectBoardAssetRecords(boardData)) {
    const { record, embeddedField, objectUrlField } = entry;
    record.assetKey = normalizeAssetKey(record.assetKey);
    const targetPrefix = `${prefix}/`;
    const currentPath = String(record.assetPath || "").trim();
    const currentObjectUrl = record[objectUrlField] || "";

    // A repeated diagram or background uses the same copied asset on every page.
    if (currentPath && copied?.has(currentPath)) {
      Object.assign(record, copied.get(currentPath));
      delete record[embeddedField];
      continue;
    }

    if (
      currentPath.startsWith(targetPrefix) &&
      isAllowedBoardAssetPath(currentPath) &&
      await storageObjectExists(currentPath)
    ) {
      delete record[embeddedField];
      delete record.imageObjectUrl;
      delete record.videoObjectUrl;
      delete record.objectUrl;
      references.push({
        assetKey: record.assetKey,
        assetPath: currentPath,
        assetMimeType: record.assetMimeType || "",
        assetSizeBytes: record.assetSizeBytes || 0,
        imageWidth: record.imageWidth || record.width || 0,
        imageHeight: record.imageHeight || record.height || 0,
        [objectUrlField]: currentObjectUrl || undefined,
        videoWidth: record.videoWidth || 0,
        videoHeight: record.videoHeight || 0,
      });
      continue;
    }

    const blob = await recordToBlob(record, embeddedField, objectUrlField);
    if (!blob) continue;
    if (["video", "audio"].includes(record.kind)) assertMediaSize(blob, record.fileName || "メディア");
    const mimeType = blob.type || record.assetMimeType || "image/jpeg";
    const assetPath = `${prefix}/${record.assetKey}.${assetExtension(mimeType)}`;
    const created = await uploadImmutableBoardAsset(assetPath, blob, mimeType, record.fileName || "メディア");
    if (created) uploadedPaths.push(assetPath);
    const objectUrl = currentObjectUrl || (keepObjectUrls ? URL.createObjectURL(blob) : null);

    record.assetPath = assetPath;
    record.assetMimeType = mimeType;
    record.assetSizeBytes = blob.size;
    if (currentPath) copied?.set(currentPath, { assetPath, assetMimeType: mimeType, assetSizeBytes: blob.size });
    delete record[embeddedField];
    delete record.imageObjectUrl;
    delete record.videoObjectUrl;
    delete record.objectUrl;
    references.push({
      assetKey: record.assetKey,
      assetPath,
      assetMimeType: mimeType,
      assetSizeBytes: blob.size,
      imageWidth: record.imageWidth || record.width || 0,
      imageHeight: record.imageHeight || record.height || 0,
      [objectUrlField]: objectUrl,
      videoWidth: record.videoWidth || 0,
      videoHeight: record.videoHeight || 0,
    });
  }

  boardData.version = Math.max(3, Number(boardData.version) || 0);
  for (const pageData of boardPageDataList(boardData)) {
    pageData.version = Math.max(3, Number(pageData.version) || 0);
  }
  return references;
}

async function hydrateBoardAssets(boardData, options = {}) {
  const records = collectBoardAssetRecords(boardData);
  const downloads = new Map();
  const failedAssetPaths = new Set();

  for (const { record, embeddedField } of records) {
    const path = String(record?.assetPath || "").trim();
    if (!path || !isAllowedBoardAssetPath(path) || record?.[embeddedField]) continue;
    if (!downloads.has(path)) {
      downloads.set(path, (async () => {
        const download = await supabase.storage.from(STORAGE_BUCKET).download(path);
        if (download.error) throw download.error;
        return URL.createObjectURL(download.data);
      })());
    }
  }

  await Promise.all(records.map(async ({ record, embeddedField, objectUrlField }) => {
    const path = String(record?.assetPath || "").trim();
    if (!path || record?.[embeddedField] || !downloads.has(path)) return;
    try {
      const objectUrl = await downloads.get(path);
      record[objectUrlField] = objectUrl;
      delete record.assetLoadError;
    } catch (error) {
      record.assetLoadError = true;
      failedAssetPaths.add(path);
      console.warn(`Failed to load board asset: ${path}`, error);
    }
  }));

  if (options.includeFailures) {
    return { boardData, failedAssetPaths: Array.from(failedAssetPaths) };
  }
  return boardData;
}

function libraryError(error) {
  if (error?.code === "23505") return new Error("同じ名前の項目があります。別の名前を入力してください。");
  if (error?.code === "40001") return new Error("保存先が変更されました。一覧を更新して確認してください。");
  if (error?.code === "42501") return new Error("このクラスまたはファイルを操作する権限がありません。");
  if (["P0001", "P0002", "22023"].includes(error?.code)) return new Error(error.message);
  return error;
}

function libraryItem(row, folder) {
  const parent = normalizeFolderPath(row.folder_path);
  const common = {
    createdAt: row.created_at, lastUpdated: row.updated_at, favorite: !!row.is_favorite,
    pinned: !!row.is_pinned, trashedAt: row.trashed_at || null, trashRoot: row.trash_root_id || null,
  };
  if (folder) {
    return {
      ...common, folderId: row.id, name: row.name, color: row.color || null,
      path: parent ? parent + "/" + row.name : row.name,
    };
  }
  return {
    ...common, fileId: row.id, fileName: row.name, folderPath: parent,
    snapshotPath: row.snapshot_path, sizeBytes: row.size_bytes, lastOpenedAt: row.last_opened_at || null,
    distributionId: row.distribution_id || null,
  };
}

async function libraryRows(owner, folder, includeTrash = false, parent = null) {
  // Never download snapshots just to enumerate folders or search file names.
  const common = "id,name,folder_path,created_at,updated_at,is_favorite,is_pinned,trashed_at,trash_root_id";
  const fields = common + (folder ? ",color" : ",snapshot_path,size_bytes,last_opened_at,distribution_id");
  const rows = [];
  const size = 200;
  for (;;) {
    let query = supabase.from(folder ? "board_folders" : "board_files")
      .select(fields).eq("class_id", owner.classId);
    if (!includeTrash) query = query.is("trashed_at", null);
    if (parent !== null) query = query.eq("folder_path", parent);
    const { data, error } = await applyOwnerFilter(query, owner)
      .order("updated_at", { ascending: false }).order("id")
      .range(rows.length, rows.length + size - 1);
    if (error) throw libraryError(error);
    rows.push(...data.map(row => libraryItem(row, folder)));
    if (data.length < size) return rows;
  }
}

async function readLibraryRows(owner, includeTrash = false) {
  const [files, folders] = await Promise.all([
    libraryRows(owner, false, includeTrash), libraryRows(owner, true, includeTrash),
  ]);
  return { files, folders };
}

async function mutateLibrary(owner, actions) {
  if (actions.length > 1000) throw new Error("一度に操作できる項目は1,000件までです。");
  const { data, error } = await supabase.rpc("library_mutate", {
    p_class_id: owner.classId, p_student_id: owner.studentId, p_actions: actions,
  });
  if (error) throw libraryError(error);
  return data.map((row, i) => libraryItem(row, actions[i].kind === "folder"));
}

function libraryActions(action, items, options) {
  if (action === "mkdir") {
    const parts = normalizeFolderPath(options.path).split("/");
    const name = parts.pop();
    return [{ op: "mkdir", kind: "folder", name, folder_path: parts.join("/"), color: options.color }];
  }
  const op = { rename: "move", move: "move", trash: "trash", restore: "restore", delete: "purge", update: "meta", open: "open" }[action];
  if (!op || !items.length) throw new Error("操作する項目を選んでください。");
  return items.map((item, index) => {
    const row = { op, kind: item.folderId ? "folder" : "file", id: item.folderId || item.fileId };
    if (["move", "trash", "restore", "purge"].includes(op)) {
      row.expected_name = item.folderId ? item.name : item.fileName;
      row.expected_folder_path = item.folderId ? item.path.split("/").slice(0, -1).join("/") : item.folderPath;
    }
    if (op === "move" || op === "restore") {
      const folder = options.folderPaths?.[index] ?? options.folderPath;
      const name = options.names?.[index] ?? options.name;
      if (folder !== undefined) row.folder_path = normalizeFolderPath(folder);
      if (name !== undefined) {
        row.name = String(name).trim();
        if (/\.json$/i.test(item.fileName) && !/\.json$/i.test(row.name)) row.name += ".json";
      }
    }
    if (op === "meta") {
      if (options.favorite !== undefined) row.is_favorite = !!options.favorite;
      if (options.pinned !== undefined) row.is_pinned = !!options.pinned;
      if (options.color !== undefined && item.folderId) row.color = options.color || null;
    }
    return row;
  });
}

async function downloadBoardSnapshot(path) {
  if (!path) throw new Error("保存内容がありません。");
  const { data, error } = await supabase.storage.from(STORAGE_BUCKET).download(path);
  if (error) throw error;
  const snapshot = JSON.parse(await data.text());
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error("ファイルの保存形式を確認できませんでした。");
  }
  return snapshot;
}

async function copyBoardSnapshot(source) {
  const boardData = await downloadBoardSnapshot(source.snapshotPath);
  const prefix = boardAssetPrefix(source.snapshotPath) + "/";
  const keys = new Map();
  for (const { record, embeddedField, objectUrlField } of collectBoardAssetRecords(boardData)) {
    // Never dereference a stored client URL when copying. Read authorized
    // Storage paths or embedded data and use fresh keys even on overwrite.
    delete record[objectUrlField];
    if (record[embeddedField]?.startsWith("data:")) {
      delete record.assetPath;
      record.assetKey = crypto.randomUUID();
    } else if (record.assetPath) {
      if (!isAllowedBoardAssetPath(record.assetPath) || !record.assetPath.startsWith(prefix) ||
          record.assetPath.slice(prefix.length).includes("/")) {
        throw new Error("コピー元以外のメディアが含まれています。");
      }
      if (!keys.has(record.assetPath)) keys.set(record.assetPath, crypto.randomUUID());
      record.assetKey = keys.get(record.assetPath);
    }
  }
  return boardData;
}

// A copied board is a new independent file. Existing editor saves follow
// library moves and renames unless the user explicitly edits the save dialog.
const editorRevisions = new Map();
async function saveOwnedBoard(owner, payload) {
  const fileId = payload.fileId || crypto.randomUUID();
  let folderPath = normalizeFolderPath(payload.folderPath);
  let fileName = String(payload.fileName || "").trim();
  let existingDistributionId = null;
  let existingAssignmentSubmittedAt = null;
  let existingSnapshotPath = null;
  let existingSourceBoardId = null;
  let expectedName, expectedFolder;
  if (payload.fileId) {
    let metadataQuery = supabase
      .from("board_files")
      .select("name,folder_path,trashed_at,distribution_id,assignment_submitted_at,snapshot_path,source_board_id")
      .eq("class_id", owner.classId)
      .eq("id", payload.fileId)
      .limit(1);
    metadataQuery = applyOwnerFilter(metadataQuery, owner);
    const { data: existingFile, error: metadataError } = await metadataQuery.maybeSingle();
    if (metadataError) throw metadataError;
    if (!existingFile || existingFile.trashed_at) {
      throw new Error("保存先が見つかりません。ゴミ箱を確認するか、別名で保存してください。");
    }
    expectedName = existingFile.name;
    expectedFolder = existingFile.folder_path;
    const expectedRevision = payload.copy ? payload.expectedSnapshotPath : editorRevisions.get(fileId);
    if ((expectedRevision && existingFile.snapshot_path !== expectedRevision) ||
        (payload.copy && (expectedName !== fileName || expectedFolder !== folderPath || existingFile.distribution_id))) {
      throw new Error("保存先が変更されました。別名で保存するか、一覧を更新して確認してください。");
    }
    if (!payload.fromDialog) {
      folderPath = expectedFolder ?? folderPath;
      fileName = expectedName ?? fileName;
    }
    existingDistributionId = existingFile?.distribution_id || null;
    existingAssignmentSubmittedAt = existingFile?.assignment_submitted_at || null;
    existingSnapshotPath = existingFile?.snapshot_path || null;
    existingSourceBoardId = existingFile?.source_board_id || null;
  }
  const ownerRoot = owner.ownerKind === "teacher"
    ? `teachers/${owner.teacherId}/${fileId}`
    : `students/${owner.studentId}/${fileId}`;
  const revisionId = crypto.randomUUID();
  const snapshotPath = `${ownerRoot}/revisions/${revisionId}.json`;
  const boardData = payload.boardData || {};
  const uploadedPaths = [];
  let assetReferences;
  try {
    assetReferences = await externalizeBoardAssets(boardData, snapshotPath, `${ownerRoot}/assets`, uploadedPaths, !payload.copy);
  } catch (error) {
    if (uploadedPaths.length) {
      await queueUnusedUploads(uploadedPaths);
    }
    throw error;
  }
  const boardJson = JSON.stringify(boardData);
  const blob = new Blob([boardJson], { type: "application/json" });

  const upload = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(snapshotPath, blob, {
      contentType: "application/json",
      cacheControl: "31536000",
      upsert: false,
    });

  if (upload.error) {
    if (uploadedPaths.length) {
      await queueUnusedUploads(uploadedPaths);
    }
    throw upload.error;
  }
  const row = {
    id: fileId,
    expected_name: expectedName,
    expected_folder_path: expectedFolder,
    owner_kind: owner.ownerKind,
    teacher_id: owner.teacherId,
    student_id: owner.studentId,
    class_id: owner.classId,
    folder_path: folderPath,
    name: fileName,
    snapshot_path: snapshotPath,
    thumbnail_path: null,
    source_board_id: existingSourceBoardId,
    distribution_id: existingDistributionId,
    assignment_submitted_at: existingAssignmentSubmittedAt,
    size_bytes: blob.size,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase.rpc("commit_board_file_revision", {
    p_row: row,
    p_expected_snapshot_path: existingSnapshotPath,
    p_asset_paths: assetReferences.map((asset) => asset.assetPath).filter(Boolean),
  }).single();

  if (error) {
    await queueUnusedUploads([snapshotPath, ...uploadedPaths]);
    throw libraryError(error);
  }

  if (!payload.copy) editorRevisions.set(fileId, snapshotPath);
  if (!payload.copy && owner.ownerKind === "teacher") {
    void callFunction("process-storage-cleanup", { limit: 25 }).catch(() => {});
  }

  return {
    ok: true,
    mode: payload.fileId ? "update" : "create",
    fileId: data.id,
    fileName: data.name,
    folderPath: data.folder_path ?? folderPath,
    snapshotPath,
    distributionId: data.distribution_id || null,
    assignmentSubmittedAt: data.assignment_submitted_at || null,
    assetReferences,
    message: payload.fileId ? "Saved changes." : "Saved board.",
  };
}

async function queueUnusedUploads(paths) {
  // enqueue_owned_board_cleanup accepts at most 100 paths per call.
  for (let i = 0; i < paths.length; i += 100) {
    try { await supabase.rpc("enqueue_owned_board_cleanup", { p_paths: paths.slice(i, i + 100) }); }
    catch { /* Keep the original save error. The regular cleanup worker also checks stale uploads. */ }
  }
}

export const boardApi = {
  enabled: supabaseEnabled,

  async listLibrary(payload) {
    return libraryRows(await resolveOwner(payload), false);
  },

  async readLibrary(payload) {
    const owner = await resolveOwner(payload);
    const data = await readLibraryRows(owner, true);
    // Fallback if no scheduled database or cleanup worker is configured.
    // The database decides expiry by its clock and checks ownership again.
    const cutoff = Date.now() - 30 * 86400000;
    const expired = item => item.trashedAt && Date.parse(item.trashedAt) <= cutoff;
    if ((data.files.some(expired) || data.folders.some(expired)) &&
        (await getSessionOrThrow()).user.app_metadata?.role === owner.ownerKind) {
      await mutateLibrary(owner, []);
      return readLibraryRows(owner, true);
    }
    return data;
  },

  async manageLibrary(payload, action, items, options = {}) {
    const owner = await resolveOwner(payload);
    const results = await mutateLibrary(owner, libraryActions(action, items, options));
    return action === "delete" ? [] : results;
  },

  async copyLibrary(payload, items, target, options = {}) {
    const session = await getSessionOrThrow();
    const role = session.user.app_metadata?.role;
    if (role !== payload.role || role !== target.role || !["teacher", "student"].includes(role)) {
      throw new Error("自分のファイルだけをコピーできます。");
    }
    const sameScope = payload.classCode === target.classCode && payload.studentId === target.studentId &&
      payload.nickname === target.nickname;
    const sourceOwner = resolveOwner(payload);
    const [from, to] = await Promise.all([sourceOwner, sameScope ? sourceOwner : resolveOwner(target)]);
    const same = from.classId === to.classId && from.studentId === to.studentId;
    const sourceRows = readLibraryRows(from);
    const [source, destination] = await Promise.all([sourceRows, same ? sourceRows : readLibraryRows(to)]);
    const result = await copyLibraryItems({
      source, destination, items, folderPath: normalizeFolderPath(target.folderPath), options,
      async mkdir(dir, name, color) {
        const [created] = await mutateLibrary(to, [{ op: "mkdir", kind: "folder", folder_path: dir, name, color }]);
        return created;
      },
      async save(file, folderPath, fileName, existing) {
        const boardData = await copyBoardSnapshot(file);
        return saveOwnedBoard(to, {
          fileId: existing?.fileId, fileName, folderPath, boardData,
          copy: true, expectedSnapshotPath: existing?.snapshotPath,
        });
      },
    });
    if (role === "teacher" && result.copied) {
      void callFunction("process-storage-cleanup", { limit: 25 }).catch(() => {});
    }
    return result;
  },

  async previewPage(file) {
    const snapshot = await downloadBoardSnapshot(file.snapshotPath);
    const page = snapshot.pages?.[0]?.boardData || snapshot;
    // Never fetch audio/video streams or pages past the cover for a thumbnail.
    page.objects = (page.objects || []).filter(obj => !["audio", "video", "timer"].includes(obj.kind));
    return hydrateBoardAssets(page);
  },

  async hydrateDraftAssets(boardData) {
    assertSupabase();
    return hydrateBoardAssets(boardData, { includeFailures: true });
  },

  async listFolders(payload) {
    const folders = await libraryRows(await resolveOwner(payload), true);
    return { ok: true, folders: folders.sort((a,b) => a.path.localeCompare(b.path, "ja", { numeric: true })) };
  },

  async listBoards(payload) {
    const files = await libraryRows(await resolveOwner(payload), false, false, normalizeFolderPath(payload.folderPath));
    return { ok: true, files };
  },

  async saveBoard(payload) {
    return saveOwnedBoard(await resolveOwner(payload), payload);
  },

  async loadBoard(payload) {
    const owner = await resolveOwner(payload);
    let query = supabase
      .from("board_files")
      .select("id, name, folder_path, snapshot_path")
      .eq("class_id", owner.classId)
      .eq("id", payload.fileId)
      .is("trashed_at", null)
      .limit(1);

    query = applyOwnerFilter(query, owner);
    const { data, error } = await query.maybeSingle();
    if (error) throw error;
    if (!data || !data.snapshot_path) throw new Error("ファイルが見つかりません。ゴミ箱を確認してください。");

    const boardData = await hydrateBoardAssets(await downloadBoardSnapshot(data.snapshot_path));
    editorRevisions.set(data.id, data.snapshot_path);
    return {
      ok: true,
      fileId: data.id,
      fileName: data.name,
      folderPath: normalizeFolderPath(data.folder_path),
      boardData,
    };
  },

  async saveNotebookMonitorImage(payload) {
    assertSupabase();
    // Resolve the logged-in student, rather than accepting a caller's path.
    const owner = await resolveOwner({ classCode: payload.classCode, role: "student" });
    if (!(payload.blob instanceof Blob) || payload.blob.type !== "image/jpeg" ||
        payload.blob.size > 8 * 1024 * 1024) {
      throw new Error("Invalid notebook image.");
    }
    // One replaceable object per student/class keeps monitoring storage bounded.
    const imagePath = `students/${owner.studentId}/realtime/${owner.classId}-notebook.jpg`;
    if (payload.stillSharing && !payload.stillSharing()) return null;
    const upload = await supabase.storage.from(STORAGE_BUCKET).upload(imagePath, payload.blob, {
      contentType: "image/jpeg", cacheControl: "0", upsert: true,
    });
    if (upload.error) throw upload.error;
    return { imagePath, version: crypto.randomUUID() };
  },

  async loadNotebookMonitorImage(imagePath, version) {
    assertSupabase();
    if (!isNotebookImagePath(imagePath)) throw new Error("Invalid notebook image path.");
    const download = await supabase.storage.from(STORAGE_BUCKET).download(
      imagePath, { cacheNonce: String(version || crypto.randomUUID()) }, { cache: "no-store" }
    );
    if (download.error) throw download.error;
    return download.data;
  },

  async saveRealtimeBoardSnapshot(payload) {
    assertSupabase();
    const owner = await resolveOwner({
      ...payload,
      role: "student",
    });
    if (owner.ownerKind !== "student" || !owner.studentId) {
      throw new Error("Student login is required.");
    }

    const snapshotPath = `students/${owner.studentId}/realtime/${owner.classId}.json`;
    const boardData = payload.boardData || {};
    const assetReferences = await externalizeBoardAssets(boardData, snapshotPath);
    const boardJson = JSON.stringify(boardData);
    const blob = new Blob([boardJson], { type: "application/json" });
    const upload = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(snapshotPath, blob, {
        contentType: "application/json",
        cacheControl: "0",
        upsert: true,
      });
    if (upload.error) throw upload.error;
    return {
      ok: true,
      snapshotPath,
      sizeBytes: blob.size,
      assetReferences,
    };
  },

  async loadRealtimeBoardSnapshot(snapshotPath, cacheNonce = "") {
    assertSupabase();
    const normalizedPath = String(snapshotPath || "").trim();
    if (!/^students\/[0-9a-f-]+\/realtime\/[0-9a-f-]+\.json$/i.test(normalizedPath)) {
      throw new Error("Invalid realtime board snapshot path.");
    }

    const normalizedCacheNonce = String(cacheNonce || crypto.randomUUID());
    const download = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(
        normalizedPath,
        { cacheNonce: normalizedCacheNonce },
        { cache: "no-store" }
      );
    if (download.error) throw download.error;
    return hydrateBoardAssets(JSON.parse(await download.data.text()));
  },
};

const STUDENT_HINTS_KEY = "classWhiteboard.studentLoginHints.v1";

export function getStudentLoginHints() {
  try {
    const raw = localStorage.getItem(STUDENT_HINTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(item => item && isValidStudentLoginId(item.studentLoginId)) : [];
  } catch {
    return [];
  }
}

export function saveStudentLoginHint(hint) {
  const studentLoginId = normalizeStudentLoginId(hint.studentLoginId);
  if (!isValidStudentLoginId(studentLoginId)) return;
  const current = getStudentLoginHints().filter(item => item.classCode
    ? !(item.classCode === hint.previousCode && item.studentLoginId === hint.previousId)
    : item.studentLoginId !== studentLoginId);
  current.unshift({ studentLoginId, savedAt: new Date().toISOString() });
  try {
    localStorage.setItem(STUDENT_HINTS_KEY, JSON.stringify(current.slice(0, 20)));
  } catch {
    // Optional hints must not turn a successful login or link into a failure.
  }
}
