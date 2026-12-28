#!/usr/bin/env node
// Failure dataset CLI.
//   node dataset-cli.mjs stats [--file referee-data/failures.jsonl]
//   node dataset-cli.mjs export [--format json|csv] [--file ...]
// Rows are anonymised at write time (rule, bucket, state, verdict, day) —
// export is safe to publish.
import { createFailureDataset } from './dataset.mjs';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = flag('--file') || process.env.REFEREE_DATASET || 'referee-data/failures.jsonl';
const ds = createFailureDataset(file);
const cmd = args.find(a => !a.startsWith('--')) || 'stats';
if (cmd === 'export') {
  process.stdout.write(await ds.export(flag('--format') || 'json'));
} else {
  console.log(JSON.stringify(await ds.stats(), null, 2));
}
