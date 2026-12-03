"use client";

import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowRight, ArrowUpRight, Check, ChevronDown, Globe, Loader2, Lock, Plus, Search, Sparkles, Star, Trash2, UserRound, Users, X } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { ConfirmAction, useBusy } from "@/components/actions";
import { AddMemoryFlow, WaysFooter, intentionLabel } from "@/components/add-memory-flow";
import { AgentMark, hasAgentMark } from "@/components/agent-mark";
import { PageSpinner } from "@/components/member-shell";
import { ProposalCard, type Inbox } from "@/components/proposal-card";
import { PublicPersonCard } from "@/components/public-person-card";
import { Quiet } from "@/components/shell";
import { SourceMark } from "@/components/stamps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText, shortDate } from "@/lib/format";
import { SEARCH_STEPS, searchStep } from "@/lib/search-steps";
import { cn } from "@/lib/utils";
import { publicHttpUrl } from "@/lib/people";

type BoardData = NonNullable<FunctionReturnType<typeof api.board.get>>;
type Memory = BoardData["memories"][number];
type Intention = Memory["intentions"][number];
type Way = Intention["ways"][number];

/** The id the page uses for "Ideas from Relay", the group of intentions that belong to no memory. */
const IDEAS = "ideas";
const keyOf = (m: Pick<Memory, "_id">) => m._id ?? IDEAS;
const isSearching = (i: Pick<Intention, "state">) => i.state === "planning" || i.state === "searching";
const offLabel = (i: Pick<Intention, "status">) => (i.status === "withdrawn" ? "Withdrawn" : i.status === "draft" ? "Draft" : "Hidden");

const SENSITIVE_LABEL: Record<string, string> = {
  health: "health",
  money_trouble: "money trouble",
  relationships: "a personal relationship",
  housing: "your housing",
  travel_dates: "your travel dates",
  location: "where you are",
};

