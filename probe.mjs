import { createInterface } from 'node:readline';
import { driveGame } from './training/driver.mjs';
import { DECISION_MODE_V3 } from './training/decision-space.mjs';
import { teacherIndex } from './training/teacher.mjs';

for await (const line of createInterface({ input: process.stdin })) {
  const seed = Number(line);
  const result = await driveGame({ seed, decisionMode: DECISION_MODE_V3 },
    input => teacherIndex(input, 'handwritten-v3'));
  const { decisions, terminated, truncated, inabilityForfeits, winner } = result;
  console.log(JSON.stringify({ pid: process.pid, seed, decisions, terminated, truncated, inabilityForfeits, winner }));
}
