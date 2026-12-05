#!/usr/bin/env bash
# Vendored from https://github.com/thepolytheist/eli5 (scripts/check.sh at commit 479195a, 0BSD).
# CI runs it as: bash scripts/eli5-check.sh --eli5-only .
# Validate the eli5 skill repo.
#   scripts/check.sh [ROOT]            run all checks (ROOT defaults to repo root)
#   scripts/check.sh --eli5-only <dir> lint only <dir>/**/ELI5.md and <dir>'s upkeep block
# Requires: jq, awk, grep, sed, find (bash 3.2+ compatible).
set -euo pipefail

ERRORS=0
ELI5_ONLY=0
GENERATED=0

fail() { # file reason
  printf 'FAIL: %s: %s\n' "$1" "$2"
  ERRORS=$((ERRORS + 1))
}

# fm_field FILE KEY -> prints the frontmatter value (folded/literal blocks joined by spaces).
# Prints nothing if the key is absent. Exit status 0 always.
fm_field() {
  awk -v key="$2" '
    NR == 1 { sub(/\r$/, ""); if ($0 != "---") exit; next }
    { sub(/\r$/, "") }
    /^---[[:space:]]*$/ { exit }
    infield {
      if ($0 ~ /^[[:space:]]+/ || $0 ~ /^[[:space:]]*$/) {
        line = $0; sub(/^[[:space:]]+/, "", line); sub(/[[:space:]]+$/, "", line)
        if (line != "") val = (val == "" ? line : val " " line)
        next
      }
      infield = 0
    }
    {
      prefix = key ":"
      if (substr($0, 1, length(prefix)) == prefix) {
        v = substr($0, length(prefix) + 1)
        sub(/^[[:space:]]+/, "", v); sub(/[[:space:]]+$/, "", v)
        if (v ~ /^[>|][-+]?$/) { infield = 1; val = ""; found = 1; next }
        if (v ~ /^".*"$/ || v ~ /^'"'"'.*'"'"'$/) v = substr(v, 2, length(v) - 2)
        val = v; found = 1
      }
    }
    END { if (found) print val }
  ' "$1"
}

# has_frontmatter FILE: first line is --- and a closing --- exists
has_frontmatter() {
  awk 'NR==1{sub(/\r$/,""); if($0!="---") exit 1; next} /^---[[:space:]]*\r?$/{ok=1; exit} END{exit ok?0:1}' "$1"
}

# link_dest: turn "](dest "title")" match lines into bare destinations. An angle-bracket
# destination (<My Folder/x.md>) keeps its spaces; otherwise the title after whitespace is dropped.
link_dest() {
  awk '{
    sub(/^\]\(/, ""); sub(/\)$/, "")
    if (substr($0, 1, 1) == "<") { sub(/^</, ""); sub(/>.*$/, "") }
    else { sub(/[[:space:]].*$/, "") }
    print
  }'
}

# link_targets FILE -> one markdown link target per line (title and whitespace removed)
link_targets() {
  { grep -oE '\]\([^)]+\)' "$1" || true; } | link_dest
}

# eli5_link_targets FILE -> like link_targets, but ignores fenced code blocks
# (``` or ~~~ fences) and inline code spans.
eli5_link_targets() {
  awk '
    /^[[:space:]]*(```|~~~)/ { infence = !infence; next }
    infence { next }
    { gsub(/`[^`]*`/, ""); print }
  ' "$1" | { grep -oE '\]\([^)]+\)' || true; } | link_dest
}

