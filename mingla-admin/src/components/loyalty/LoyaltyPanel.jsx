// #5022 — Loyalty in Mingla Admin: find a brand, see its programs, and step in.
// Every look and every change needs a reason and is written to the audit log.
import { useEffect, useRef, useState } from "react";
import { Badge } from "../ui/Badge";
import { Button as PlainButton } from "../ui/Button";
import { AlertCard } from "../ui/Card";
import { Input } from "../ui/Input";
import { SearchInput } from "../ui/SearchInput";
import { HighRiskActionModal } from "../entity/HighRiskActionModal";
import { useAuth } from "../../context/AuthContext";
import {
  ACTION_WORDS,
  alertHelp,
  alertWords,
  count,
  kindWords,
  LOYALTY_PHASES,
  loyaltyActions,
  mayChangeLoyalty,
  guestWords,
  phaseWords,
  readGuestSearch,
  refusedWords,
  stageWords,
  visitArgs,
} from "../../lib/loyaltyAdmin";
import { formatDateTime } from "../../lib/formatters";
import { formatMoneyMinorWhole } from "../../lib/moneyFormat";
import { listBrands } from "../../services/identityReadService";
import { findLoyaltyGuests, loyaltyAdmin } from "../../services/loyaltyAdminService";

const SOFT = "text-sm text-[var(--color-text-secondary)]";
const HEAD = "text-sm font-semibold text-[var(--color-text-primary)]";
const ROW = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[var(--gray-200)] py-3 first:border-t-0";

/** Every button here is tall enough to tap. */
function Button({ className = "", ...props }) {
  return <PlainButton className={`min-h-11 ${className}`} {...props} />;
}

