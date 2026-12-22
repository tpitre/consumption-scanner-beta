import { Button, Checkbox } from '@walkthrough/design-system';
import { Button as LabButton } from '@walkthrough/labs';

type Props = {
  email: boolean;
  digest: boolean;
  onEmail: (checked: boolean) => void;
  onDigest: (checked: boolean) => void;
  onSave: () => void;
  onManage: () => void;
  onCancel: () => void;
  onPreview: () => void;
};

export function Notifications(p: Props) {
  return (
    <section>
      <h2>Notification settings</h2>
      <Checkbox checked={p.email} label="Email alerts"
        onChange={event => p.onEmail(event.target.checked)} />
      <Checkbox checked={p.digest} label="Weekly digest"
        onChange={event => p.onDigest(event.target.checked)} />
      <Button type="button" onClick={p.onSave}>Save preferences</Button>
      <Button type="button" className="notification-action" onClick={p.onManage}>Manage channels</Button>
      <Button type="button" onClick={p.onCancel}>Cancel</Button>
      <LabButton type="button" onClick={p.onPreview}>Preview message</LabButton>
    </section>
  );
}
