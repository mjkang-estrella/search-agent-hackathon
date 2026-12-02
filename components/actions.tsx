"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Runs a mutation or action, shows its error as a toast, and reports whether it is in flight.
 * `run` resolves to true when the call succeeded.
 */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  async function run(call: () => Promise<unknown>, done?: string): Promise<boolean> {
    setBusy(true);
    try {
      await call();
      if (done) toast.success(done);
      return true;
    } catch (e) {
      toast.error(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return [busy, run] as const;
}

/** A value to copy, such as a link or a key, with its label and a Copy button. */
export function CopyField({ label, value, hint, className }: { label: string; value: string; hint?: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={cn("grid gap-1.5", className)}>
      <span className="text-[13px] font-semibold text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <code className="block min-w-0 flex-1 rounded-xl bg-[var(--soft)] px-3 py-2.5 text-[13px] break-all select-all">{value}</code>
        <Button
          variant="outline"
          className="h-10 shrink-0 rounded-full bg-card px-4 font-bold"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              toast.error("Could not copy. Select the text to copy it.");
            }
          }}
        >
          {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {hint ? <span className="text-[13px] text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

/**
 * A button that asks once more before it acts. The question and its two answers replace the button in place,
 * so there is no dialog to trap focus in.
 */
export function ConfirmAction({
  label,
  prompt,
  confirmLabel,
  onConfirm,
  done,
  danger = false,
  quiet = false,
  disabled = false,
  className,
}: {
  label: ReactNode;
  prompt: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown>;
  done?: string;
  danger?: boolean;
  /** Draws the first button as a text link, for use inside a card's footer. */
  quiet?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, run] = useBusy();
  if (!asking) {
    return quiet ? (
      <button
        disabled={disabled}
        onClick={() => setAsking(true)}
        className={cn("inline-flex min-h-8 items-center gap-1 text-[13px] font-semibold hover:underline disabled:opacity-50", danger ? "text-[var(--danger)]" : "text-[var(--relay-purple-strong)]", className)}
      >
        {label}
      </button>
    ) : (
      <Button variant={danger ? "destructive" : "outline"} disabled={disabled} className={cn("h-10 rounded-full px-4 font-bold", !danger && "bg-card", className)} onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  }
  return (
    <div role="group" aria-label={prompt} className={cn("flex flex-wrap items-center gap-2 text-[13.5px]", className)}>
      <span className="min-w-0 basis-full font-semibold sm:basis-auto">{prompt}</span>
      <Button
        autoFocus
        variant={danger ? "destructive" : "default"}
        className="h-9 rounded-full px-3.5 text-[13px] font-bold"
        disabled={busy}
        onClick={async () => {
          await run(onConfirm, done);
          setAsking(false);
        }}
      >
        {busy ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : null}
        {confirmLabel}
      </Button>
      <Button variant="ghost" className="h-9 rounded-full px-3.5 text-[13px] font-semibold text-muted-foreground" disabled={busy} onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </div>
  );
}
