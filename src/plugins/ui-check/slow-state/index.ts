// slow-state (issue #3294 part 5): a bundled UI check. A page slower than the target's slow bound (`slowMs`).
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('slow-state', 'Finds a page slower than the target\'s slow bound', ({ observation: o, slowMs }) => found(o.loadMs > slowMs ? [`the page took more than ${slowMs} ms`] : []));
