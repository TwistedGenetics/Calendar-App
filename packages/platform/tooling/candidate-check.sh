# Build-candidate checks (ISS-063), sourced by .github/workflows/platform-candidates.yml.
# Works with macOS's bash 3.2. Usage:
#   . packages/platform/tooling/candidate-check.sh
#   check '<name>' <command> [args...]
# Runs the command and appends one line to ${CHECKS_FILE:-checks.txt}:
#   ok|<name>|<last line of output>   or   fail|<name>|<last line of output>
# The detail is cut to 200 characters. A failing check never stops the step: the
# manifest tool (candidate-manifest.mjs part) fails the job afterwards, so every
# check is always recorded. Checks run on packaging output only, never on secrets.
check() {
  local name="$1"
  shift
  local status=ok
  local out
  out=$("$@" 2>&1) || status=fail
  out=$(printf '%s' "$out" | tail -n 1 | tr '|\r\t' '/  ' | cut -c1-200)
  name=$(printf '%s' "$name" | tr '|\n' '/ ')
  printf '%s|%s|%s\n' "$status" "$name" "$out" >> "${CHECKS_FILE:-checks.txt}"
  printf '%s: %s (%s)\n' "$status" "$name" "$out"
}
