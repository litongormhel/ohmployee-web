import { NextResponse } from "next/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { createScopedServerClient } from "@/lib/supabase/server";
import { STAGING_URL } from "@/lib/supabase/client";

export async function POST(request: Request) {
  try {
    const { supabase, user } = await createScopedServerClient(
      request.headers.get("authorization")
    );
    if (!supabase || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Verify caller role via canonical context RPC
    const { data: ctxRows, error: ctxErr } = await supabase.rpc(
      "get_web_current_user_context"
    );
    if (ctxErr) {
      return NextResponse.json(
        { error: ctxErr.message || "Failed to verify permissions." },
        { status: 403 }
      );
    }
    const ctx = Array.isArray(ctxRows) ? ctxRows[0] : ctxRows;
    const roleKey = String(ctx?.role_key || "").toLowerCase();
    const roleName = String(ctx?.role_name || "").toLowerCase();
    const isAdmin =
      roleKey === "sa" ||
      roleKey === "super_admin" ||
      roleKey === "ha" ||
      roleKey === "head_admin" ||
      roleName === "super admin" ||
      roleName === "head admin";

    if (!isAdmin || ctx?.access_status !== "allowed") {
      return NextResponse.json(
        { error: "Only Super Admin or Head Admin can create users." },
        { status: 403 }
      );
    }

    const body = await request.json();
    const fullName = String(body.fullName || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const requirePasswordChange = body.requirePasswordChange !== false;
    const roleId = String(body.roleId || "").trim();
    const groupIds = Array.isArray(body.groupIds) ? body.groupIds : [];
    const accountIds = Array.isArray(body.accountIds) ? body.accountIds : [];

    if (!fullName || !email || !email.includes("@") || !roleId) {
      return NextResponse.json(
        { error: "Full name, valid email, and role are required." },
        { status: 400 }
      );
    }

    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters and include a letter and a number." },
        { status: 400 }
      );
    }

    const isProd = process.env.NODE_ENV === "production";
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || (isProd ? "" : STAGING_URL);
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

    if (!url || !serviceRoleKey) {
      return NextResponse.json(
        { error: "Server configuration error: missing service role key." },
        { status: 500 }
      );
    }

    const supabaseAdmin = createSupabaseClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // 1. Create Supabase Auth user with temporary password
    const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });

    if (authErr || !authData?.user) {
      return NextResponse.json(
        { error: authErr?.message || "Failed to create auth account." },
        { status: 400 }
      );
    }

    const createdAuthUserId = authData.user.id;

    // 2. Create users_profile + user_scopes via caller's scoped RPC (enforces RBAC & Rule 7)
    const { data: profileId, error: rpcErr } = await supabase.rpc(
      "upsert_user_profile_and_scopes",
      {
        p_full_name: fullName,
        p_email: email,
        p_role_id: roleId,
        p_group_ids: groupIds,
        p_account_ids: accountIds,
        p_profile_id: null,
      }
    );

    if (rpcErr || !profileId) {
      // Rollback auth user so no orphan auth.users row remains
      await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
      return NextResponse.json(
        { error: rpcErr?.message || "Failed to create user profile and scopes." },
        { status: rpcErr?.code === "42501" ? 403 : 400 }
      );
    }

    // 3. Link auth_user_id and set must_change_password flag
    const { error: linkErr } = await supabaseAdmin
      .from("users_profile")
      .update({
        auth_user_id: createdAuthUserId,
        must_change_password: requirePasswordChange,
      })
      .eq("id", String(profileId));

    if (linkErr) {
      console.error("[api/users/create] Failed to link auth_user_id / must_change_password:", linkErr);
      return NextResponse.json(
        { error: "User created, but failed to link password requirement flag." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      profileId: String(profileId),
      authUserId: createdAuthUserId,
    });
  } catch (err) {
    console.error("[api/users/create] Unexpected error:", err);
    return NextResponse.json(
      { error: "Unexpected server error while creating user." },
      { status: 500 }
    );
  }
}
