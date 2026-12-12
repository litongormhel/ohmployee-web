"use client";

import { useState } from "react";
import { Eye, EyeOff, Lock, CheckCircle2, AlertCircle, ShieldAlert } from "lucide-react";
import { Modal } from "@/components/shared/Modal";
import { createClient } from "@/lib/supabase/client";

interface ForceChangePasswordModalProps {
  isOpen: boolean;
  onSuccess: () => void;
}

export function ForceChangePasswordModal({
  isOpen,
  onSuccess,
}: ForceChangePasswordModalProps) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const hasMinLength = newPassword.length >= 8;
  const hasLetter = /[a-zA-Z]/.test(newPassword);
  const hasNumber = /[0-9]/.test(newPassword);
  const passwordsMatch = newPassword.length > 0 && newPassword === confirmPassword;
  const isValid = hasMinLength && hasLetter && hasNumber && passwordsMatch;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValid || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const supabase = createClient();

      const { error: updateError } = await supabase.auth.updateUser({
        password: newPassword,
      });

      if (updateError) {
        throw updateError;
      }

      const { error: clearError } = await supabase.rpc("clear_must_change_password");
      if (clearError) {
        throw clearError;
      }

      setNewPassword("");
      setConfirmPassword("");
      onSuccess();
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message ?? "Failed to update password.";
      setErrorMsg(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {}}
      title="Password Change Required"
      subtitle="For your security, please set a new password before continuing."
      icon={ShieldAlert}
      isSubmitting={isSubmitting}
      disableBackdropClick={true}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {errorMsg && (
          <div className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-icon" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div>
          <label className="mb-1.5 block text-xs font-medium text-text-secondary">
            New Password
          </label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
            <input
              type={showNew ? "text" : "password"}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Enter new password"
              autoFocus
              required
              className="w-full rounded-lg border border-border-default bg-surface py-2 pl-9 pr-10 text-sm text-text-primary outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
            <button
              type="button"
              onClick={() => setShowNew((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
              aria-label={showNew ? "Hide password" : "Show password"}
            >
              {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-text-secondary">
            Confirm New Password
          </label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
            <input
              type={showConfirm ? "text" : "password"}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter new password"
              required
              className="w-full rounded-lg border border-border-default bg-surface py-2 pl-9 pr-10 text-sm text-text-primary outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
            <button
              type="button"
              onClick={() => setShowConfirm((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
              aria-label={showConfirm ? "Hide password" : "Show password"}
            >
              {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5 rounded-lg border border-border-subtle bg-surface-muted/50 p-3 text-xs">
          <div className={`flex items-center gap-2 ${hasMinLength ? "text-success-text" : "text-text-muted"}`}>
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>At least 8 characters</span>
          </div>
          <div className={`flex items-center gap-2 ${hasLetter ? "text-success-text" : "text-text-muted"}`}>
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>Contains at least one letter</span>
          </div>
          <div className={`flex items-center gap-2 ${hasNumber ? "text-success-text" : "text-text-muted"}`}>
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>Contains at least one number</span>
          </div>
          <div className={`flex items-center gap-2 ${passwordsMatch ? "text-success-text" : "text-text-muted"}`}>
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>Passwords match</span>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={!isValid || isSubmitting}
            className="w-full rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? "Updating Password..." : "Set New Password & Continue"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
