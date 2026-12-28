// A command a person runs on a computer, with Copy.
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export function CommandLine({ command }: { command: string }) {
  const copy = () => navigator.clipboard?.writeText(command).then(() => toast.success('Copied'), () => toast.error('Clipboard blocked'));
  return (
    <div className="flex flex-wrap items-start gap-2 text-xs">
      <code className="min-w-0 flex-1 rounded-md border bg-muted/40 p-2 font-mono break-all">{command}</code>
      <Button type="button" size="sm" variant="outline" className="min-h-9" onClick={() => void copy()}>Copy</Button>
    </div>
  );
}
