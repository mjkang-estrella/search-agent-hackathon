// How readily Relay proposes introductions to one member. Pure rules, shared by Convex functions and tests.
// The level moves at once on an explicit request and after two answers in a row that point the same way.
import type { FitCategory } from "./contracts";

export type Proactiveness = { level: number; streak: number };

export type Level = {
  level: number;
  name: string;
  description: string;
  fits: FitCategory[]; // match strengths worth proposing at this level
  open: number; // proposals that may wait for this member's answer at once
};

export const LEVELS: Level[] = [
  { level: 0, name: "Paused", description: "No proposals until you resume.", fits: [], open: 0 },
  { level: 1, name: "Rarely", description: "Only strong matches, one at a time.", fits: ["strong_fit"], open: 1 },
  { level: 2, name: "Balanced", description: "Strong matches, up to three waiting for your answer.", fits: ["strong_fit"], open: 3 },
  { level: 3, name: "Often", description: "Strong and possible matches, up to six waiting.", fits: ["strong_fit", "possible_fit"], open: 6 },
  { level: 4, name: "Everything", description: "Every match that passes both checks.", fits: ["strong_fit", "possible_fit"], open: Number.POSITIVE_INFINITY },
];

export const DEFAULT_PROACTIVENESS: Proactiveness = { level: 2, streak: 0 };
const MAX_LEVEL = LEVELS.length - 1;
// Answers alone never reach "Everything" or "Paused". Only the member asks for those.
const MAX_LEARNED_LEVEL = 3;
const STREAK_TO_MOVE = 2;

export function levelOf(p: Proactiveness | undefined): Level {
  return LEVELS[clamp((p ?? DEFAULT_PROACTIVENESS).level, 0, MAX_LEVEL)];
}

/** True when a match of this strength may be proposed to a member who already has `openCount` proposals waiting. */
export function allowsProposal(p: Proactiveness | undefined, fit: FitCategory, openCount: number): boolean {
  const level = levelOf(p);
  return level.fits.includes(fit) && openCount < level.open;
}

export type Signal =
  | "accepted"
  | "declined" // not relevant, other, or no answer before the deadline
  | "declined_too_many"
  | "declined_bad_timing"
  | "asked_more"
  | "asked_fewer"
  | "paused"
  | "resumed";

export function applySignal(current: Proactiveness | undefined, signal: Signal): Proactiveness {
  const p = current ?? DEFAULT_PROACTIVENESS;
  switch (signal) {
    case "paused":
      return { level: 0, streak: 0 };
    case "resumed":
      return p.level === 0 ? DEFAULT_PROACTIVENESS : p;
    case "asked_more":
      return { level: clamp(p.level + 1, 1, MAX_LEVEL), streak: 0 };
    case "asked_fewer":
    case "declined_too_many":
      return p.level === 0 ? p : { level: clamp(p.level - 1, 1, MAX_LEVEL), streak: 0 };
    case "declined_bad_timing":
      return p;
    case "accepted": {
      if (p.level === 0) return p;
      const streak = Math.max(p.streak, 0) + 1;
      if (streak < STREAK_TO_MOVE || p.level >= MAX_LEARNED_LEVEL) return { level: p.level, streak: Math.min(streak, STREAK_TO_MOVE) };
      return { level: p.level + 1, streak: 0 };
    }
    case "declined": {
      if (p.level === 0) return p;
      const streak = Math.min(p.streak, 0) - 1;
      if (-streak < STREAK_TO_MOVE || p.level <= 1) return { level: p.level, streak: Math.max(streak, -STREAK_TO_MOVE) };
      return { level: p.level - 1, streak: 0 };
    }
  }
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
