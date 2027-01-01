# Shared helpers, sourced by the hooks in this directory.

# Switches to the Node version in .nvmrc. Git GUIs and new shells often start
# with another version. Without nvm, whatever node is on PATH is used.
use_project_node() {
  nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [ ! -s "$nvm_script" ]; then
    return 0
  fi
  . "$nvm_script" --no-use
  if ! nvm use >/dev/null 2>&1; then
    echo "The Node version in .nvmrc isn't available. Run: nvm install" >&2
    return 1
  fi
}

# Prints the coverage line from a saved `npm run test:coverage` log.
print_coverage() {
  grep '^Test coverage:' "$1" || echo "Test coverage: unavailable"
}

# Reports coverage after a pull. Git has no pull hook, so post-merge and
# post-rewrite both call this, and it ignores local merges and rebases.
report_pull_coverage() {
  case "$GIT_REFLOG_ACTION" in
    pull*) ;;
    *) return 0 ;;
  esac
  use_project_node || return 0

  echo "Measuring test coverage..."
  coverage_log=$(mktemp)
  if ! npm run --silent test:coverage >"$coverage_log" 2>&1; then
    echo "Warning: tests fail on the pulled code. Run npm test for details."
  fi
  print_coverage "$coverage_log"
  rm -f "$coverage_log"
}
