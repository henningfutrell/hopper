// accessibility (issue #3294 part 5): a bundled UI check. Each accessibility rule the driver found broken, and each button or
// link with no accessible name.
import { found, uiCheckPlugin } from '../define.ts';

export default uiCheckPlugin('accessibility', 'Finds broken accessibility rules and controls with no accessible name', ({ observation: o }) => found([
  ...o.a11y.map((a) => `${a.rule}: ${a.selector}`),
  ...o.elements.filter((e) => (e.kind === 'button' || e.kind === 'link') && e.name.trim() === '').map((e) => `a ${e.kind} with no accessible name: ${e.selector}`),
]));
