import { createElement, useEffect, useState } from "react";
import {
  Activity,
  Clock3,
  DollarSign,
  MessageCircleOff,
  RotateCcw,
  Send,
} from "lucide-react";
import { SectionCard } from "../ui/Card";
import { Button } from "../ui/Button";
import { LoadError } from "../ui/LoadError";
import { loadAriHealth } from "../../services/ariImprovementService";
import {
  healthCost,
  healthMillis,
  healthPercent,
  healthRouteCostSummary,
  selectAriHealth,
} from "../../lib/ariHealth";

const DEFAULT_SERVICE = { loadAriHealth };

function Choice({ active, children, onClick }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={`min-h-9 rounded-lg px-3 text-xs font-semibold transition-colors ${active ? "bg-[var(--color-brand-500)] text-white" : "bg-[var(--gray-100)] text-[var(--color-text-secondary)] hover:bg-[var(--gray-200)]"}`}
    >
      {children}
    </button>
  );
}

function HealthStat({ icon, label, value, detail }) {
  return (
    <div className="rounded-xl border border-[var(--gray-200)] bg-[var(--gray-50)] p-4">
      <div className="flex items-center gap-2 text-[var(--color-text-secondary)]">
        {createElement(icon, { className: "h-4 w-4", "aria-hidden": true })}
        <p className="text-xs font-semibold">{label}</p>
      </div>
      <p className="mt-2 text-xl font-bold text-[var(--color-text-primary)]">
        {value}
      </p>
      <p className="mt-1 text-xs leading-5 text-[var(--color-text-tertiary)]">
        {detail}
      </p>
    </div>
  );
}

export function AriHealthPanel({ service = DEFAULT_SERVICE }) {
  const [health, setHealth] = useState(null);
  const [windowKey, setWindowKey] = useState("7d");
  const [cohort, setCohort] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setHealth(await service.loadAriHealth());
    } catch (err) {
      setError(err.message || "Couldn’t load Ari health");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let live = true;
    service
      .loadAriHealth()
      .then((value) => {
        if (live) setHealth(value);
      })
      .catch((err) => {
        if (live) setError(err.message || "Couldn’t load Ari health");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [service]);

  const selected = selectAriHealth(health, windowKey, cohort);
  const timing = selected?.timing_ms || {};

  return (
    <SectionCard
      title="Ari health"
      subtitle="Completion, return, delivery, reply integrity, and measured cost"
      action={
        <Button
          size="sm"
          variant="secondary"
          icon={RotateCcw}
          loading={loading}
          onClick={load}
        >
          Refresh health
        </Button>
      }
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div
          role="radiogroup"
          aria-label="Health window"
          className="flex gap-1.5"
        >
          <Choice
            active={windowKey === "7d"}
            onClick={() => setWindowKey("7d")}
          >
            7 days
          </Choice>
          <Choice
            active={windowKey === "28d"}
            onClick={() => setWindowKey("28d")}
          >
            28 days
          </Choice>
        </div>
        <div
          role="radiogroup"
          aria-label="Health cohort"
          className="flex gap-1.5"
        >
          <Choice active={cohort === "all"} onClick={() => setCohort("all")}>
            All
          </Choice>
          <Choice
            active={cohort === "outside_hosts"}
            onClick={() => setCohort("outside_hosts")}
          >
            Outside hosts
          </Choice>
        </div>
      </div>
      {error ? (
        <LoadError
          title="Couldn’t load Ari health"
          message={error}
          onRetry={load}
          retrying={loading}
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <HealthStat
            icon={Activity}
            label="Completed turns"
            value={loading ? "—" : healthPercent(selected?.completion?.rate)}
            detail={
              selected
                ? `${selected.completion.completed}/${selected.completion.accepted} accepted`
                : "No measured turns"
            }
          />
          <HealthStat
            icon={RotateCcw}
            label="Second-day return"
            value={
              loading ? "—" : healthPercent(selected?.second_day_return?.rate)
            }
            detail={
              selected
                ? `${selected.second_day_return.returned}/${selected.second_day_return.active} active hosts`
                : "No active hosts"
            }
          />
          <HealthStat
            icon={Clock3}
            label="First progress p50 / p90"
            value={
              loading
                ? "—"
                : `${healthMillis(timing.first_progress?.p50)} / ${healthMillis(timing.first_progress?.p90)}`
            }
            detail={`First word ${healthMillis(timing.first_word?.p50)} / ${healthMillis(timing.first_word?.p90)} · Complete ${healthMillis(timing.complete?.p50)} / ${healthMillis(timing.complete?.p90)}`}
          />
          <HealthStat
            icon={MessageCircleOff}
            label="No reply"
            value={loading ? "—" : healthPercent(selected?.no_reply?.rate)}
            detail={
              selected
                ? `${selected.no_reply.missing}/${selected.no_reply.owner_messages} owner turns`
                : "No measured turns"
            }
          />
          <HealthStat
            icon={Send}
            label="Empty answer"
            value={loading ? "—" : healthPercent(selected?.empty_text?.rate)}
            detail={
              selected
                ? `${selected.empty_text.empty}/${selected.empty_text.answered} answers`
                : "No measured answers"
            }
          />
          <HealthStat
            icon={DollarSign}
            label="Mean / p90 cost"
            value={
              loading
                ? "—"
                : `${healthCost(selected?.cost_micros?.mean)} / ${healthCost(selected?.cost_micros?.p90)}`
            }
            detail={healthRouteCostSummary(selected?.cost_micros)}
          />
        </div>
      )}
    </SectionCard>
  );
}
