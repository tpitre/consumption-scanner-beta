import { Button, Checkbox } from '@walkthrough/design-system';

type Props = {
  notify: boolean;
  onNotify: (checked: boolean) => void;
  onShipment: () => void;
  onCancel: () => void;
  onFulfill: () => void;
  onRefund: () => void;
};

export function OrderDetails(p: Props) {
  return (
    <section>
      <h2>Order details</h2>
      <Checkbox checked={p.notify} label="Notify customer"
        onChange={event => p.onNotify(event.target.checked)} />
      <Button type="button" style={{ minWidth: 144 }} onClick={p.onShipment}>Create shipment</Button>
      <Button type="button" onClick={p.onCancel}>Cancel order</Button>
      <Button type="button" onClick={p.onFulfill}>Mark fulfilled</Button>
      <button type="button" onClick={p.onRefund}>Issue refund</button>
    </section>
  );
}
