// A merged page (issue #2374): one nav entry whose tabs filter one workflow, each tab the view it was before the merge.
// The hash names the tab (#approvals/pending-approvals), so a link and the back button work; with none, the first. Each
// tab shows its own badge; the nav entry shows their sum.
import type { ReactNode } from 'react';
import { LinkTabs } from '@/components/link-tabs';
import { Count, useNavBadges } from './nav';
import { PAGE_TABS, tabOf, useSection, type MergedPage, type Tab } from './routes';

export function PageTabs({ page, views }: { page: MergedPage; views: Partial<Record<Tab, () => ReactNode>> }) {
  const tab = tabOf(page, useSection());
  const badges = useNavBadges().tabs;
  const Current = views[tab]!;
  return (
    <div className="space-y-3">
      <LinkTabs slot="page-tabs" label="Tabs" current={tab} tabs={PAGE_TABS[page].map((t) => {
        const b = badges[t.id];
        return { id: t.id, href: `#${page}/${t.id}`, label: t.label, extra: b && b.n > 0 && <Count slot="tab-badge" b={b} /> };
      })} />
      <Current />
    </div>
  );
}
