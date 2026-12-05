// dead-end (issue #3294 part 5): a bundled UI check. A page that offers no action the safe-action guard lets the explorer take.
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('dead-end', 'Finds a page that offers no action the explorer may take', ({ allowedActions }) => found(allowedActions === 0 ? ['the page offers no action the explorer may take'] : []));
