import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import {
  getAdminClient, getPasswordVerificationClient, isValidClassCode, normalizeCode, normalizeLoginId,
} from "../_shared/supabase.ts";

const denied = () => jsonResponse({ ok: false, message: "生徒IDとパスワードを確認してください。以前のIDが使えない場合は「以前のログイン情報を使う」を選んでください。" }, 401);
const unavailable = () => jsonResponse({ ok: false, message: "ログインに失敗しました。時間をおいてもう一度お試しください。" }, 503);

// Public password endpoint. Resolve exactly one credential on the server and
// delegate password verification and session issuance to Supabase Auth.
Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return jsonResponse({ ok: false }, 405);
  try {
    const body = await req.json().catch(() => null);
    const login = normalizeLoginId(body?.studentLoginId);
    const code = normalizeCode(body?.classCode);
    const password = body?.password;
    if (!/^[a-z0-9_-]{1,24}(?:\.[0-9]{1,10})?$/.test(login) ||
        (code && !isValidClassCode(code)) ||
        typeof password !== "string" || !password || password.length > 4096) return denied();

    const { data: account, error: lookupError } = await getAdminClient()
      .rpc("resolve_student_login", { p_login: login, p_code: code || null }).maybeSingle();
    if (lookupError) return unavailable();
    const verifier = getPasswordVerificationClient();
    // Unknown IDs take the same Auth path. Never return the resolved address,
    // list of candidates or Supabase's account-specific error to the client.
    const email = account?.auth_email ?? `missing-${crypto.randomUUID()}@students.class-whiteboard.local`;
    const { data, error } = await verifier.auth.signInWithPassword({ email, password });
    if (error?.status === 429) return jsonResponse({ ok: false, message: "アクセスが集中しています。少し時間をおいてください。" }, 429);
    if (error && (error.status ?? 0) >= 500) return unavailable();
    if (!data.session || !account || data.user?.id !== account.auth_user_id ||
        data.user?.app_metadata?.role !== "student") {
      if (data.session) await verifier.auth.signOut({ scope: "local" });
      return denied();
    }
    const response = jsonResponse({
      ok: true, access_token: data.session.access_token, refresh_token: data.session.refresh_token,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    return unavailable();
  }
});