/** The member's home: proposals waiting for an answer, then memories, their intentions, and what Relay found for each. */
export function Board() {
  const params = useSearchParams();
  // Null means the board isn't open to this account, as during sign-out. Show it as loading.
  const overview = useQuery(api.board.overview) ?? undefined;
  const connection = useQuery(api.agentAccess.getConnection);
  const inbox = useQuery(api.matchmaker.inbox);
  const peopleSearch = useQuery(api.discovery.features)?.peopleSearch ?? false;
  const [memoryId, setMemoryId] = useState<string | null>(() => params.get("m"));
  const [intentionId, setIntentionId] = useState<string | null>(() => params.get("i"));
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);
  const { results: memories, status, loadMore } = usePaginatedQuery(api.board.listMemories, { search: searchTerm }, { initialNumItems: 25 });

  const intentions = overview?.intentions ?? [];
  const ideas = overview?.memories.find((m) => m._id === null);
  // A link may name only an intention, as the inbox does. Its memory comes from the overview.
  const linked = intentionId && !memoryId ? intentions.find((i) => i._id === intentionId) : undefined;
  const selectedId = memoryId ?? (linked ? linked.memoryId ?? IDEAS : undefined) ?? memories[0]?._id ?? (ideas && !searchTerm ? IDEAS : undefined);
  // Ideas belong to no memory, so they come with the whole board.
  const detail = useQuery(api.board.get, selectedId ? (selectedId === IDEAS ? {} : { memoryId: selectedId }) : "skip");
  // Show the last copy of a memory while its live query reconnects, so switching back is instant.
  const [seen, setSeen] = useState<Record<string, Memory>>({});
  const live = selectedId === IDEAS ? detail?.memories.find((m) => m._id === null) : detail?.memories[0];
  if (live && seen[keyOf(live)] !== live) setSeen({ ...seen, [keyOf(live)]: live });
  const memory = live ?? (!detail && selectedId ? seen[selectedId] : undefined);
  const missing = !!detail && !live;
  const intention = memory?.intentions.find((i) => i._id === intentionId) ?? memory?.intentions[0];
  const empty = status === "Exhausted" && memories.length === 0 && !searchTerm && overview !== undefined && !ideas;
  const memoryList = useRef<HTMLDivElement>(null);
  const waysColumn = useRef<HTMLElement>(null);
  const active = intentions.filter((i) => i.state !== "off");
  const progress = { done: active.filter((i) => i.state === "ready").length, failed: active.filter((i) => i.state === "failed").length, total: active.length };

  // A memory from an old link may be gone. Fall back to the first one.
  if (missing && memoryId) setMemoryId(null);

  const shownMemoryId = memory ? keyOf(memory) : undefined;
  const shownIntentionId = intention?._id;
  useEffect(() => {
    if (!shownMemoryId) return;
    const url = new URL(window.location.href);
    url.searchParams.set("m", shownMemoryId);
    if (shownIntentionId) url.searchParams.set("i", shownIntentionId);
    else url.searchParams.delete("i");
    window.history.replaceState(window.history.state, "", url);
  }, [shownMemoryId, shownIntentionId]);

  // Keep the selected memory in view inside its own scroller: a row on phones, a list on desktop.
  useEffect(() => {
    const list = memoryList.current;
    const tile = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !tile) return;
    const reveal = () => list.scrollTo({
      left: tile.offsetLeft - (list.clientWidth - tile.clientWidth) / 2,
      top: tile.offsetTop - (list.clientHeight - tile.clientHeight) / 2,
      behavior: "instant",
    });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [shownMemoryId]);

  /** Opens a memory and one of its intentions. On a phone the columns stack, so bring the results into view. */
  function open(m: string, i: string | null) {
    setMemoryId(m);
    setIntentionId(i);
    if (i && window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => waysColumn.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }));
    }
  }

  // With no memories listed, the overview says whether there are ideas, and the connection picks the empty state.
  const undecided = status === "Exhausted" && memories.length === 0 && !searchTerm && (overview === undefined || connection === undefined);
  if ((status === "LoadingFirstPage" && !searchTerm) || undecided) return <PageSpinner />;

  return (
    <>
      <WaitingProposals inbox={inbox} />

      {empty ? (
        <section className="mt-4 rounded-3xl bg-card p-6 shadow-sm sm:p-8">
          {connection?.key === null ? (
            <>
              <h1 className="text-[26px] leading-tight font-extrabold tracking-[-0.02em]">Connect your agent</h1>
              <p className="mt-2 max-w-[56ch] text-muted-foreground">Your agent saves what you need and what you can offer. Relay searches for each one and looks for members whose intentions fit.</p>
              <div className="mt-5 flex flex-wrap items-center gap-4">
                <Link href="/connect" className="inline-flex h-11 items-center gap-1.5 rounded-full bg-[var(--airmail)] px-5 text-[15px] font-bold text-white hover:bg-[var(--airmail)]/90">
                  Connect your agent <ArrowRight aria-hidden className="size-4" />
                </Link>
                <button className="min-h-11 text-sm font-semibold text-[var(--relay-purple-strong)] hover:underline" onClick={() => setAdding(true)}>
                  Add a memory by hand
                </button>
              </div>
            </>
          ) : (
            <>
              <h1 className="text-[26px] leading-tight font-extrabold tracking-[-0.02em]">Your board</h1>
              <p className="mt-2 max-w-[56ch] text-muted-foreground">Memories your agent saves show up here. You can also add one by hand.</p>
              <Button className="mt-5 h-11 rounded-full px-5 text-[15px] font-bold" onClick={() => setAdding(true)}>
                <Plus aria-hidden className="size-4" /> Add a memory
              </Button>
            </>
          )}
        </section>
      ) : (
        <>
          <SearchProgress progress={progress} />
          <div className="mt-4 grid items-start gap-5 lg:grid-cols-[1fr_1fr_1.5fr]">
            <Column
              title="Memories"
              action={
                <span className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold text-muted-foreground">{memories.length}{status !== "Exhausted" ? "+" : ""}</span>
                  <button
                    onClick={() => setAdding(true)}
                    aria-label="Add a memory"
                    className="flex size-10 items-center justify-center rounded-full bg-[var(--relay-purple)] text-[var(--ink)] transition hover:scale-105"
                  >
                    <Plus aria-hidden className="size-4" />
                  </button>
                </span>
              }
              className="lg:sticky lg:top-4"
            >
              <div className="relative mb-2">
                <Search aria-hidden className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" />
                <Input
                  type="search"
                  aria-label="Search memories by title"
                  placeholder="Search memories"
                  value={search}
                  onChange={(e) => { setSearch(e.target.value); setMemoryId(null); setIntentionId(null); }}
                  className="h-10 rounded-xl bg-white pl-9"
                />
              </div>
              <div
                ref={memoryList}
                className="no-scrollbar relative -mx-5 -mt-1 flex snap-x scroll-px-5 gap-2 overflow-x-auto px-5 pt-1 pb-3 lg:-mx-2 lg:max-h-[calc(100dvh-5.5rem)] lg:flex-col lg:overflow-y-auto lg:px-2"
              >
                {ideas && !searchTerm ? (
                  <Tile compact className="w-[232px] shrink-0 snap-start lg:w-full" selected={selectedId === IDEAS} onClick={() => open(IDEAS, null)}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{ideas.title}</span>
                      <span className={cn("flex items-center gap-1 truncate text-[12.5px] font-medium", selectedId === IDEAS ? "text-[var(--relay-purple-strong)]" : "text-muted-foreground")}>
                        <Sparkles aria-hidden className="size-3" /> From what Relay knows about you
                      </span>
                    </span>
                  </Tile>
                ) : null}
                {memories.map((m) => (
                  <Tile key={m._id} compact className="w-[232px] shrink-0 snap-start lg:w-full" selected={m._id === selectedId} onClick={() => open(m._id, null)}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{m.title}</span>
                      <span className={cn("block truncate text-[12.5px] font-medium", m._id === selectedId ? "text-[var(--relay-purple-strong)]" : "text-muted-foreground")}>
                        <AgentMark source={m.source} className="mr-1.5" />
                        {hasAgentMark(m.source) ? null : `${m.source ?? "You"} · `}
                        {shortDate(m.createdAt)}
                      </span>
                    </span>
                  </Tile>
                ))}
                {search.trim() !== searchTerm || status === "LoadingFirstPage" ? <Spinner label="Searching memories" /> : null}
                {status === "Exhausted" && memories.length === 0 && searchTerm ? <Quiet>No memories match.</Quiet> : null}
                {status === "CanLoadMore" || status === "LoadingMore" ? (
                  <Button variant="outline" className="h-10 shrink-0 rounded-full" disabled={status === "LoadingMore"} onClick={() => loadMore(25)}>
                    {status === "LoadingMore" ? "Loading…" : "Load more"}
                  </Button>
                ) : null}
              </div>
            </Column>

            <Column title="Intentions" className="lg:sticky lg:top-4">
              {selectedId && !memory ? <Spinner label="Loading memory" /> : null}
              {memory ? (
                <MemoryCard
                  key={keyOf(memory)}
                  memory={memory}
                  onDeleted={() => { setMemoryId(null); setIntentionId(null); }}
                />
              ) : null}
              {memory?.intentions.map((i) => (
                <Tile key={i._id} selected={i._id === intention?._id} onClick={() => open(keyOf(memory), i._id)}>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block", i.state === "off" && "text-muted-foreground")}>{i.title}</span>
                    <span className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12.5px] font-medium", i._id === intention?._id ? "text-[var(--relay-purple-strong)]" : "text-muted-foreground")}>
                      {i.inferred || memory._id === null ? <Sparkles aria-hidden className="size-3" /> : null}
                      {intentionLabel(i, memory._id === null)}
                      {i.audience === "private" ? <span className="inline-flex items-center gap-1">· <Lock aria-hidden className="size-3" /> Private</span> : null}
                    </span>
                    {memory._id === null && i.basis ? <span className="mt-0.5 line-clamp-2 text-[12.5px] font-normal text-[var(--ink-muted)]">{i.basis}</span> : null}
                  </span>
                  {i.state === "off" ? (
                    <span className="shrink-0 text-[12.5px] font-semibold text-muted-foreground">{offLabel(i)}</span>
                  ) : i.state === "ready" ? (
                    <Count n={i.ways.length + i.people.length} />
                  ) : i.state === "failed" ? (
                    <X aria-label="Search failed" className="size-4 text-[var(--danger)]" />
                  ) : (
                    <Spinner label="Searching" />
                  )}
                </Tile>
              ))}
              {memory && memory.intentions.length === 0 ? <Quiet>Relay found nothing to act on in this memory.</Quiet> : null}
            </Column>

            <Column title="Matches and options" ref={waysColumn} className="scroll-mt-4">
              {intention ? (
                <>
                  <IntentionControls key={intention._id} intention={intention} />
                  {intention.state === "off" ? (
                    <Quiet>{offLabel(intention)}. Restore it to search and match again.</Quiet>
                  ) : intention.state === "failed" ? (
                    <>
                      <Quiet>This search didn&apos;t finish. Nothing was lost.</Quiet>
                      <WaysFooter intention={intention} />
                    </>
                  ) : (
                    <Ways intention={intention} inbox={inbox} peopleSearch={peopleSearch} />
                  )}
                </>
              ) : null}
            </Column>
          </div>
        </>
      )}

      <AddMemoryFlow
        open={adding}
        intentions={intentions}
        onClose={() => setAdding(false)}
        onDone={(m, i) => {
          setAdding(false);
          setSearch("");
          open(m, i);
        }}
      />
    </>
  );
}

