"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useOauth, useSignInWithGoogle } from "@convex-dev/auth/methods/google/react";
import { useSignInWithGithub } from "@convex-dev/auth/methods/github/react";
import { Loader2, LogOut, Settings } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const FLOW_ERROR = {
  ACCESS_DENIED: "Sign-in was cancelled",
  EXPIRED: "Sign-in took too long. Try again.",
  INVALID_FLOW: "Sign-in didn't finish. Try again.",
  OTHER_ERROR: "Could not sign in. Try again.",
} as const;

/** Reports a sign-in that failed after the provider sent the person back. Mounted once for every page. */
export function SignInErrors() {
  const { flowError } = useOauth();
  useEffect(() => {
    if (flowError) toast.error(FLOW_ERROR[flowError.error]);
  }, [flowError]);
  return null;
}

/**
 * Who is looking at the page. The viewer query waits for sign-in to settle, so it never runs signed out
 * and a member is never shown the signed-out or invite-only screen while the session loads.
 */
export function useViewer() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const viewer = useQuery(api.members.viewer, isAuthenticated ? {} : "skip");
  // undefined means the query is still loading. null means the server found no account behind this session,
  // as after the account was deleted in another tab, so the visitor is treated as signed out.
  if (isLoading || (isAuthenticated && viewer === undefined)) return { status: "loading" as const, viewer: null };
  if (!isAuthenticated || !viewer) return { status: "signedOut" as const, viewer: null };
  return { status: viewer.member ? ("member" as const) : ("notMember" as const), viewer };
}

type Provider = "google" | "github";

/** "Sign in with Google" and "Sign in with GitHub". Each provider sends the person back to the page they started on. */
export function SignInButtons({ className }: { className?: string }) {
  const google = useSignInWithGoogle(api.auth);
  const github = useSignInWithGithub(api.auth);
  const [busy, setBusy] = useState<Provider | null>(null);

  async function start(provider: Provider) {
    setBusy(provider);
    const result = await (provider === "google" ? google : github).signIn();
    // A successful start navigates to the provider, so only failures land here.
    if (result.status === "error") {
      toast.error(FLOW_ERROR.OTHER_ERROR);
      setBusy(null);
    }
  }

  return (
    <div className={cn("flex flex-wrap gap-2.5", className)}>
      <Button className="h-11 rounded-full px-5 text-[15px] font-bold" disabled={busy !== null} onClick={() => start("google")}>
        {busy === "google" ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        Sign in with Google
      </Button>
      <Button variant="outline" className="h-11 rounded-full bg-card px-5 text-[15px] font-bold" disabled={busy !== null} onClick={() => start("github")}>
        {busy === "github" ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        Sign in with GitHub
      </Button>
    </div>
  );
}

/** Signs out and goes to the home page, which shows the signed-out landing page. */
export function useSignOut() {
  const { signOut } = useAuthActions();
  const router = useRouter();
  return async () => {
    await signOut();
    router.push("/");
  };
}

export function SignOutButton({ className }: { className?: string }) {
  const signOut = useSignOut();
  return (
    <Button variant="outline" className={cn("h-10 rounded-full bg-card px-4 font-bold", className)} onClick={() => void signOut()}>
      <LogOut aria-hidden className="size-4" /> Sign out
    </Button>
  );
}

/** A member's or signed-in person's picture, or their initial. */
export function Face({ name, image, className }: { name: string | null; image: string | null; className?: string }) {
  return (
    <span className={cn("flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--airmail)] text-[14px] font-bold text-white", className)}>
      {image ? (
        // Profile pictures come from many hosts, so a plain img avoids next/image host config.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
      ) : (
        (name ?? "?").slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

/** The header's account menu: who is signed in, a link to settings for members, and sign out. */
export function Account() {
  const { viewer } = useViewer();
  const signOut = useSignOut();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!viewer) return null;
  return (
    <div ref={root} className="relative">
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Account" className="block rounded-full shadow-sm">
        <Face name={viewer.name ?? viewer.email} image={viewer.image} />
      </button>
      {open ? (
        <div className="absolute right-0 z-30 mt-2 grid w-[min(280px,calc(100vw-40px))] gap-2 rounded-2xl bg-popover p-4 shadow-lg">
          <div>
            {viewer.name ? <span className="block truncate text-[15px] font-bold">{viewer.name}</span> : null}
            {viewer.email ? <span className="block truncate text-[13px] text-muted-foreground">{viewer.email}</span> : null}
          </div>
          {viewer.member ? (
            <Link href="/settings" onClick={() => setOpen(false)} className="flex h-10 items-center justify-center gap-1.5 rounded-full bg-[var(--chip)] text-sm font-bold hover:bg-[var(--chip-strong)]">
              <Settings aria-hidden className="size-4" /> Settings
            </Link>
          ) : null}
          <Button variant="outline" className="h-10 w-full rounded-full font-bold" onClick={() => void signOut()}>
            <LogOut aria-hidden className="size-4" /> Sign out
          </Button>
        </div>
      ) : null}
    </div>
  );
}