check_manifests() {
  local root=$1 pj mj
  pj="$root/.claude-plugin/plugin.json"
  mj="$root/.claude-plugin/marketplace.json"
  local pj_ok=1 mj_ok=1
  [ -f "$pj" ] || { fail "$pj" "missing"; pj_ok=0; }
  [ -f "$mj" ] || { fail "$mj" "missing"; mj_ok=0; }
  if [ "$pj_ok" = 1 ] && ! jq -e . "$pj" >/dev/null 2>&1; then
    fail "$pj" "invalid JSON"; pj_ok=0
  fi
  if [ "$mj_ok" = 1 ] && ! jq -e . "$mj" >/dev/null 2>&1; then
    fail "$mj" "invalid JSON"; mj_ok=0
  fi

  local pname="" pver="" k v
  if [ "$pj_ok" = 1 ]; then
    for k in name version description; do
      v=$(jq -r --arg k "$k" 'if (.[$k] | type) == "string" then .[$k] else "" end' "$pj")
      if [ -z "$v" ]; then
        fail "$pj" "missing or empty \"$k\""
      fi
      [ "$k" = name ] && pname=$v
      [ "$k" = version ] && pver=$v
    done
  fi

  if [ "$mj_ok" = 1 ]; then
    for k in name owner.name; do
      v=$(jq -r --arg p "$k" '
        (try (getpath($p | split("."))) catch null) as $x
        | if ($x | type) == "string" then $x else "" end' "$mj")
      [ -n "$v" ] || fail "$mj" "missing or empty \"$k\""
    done
    if [ "$(jq -r '(.plugins | type)' "$mj")" != "array" ]; then
      fail "$mj" "\"plugins\" must be an array"
    elif [ -n "$pname" ]; then
      local count
      count=$(jq -r --arg n "$pname" '[.plugins[] | select(type == "object" and .name == $n)] | length' "$mj")
      if [ "$count" = 0 ]; then
        fail "$mj" "no plugins entry named \"$pname\" (from plugin.json)"
      else
        local mver src_ok
        mver=$(jq -r --arg n "$pname" '[.plugins[] | select(type == "object" and .name == $n)][0] | if has("version") then (.version | tostring) else "" end' "$mj")
        if [ -n "$mver" ] && [ -n "$pver" ] && [ "$mver" != "$pver" ]; then
          fail "$mj" "plugin \"$pname\" version \"$mver\" != plugin.json version \"$pver\""
        fi
        src_ok=$(jq -r --arg n "$pname" '[.plugins[] | select(type == "object" and .name == $n)][0] | .source | if ((type == "string" or type == "object") and length > 0) then "1" else "0" end' "$mj")
        if [ "$src_ok" != 1 ]; then
          fail "$mj" "plugin \"$pname\" entry must have a non-empty \"source\""
        fi
      fi
    fi
  fi
}

check_skill() {
  local skill=$1 dir folder name desc linked ref f base
  dir=$(dirname "$skill")
  folder=$(basename "$dir")

  if ! has_frontmatter "$skill"; then
    fail "$skill" "missing YAML frontmatter (must start with --- and have a closing ---)"
    return 0
  fi

  name=$(fm_field "$skill" name)
  if [ -z "$name" ]; then
    fail "$skill" "frontmatter \"name\" missing or empty"
  else
    if ! grep -Eq '^[a-z0-9]+(-[a-z0-9]+)*$' <<<"$name"; then
      fail "$skill" "name \"$name\" must match ^[a-z0-9]+(-[a-z0-9]+)*\$"
    fi
    if [ "$name" != "$folder" ]; then
      fail "$skill" "name \"$name\" does not match folder \"$folder\""
    fi
  fi

  desc=$(fm_field "$skill" description)
  if [ -z "$desc" ]; then
    fail "$skill" "frontmatter \"description\" missing or empty"
  else
    local len
    len=$(printf '%s' "$desc" | awk '{ n += length($0) } END { print n + 0 }')
    if [ "$len" -gt 1024 ]; then
      fail "$skill" "description is $len characters (max 1024)"
    fi
  fi

  # references/*.md links must exist
  linked=""
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    ref=${ref%%#*}
    ref=${ref#./}
    case "$ref" in
      references/*.md)
        linked="$linked
$ref"
        [ -f "$dir/$ref" ] || fail "$skill" "linked reference \"$ref\" does not exist"
        ;;
    esac
  done <<EOT
$(link_targets "$skill")
EOT

  # every file in references/ must be linked
  if [ -d "$dir/references" ]; then
    while IFS= read -r f; do
      [ -n "$f" ] || continue
      base=$(basename "$f")
      if ! grep -Fxq "references/$base" <<<"$linked"; then
        fail "$skill" "references/$base is not linked from SKILL.md"
      fi
    done <<EOT
$(find "$dir/references" -type f | sort)
EOT
  fi
}

check_skills() {
  local root=$1 d found=0
  for d in "$root"/skills/*/; do
    [ -d "$d" ] || continue
    found=1
    if [ -f "${d}SKILL.md" ]; then
      check_skill "${d%/}/SKILL.md"
    else
      fail "${d%/}" "missing SKILL.md"
    fi
  done
  if [ "$found" = 0 ]; then
    fail "$root/skills" "no skill folders found"
  fi
}

check_eli5_file() {
  local f=$1 first lines target path dir
  dir=$(dirname "$f")
  first=$(head -n 1 "$f" | tr -d '\r')
  case "$first" in
    '<!-- eli5:generated'*)
      GENERATED=$((GENERATED + 1))
      if ! grep -Eq '^<!-- eli5:generated commit=[0-9a-f]{7,40} -->$' <<<"$first"; then
        fail "$f" "first line must be '<!-- eli5:generated commit=<7-40 hex> -->' (got: $first)"
      fi
      ;;
    *)
      if [ "$ELI5_ONLY" = 1 ]; then
        printf 'SKIP: %s: no eli5 marker (human-written)\n' "$f"
        return 0
      fi
      fail "$f" "first line must be '<!-- eli5:generated commit=<7-40 hex> -->' (got: $first)"
      ;;
  esac
  lines=$(awk 'END { print NR }' "$f")
  if [ "$lines" -gt 120 ]; then
    fail "$f" "$lines lines (max 120)"
  fi
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    case "$target" in
      http://*|https://*|mailto:*|'#'*) continue ;;
    esac
    path=${target%%#*}
    path=${path%%\?*}
    [ -n "$path" ] || continue
    if ! [ -e "$dir/$path" ]; then
      fail "$f" "broken link \"$target\""
    fi
  done <<EOT
$(eli5_link_targets "$f")
EOT
}

check_eli5_tree() {
  local base=$1 f
  [ -d "$base" ] || { fail "$base" "directory does not exist"; return 0; }
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    check_eli5_file "$f"
  done <<EOT
$(find "$base" -mindepth 1 \( -name .git -o -name node_modules -o -name vendor -o -name dist -o -name build -o -name .venv \) -prune -o -type f -name ELI5.md -print | sort)
EOT
}

# check_upkeep DIR REQUIRED: DIR/AGENTS.md or DIR/CLAUDE.md holds exactly one
# <!-- eli5:begin --> ... <!-- eli5:end --> block. REQUIRED=1 makes a missing block a FAIL;
# otherwise it is only noted (repos generated before the block existed).
check_upkeep() {
  local dir=$1 required=$2 f state found=0 seen=0 where=""
  for f in "$dir/AGENTS.md" "$dir/CLAUDE.md"; do
    [ -f "$f" ] || continue
    # prints: ok N (N complete blocks) or bad <reason>
    state=$(awk '
      { sub(/\r$/, "") }
      $0 == "<!-- eli5:begin -->" { if (open) { print "bad nested begin"; exit } open = 1; next }
      $0 == "<!-- eli5:end -->"   { if (!open) { print "bad end without begin"; exit } open = 0; n++; next }
      END { if (open) print "bad begin without end"; else print "ok " n + 0 }
    ' "$f" | head -1)
    case "$state" in
      "ok 0") ;;
      "ok 1") found=$((found + 1)); where="$where $f" ;;
      ok*) seen=1; fail "$f" "more than one eli5 upkeep block" ;;
      bad*) seen=1; fail "$f" "malformed eli5 upkeep block: ${state#bad }" ;;
    esac
  done
  if [ "$found" -gt 1 ]; then
    fail "$dir" "eli5 upkeep block appears in more than one file:$where"
  elif [ "$found" -eq 0 ] && [ "$seen" -eq 0 ]; then
    if [ "$required" = 1 ]; then
      fail "$dir" "no eli5 upkeep block in AGENTS.md or CLAUDE.md"
    else
      printf 'NOTE: %s: no eli5 upkeep block in AGENTS.md or CLAUDE.md\n' "$dir"
    fi
  fi
}

