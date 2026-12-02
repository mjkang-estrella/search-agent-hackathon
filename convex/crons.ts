import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

// Proposals nobody answered within a week lapse.
crons.interval("expire proposals", { hours: 1 }, internal.matchmaker.expire, {});
// Once a day Relay reads each active member's profile and may propose an idea they did not state.
crons.daily("look for new ideas", { hourUTC: 9, minuteUTC: 0 }, internal.ideas.sweep, {});

export default crons;
