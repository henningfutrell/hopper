// The workflow setting (issue #3178 part 3, design.md "Workflows: pipeline and judge-and-verify"), apart from
// settings.ts for its size: a user's key-value setting, off when never set.
import { NO_WORKFLOWS, type WorkflowSettings } from '../domain/workflows.ts';

export function workflowSettings(read: (key: string) => string | undefined, write: (key: string, value: string) => void): {
  getWorkflows(): WorkflowSettings;
  setWorkflows(settings: WorkflowSettings): void;
} {
  return {
    getWorkflows: () => ({ ...NO_WORKFLOWS, ...(JSON.parse(read('workflows') ?? '{}') as Partial<WorkflowSettings>) }),
    setWorkflows: ({ enabled, sessionSend, sessionWake }) => write('workflows', JSON.stringify({ enabled, sessionSend, sessionWake })),
  };
}
