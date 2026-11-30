import logoOrange from "@/assets/renda-logo-orange.png";
import logoWhite from "@/assets/renda-logo-white.png";
import { cn } from "@/lib/utils";

/** The Renda logo (user-supplied, 2026-11-29): orange on bright
 * surfaces, white on dark. Pass `tone="orange"` on surfaces that are
 * always bright (the sign-in frame); the default follows the theme. */
export function RendaLogo({
  className,
  tone = "auto",
}: {
  className?: string;
  tone?: "auto" | "orange";
}) {
  if (tone === "orange")
    return <img src={logoOrange} alt="Renda" className={cn("h-8 w-auto", className)} />;
  return (
    <>
      <img src={logoOrange} alt="Renda" className={cn("h-8 w-auto dark:hidden", className)} />
      <img
        src={logoWhite}
        alt=""
        aria-hidden
        className={cn("hidden h-8 w-auto dark:block", className)}
      />
    </>
  );
}
