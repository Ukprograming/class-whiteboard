import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import { getAdminClient, getUserClient } from "../_shared/supabase.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, message: "Method not allowed" }, 405);
  }

  try {
    const userClient = getUserClient(req);
    const admin = getAdminClient();
    const { data: userData, error: userError } = await userClient.auth.getUser();
    if (userError || !userData.user) {
      return jsonResponse({ ok: false, message: "Unauthorized" }, 401);
    }

    const { studentId, password } = await req.json();
    if (!studentId || String(password || "").length < 8) {
      return jsonResponse({ ok: false, message: "studentId and password(8+ chars) are required" }, 400);
    }

    const { data: uid, error: lookupError } = await admin.rpc("begin_student_password_reset", {
      p_student_id: studentId, p_teacher_id: userData.user.id,
    });
    if (lookupError || !uid) {
      return jsonResponse({ ok: false, message: "再設定できません。他の先生のクラスにも参加している場合は管理者に依頼してください。再試行は2分後にできます。" }, 403);
    }
    const { error } = await admin.auth.admin.updateUserById(uid, {
      password,
    });

    if (error) {
      return jsonResponse({ ok: false, message: error.message }, 400);
    }

    return jsonResponse({ ok: true }, 200);
  } catch (error) {
    return jsonResponse({ ok: false, message: String(error) }, 500);
  }
});
