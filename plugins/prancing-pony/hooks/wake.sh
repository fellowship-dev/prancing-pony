[ -d "$CLAUDE_PROJECT_DIR/.pony" ] || exit 0
PONY_HOME="$CLAUDE_PROJECT_DIR/.pony"
PATH="$PATH:$HOME/.local/bin"
export PONY_HOME PATH
command -v pony > /dev/null || exit 0
exec pony hook wake
