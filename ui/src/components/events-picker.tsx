// The webhook form's event picker (issue #3345): the selected events pinned on top as removable chips, presets, a
// search box with keyboard support (type, ↑ ↓, Enter toggles, Esc clears), and the events grouped by domain in a
// panel of fixed height that scrolls inside the form, each group collapsible with All, Clear and its selected count,
// each event with its one-line summary. The model is ui/src/model/event-picker.ts.
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { applyPreset, EVENT_PRESETS, eventGroups, filterGroups, selectedCount, setEvents } from '@/model/event-picker';
import SUMMARIES from '@/model/event-summaries.json';
import { toggleEvent } from '@/model/webhooks';

const GROUPS = eventGroups();
const summaries: Readonly<Record<string, string>> = SUMMARIES;

function SelectedChips({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  return (
    <div data-slot="events-selected" className="flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto">
      <span className="text-xs text-muted-foreground">{value.includes('*') ? 'every event' : `${value.length} selected`}</span>
      {value.map((e) => (
        <span key={e} className="inline-flex items-center gap-0.5 rounded border bg-muted/50 py-0.5 pr-0.5 pl-1.5 font-mono text-[11px]">
          {e === '*' ? '* every event' : e}
          <button type="button" aria-label={`Remove ${e}`} disabled={disabled} onClick={() => onChange(toggleEvent(value, e))}
            className="rounded p-0.5 hover:bg-muted disabled:opacity-50"><X className="size-3" /></button>
        </span>
      ))}
      {value.length > 0 && (
        <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" disabled={disabled} onClick={() => onChange([])}>Clear all</Button>
      )}
    </div>
  );
}

export function EventsPicker({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled: boolean }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => filterGroups(GROUPS, query, summaries), [query]);
  const searching = query.trim() !== '';
  const isOpen = (domain: string) => searching || open.has(domain);
  // The events the arrow keys move over: those of the open groups, in the order shown.
  const visible = groups.flatMap((g) => (isOpen(g.domain) ? g.types : []));
  const activeType = visible[Math.min(active, visible.length - 1)];
  const every = value.includes('*');

  useEffect(() => {
    if (activeType === undefined) return;
    listRef.current?.querySelector(`[data-event="${CSS.escape(activeType)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeType]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, visible.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (activeType !== undefined && !disabled) onChange(toggleEvent(value, activeType)); }
    else if (e.key === 'Escape' && query) { e.preventDefault(); setQuery(''); setActive(0); }
  };
  const flip = (domain: string) => setOpen((s) => { const n = new Set(s); if (n.has(domain)) n.delete(domain); else n.add(domain); return n; });

  return (
    <div className="space-y-2" role="group" aria-label="Events">
      <SelectedChips value={value} onChange={onChange} disabled={disabled} />
      <div className="flex flex-wrap items-center gap-1.5" aria-label="Presets">
        <span className="text-xs text-muted-foreground">Add:</span>
        {EVENT_PRESETS.map((p) => (
          <Button key={p.id} type="button" size="sm" variant="outline" className="h-7 text-xs" disabled={disabled} title={p.description}
            data-preset={p.id} onClick={() => onChange(applyPreset(value, p))}>{p.label}</Button>
        ))}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input className="h-9 pl-8 text-sm" type="search" role="combobox" aria-label="Search events" aria-expanded aria-controls={listId}
          aria-activedescendant={activeType !== undefined ? `${listId}-${activeType}` : undefined}
          placeholder="Search events: type, then ↑ ↓ and Enter to select" value={query} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKey} />
      </div>
      <div id={listId} ref={listRef} role="listbox" aria-multiselectable aria-label="Event types"
        className="h-72 overflow-y-auto rounded-md border">
        {groups.length === 0 && <div className="p-3 text-xs text-muted-foreground">no event matches “{query}”</div>}
        {groups.map((g) => {
          const all = searching ? GROUPS.find((x) => x.domain === g.domain)!.types : g.types;
          const count = selectedCount(value, all);
          const shown = isOpen(g.domain);
          return (
            <div key={g.domain} data-group={g.domain} role="presentation" className="border-b last:border-b-0">
              <div className="sticky top-0 z-10 flex items-center gap-1 bg-card px-2 py-1">
                <button type="button" aria-expanded={shown} onClick={() => flip(g.domain)} disabled={searching}
                  className="flex min-w-0 flex-1 items-center gap-1 text-left font-mono text-xs font-medium">
                  {shown ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  <span className="truncate">{g.domain}</span>
                  <span className={`ml-1 font-sans font-normal ${count ? 'text-primary' : 'text-muted-foreground'}`} data-slot="group-count">{count}/{all.length}</span>
                </button>
                <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" disabled={disabled}
                  aria-label={`Select all ${g.domain}${searching ? ' matches' : ''}`} onClick={() => onChange(setEvents(value, g.types, true))}>All</Button>
                <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" disabled={disabled || every || count === 0}
                  aria-label={`Clear ${g.domain}${searching ? ' matches' : ''}`} onClick={() => onChange(setEvents(value, g.types, false))}>Clear</Button>
              </div>
              {shown && g.types.map((t) => {
                const on = every || value.includes(t);
                return (
                  <div key={t} id={`${listId}-${t}`} role="option" aria-selected={on} data-event={t} data-active={t === activeType || undefined}
                    aria-disabled={disabled || undefined} title={summaries[t]}
                    onClick={() => { if (!disabled) onChange(toggleEvent(value, t)); }}
                    className={`flex cursor-pointer items-baseline gap-2 px-2 py-1 pl-7 text-xs hover:bg-muted data-[active]:bg-muted ${disabled ? 'opacity-50' : ''}`}>
                    <span aria-hidden className={`inline-block size-3 shrink-0 translate-y-0.5 rounded-sm border ${on ? 'border-primary bg-primary' : 'border-input'}`} />
                    <span className="shrink-0 font-mono">{t}</span>
                    <span className="min-w-0 truncate text-muted-foreground">{summaries[t]}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
