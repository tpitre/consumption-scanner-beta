import { Button, Checkbox } from '@walkthrough/design-system';

type Props = {
  selected: boolean;
  onSelect: (checked: boolean) => void;
  onNewInvoice: () => void;
  onView: () => void;
  onReminder: () => void;
  onDownload: () => void;
  onPrint: () => void;
};

export function Invoices(p: Props) {
  return (
    <section>
      <h2>Invoices</h2>
      <Button type="button" style={{ minWidth: 144 }} onClick={p.onNewInvoice}>New invoice</Button>
      <Checkbox checked={p.selected} label="Select all invoices"
        onChange={event => p.onSelect(event.target.checked)} />
      <Button type="button" onClick={p.onView}>View invoice</Button>
      <Button type="button" onClick={p.onReminder}>Send reminder</Button>
      <button type="button" onClick={p.onDownload}>Download CSV</button>
      <button type="button" onClick={p.onPrint}>Print invoice</button>
    </section>
  );
}
