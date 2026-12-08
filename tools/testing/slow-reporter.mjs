export default class SlowTestsReporter {
  onBegin(_config, suite) {
    this.suite = suite;
  }

  onEnd() {
    const slowest = this.suite
      .allTests()
      .map((test) => ({
        title: test.titlePath().join(" › "),
        duration: test.results.reduce(
          (sum, result) => sum + result.duration,
          0,
        ),
      }))
      .sort((left, right) => right.duration - left.duration)
      .slice(0, 10);
    console.log("\n10 slowest Playwright tests:");
    for (const [index, test] of slowest.entries()) {
      console.log(
        `${String(index + 1).padStart(2, " ")}. ${(test.duration / 1000).toFixed(2)}s ${test.title}`,
      );
    }
  }
}
