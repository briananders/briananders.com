interface CoverageTotals {
  coveredLinePercent: number;
  coveredLineCount: number;
  totalLineCount: number;
}

interface TestEvent {
  type: string;
  data: { summary?: { totals: CoverageTotals } };
}

/**
 * Node test reporter that prints only the repo-wide line coverage.
 *
 * It leaves out branch and function coverage because Node can't count the
 * branches and functions of files no test loads, which inflates both figures.
 *
 * @param source - Event stream from the Node test runner.
 * @returns Text chunks for the reporter's destination.
 */
module.exports = async function* coverageReporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  for await (const event of source) {
    if (event.type === 'test:coverage' && event.data.summary) {
      const { coveredLinePercent, coveredLineCount, totalLineCount } = event.data.summary.totals;
      // The leading newline ends the dot reporter's unfinished row of dots.
      yield `\nTest coverage: ${coveredLinePercent.toFixed(2)}% of lines (${coveredLineCount} of ${totalLineCount})\n`;
    }
  }
};
