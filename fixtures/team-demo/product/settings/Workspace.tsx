import { Button, Checkbox } from '@walkthrough/design-system';

type Props = {
  reminders: boolean;
  confirmations: boolean;
  onReminders: (checked: boolean) => void;
  onConfirmations: (checked: boolean) => void;
  onDeactivate: () => void;
  onReset: () => void;
  onDelete: () => void;
};

export function Workspace(p: Props) {
  return (
    <section>
      <h2>Workspace settings</h2>
      <Checkbox checked={p.reminders} label="Payment reminders"
        onChange={event => p.onReminders(event.target.checked)} />
      <label><input type="checkbox" checked={p.confirmations}
        onChange={event => p.onConfirmations(event.target.checked)} /> Confirm bulk actions</label>
      <Button type="button" style={{ color: '#b42318' }} onClick={p.onDeactivate}>Deactivate workspace</Button>
      <Button type="button" onClick={p.onReset}>Reset defaults</Button>
      <button type="button" onClick={p.onDelete}>Delete workspace</button>
    </section>
  );
}
