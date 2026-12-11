[ -d "$CLAUDE_PROJECT_DIR/.pony" ] || exit 0
PONY_HOME="$CLAUDE_PROJECT_DIR/.pony"
PATH="$PATH:$HOME/.local/bin"
export PONY_HOME PATH
command -v pony > /dev/null || exit 0
version="$(pony --version 2> /dev/null)" || exit 0
version="${version#pony }"
major="${version%%.*}"
rest="${version#*.}"
minor="${rest%%.*}"
patch="${rest#*.}"
has_hook_wake_which_came_with_0_3_8() {
  [ "$major" -gt 0 ] 2> /dev/null && return 0
  [ "$major" -eq 0 ] 2> /dev/null || return 1
  [ "$minor" -gt 3 ] 2> /dev/null && return 0
  [ "$minor" -eq 3 ] 2> /dev/null && [ "$patch" -ge 8 ] 2> /dev/null
}
has_hook_wake_which_came_with_0_3_8 || exit 0
exec pony hook wake
