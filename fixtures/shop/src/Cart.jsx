import { Button as Back } from '@acme/ds';
import { Button } from './other';

export function Cart() {
  return (
    <div>
      <Back sx={{ p: 2 }}>Keep shopping</Back>
      <Button>Ask a question</Button>
      <button>Cancel</button>
    </div>
  );
}