# check_changelog ROOT: CHANGELOG.md has a "## [<version>]" section for plugin.json's version,
# so every release has notes (scripts/package.sh uses that section as the release notes).
check_changelog() {
  local root=$1 ver cl
  cl="$root/CHANGELOG.md"
  ver=$(jq -r 'if (.version | type) == "string" then .version else "" end' \
    "$root/.claude-plugin/plugin.json" 2>/dev/null || true)
  [ -n "$ver" ] || return 0 # check_manifests already reported it
  if [ ! -f "$cl" ]; then
    fail "$cl" "missing"
  elif ! awk -v h="## [$ver]" 'index($0, h) == 1 { found = 1 } END { exit !found }' "$cl"; then
    fail "$cl" "no \"## [$ver]\" section for the plugin.json version"
  fi
}

main() {
  local root d
  if [ "${1:-}" = "--eli5-only" ]; then
    [ $# -eq 2 ] || { echo "usage: $0 --eli5-only <dir>" >&2; exit 2; }
    ELI5_ONLY=1
    check_eli5_tree "$2"
    if [ "$GENERATED" -gt 0 ]; then
      check_upkeep "$2" 0
    fi
  else
    if [ -n "${1:-}" ]; then
      root=$1
    else
      root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
    fi
    check_manifests "$root"
    check_changelog "$root"
    check_skills "$root"
    if [ -d "$root/examples" ]; then
      check_eli5_tree "$root/examples"
      for d in "$root"/examples/*/; do
        [ -d "$d" ] && check_upkeep "${d%/}" 1
      done
    fi
  fi
  if [ "$ERRORS" -gt 0 ]; then
    printf '%s error(s)\n' "$ERRORS" >&2
    exit 1
  fi
  echo "OK"
}

main "$@"
