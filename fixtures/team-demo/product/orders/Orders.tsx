import { Button, Checkbox } from '@walkthrough/design-system';

type Props = {
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onCreate: () => void;
  onApply: () => void;
  onClear: () => void;
  onExport: () => void;
};

export function Orders(p: Props) {
  return (
    <section>
      <h2>Orders</h2>
      <Button type="button" onClick={p.onCreate}>New order</Button>
      <Button type="button" onClick={p.onApply}>Apply filters</Button>
      <Button type="button" onClick={p.onClear}>Clear filters</Button>
      <Checkbox checked={p.selected} label="Select all orders"
        onChange={event => p.onSelect(event.target.checked)} />
      <button type="button" onClick={p.onExport}>Export orders</button>
    </section>
  );
}
