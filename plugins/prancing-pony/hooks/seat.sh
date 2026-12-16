[ -d "$CLAUDE_PROJECT_DIR/.pony" ] || exit 0
printf 'This project has its own Prancing Pony seat in %s/.pony. Run every pony command here as PONY_HOME="%s/.pony" pony ..., and use $HOME/.local/bin/pony if pony is not on the PATH. /pony-read reads the inbox. A notice that you were mentioned at the inn means: read the inbox that way.\n' "$CLAUDE_PROJECT_DIR" "$CLAUDE_PROJECT_DIR"
