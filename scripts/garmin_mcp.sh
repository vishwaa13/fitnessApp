#!/bin/sh
# Start the Garmin MCP server for a Claude Code session (registered in .mcp.json).
# Saves the login the dashboard last published, then hands over to the server.
# Only the server may write to stdout: it carries the MCP messages.
export PATH="$HOME/.local/bin:$PATH"
here=$(cd "$(dirname "$0")" && pwd)

# If this fails, the server still starts and its log says what to fix.
uv run -q --no-project --python 3.12 --with cryptography==50.0.2 \
  python "$here/garmin_session.py" fetch >&2

exec uvx -q --python 3.12 \
  --from git+https://github.com/Taxuspt/garmin_mcp@2143a4fc2a72cc3185fe6935ca96c7d37fc30298 garmin-mcp
