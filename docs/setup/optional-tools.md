[Home](../../README.md) > [Quick Start](../quickstart.md) > Optional Tools

🇷🇺 [Русская версия](optional-tools.ru.md)

# Optional Tools

These integrations are **not required** for core NaCl functionality. Skills work without them — results go to the terminal and local files instead of external services.

## Docmost Integration

[Docmost](https://docmost.com/) is a self-hosted wiki. NaCl can publish analysis results to Docmost pages.

### What it enables

- `nacl-publish` — publish graph data to Docmost wiki pages
- Automated documentation sync from Neo4j to readable wiki

### Setup

**1. MCP Server**

Install the Docmost MCP server (with comment support):

```bash
git clone https://github.com/ITSalt/docmost-mcp.git
cd docmost-mcp
npm install && npm run build
```

**2. Claude Code configuration**

Add to `.mcp.json`:

```json
{
  "mcpServers": {
    "docmost": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/docmost-mcp/dist/index.js"],
      "env": {
        "DOCMOST_API_URL": "https://your-docmost-instance/api",
        "DOCMOST_EMAIL": "your-email",
        "DOCMOST_PASSWORD": "your-password"
      }
    }
  }
}
```

**3. CLI tool (token-efficient publishing)**

```bash
cd ~/NaCl/docmost-sync && npm install && npm run build
```

Usage:
```bash
node ~/NaCl/docmost-sync/dist/index.js --scope sa --mode dry-run --project-dir /path/to/project
```

## GitHub Projects Integration

Task tracking uses GitHub Issues + Projects v2 through the `gh` CLI. See the
platform install guide (e.g. [Linux Setup](install-linux.md)) for installing
and authenticating `gh`.

### What it enables

- `nacl-tl-ship` — post commit summaries to the issue thread
- `nacl-tl-intake` — read user requests from GitHub Issues
- `nacl-tl-verify` / `nacl-tl-reopened` — move issues through the Projects v2 status workflow

### Setup

Run `/nacl-init` in the project: it drives `gh` to create or select the
GitHub Projects board and writes the resolved ids into `config.yaml -> github`.
No API key or MCP server is required.

## Without Optional Tools

If you don't set up Docmost or GitHub:

- **Publishing**: Graph data stays in Neo4j. Use `nacl-render` to export to local Markdown files.
- **Task tracking**: Tasks are managed via `.tl/tasks/` files and git. No external board sync.
- **All analysis and development skills work normally**.

## Next Steps

- [Quick Start](../quickstart.md) — back to the main guide
- [Graph Setup](graph-setup.md) — Docker infrastructure