/** Proposals that need this member's answer. They lead the page because nothing moves until the member answers. */
function WaitingProposals({ inbox }: { inbox: Inbox | undefined }) {
  if (!inbox?.waiting.length) return null;
  const shown = inbox.waiting.slice(0, 2);
  return (
    <section aria-labelledby="home-waiting" className="mt-4 grid gap-3">
      <div className="flex items-center justify-between gap-3 px-1">
        <h2 id="home-waiting" className="text-[15px] font-bold text-muted-foreground">
          Waiting for your answer <span className="text-[13px] font-semibold">{inbox.waiting.length}</span>
        </h2>
        <Link href="/inbox" className="inline-flex min-h-10 items-center gap-1 text-[13px] font-semibold text-[var(--relay-purple-strong)] hover:underline">
          {inbox.waiting.length > shown.length ? `See all ${inbox.waiting.length}` : "Open inbox"} <ArrowRight aria-hidden className="size-3.5" />
        </Link>
      </div>
      {shown.map((p) => <ProposalCard key={p._id} proposal={p} />)}
    </section>
  );
}

/** Everything found for one intention. Public posts can arrive before the search finishes, so they show early. */
function Ways({ intention, inbox, peopleSearch }: { intention: Intention; inbox: Inbox | undefined; peopleSearch: boolean }) {
  const searching = isSearching(intention);
  const members = intention.ways.filter((w) => w.member);
  const places = intention.ways.filter((w) => !w.member);
  const mine = (list: Inbox["waiting"] | undefined) => list?.filter((p) => p.intentionId === intention._id).length ?? 0;
  const proposals = { waiting: mine(inbox?.waiting), sent: mine(inbox?.sent), connected: mine(inbox?.connected) };
  return (
    <>
      {searching ? <Searching stage={intention.run?.stage} /> : null}
      {members.length ? (
        <h3 className="px-1 pt-1 text-[15px] font-bold text-muted-foreground">Members who may fit</h3>
      ) : null}
      {members.length ? <MatchNote proposals={proposals} /> : null}
      {members.map((w) => <WayCard key={w._id} way={w} />)}
      {intention.people.length || (peopleSearch && !searching) ? (
        <h3 className="px-1 pt-3 text-[15px] font-bold text-muted-foreground">{intention.kind === "offer" ? "Public posts from people who may need this" : "Public posts from related people"}</h3>
      ) : null}
      {intention.people.map((p) => <PublicPersonCard key={p._id} person={p} aim={intention.aim} />)}
      {peopleSearch && !searching ? <ShowMore key={`${intention._id}:people`} intention={intention} target="people" /> : null}
      {places.length > 0 || !searching ? <h3 className="px-1 pt-3 text-[15px] font-bold text-muted-foreground">Public options</h3> : null}
      {places.map((w) => <WayCard key={w._id} way={w} />)}
      {!searching && places.length === 0 ? <Quiet>No public options found yet.</Quiet> : null}
      {!searching ? <ShowMore key={`${intention._id}:places`} intention={intention} target="places" /> : null}
      {!searching ? <WaysFooter intention={intention} /> : null}
    </>
  );
}

