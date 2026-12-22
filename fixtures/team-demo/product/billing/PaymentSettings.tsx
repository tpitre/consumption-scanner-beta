import { Button, Checkbox } from '@walkthrough/design-system';

type Props = {
  autoPay: boolean;
  sendReceipt: boolean;
  saving: boolean;
  onAutoPay: (checked: boolean) => void;
  onReceipt: (checked: boolean) => void;
  onChangeCard: () => void;
  onUpdateAddress: () => void;
  onCancel: () => void;
  onSave: () => void;
};

export function PaymentSettings(p: Props) {
  return (
    <form onSubmit={event => { event.preventDefault(); p.onSave(); }}>
      <h2>Billing settings</h2>
      <Checkbox checked={p.autoPay} label="Enable automatic payments"
        onChange={event => p.onAutoPay(event.target.checked)} />
      <label><input type="checkbox" checked={p.sendReceipt}
        onChange={event => p.onReceipt(event.target.checked)} /> Email a receipt</label>
      <Button type="button" onClick={p.onChangeCard}>Change card</Button>
      <Button type="button" className="address-action" onClick={p.onUpdateAddress}>Update address</Button>
      <Button type="button" style={{ minWidth: 144 }} onClick={p.onCancel}>Cancel</Button>
      <button type="submit" disabled={p.saving}>Save billing details</button>
    </form>
  );
}
