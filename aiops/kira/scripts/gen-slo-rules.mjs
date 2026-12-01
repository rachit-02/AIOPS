#!/usr/bin/env node
/* global process */
// Regenerate infra/k8s/base/monitoring/slo-rules.yaml from aiops/kira/slo.config.json.
//   node aiops/kira/scripts/gen-slo-rules.mjs
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, rulesFileText } from '../src/slo.js';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'infra', 'k8s', 'base', 'monitoring', 'slo-rules.yaml');
writeFileSync(out, rulesFileText(loadConfig()));
process.stdout.write(`wrote ${out}\n`);
