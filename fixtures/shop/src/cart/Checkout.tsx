import { Action } from '../ui';
import * as DS from '@acme/ds';

export function Checkout({ items }: { items: string[] }) {
  return (
    <section>
      {items.map((item) => (
        <Action key={item}>Remove {item}</Action>
      ))}
      <DS.Checkbox className="terms" />
      <input type="checkbox" aria-label="Get shipping updates" />
      <input type="email" aria-label="Email" />
      <Action style={{ color: '#008851' }} className="total">
        Checkout
      </Action>
    </section>
  );
}
