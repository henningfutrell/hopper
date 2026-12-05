// hopper (issue #3294 part 6): a bundled Signal format. The hopper's own delivery JSON, `x-hopper-signature-256`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('hopper', 'The hopper\'s own JSON, signed with a secret the hopper makes');
