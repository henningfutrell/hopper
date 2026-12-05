// zoom (issue #3294 part 6): a bundled Signal format. A Zoom app's meeting summaries, `x-zm-signature`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('zoom', 'Zoom meeting summaries');
