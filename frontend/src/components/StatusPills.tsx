import { LEAD_STATUSES, LeadStatus } from "../types";

export type StatusFilterValue = "All" | LeadStatus;

interface StatusPillsProps {
  selected: StatusFilterValue;
  onSelect: (value: StatusFilterValue) => void;
  counts: Record<string, number>;
  hideNotInterested?: boolean;
}

export function StatusPills({
  selected,
  onSelect,
  counts,
  hideNotInterested = false,
}: StatusPillsProps) {
  const options: StatusFilterValue[] = [
    "All",
    ...LEAD_STATUSES.filter((s) => (hideNotInterested ? s !== "Not Interested" : true)),
  ];

  return (
    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
      {options.map((option) => {
        const active = selected === option;
        const count = counts[option] ?? 0;
        return (
          <button
            key={option}
            type="button"
            onClick={() => onSelect(option)}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-medium transition-colors cursor-pointer ${
              active
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50"
            }`}
          >
            <span>{option}</span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums leading-none ${
                active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"
              }`}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}
