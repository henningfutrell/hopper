// Connections shared by the interactive herdr executor plugins: this machine's named sessions,
// attached machines over ssh, and client targets whose links may change while jobs run.
import { join } from 'node:path';
import { createHerdrCliClient, type HerdrClient, type RemoteHerdr } from '../../executors/herdr/index.ts';
import type { ClientTransport } from '../../executors/client.ts';
import type { ExecutorContext, PluginContext } from '../sdk.ts';

export function herdrClients(ctx: PluginContext & ExecutorContext, o: { bin: string; session: string }, seam?: HerdrClient, sessionSeams?: Readonly<Record<string, HerdrClient>>) {
  const remotes = new Map<string, HerdrClient>();
  const clientOf = (machine: string): ClientTransport => ({
    machine,
    link: () => ctx.client(machine)?.link(),
    token: () => ctx.client(machine)?.token() ?? '',
    acting: async () => ctx.client(machine)?.acting?.(),
  });
  const remote = (there: RemoteHerdr): HerdrClient => {
    const key = JSON.stringify(there);
    let client = remotes.get(key);
    if (!client) {
      client = seam ?? ('client' in there
        ? createHerdrCliClient({ client: clientOf(there.client.machine) })
        : createHerdrCliClient({ session: there.session, ssh: { target: there.ssh, controlDir: join(ctx.dataDir, 'ssh'), auth: ctx.sshAuth } }));
      remotes.set(key, client);
    }
    return client;
  };
  const sessions = new Map<string, HerdrClient>();
  const local = (session: string): HerdrClient => {
    let client = sessions.get(session);
    if (!client) sessions.set(session, (client = sessionSeams?.[session] ?? seam ?? createHerdrCliClient({ bin: o.bin, session, userEnv: ctx.userEnv })));
    return client;
  };
  return { herdr: seam ?? createHerdrCliClient({ bin: o.bin, session: o.session, userEnv: ctx.userEnv }), remote, local, paneEnv: ctx.userEnv };
}
