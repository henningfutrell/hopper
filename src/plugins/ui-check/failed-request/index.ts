// failed-request (issue #3294 part 5): a bundled UI check. A page that answers 5xx or does not load, and each request of the
// page that failed, but a 401 or 403 (that is `needs-role`).
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('failed-request', 'Finds a page or a request of it that fails, but for a missing role', ({ observation: o }) => found([
  ...(o.status >= 500 || o.status === 0 ? [`the page answers ${o.status}`] : []),
  ...o.failedRequests.filter((r) => r.status !== 401 && r.status !== 403).map((r) => `${r.url} answers ${r.status}`),
]));
