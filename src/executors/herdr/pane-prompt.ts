// Literal multiline prompts must reach the editor as one paste, never as a series of Enter keys.
import type { HerdrClient } from './client.ts';

export async function promptInPane(herdr: HerdrClient, paneId: string, text: string): Promise<void> {
  await herdr.sendText(paneId, `\x1b[200~${text}\x1b[201~`);
  await herdr.sendKeys(paneId, ['enter']);
}
