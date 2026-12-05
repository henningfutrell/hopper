// console-error (issue #3294 part 5): a bundled UI check. Each error the page wrote to its console.
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('console-error', 'Finds each error a page writes to its console', (v) => found(v.observation.consoleErrors));