export function LoyaltyPanel() {
  const { access } = useAuth();
  const mayChange = mayChangeLoyalty(access);
  const [text, setText] = useState("");
  const [found, setFound] = useState(null);
  const [searchError, setSearchError] = useState(null);
  const [picked, setPicked] = useState(null);
  const [asking, setAsking] = useState(null);
  const [brand, setBrand] = useState(null);
  const [act, setAct] = useState(null);
  /** Why this brand was opened. Finding a guest on it is part of the same look. */
  const [why, setWhy] = useState("");
  const asked = useRef(0);

  useEffect(() => {
    const search = text.trim();
    const mine = ++asked.current;
    if (search.length < 2) return undefined;
    const timer = window.setTimeout(async () => {
      try {
        const { rows } = await listBrands({ search, page: 0, pageSize: 8 });
        if (mine !== asked.current) return;
        setFound(rows);
        setSearchError(null);
      } catch {
        if (mine === asked.current) setSearchError("Brands didn't load. Try again.");
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [text]);

  const rows = text.trim().length < 2 ? null : found;
  const run = async ({ action, reason, args }) => {
    setBrand(await loyaltyAdmin({ action, brandId: picked.id, reason, args }));
  };
  const look = async ({ reason }) => {
    setBrand(await loyaltyAdmin({ action: "look_up", brandId: asking.id, reason }));
    setPicked(asking);
    setWhy(reason);
  };

  return (
    <section
      className="rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-4 md:p-5"
      aria-labelledby="loyalty-panel-title"
    >
      <h2 id="loyalty-panel-title" className="text-base font-semibold text-[var(--color-text-primary)]">Loyalty cards</h2>
      <p className={`mt-1 ${SOFT}`}>Find a brand to see its programs, switch loyalty on or off, or put something right.</p>

      {picked === null ? (
        <div className="mt-4">
          <SearchInput
            value={text}
            onChange={(event) => setText(event.target.value)}
            onClear={() => setText("")}
            placeholder="Brand name"
            aria-label="Find a brand"
          />
          {searchError ? <p role="alert" className="mt-2 text-sm text-[var(--color-error-700)]">{searchError}</p> : null}
          {rows && !searchError ? (
            rows.length === 0 ? (
              <p className={`mt-3 ${SOFT}`}>No brand matches that name.</p>
            ) : (
              <ul className="mt-2">
                {rows.map((row) => (
                  <li key={row.id} className={ROW}>
                    <span className="min-w-0 flex-1 break-words text-sm font-medium text-[var(--color-text-primary)]">
                      {row.name}{row.deleted_at ? " (deleted)" : ""}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setAsking(row)}
                      aria-label={`Open loyalty for ${row.name}`}
                    >
                      Open
                    </Button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </div>
      ) : brand ? (
        <LoyaltyBrand
          name={picked.name}
          brand={brand}
          mayChange={mayChange}
          onAct={setAct}
          onClose={() => { setPicked(null); setBrand(null); }}
        />
      ) : null}

      <TallQuestion
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={`Open loyalty for ${asking?.name ?? "this brand"}`}
        description="Looking at a brand's loyalty is written down, so say why."
        confirmLabel="Open"
        successMessage={null}
        onConfirm={look}
      />
      {act ? (
        <LoyaltyAct
          act={act}
          name={picked?.name}
          brand={brand}
          onFind={(search) => findLoyaltyGuests({ brandId: picked.id, reason: why, search })}
          onRun={run}
          onClose={() => setAct(null)}
        />
      ) : null}
    </section>
  );
}

export function LoyaltyBrand({ name, brand, mayChange, onAct, onClose }) {
  const can = loyaltyActions(brand);
  const { card, refused, alerts, queue } = brand;
  const button = (action, label, extra = {}) => (
    <Button key={action} size="sm" variant="secondary" onClick={() => onAct({ action, ...extra })}>{label}</Button>
  );
  return (
    <div className="mt-4 flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 break-words text-lg font-semibold text-[var(--color-text-primary)]">{name}</h3>
        <Badge variant={(brand.phase ?? "dark") === "dark" ? "default" : "success"} dot>{phaseWords(brand.phase)}</Badge>
        {brand.clockStoppedSince ? <Badge variant="warning" dot>Clock stopped</Badge> : null}
        <Button className="ml-auto" size="sm" variant="ghost" onClick={onClose}>Find another brand</Button>
      </div>

      {!brand.flagOn ? (
        <AlertCard variant="info">Loyalty is off for everyone right now, whatever this brand is set to.</AlertCard>
      ) : null}
      {brand.clockStoppedSince ? (
        <AlertCard variant="warning">{`The clock stopped ${formatDateTime(brand.clockStoppedSince)}. Nothing can be used, and nothing runs out of time.`}</AlertCard>
      ) : null}
      {!mayChange ? (
        <p className={SOFT}>You can look. Only owners and admins of Mingla Admin can change anything here.</p>
      ) : null}

      <div>
        <h4 className={HEAD}>Programs</h4>
        {card && card.programs.length > 0 ? (
          <>
            <p className={`mt-1 ${SOFT}`}>
              {`${count(card.people, "person", "people")} collecting. ${count(card.rewardsOwed, "reward", "rewards")} owed, worth ${formatMoneyMinorWhole(card.owedWorthMinor, card.currency)}. ${count(card.rewardsGiven, "reward", "rewards")} given.`}
            </p>
            <ul className="mt-2">
              {card.programs.map((program) => (
                <li key={program.programId} className={ROW}>
                  <span className="min-w-0 flex-1 text-sm text-[var(--color-text-primary)]">
                    <span className="font-medium">{kindWords(program.kind)}</span>
                    <span className="block break-words text-[var(--color-text-secondary)]">
                      {`${program.deal.rewards.map((reward) => reward.title).join(", ")}. ${count(program.people, "person", "people")}`}
                    </span>
                  </span>
                  <Badge variant={program.stage === "live" ? "success" : "default"}>
                    {`${stageWords(program.stage)}${program.stoppedBy === "refusals" ? " (refused rewards)" : program.stoppedBy === "mingla" ? " (by Mingla)" : ""}`}
                  </Badge>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className={`mt-1 ${SOFT}`}>No programs yet.</p>
        )}
      </div>

      {mayChange ? (
        <div>
          <h4 className={HEAD}>Step in</h4>
          <div className="mt-2 flex flex-wrap gap-2">
            {button("switch", "Change who has loyalty")}
            {can.stopNewPeople ? button("stop_new_people", "Stop new people") : null}
            {can.resume ? button("resume", "Let new people in again") : null}
            {can.stopClock ? button("stop_clock", "Stop the clock") : null}
            {can.startClock ? button("start_clock", "Start the clock") : null}
            {can.visits ? button("add_visit", "Add a visit") : null}
            {can.visits ? button("remove_visit", "Take a visit off") : null}
          </div>
        </div>
      ) : null}

      <div>
        <h4 className={HEAD}>Rewards that weren't given, last 30 days</h4>
        {refused.length === 0 ? (
          <p className={`mt-1 ${SOFT}`}>None.</p>
        ) : (
          <ul className="mt-1">
            {refused.map((row, index) => (
              <li key={`${row.rewardId}-${row.kind}-${index}`} className={ROW}>
                <span className="min-w-0 flex-1 text-sm text-[var(--color-text-primary)]">
                  <span className="break-words font-medium">{row.title}</span>
                  <span className="block break-words text-[var(--color-text-secondary)]">
                    {`${refusedWords(row.kind)}, ${formatDateTime(row.at)}${row.note ? `. “${row.note}”` : ""}`}
                  </span>
                </span>
                {mayChange && row.kind === "missing" ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => onAct({ action: "uphold_missing", rewardId: row.rewardId, title: row.title })}
                    aria-label={`Give back ${row.title}`}
                  >
                    Give it back
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className={HEAD}>Alerts</h4>
        {alerts.length === 0 ? (
          <p className={`mt-1 ${SOFT}`}>None.</p>
        ) : (
          <ul className="mt-1">
            {alerts.map((row, index) => (
              <li key={`${row.kind}-${index}`} className={ROW}>
                <span className="min-w-0 flex-1 break-words text-sm text-[var(--color-text-primary)]">
                  {alertWords(row.kind)}
                  {alertHelp(row.kind) ? <span className={`mt-1 block ${SOFT}`}>{alertHelp(row.kind)}</span> : null}
                </span>
                <span className="text-xs text-[var(--color-text-tertiary)]">{formatDateTime(row.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className={HEAD}>Waiting to be counted</h4>
        <p className={`mt-1 ${queue.stuck > 0 ? "text-sm text-[var(--color-error-700)]" : SOFT}`}>
          {queue.waiting === 0
            ? "Nothing. Every check-in is on a card."
            : `${count(queue.waiting, "check-in", "check-ins")} waiting${queue.stuck > 0 ? `, ${queue.stuck.toLocaleString("en-US")} stuck after 5 tries` : ""}.`}
        </p>
      </div>
    </div>
  );
}

/** Find a guest by name, then pick them. Every search is written down, so it waits for Find. */
export function GuestPicker({ guest, onPick, onFind }) {
  const [text, setText] = useState("");
  const [people, setPeople] = useState(null);
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState(null);

  const find = async () => {
    if (looking) return;
    const search = readGuestSearch(text);
    if (!search) {
      setProblem("Type at least 2 letters of their name.");
      return;
    }
    setLooking(true);
    setProblem(null);
    setPeople(null);
    try {
      setPeople(await onFind(search));
    } catch (error) {
      setProblem(error.message);
    } finally {
      setLooking(false);
    }
  };

  if (guest) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--gray-200)] p-3">
        <GuestLine guest={guest} />
        <Button size="sm" variant="ghost" onClick={() => onPick(null)}>Change</Button>
      </div>
    );
  }
  return (
    <div>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <Input
            label="Guest"
            placeholder="Their name"
            autoComplete="off"
            value={text}
            disabled={looking}
            onChange={(event) => {
              setText(event.target.value);
              setPeople(null);
              setProblem(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                find();
              }
            }}
          />
        </div>
        <Button variant="secondary" onClick={find} loading={looking}>Find</Button>
      </div>
      {problem ? <p role="alert" className="mt-2 text-sm text-[var(--color-error-700)]">{problem}</p> : null}
      {people ? <GuestList people={people} onPick={onPick} /> : null}
    </div>
  );
}

function GuestLine({ guest }) {
  return (
    <span className="min-w-0 flex-1 text-left text-sm text-[var(--color-text-primary)]">
      <span className="block break-words font-medium">{guest.name}</span>
      <span className="block text-[var(--color-text-secondary)]">{guestWords(guest)}</span>
    </span>
  );
}

export function GuestList({ people, onPick }) {
  if (people.length === 0) return <p className={`mt-2 ${SOFT}`}>Nobody on this brand's card has that name.</p>;
  return (
    <>
      <ul className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-[var(--gray-200)]">
        {people.map((guest) => (
          <li key={guest.holderId} className="border-t border-[var(--gray-200)] first:border-t-0">
            <button
              type="button"
              className="flex min-h-11 w-full cursor-pointer px-3 py-2.5 hover:bg-[var(--gray-100)]"
              onClick={() => onPick(guest)}
            >
              <GuestLine guest={guest} />
            </button>
          </li>
        ))}
      </ul>
      {people.length >= 20 ? <p className={`mt-2 ${SOFT}`}>Showing the first 20. Type more of their name to narrow it.</p> : null}
    </>
  );
}

function LoyaltyAct({ act, name, brand, onFind, onRun, onClose }) {
  const words = ACTION_WORDS[act.action];
  const [phase, setPhase] = useState(brand?.phase ?? "dark");
  const [guest, setGuest] = useState(null);
  const [on, setOn] = useState("");
  const isVisit = act.action === "add_visit" || act.action === "remove_visit";

  const confirm = async ({ reason }) => {
    let args;
    if (act.action === "switch") {
      if (phase === (brand?.phase ?? "dark")) throw new Error("Pick something different first.");
      args = { phase };
    } else if (isVisit) {
      args = visitArgs(guest, on);
    } else if (act.action === "uphold_missing") {
      args = { rewardId: act.rewardId };
    }
    await onRun({ action: act.action, reason, args });
  };

  return (
    <TallQuestion
      open
      onClose={onClose}
      title={`${words.title}: ${name}`}
      description={act.title ? `${act.title}. ${words.body}` : words.body}
      confirmLabel={words.confirm}
      destructive={words.danger === true || (act.action === "switch" && phase === "dark" && (brand?.phase ?? "dark") !== "dark")}
      successMessage={words.done}
      onConfirm={confirm}
    >
      {act.action === "switch" ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">Who has loyalty</legend>
          {LOYALTY_PHASES.map((row) => (
            <label key={row.value} className="flex cursor-pointer items-start gap-3 rounded-lg border border-[var(--gray-200)] p-3">
              <input
                type="radio"
                name="loyalty-phase"
                className="mt-1"
                value={row.value}
                checked={phase === row.value}
                onChange={() => setPhase(row.value)}
              />
              <span className="text-sm text-[var(--color-text-primary)]">
                <span className="font-medium">{row.label}</span>
                <span className="block text-[var(--color-text-secondary)]">{row.help}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {isVisit ? (
        <>
          <GuestPicker guest={guest} onPick={setGuest} onFind={onFind} />
          <Input label="Day" type="date" value={on} onChange={(event) => setOn(event.target.value)} />
        </>
      ) : null}
    </TallQuestion>
  );
}

/** The shared question, with buttons tall enough to tap. The shared file itself stays as it is. */
function TallQuestion(props) {
  return (
    <div className="contents [&_button]:min-h-11">
      <HighRiskActionModal {...props} />
    </div>
  );
}
