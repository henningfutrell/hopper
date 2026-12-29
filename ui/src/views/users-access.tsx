// Users & access (issue #2373): a view of its own, out of Settings, which keeps configuration only. It holds what a person
// acts in to say who may do what — the users, Access with Try a check, the permission matrix and the API tokens —, each a
// section routed by hash (#users-access/api-tokens), so a link and the back button work. #users-access alone opens Users.
// A device grant's link (#users-access/api-tokens/<user code>) opens API tokens with that code.
import { Grid3x3, KeySquare, Ticket, type LucideIcon, Users as UsersIcon } from 'lucide-react';
import { useSection } from '@/app/nav';
import { LinkTabs } from '@/components/link-tabs';
import { Access } from '@/views/access';
import { ApiTokens } from '@/views/api-tokens';
import { PermissionMatrix } from '@/views/permission-matrix';
import { Users } from '@/views/users';

const SECTIONS = ['users', 'access', 'permissions', 'api-tokens'] as const;
type Section = (typeof SECTIONS)[number];
const ITEMS: Record<Section, { label: string; icon: LucideIcon; view: () => React.ReactNode }> = {
  users: { label: 'Users', icon: UsersIcon, view: Users },
  access: { label: 'Access', icon: KeySquare, view: Access },
  permissions: { label: 'Permission matrix', icon: Grid3x3, view: PermissionMatrix },
  'api-tokens': { label: 'API tokens', icon: Ticket, view: ApiTokens },
};

const sectionOf = (s: string): Section => ((SECTIONS as readonly string[]).includes(s) ? (s as Section) : 'users');

export function UsersAccess() {
  const section = sectionOf(useSection());
  const Current = ITEMS[section].view;
  return (
    <div className="space-y-3">
      <LinkTabs slot="users-access-nav" label="Users & access sections" current={section}
        tabs={SECTIONS.map((s) => ({ id: s, href: `#users-access/${s}`, label: ITEMS[s].label, icon: ITEMS[s].icon }))} />
      <Current />
    </div>
  );
}
