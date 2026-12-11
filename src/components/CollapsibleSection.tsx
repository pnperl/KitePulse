import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface CollapsibleSectionProps {
  title: string;
  subtitle?: string;
  summary?: ReactNode;
  actions?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
  id?: string;
}

export function CollapsibleSection({
  title,
  subtitle,
  summary,
  actions,
  open,
  onToggle,
  children,
  className = '',
  headerClassName = '',
  bodyClassName = '',
  id,
}: CollapsibleSectionProps) {
  return (
    <section
      id={id}
      className={`bg-white dark:bg-[#0F1520] border border-slate-200/90 dark:border-slate-800/90 rounded-lg overflow-hidden transition-colors ${className}`}
    >
      <div
        className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 ${
          open ? 'border-b border-slate-200/80 dark:border-slate-800/80' : ''
        } ${headerClassName}`}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex items-center gap-2 min-w-0 flex-1 text-left group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded py-0.5"
        >
          <span className="p-0.5 rounded text-slate-400 group-hover:text-slate-800 dark:group-hover:text-slate-100 group-hover:bg-slate-100 dark:group-hover:bg-slate-800 transition-colors shrink-0">
            {open ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
          </span>
          <div className="min-w-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h2 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
              {title}
            </h2>
            {subtitle && (
              <span className="text-xs text-slate-500 dark:text-slate-400 truncate hidden sm:inline">
                {subtitle}
              </span>
            )}
            {summary && (
              <div className="flex items-center gap-2 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                {summary}
              </div>
            )}
          </div>
        </button>

        {actions && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>
        )}
      </div>

      {open && <div className={bodyClassName}>{children}</div>}
    </section>
  );
}
