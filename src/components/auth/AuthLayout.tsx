import type { ReactNode } from "react";
import { RendaLogo } from "@/components/Logo";
import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  // The sign-in frame is always bright, so it always carries the
  // orange logo (user, 2026-11-29).
  return (
    <span className={cn("flex items-center justify-center", className)}>
      <RendaLogo tone="orange" className="h-11" />
    </span>
  );
}

/** Centered employee authentication frame on a bright gradient. No dashboard navigation. */
export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-gradient flex min-h-screen items-center justify-center px-5 py-12">
      <div className="w-full max-w-[400px]">
        <div className="mb-7 flex justify-center">
          <BrandMark />
        </div>
        <div className="rounded-2xl border bg-card p-7 shadow-auth sm:p-8">{children}</div>
      </div>
    </div>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div
      role="alert"
      className="rounded-md border border-danger/25 bg-danger-soft px-3.5 py-3 text-[14px] text-danger"
    >
      {children}
    </div>
  );
}
