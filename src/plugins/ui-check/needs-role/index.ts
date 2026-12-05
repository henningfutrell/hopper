// needs-role (issue #3294 part 5): a bundled UI check. A page or a request of it that answers 401 or 403: the configured
// user lacks the role.
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('needs-role', 'Finds a page or a request of it that the configured user lacks the role for', ({ observation: o }) => found([
  ...(o.status === 401 || o.status === 403 ? [`the page answers ${o.status}: the configured user lacks the role`] : []),
  ...o.failedRequests.filter((r) => r.status === 401 || r.status === 403).map((r) => `${r.url} answers ${r.status}`),
]));
