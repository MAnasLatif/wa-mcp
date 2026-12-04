#!/usr/bin/env bash
# Opens one issue when npm has a newer whatsapp-web.js than package.json pins (#152).
#
# It reads only public data: npm's metadata and the two published packages, which it checks
# against npm's integrity hash and unpacks without running anything from them.
#
# Environment:
#   GH_TOKEN, GH_REPO  set by the workflow; gh uses them
#   DRY_RUN=1          print the issue instead of opening it
#   INSTALLED=x.y.z    pretend that package.json pins this version, to test the script
set -euo pipefail

readonly PACKAGE="whatsapp-web.js"
readonly UPSTREAM="pedroslopez/whatsapp-web.js"
readonly TRACKING_ISSUE=79
readonly SEMVER='^[0-9]+\.[0-9]+\.[0-9]+$'
readonly REGISTRY="https://registry.npmjs.org"
# The code that #79 waits for: editing and cancelling events, and an event's call link.
readonly EVENT_CODE='editScheduledEvent|sendEventEditMessage|WAWebSendEventEditMsgAction|WAWebGenerateEventCallLink'

fail() {
  echo "::error::$1" >&2
  exit 1
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

installed="${INSTALLED:-$(jq -r --arg p "$PACKAGE" '.dependencies[$p] // empty' package.json)}"
[[ "$installed" =~ $SEMVER ]] || fail "package.json does not pin $PACKAGE to an exact version."

curl -fsS --max-time 30 --retry 3 "$REGISTRY/$PACKAGE" -o "$work/meta.json" ||
  fail "npm did not answer."
latest="$(jq -r '."dist-tags".latest // empty' "$work/meta.json")"
[[ "$latest" =~ $SEMVER ]] || fail "npm gave no valid latest version."

if [[ "$(printf '%s\n%s\n' "$installed" "$latest" | sort -V | tail -n 1)" == "$installed" ]]; then
  echo "$PACKAGE $latest on npm is not newer than $installed. Nothing to do."
  exit 0
fi

title="$PACKAGE $latest is released"
if [[ "${DRY_RUN:-}" != "1" ]]; then
  # Search finds similar titles too, so compare exactly. A rerun never opens a second issue.
  existing="$(gh issue list --state all --limit 20 --search "\"$title\" in:title" --json number,title |
    jq -r --arg t "$title" '[.[] | select(.title == $t) | .number] | first // empty')"
  if [[ -n "$existing" ]]; then
    echo "Issue #$existing already covers $PACKAGE $latest."
    exit 0
  fi
fi

# Downloads a version's package, checks it against npm's hash, and unpacks it into $work/<version>.
unpack() {
  local version="$1" url integrity expected actual
  url="$(jq -r --arg v "$version" '.versions[$v].dist.tarball // empty' "$work/meta.json")"
  integrity="$(jq -r --arg v "$version" '.versions[$v].dist.integrity // empty' "$work/meta.json")"
  [[ "$url" == "$REGISTRY/$PACKAGE/-/"*.tgz ]] || fail "npm gave an unexpected address for $version."
  [[ "$integrity" == sha512-* ]] || fail "npm gave no sha512 hash for $version."
  curl -fsS --max-time 60 --retry 3 "$url" -o "$work/$version.tgz" || fail "Could not download $version."
  expected="${integrity#sha512-}"
  actual="$(openssl dgst -sha512 -binary "$work/$version.tgz" | openssl base64 -A)"
  [[ "$actual" == "$expected" ]] || fail "The package $version does not match npm's hash."
  mkdir "$work/$version"
  tar -xzf "$work/$version.tgz" -C "$work/$version" --no-same-owner
}

# The lines of a version that mention the event code, without indentation, sorted.
event_lines() {
  grep -rhE "$EVENT_CODE" "$work/$1/package/src" 2>/dev/null | sed -E 's/^[[:space:]]+//' | sort || true
}

unpack "$installed"
unpack "$latest"
event_lines "$installed" >"$work/events-installed.txt"
event_lines "$latest" >"$work/events-latest.txt"
event_count="$(grep -c . "$work/events-latest.txt" || true)"
if cmp -s "$work/events-installed.txt" "$work/events-latest.txt"; then
  events="**Unchanged.** The $event_count lines that mention it are the same as in $installed, so #79 most likely still fails. Check it once anyway, because WhatsApp Web itself may have changed."
else
  events="**Changed.** The lines that mention it differ from $installed ($event_count now). Read the changes in \`src/\` and test #79 with a real account."
fi

published="$(jq -r --arg v "$latest" '.time[$v] // empty' "$work/meta.json")"
# Only a plain date goes into the issue, never other text from npm.
[[ "$published" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$ ]] || published="an unknown date"
if gh api "repos/$UPSTREAM/releases/tags/v$latest" --silent >/dev/null 2>&1; then
  notes="https://github.com/$UPSTREAM/releases/tag/v$latest"
else
  notes="No GitHub release for v$latest yet; see https://www.npmjs.com/package/$PACKAGE/v/$latest"
fi

cat >"$work/body.md" <<EOF
## Background

whatsapp-web.js $latest was published on npm on $published. This server pins $installed. This issue was opened by the daily upstream release check (#152).

#79 waits for a release that edits and cancels events with current WhatsApp Web.

- Release notes: $notes
- Changes: https://github.com/$UPSTREAM/compare/v$installed...v$latest
- Event edit code (\`editScheduledEvent\`, \`WAWebSendEventEditMsgAction\`, \`WAWebGenerateEventCallLink\`): $events

## Current behavior

The server runs whatsapp-web.js $installed.

## Required behavior

Decide whether to move to $latest, and whether it unblocks #79.

## Scope

- Read the release notes and the changes
- Upgrade in a branch and run the full verification
- Test with a real account in its own chat

## Out of scope

- Building the event edit tool itself, which stays in #79

## Acceptance criteria

- [ ] The release notes and changes are read, and breaking changes are listed here
- [ ] \`whatsapp-web.js\` is $latest in a branch, and \`pnpm verify\` passes
- [ ] The replacements in \`pnpm-workspace.yaml\` are checked, as \`docs/ARCHITECTURE.md\` (Dependencies) asks
- [ ] Sending, reading and signing in work with a real account
- [ ] \`Message.editScheduledEvent\` is tried with a real account in its own chat, and the result is written on #79
- [ ] The method coverage list in \`docs/ARCHITECTURE.md\` matches $latest

## Technical notes

Change only the version in \`package.json\` and the lockfile. Check the advisories of the new release before merging.

## Testing

\`pnpm verify\`, then the real-account checks above on a test server.

## Dependencies

#79
EOF

if [[ "${DRY_RUN:-}" == "1" ]]; then
  echo "Title: $title"
  echo
  cat "$work/body.md"
  exit 0
fi

url="$(gh issue create --title "$title" --body-file "$work/body.md" \
  --label "type: chore" --label "area: deps" --label "status: todo")"
echo "Opened $url"
if [[ "$(gh issue view "$TRACKING_ISSUE" --json state --jq .state)" == "OPEN" ]]; then
  gh issue comment "$TRACKING_ISSUE" --body "whatsapp-web.js $latest is out. Checking it in $url."
fi
