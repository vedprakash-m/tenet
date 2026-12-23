import { stripTags } from "./tags.js";
import type { DeclaredTag, DeclaredTags, ItemResult, TestCase, TestReport } from "./types.js";

export function itemResults(
  items: Array<{ id: string; text?: string }>,
  reports: TestReport | TestReport[],
  declarations: Pick<DeclaredTags, "acceptance">,
): ItemResult[] {
  const allReports = Array.isArray(reports) ? reports : [reports];
  const cases = allReports.flatMap((report, reportIndex) =>
    report.cases.map((testCase, caseIndex) => ({ reportIndex, caseIndex, testCase })),
  );

  return items.map(({ id }) => {
    const expected = declarations.acceptance[id] ?? [];
    const matchedKeys = new Set<string>();
    const matched: Array<{ reportIndex: number; caseIndex: number; testCase: TestCase }> = [];
    let unmatched = 0;
    let suiteSkipped = false;
    for (const declaration of expected) {
      const found = cases.filter(({ testCase }) => titleMatches(testCase.full_name, declaration.name));
      const suites = allReports.flatMap((report, reportIndex) => (report.suites ?? [])
        .filter((suite) => titleMatches(suite.name, declaration.name))
        .map((suite) => ({ reportIndex, suite })));
      const suiteHasChildren = suites.some(({ suite }) => suite.cases.some((name) =>
        !titleMatches(name, declaration.name))) || suites.some(({ suite }) => suite.cases.length === 0 &&
          ((suite.tests ?? 0) > 0 || suites.length > 1));
      if (found.length === 0 || suiteHasChildren) {
        if (suites.length === 0) {
          unmatched += 1;
          continue;
        }
        const observed = new Set<string>();
        const children: typeof found = [];
        let incomplete = false;
        for (const { reportIndex, suite } of suites) {
          const own = suite.cases.flatMap((name, index) => {
            if (suiteHasChildren && titleMatches(name, declaration.name)) return [];
            const status = suite.case_statuses?.[index] ??
              cases.find((entry) => entry.reportIndex === reportIndex && entry.testCase.full_name === name)?.testCase.status;
            return [{ name, status }];
          });
          const unique = new Set(own.map(({ name }) => name));
          const failures = own.filter(({ status }) => status === "fail" || status === "error").length;
          const skipped = own.filter(({ status }) => status === "skip").length;
          const expectedChildren = suite.tests ?? own.length;
          if (unique.size === 0 || unique.size < expectedChildren ||
            (suite.failures ?? 0) + (suite.errors ?? 0) > failures || (suite.skipped ?? 0) > skipped) incomplete = true;
          if (skipped > 0) suiteSkipped = true;
          for (const candidate of cases.filter((entry) => entry.reportIndex === reportIndex &&
            suite.cases.includes(entry.testCase.full_name) &&
            (!suiteHasChildren || !titleMatches(entry.testCase.full_name, declaration.name)))) {
            const key = `${reportIndex}\0${candidate.caseIndex}`;
            if (observed.has(key)) continue;
            observed.add(key);
            children.push(candidate);
          }
        }
        if (children.length === 0 || incomplete) unmatched += 1;
        for (const candidate of children) {
          const key = `${String(candidate.reportIndex)}\0${String(candidate.caseIndex)}`;
          if (matchedKeys.has(key)) continue;
          matchedKeys.add(key);
          matched.push(candidate);
        }
        continue;
      }
      for (const candidate of found) {
        const key = `${String(candidate.reportIndex)}\0${String(candidate.caseIndex)}`;
        if (matchedKeys.has(key)) continue;
        matchedKeys.add(key);
        matched.push(candidate);
      }
    }
    matched.sort((left, right) => left.reportIndex - right.reportIndex || left.caseIndex - right.caseIndex);
    const passed = matched.filter(({ testCase }) => testCase.status === "pass").length;
    const failed = matched.filter(({ testCase }) => ["fail", "error"].includes(testCase.status)).length;
    const skipped = matched.filter(({ testCase }) => testCase.status === "skip").length;
    const coverage = expected.length > 0 && unmatched === 0 ? "confirmed" : "not-confirmed";
    let result: ItemResult["result"];
    if (expected.length === 0) result = "no-test";
    else if (failed > 0) result = "failed";
    else if (matched.length === 0 || unmatched > 0) result = "not-run";
    else if (skipped === matched.length || suiteSkipped) result = "skipped";
    else result = "passed";
    const firstFailure = matched.find(({ testCase }) => testCase.status === "fail" || testCase.status === "error");
    return {
      id,
      result,
      coverage,
      tests: {
        expected: expected.length,
        passed,
        failed,
        skipped,
        not_run: unmatched,
      },
      names: [...new Set(matched.map(({ testCase }) => testCase.full_name))],
      authorship: itemAuthorship(expected),
      first_failure: firstFailure
        ? { full_name: firstFailure.testCase.full_name, status: firstFailure.testCase.status as "fail" | "error" }
        : null,
    };
  });
}

export function titleMatches(fullName: string, declarationName: string): boolean {
  const caseName = stripTags(fullName).replace(/\s+/g, " ").trim();
  const declaration = stripTags(declarationName).replace(/\s+/g, " ").trim();
  const normalizedCase = caseName.replace(/\[.+\]$/, "").trim();
  const pattern = declaration
    .split(/(%s|%d|%i|%f|%j|%o|%p|%#|\$name|\$\{[^}]+\})/g)
    .map((part) => (isPlaceholder(part) ? ".+" : escapeRegExp(part)))
    .join("");
  if (!pattern) return false;
  return new RegExp(`(?:^|[\\s>./:])${pattern}$`).test(normalizedCase);
}

function itemAuthorship(expected: DeclaredTag[]): ItemResult["authorship"] {
  if (expected.length === 0) return "unknown";
  if (expected.every((declaration) => declaration.authorship === "written-here")) return "written-here";
  if (expected.some((declaration) => declaration.authorship === "unknown")) return "unknown";
  return "tag-added-here";
}

function isPlaceholder(value: string): boolean {
  return /^(?:%s|%d|%i|%f|%j|%o|%p|%#|\$name|\$\{[^}]+\})$/.test(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
