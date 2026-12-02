"use client";

import Image from "next/image";
import { UserRound } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** The author of a public post: their picture when the source gave one, otherwise a plain figure. */
export function PersonAvatar({ src, name, large = false }: { src: string | null; name: string; large?: boolean }) {
  return <Portrait key={src} src={src} name={name} large={large} />;
}

function Portrait({ src, name, large }: { src: string | null; name: string; large: boolean }) {
  const [failed, setFailed] = useState(false);
  const pixels = large ? 56 : 44;
  return (
    <span
      title={name}
      className={cn("relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--relay-lavender)] text-[var(--relay-purple-strong)]", large ? "size-14" : "size-11")}
    >
      {src && !failed ? (
        <Image src={src} alt="" width={pixels} height={pixels} sizes={`${pixels}px`} unoptimized={!src.startsWith("/")} className="size-full object-cover" onError={() => setFailed(true)} />
      ) : <UserRound aria-hidden className={large ? "size-6" : "size-5"} />}
    </span>
  );
}
