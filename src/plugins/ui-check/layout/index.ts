// layout (issue #3294 part 5): a bundled UI check. A page wider than its viewport.
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('layout', 'Finds a page wider than its viewport', ({ observation: o }) => found(o.overflowX ? ['the page is wider than its viewport'] : []));