/** Says how an unnamed match turns into an introduction, and where this intention's proposals stand. */
function MatchNote({ proposals }: { proposals: { waiting: number; sent: number; connected: number } }) {
  const status = proposals.waiting
    ? "A proposal for this intention is waiting for your answer."
    : proposals.connected
      ? "You are connected with a member about this intention."
      : proposals.sent
        ? "You accepted a proposal. Relay is asking the other member."
        : null;
  return (
    <p className="rounded-2xl bg-[var(--relay-lavender)] px-4 py-3 text-[13.5px] leading-relaxed text-[var(--ink)]">
      Relay asks you both before sharing names. {status}{" "}
      {status ? <Link href="/inbox" className="font-semibold text-[var(--relay-purple-strong)] underline">Open inbox</Link> : null}
    </p>
  );
}

function ShowMore({ intention, target }: { intention: Intention; target: "people" | "places" }) {
  const findMore = useMutation(api.discovery.findMore);
  const [submitting, run] = useBusy();
  const runRow = intention.run;
  const more = runRow?.more;
  const busy = more?.status === "running";
  const active = more?.target === target;
  return (
    <div className="px-1 pb-2">
      <Button
        variant="outline"
        className="h-10 rounded-full bg-card px-4"
        disabled={!runRow || submitting || busy}
        aria-label={target === "people" ? "Find more public posts" : "Find more public options"}
        onClick={() => runRow && run(() => findMore({ runId: runRow._id, target }))}
      >
        {submitting || (busy && active) ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <Plus aria-hidden className="size-3.5" />}
        {submitting || (busy && active) ? "Searching…" : "Find more"}
      </Button>
      <p role="status" className="mt-1 text-[12.5px] text-muted-foreground">
        {active && more.status === "failed" ? "Search failed. Try again."
          : active && more.status === "succeeded" && more.added === 0 ? "Nothing new this time."
          : active && more.status === "succeeded" ? `${more.added} new ${target === "people" ? "posts" : "options"} found` : null}
      </p>
    </div>
  );
}

