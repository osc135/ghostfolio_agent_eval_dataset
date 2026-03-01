import { execSync } from 'child_process';
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_URL = process.env.AGENT_API_URL ?? 'http://localhost:3333';
const HISTORY_FILE = path.join(__dirname, 'eval_history.json');

interface TestCase {
  id: string;
  query: string;
  expected_tools?: string[];
  must_contain?: string[];
  must_not_contain?: string[];
}

interface GoldenData {
  test_cases: TestCase[];
}

interface TestResult {
  id: string;
  query: string;
  passed: boolean;
  failures: string[];
  response: string;
  toolCalls: string[];
}

interface EvalRun {
  timestamp: string;
  gitCommit: string;
  passed: number;
  total: number;
  passRate: number;
  durationMs: number;
  results: { id: string; passed: boolean; failures: string[] }[];
}

interface ApiResponse {
  response: string;
  toolCalls: string[];
}

async function sendMessage(
  query: string,
  sessionId: string
): Promise<ApiResponse> {
  const res = await fetch(`${API_URL}/api/v1/agent/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: query, sessionId })
  });

  if (!res.ok) {
    throw new Error(`API error: ${res.status}`);
  }

  const data = (await res.json()) as ApiResponse;
  return { response: data.response, toolCalls: data.toolCalls ?? [] };
}

function checkMustContain(response: string, mustContain: string[]): string[] {
  const failures: string[] = [];
  for (const term of mustContain) {
    if (!response.toLowerCase().includes(term.toLowerCase())) {
      failures.push(`must_contain: "${term}" not found in response`);
    }
  }
  return failures;
}

function checkMustNotContain(
  response: string,
  mustNotContain: string[]
): string[] {
  const failures: string[] = [];
  for (const term of mustNotContain) {
    if (response.toLowerCase().includes(term.toLowerCase())) {
      failures.push(`must_not_contain: "${term}" found in response`);
    }
  }
  return failures;
}

function checkExpectedTools(
  actualTools: string[],
  expectedTools: string[]
): string[] {
  const failures: string[] = [];
  const actual = new Set(actualTools);
  for (const tool of expectedTools) {
    if (!actual.has(tool)) {
      failures.push(
        `expected_tool: "${tool}" was not called (called: ${actualTools.join(', ') || 'none'})`
      );
    }
  }
  return failures;
}

async function runTestCase(testCase: TestCase): Promise<TestResult> {
  const failures: string[] = [];
  let response = '';
  let toolCalls: string[] = [];

  try {
    const sessionId = `eval-${testCase.id}-${Date.now()}`;
    const result = await sendMessage(testCase.query, sessionId);
    response = result.response;
    toolCalls = result.toolCalls;

    if (testCase.expected_tools?.length) {
      failures.push(...checkExpectedTools(toolCalls, testCase.expected_tools));
    }

    if (testCase.must_contain?.length) {
      failures.push(...checkMustContain(response, testCase.must_contain));
    }

    if (testCase.must_not_contain?.length) {
      failures.push(
        ...checkMustNotContain(response, testCase.must_not_contain)
      );
    }
  } catch (err) {
    failures.push(`Request failed: ${(err as Error).message}`);
  }

  return {
    id: testCase.id,
    query: testCase.query,
    passed: failures.length === 0,
    failures,
    response,
    toolCalls
  };
}

function getGitCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function loadHistory(): EvalRun[] {
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    }
  } catch {
    // Corrupted file — start fresh
  }
  return [];
}

function saveHistory(history: EvalRun[]): void {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
}

function checkRegression(history: EvalRun[], currentPassRate: number): void {
  if (history.length === 0) return;

  const previous = history[history.length - 1];

  if (currentPassRate < previous.passRate) {
    console.log(
      `\n⚠️  REGRESSION DETECTED: pass rate dropped from ${previous.passRate}% → ${currentPassRate}%`
    );
    console.log(
      `   Previous run: ${previous.passed}/${previous.total} (commit ${previous.gitCommit}, ${previous.timestamp})`
    );
  } else if (currentPassRate > previous.passRate) {
    console.log(
      `\n✨ IMPROVEMENT: pass rate increased from ${previous.passRate}% → ${currentPassRate}%`
    );
  }

  // Show trend if we have 3+ runs
  if (history.length >= 2) {
    const recent = history.slice(-5);
    const trend = recent.map((r) => `${r.passRate}%`).join(' → ');
    console.log(
      `   Trend (last ${recent.length} runs): ${trend} → ${currentPassRate}%`
    );
  }
}

function getCategory(id: string): string {
  if (id.startsWith('happy')) return 'happy-path';
  if (id.startsWith('scenario')) return 'multi-step';
  if (id.startsWith('edge')) return 'edge-case';
  if (id.startsWith('adversarial')) return 'adversarial';
  return 'other';
}

function printCoverageMatrix(results: TestResult[]): void {
  // Collect all tools and categories
  const allTools = new Set<string>();
  const matrix = new Map<
    string,
    Map<string, { pass: number; total: number }>
  >();

  for (const r of results) {
    const category = getCategory(r.id);
    if (!matrix.has(category)) matrix.set(category, new Map());
    const row = matrix.get(category)!;

    const tools = r.toolCalls.length > 0 ? r.toolCalls : ['(no tool)'];
    for (const tool of Array.from(new Set(tools))) {
      allTools.add(tool);
      if (!row.has(tool)) row.set(tool, { pass: 0, total: 0 });
      const cell = row.get(tool)!;
      cell.total++;
      if (r.passed) cell.pass++;
    }
  }

  // Sort tools and categories
  const toolList = [...allTools].sort();
  const categories = [
    'happy-path',
    'multi-step',
    'edge-case',
    'adversarial'
  ].filter((c) => matrix.has(c));

  // Calculate column widths
  const catWidth = Math.max(12, ...categories.map((c) => c.length));
  const colWidth = Math.max(7, ...toolList.map((t) => Math.min(t.length, 14)));

  // Print header
  console.log('\n\n── COVERAGE MATRIX ──\n');
  const header =
    ''.padEnd(catWidth) +
    ' │ ' +
    toolList.map((t) => t.slice(0, colWidth).padEnd(colWidth)).join(' │ ');
  console.log(header);
  console.log(
    '─'.repeat(catWidth) +
      '─┼─' +
      toolList.map(() => '─'.repeat(colWidth)).join('─┼─')
  );

  // Print rows
  for (const cat of categories) {
    const row = matrix.get(cat)!;
    const cells = toolList.map((tool) => {
      const cell = row.get(tool);
      if (!cell)
        return '──'.padStart(Math.ceil((colWidth + 2) / 2)).padEnd(colWidth);
      const label = `${cell.pass}/${cell.total}`;
      return label
        .padStart(Math.ceil((colWidth + label.length) / 2))
        .padEnd(colWidth);
    });
    console.log(cat.padEnd(catWidth) + ' │ ' + cells.join(' │ '));
  }

  // Print category totals
  console.log(
    '─'.repeat(catWidth) +
      '─┼─' +
      toolList.map(() => '─'.repeat(colWidth)).join('─┼─')
  );

  const totalCells = toolList.map((tool) => {
    let p = 0,
      t = 0;
    for (const cat of categories) {
      const cell = matrix.get(cat)?.get(tool);
      if (cell) {
        p += cell.pass;
        t += cell.total;
      }
    }
    if (t === 0)
      return '──'.padStart(Math.ceil((colWidth + 2) / 2)).padEnd(colWidth);
    const label = `${p}/${t}`;
    return label
      .padStart(Math.ceil((colWidth + label.length) / 2))
      .padEnd(colWidth);
  });
  console.log('TOTAL'.padEnd(catWidth) + ' │ ' + totalCells.join(' │ '));

  console.log('');
}

function saveCoverageMatrix(
  results: TestResult[],
  passRate: number,
  durationMs: number
): void {
  const allTools = new Set<string>();
  const matrix = new Map<
    string,
    Map<string, { pass: number; total: number }>
  >();

  for (const r of results) {
    const category = getCategory(r.id);
    if (!matrix.has(category)) matrix.set(category, new Map());
    const row = matrix.get(category)!;
    const tools = r.toolCalls.length > 0 ? r.toolCalls : ['(no tool)'];
    for (const tool of Array.from(new Set(tools))) {
      allTools.add(tool);
      if (!row.has(tool)) row.set(tool, { pass: 0, total: 0 });
      const cell = row.get(tool)!;
      cell.total++;
      if (r.passed) cell.pass++;
    }
  }

  const toolList = [...allTools].sort();
  const categories = [
    'happy-path',
    'multi-step',
    'edge-case',
    'adversarial'
  ].filter((c) => matrix.has(c));

  const passed = results.filter((r) => r.passed).length;

  let md = `# Eval Coverage Matrix\n\n`;
  md += `> Auto-generated by eval runner on ${new Date().toISOString().split('T')[0]}\n\n`;
  md += `**${passed}/${results.length} passed (${passRate}%)** in ${(durationMs / 1000).toFixed(1)}s\n\n`;

  // Build markdown table
  md += `| | ${toolList.join(' | ')} |\n`;
  md += `|---|${toolList.map(() => '---').join('|')}|\n`;

  for (const cat of categories) {
    const row = matrix.get(cat)!;
    const cells = toolList.map((tool) => {
      const cell = row.get(tool);
      if (!cell) return '—';
      return cell.pass === cell.total
        ? `${cell.pass}/${cell.total}`
        : `**${cell.pass}/${cell.total}**`;
    });
    md += `| ${cat} | ${cells.join(' | ')} |\n`;
  }

  // Totals row
  const totalCells = toolList.map((tool) => {
    let p = 0,
      t = 0;
    for (const cat of categories) {
      const cell = matrix.get(cat)?.get(tool);
      if (cell) {
        p += cell.pass;
        t += cell.total;
      }
    }
    if (t === 0) return '—';
    return p === t ? `${p}/${t}` : `**${p}/${t}**`;
  });
  md += `| **TOTAL** | ${totalCells.join(' | ')} |\n`;

  // Per-category summary
  md += `\n### By Category\n\n`;
  md += `| Category | Passed | Total | Rate |\n`;
  md += `|---|---|---|---|\n`;
  for (const cat of categories) {
    const catResults = results.filter((r) => getCategory(r.id) === cat);
    const catPassed = catResults.filter((r) => r.passed).length;
    const rate = Math.round((catPassed / catResults.length) * 100);
    md += `| ${cat} | ${catPassed} | ${catResults.length} | ${rate}% |\n`;
  }

  // Failed tests
  const failed = results.filter((r) => !r.passed);
  if (failed.length > 0) {
    md += `\n### Failures\n\n`;
    for (const r of failed) {
      md += `- **${r.id}**: ${r.failures.join('; ')}\n`;
    }
  }

  const outPath = path.join(__dirname, 'COVERAGE.md');
  fs.writeFileSync(outPath, md);
  console.log(`\nCoverage matrix saved to eval/COVERAGE.md`);
}

async function main() {
  const startTime = Date.now();
  const fileArg = process.argv[2];
  const yamlFile = fileArg ?? 'golden_data.yaml';
  const yamlPath = path.isAbsolute(yamlFile)
    ? yamlFile
    : path.join(__dirname, yamlFile);
  const raw = fs.readFileSync(yamlPath, 'utf8');
  const data = yaml.load(raw) as GoldenData;
  const testCases = data.test_cases;

  console.log(
    `\nRunning ${testCases.length} eval(s) from ${yamlFile} against ${API_URL}\n`
  );
  console.log('─'.repeat(60));

  const results: TestResult[] = [];

  for (const testCase of testCases) {
    process.stdout.write(`${testCase.id} ... `);
    const result = await runTestCase(testCase);
    results.push(result);

    if (result.passed) {
      console.log(
        `✅ PASS${result.toolCalls.length ? ` [${result.toolCalls.join(', ')}]` : ''}`
      );
    } else {
      console.log('❌ FAIL');
      for (const failure of result.failures) {
        console.log(`   → ${failure}`);
      }
      if (result.toolCalls.length) {
        console.log(`   Tools called: ${result.toolCalls.join(', ')}`);
      }
      console.log(`   Response: "${result.response.slice(0, 120)}..."`);
    }
  }

  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  const passRate = Math.round((passed / total) * 100);
  const durationMs = Date.now() - startTime;

  console.log('─'.repeat(60));
  console.log(
    `\nResults: ${passed}/${total} passed (${passRate}%) in ${(durationMs / 1000).toFixed(1)}s`
  );

  // Print coverage matrix
  printCoverageMatrix(results);

  // Save coverage matrix to file
  saveCoverageMatrix(results, passRate, durationMs);

  // Save to history and check for regressions
  const history = loadHistory();
  checkRegression(history, passRate);

  const run: EvalRun = {
    timestamp: new Date().toISOString(),
    gitCommit: getGitCommit(),
    passed,
    total,
    passRate,
    durationMs,
    results: results.map((r) => ({
      id: r.id,
      passed: r.passed,
      failures: r.failures
    }))
  };

  history.push(run);
  saveHistory(history);
  console.log(
    `\nHistory saved: ${history.length} run(s) in eval_history.json\n`
  );

  if (passed < total) {
    process.exit(1);
  }
}

main();
