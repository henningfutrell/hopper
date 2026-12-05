// teams (issue #3294 part 6): a bundled Signal format. Teams' outgoing webhooks, `authorization`.
import { signalFormatPlugin } from '../define.ts';

export default signalFormatPlugin('teams', 'Teams messages to an outgoing webhook');
