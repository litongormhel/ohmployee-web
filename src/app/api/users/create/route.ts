import { NextResponse } from "next/server";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { createScopedServerClient } from "@/lib/supabase/server";
import { isValidSupabaseUrl } from "@/lib/supabase/config";

const CreateUserRequestSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(2, "Full name must be at least 2 characters.")
      .max(120, "Full name is too long."),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email("A valid email address is required.")
      .max(254, "Email address is too long."),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters and include a letter and a number.")
      .max(128, "Password is too long.")
      .refine(
        (pw) => /[a-zA-Z]/.test(pw) && /[0-9]/.test(pw),
        "Password must be at least 8 characters and include a letter and a number."
      ),
    requirePasswordChange: z.boolean().optional().default(true),
    roleId: z.string().trim().uuid("A valid role ID is required."),
    groupIds: z.array(z.string().trim().uuid()).max(200).optional().default([]),
    accountIds: z.array(z.string().trim().uuid()).max(500).optional().default([]),
  })
  .strict();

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
      console.error("[api/users/create] get_web_current_user_context failed:", ctxErr);
      return NextResponse.json(
        { error: "Failed to verify permissions." },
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

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const parsed = CreateUserRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message || "Invalid user payload.";
      return NextResponse.json({ error: firstIssue }, { status: 400 });
    }

    const {
      fullName,
      email,
      password,
      requirePasswordChange,
      roleId,
      groupIds,
      accountIds,
    } = parsed.data;

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

    if (!url || !isValidSupabaseUrl(url) || !serviceRoleKey) {
      console.error("[api/users/create] Missing or invalid Supabase URL or service role key.");
      return NextResponse.json(
        { error: "User creation service is temporarily unavailable." },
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
      console.error("[api/users/create] auth.admin.createUser failed:", authErr);
      const isDuplicate =
        typeof authErr?.message === "string" &&
        /already\s+(been\s+)?registered|already\s+exists/i.test(authErr.message);
      return NextResponse.json(
        {
          error: isDuplicate
            ? "An account with this email address already exists."
            : "Unable to create authentication account.",
        },
        { status: isDuplicate ? 409 : 400 }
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
      console.error("[api/users/create] upsert_user_profile_and_scopes failed:", rpcErr);
      // Rollback auth user so no orphan auth.users row remains
      const { error: rollbackErr } = await supabaseAdmin.auth.admin.deleteUser(createdAuthUserId);
      if (rollbackErr) {
        console.error("[api/users/create] Failed to rollback auth user:", rollbackErr);
      }
      const isForbidden = rpcErr?.code === "42501";
      return NextResponse.json(
        {
          error: isForbidden
            ? "You do not have permission to assign the selected role or scopes."
            : "Unable to create user profile and scopes.",
        },
        { status: isForbidden ? 403 : 400 }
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
