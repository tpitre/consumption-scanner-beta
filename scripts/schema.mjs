import { z } from 'zod';
import { writeFileSync } from 'node:fs';
import { reportSchema, reportV2Schema } from '../dist/core/report.js';

const schema = z.toJSONSchema(reportSchema, { reused: 'ref' });
writeFileSync(
  new URL('../schema/report-v1.json', import.meta.url),
  JSON.stringify(schema, null, 2) + '\n',
);
writeFileSync(
  new URL('../schema/report-v2.json', import.meta.url),
  JSON.stringify(z.toJSONSchema(reportV2Schema, { reused: 'ref' }), null, 2) + '\n',
);