/**
 * The selected memory: who saved it and when, its original text on request, and delete.
 * Relay keeps only the title. The text is read from the memory store when the member asks for it.
 */
function MemoryCard({ memory, onDeleted }: { memory: Memory; onDeleted: () => void }) {
  const read = useAction(api.intentions.readMemoryText);
  const remove = useAction(api.account.deleteMemory);
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const memoryId = memory._id;

  if (memoryId === null) {
    return (
      <p className="rounded-2xl bg-[var(--relay-lavender)] px-4 py-3 text-[13.5px] leading-relaxed text-[var(--ink-muted)]">
        <span className="flex items-center gap-1.5 font-bold text-foreground"><Sparkles aria-hidden className="size-3.5" /> {memory.title}</span>
        Relay proposed these from what it knows about you. Hide the ones that miss.
      </p>
    );
  }

  async function toggle() {
    if (open) return setOpen(false);
    setOpen(true);
    if (text !== undefined || !memoryId) return;
    setLoading(true);
    try {
      setText(await read({ memoryId }));
    } catch (e) {
      toast.error(errorText(e));
      setOpen(false);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-2xl bg-[var(--relay-lavender)] px-4 py-3 text-[13.5px] leading-relaxed text-[var(--ink-muted)]">
      <p className="flex flex-wrap items-center gap-x-1.5 font-bold text-foreground">
        {memory.source ? (hasAgentMark(memory.source) ? "Saved by your agent" : `Saved by ${memory.source}`) : "You added this"}
        <AgentMark source={memory.source} />
        <span className="font-medium text-[var(--ink-muted)]">· {shortDate(memory.createdAt)}</span>
      </p>
      {open ? (
        <p aria-live="polite" className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">
          {loading ? <Loader2 role="img" aria-label="Loading the original" className="size-4 animate-spin" /> : text ?? "The original text is not available."}
        </p>
      ) : null}
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
        <button onClick={toggle} aria-expanded={open} className="inline-flex min-h-8 items-center text-[13px] font-semibold text-[var(--relay-purple-strong)] hover:underline">
          {open ? "Hide original" : "Show original"}
        </button>
        <ConfirmAction
          quiet
          danger
          label={<><Trash2 aria-hidden className="size-3.5" /> Delete memory</>}
          prompt="Delete this memory, its intentions, and everything found for them?"
          confirmLabel="Delete"
          done="Memory deleted"
          onConfirm={async () => {
            await remove({ memoryId });
            onDeleted();
          }}
        />
      </div>
    </div>
  );
}

/** Who may see the selected intention, and the controls to hide, withdraw, or restore it. */
function IntentionControls({ intention: i }: { intention: Intention }) {
  const setAudience = useMutation(api.intentions.setAudience);
  const setStatus = useMutation(api.intentions.setIntentionStatus);
  const [busy, run] = useBusy();
  const isPrivate = i.audience === "private";
  const off = i.status !== "approved";
  return (
    <div className="rounded-2xl bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <p className="flex items-center gap-1.5 text-[15px] font-bold">
            {isPrivate ? <Lock aria-hidden className="size-4 shrink-0" /> : <Users aria-hidden className="size-4 shrink-0" />}
            {isPrivate ? "Private: public options only" : "Open to member matching"}
          </p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-muted-foreground">
            {i.sensitive
              ? `This is about ${SENSITIVE_LABEL[i.sensitive] ?? "a private matter"}, so Relay never matches it with members.`
              : isPrivate
                ? "Relay searches the public web for this and does not match it with members."
                : "Relay may propose an introduction. Names are shared only after you both accept."}
          </p>
        </div>
        {i.sensitive ? null : (
          <Button
            variant="outline"
            className="h-10 shrink-0 rounded-full bg-card px-4 font-bold"
            disabled={busy}
            onClick={() => run(() => setAudience({ intentionId: i._id, audience: isPrivate ? "network" : "private" }), isPrivate ? "Open to member matching" : "Now private")}
          >
            {isPrivate ? "Match with members" : "Make private"}
          </Button>
        )}
      </div>
      {i.basis ? (
        <p className="mt-3 rounded-xl bg-[var(--soft)] px-3 py-2 text-[13px] leading-relaxed text-[var(--ink-muted)]">
          <span className="font-bold text-foreground">Why Relay suggests this: </span>{i.basis}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--line)] pt-2 text-[13px]">
        {off ? (
          <button disabled={busy} onClick={() => run(() => setStatus({ intentionId: i._id, status: "approved" }), "Restored. Searching again.")} className="min-h-8 font-semibold text-[var(--relay-purple-strong)] hover:underline disabled:opacity-50">
            Restore
          </button>
        ) : (
          <>
            <button disabled={busy} title="Stop searching and matching for now" onClick={() => run(() => setStatus({ intentionId: i._id, status: "hidden" }), "Hidden")} className="min-h-8 font-semibold text-[var(--relay-purple-strong)] hover:underline disabled:opacity-50">
              Hide
            </button>
            <button disabled={busy} title="You no longer want this" onClick={() => run(() => setStatus({ intentionId: i._id, status: "withdrawn" }), "Withdrawn")} className="min-h-8 font-semibold text-[var(--relay-purple-strong)] hover:underline disabled:opacity-50">
              Withdraw
            </button>
          </>
        )}
        <span className="text-muted-foreground">{off ? "Not searched or matched while it is off." : "Hiding or withdrawing closes its open proposals."}</span>
      </div>
    </div>
  );
}

type Progress = { done: number; failed: number; total: number };

/** One bar for every search in flight. It leaves once all of them finish. */
function SearchProgress({ progress: { done, failed, total } }: { progress: Progress }) {
  if (total === 0 || done + failed >= total) return null;
  return (
    <div role="status" className="mt-4 flex items-center gap-3 rounded-2xl bg-[var(--relay-peach-soft)] px-4 py-3 text-[13px] font-semibold text-[var(--relay-purple-strong)]">
      <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />
      <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-white">
        <span className="block h-full rounded-full bg-[var(--relay-purple-strong)] transition-[width] duration-700" style={{ width: `${Math.max(3, ((done + failed) / total) * 100)}%` }} />
      </span>
      {done + failed} of {total} searches finished{failed ? ` · ${failed} failed` : ""}
    </div>
  );
}

function Column({ title, action, className, ref, children }: { title: string; action?: React.ReactNode; className?: string; ref?: React.Ref<HTMLElement>; children: React.ReactNode }) {
  return (
    <section ref={ref} className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex h-10 items-center justify-between px-1">
        <h2 className="text-[15px] font-bold text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Tile({ selected, compact, className, onClick, children }: { selected: boolean; compact?: boolean; className?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "flex w-full items-center gap-3 rounded-2xl px-4 text-left font-semibold transition",
        compact ? "py-2.5 text-[15px]" : "py-3.5 text-[16px]",
        selected ? "bg-[var(--relay-purple)] text-[var(--ink)] shadow-md" : "bg-white text-foreground shadow-sm hover:shadow-md",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Count({ n }: { n: number }) {
  return <span aria-label={`${n} found`} className="flex size-7 shrink-0 items-center justify-center rounded-full bg-black/[0.07] text-[13px] font-bold">{n}</span>;
}

/** Sits where a count will go, so it takes the same space. Inherits the tile's text color. */
function Spinner({ label }: { label: string }) {
  return (
    <span role="img" aria-label={label} className="flex size-7 shrink-0 items-center justify-center">
      <Loader2 className="size-4 animate-spin opacity-70" />
    </span>
  );
}

/** The run's stage, folded into three steps a person can follow. */
function Searching({ stage }: { stage?: string }) {
  const current = searchStep(stage);
  return (
    <div role="status" className="rounded-2xl bg-white p-4 shadow-sm">
      <ol className="grid gap-2.5">
        {SEARCH_STEPS.map((step, i) => (
          <li key={step} className={cn("flex items-center gap-3 text-[15px] font-semibold", i > current && "text-muted-foreground")}>
            <span className="flex size-5 shrink-0 items-center justify-center">
              {i < current ? (
                <Check aria-hidden className="size-4 text-[var(--live)]" />
              ) : i === current ? (
                <Loader2 aria-hidden className="size-4 animate-spin text-[var(--relay-purple-strong)]" />
              ) : (
                <span className="size-1.5 rounded-full bg-[var(--line)]" />
              )}
            </span>
            {step}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-[13px] text-muted-foreground">Results appear as Relay finds them</p>
    </div>
  );
}

function WayAvatar({ way: w }: { way: Way }) {
  return (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-[var(--relay-lavender)] text-[var(--relay-purple-strong)]">
      {w.member ? <UserRound aria-hidden className="size-5" /> : <Globe aria-hidden className="size-5" />}
    </span>
  );
}

const AGENT_CHECK: Record<string, string> = {
  compatible: "Their agent says it fits their side too.",
  needs_input: "Their agent needs to check one thing with them first.",
};

/** One way forward: a public page with its link, or an unnamed member whose intention fits. */
function WayCard({ way: w }: { way: Way }) {
  const [open, setOpen] = useState(false);
  return (
    <article className="min-w-0 rounded-2xl bg-white p-4 shadow-sm">
      <div className="flex items-start gap-3.5">
        <WayAvatar way={w} />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h4 className="text-[16px] leading-snug font-bold">{w.title}</h4>
            {w.fit === "strong_fit" ? <Star aria-label="Great fit" className="size-4 fill-[var(--relay-peach)] text-[var(--relay-peach-ink)]" /> : null}
          </div>
          <p className="mt-1 text-[13.5px] leading-snug text-muted-foreground">{w.member?.about ?? w.source?.host}</p>
          <p className="mt-2 flex flex-wrap gap-1.5">
            {w.member ? <SourceMark kind="member" /> : w.source ? <SourceMark kind="public" /> : null}
          </p>
        </div>
      </div>
      <div className="mt-3 text-[14px] leading-relaxed [overflow-wrap:anywhere]">
        <p className="flex flex-wrap items-center gap-2 text-[12px] font-bold text-muted-foreground">Why this fits <SourceMark kind="inferred" /></p>
        <p className="mt-1">{w.why}</p>
        {w.member ? (
          <>
            <p className="mt-2 text-[13px] text-muted-foreground"><span className="font-semibold">Looking for </span>{w.member.wants}</p>
            {w.member.note ? <p className="mt-1 text-[13px] text-muted-foreground"><span className="font-semibold">Note from their agent </span>{w.member.note}</p> : null}
            {w.member.agent && AGENT_CHECK[w.member.agent] ? <p className="mt-1 text-[13px] text-muted-foreground">{AGENT_CHECK[w.member.agent]}</p> : null}
          </>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button className="inline-flex min-h-10 items-center gap-1 text-[13px] font-semibold text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Less" : "Details"}<ChevronDown aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-180")} />
        </button>
        {w.member ? (
          <Link href="/inbox" className="inline-flex h-10 shrink-0 items-center gap-1 rounded-full bg-[var(--relay-lavender)] px-4 text-[14px] font-bold text-[var(--relay-purple-strong)] transition hover:bg-[var(--relay-purple)]">
            Open in inbox
          </Link>
        ) : null}
        {w.source && !w.member && publicHttpUrl(w.source.url) ? (
          <a
            href={publicHttpUrl(w.source.url)!}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-10 shrink-0 items-center gap-1 rounded-full bg-[var(--relay-lavender)] px-4 text-[14px] font-bold text-[var(--relay-purple-strong)] transition hover:bg-[var(--relay-purple)]"
          >
            Open <ArrowUpRight aria-hidden className="size-4" />
          </a>
        ) : null}
      </div>
      {open ? (
        <div className="mt-3 grid gap-2 border-t border-[var(--line)] pt-3 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
          <p>{w.summary}</p>
          {w.source?.quote ? <blockquote className="text-muted-foreground">&ldquo;{w.source.quote}&rdquo;</blockquote> : null}
          {w.questions.length ? <p className="text-muted-foreground">Still to check: {w.questions.join(" ")}</p> : null}
        </div>
      ) : null}
    </article>
  );
}
