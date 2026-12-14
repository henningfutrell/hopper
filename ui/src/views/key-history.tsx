// The key history of one grant, API token or other key (issue #3407), under its row on Users & access → API tokens: who it belongs to,
// when and from where it was last used, and each request made with it — allowed or refused, with the reason — and each step
// of its life, newest first, with filters by route, result and time, a page at a time (GET /api/api-tokens/:id/usage). The
// same entries as `hopper token usage <id>`.
import { useEffect, useState } from 'react';
import { Empty } from '@/components/panel';
import { FIELD } from '@/components/plugin-form';
import { Button } from '@/components/ui/button';
import { get } from '@/lib/api';
import { KEY_KINDS, keyHistoryQuery, keyUseResult, keyUseWhat, NO_KEY_HISTORY_FILTERS, type KeyHistoryFilters } from '@/model/api-tokens';
import { zonedTime } from '@/model/format';
import type { CredentialUsePage } from '@/model/wire';

const RESULTS = ['', 'allowed', 'refused', 'lifecycle'] as const;

function Filters({ given, onApply }: { given: KeyHistoryFilters; onApply: (f: KeyHistoryFilters) => void }) {
  const [draft, setDraft] = useState(given);
  const set = (k: keyof KeyHistoryFilters) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });
  return (
    <form data-slot="key-history-filters" className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); onApply(draft); }}>
      <label className="space-y-1"><span className="text-muted-foreground">Route, path or action</span><input name="route" className={FIELD} value={draft.route} onChange={set('route')} /></label>
      <label className="space-y-1"><span className="text-muted-foreground">Result</span>
        <select name="result" className={FIELD} value={draft.result} onChange={set('result')}>{RESULTS.map((r) => <option key={r} value={r}>{r || 'any'}</option>)}</select></label>
      <label className="space-y-1"><span className="text-muted-foreground">From</span><input name="since" type="datetime-local" className={FIELD} value={draft.since} onChange={set('since')} /></label>
      <label className="space-y-1"><span className="text-muted-foreground">Before</span><input name="until" type="datetime-local" className={FIELD} value={draft.until} onChange={set('until')} /></label>
      <div className="col-span-2 flex gap-2 sm:col-span-4">
        <Button size="sm" type="submit">Apply</Button>
        <Button size="sm" variant="ghost" type="button" onClick={() => { setDraft(NO_KEY_HISTORY_FILTERS); onApply(NO_KEY_HISTORY_FILTERS); }}>Clear</Button>
      </div>
    </form>
  );
}

/** The entries the filters select, a page at a time; made again (by its key) when the filters change. */
function Entries({ id, filters }: { id: string; filters: KeyHistoryFilters }) {
  const [page, setPage] = useState<CredentialUsePage | undefined>();
  const [error, setError] = useState<string | undefined>();
  const path = `/api/api-tokens/${encodeURIComponent(id)}/usage`;
  useEffect(() => {
    let gone = false;
    get<CredentialUsePage>(`${path}${keyHistoryQuery(filters)}`).then((p) => { if (!gone) setPage(p); }, (e: unknown) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [path, filters]);
  const older = async () => {
    if (!page?.next) return;
    try {
      const p = await get<CredentialUsePage>(`${path}${keyHistoryQuery(filters, page.next)}`);
      setPage({ ...p, uses: [...page.uses, ...p.uses] });
    } catch (e) { setError((e as Error).message); }
  };
  if (error) return <p data-slot="key-history-error" className="text-sm text-bad">{error}</p>;
  if (!page) return <Empty>reading the key history…</Empty>;
  const c = page.credential;
  return (
    <>
      <p data-slot="key-history-summary" className="text-xs text-muted-foreground">
        {KEY_KINDS[c.kind]} {c.id}{c.label ? ` (${c.label})` : ''}{c.live ? '' : ' · no longer live'}
        {c.createdAt ? ` · made ${zonedTime(c.createdAt)}${c.madeBy ? ` by ${c.madeBy}` : ''}` : ''}
        {c.lastUsedAt ? ` · last used ${zonedTime(c.lastUsedAt)}${c.lastUsedFrom ? ` from ${c.lastUsedFrom}` : ''}` : ' · not used yet'}
      </p>
      {page.uses.length === 0 ? <p data-slot="key-history-none" className="text-sm text-muted-foreground">No entry matches.</p> : (
        <table data-slot="key-history" className="w-full text-left text-xs">
          <thead><tr className="text-muted-foreground"><th className="pr-2">When</th><th className="pr-2">What</th><th className="pr-2">Target</th><th className="pr-2">Result</th><th>From</th></tr></thead>
          <tbody>
            {page.uses.map((u) => (
              <tr key={u.id} data-outcome={u.outcome} className={`border-t align-top ${u.outcome === 'refused' ? 'text-bad' : ''}`}>
                <td className="pr-2 whitespace-nowrap">{zonedTime(u.at)}</td>
                <td className="pr-2 font-mono break-all">{keyUseWhat(u)}</td>
                <td className="pr-2 break-all">{u.target ?? ''}</td>
                <td className="pr-2 break-all">{keyUseResult(u)}</td>
                <td className="break-all">{u.from ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {page.next && <Button size="sm" variant="outline" onClick={() => void older()}>Older</Button>}
    </>
  );
}

/** One key's history: its filters and its entries. */
export function KeyHistory({ id }: { id: string }) {
  const [filters, setFilters] = useState<KeyHistoryFilters>(NO_KEY_HISTORY_FILTERS);
  return (
    <div data-slot="key-history-panel" className="w-full space-y-2 rounded-md border p-2">
      <Filters given={filters} onApply={setFilters} />
      <Entries key={JSON.stringify(filters)} id={id} filters={filters} />
    </div>
  );
}
