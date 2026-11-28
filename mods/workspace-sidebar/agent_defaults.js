export const HERDR_AGENT_RULES = "In Herdr, when the user asks you to open independent working chats, start those chats as interactive Herdr Core terminals so the Workspace sidebar can show them. Use hc run --bg --name with a short descriptive title, --cwd with the correct checkout, then -- followed by the chosen coding CLI and its task. Use codex --no-daemon for Codex and claude for Claude Code. This applies only when HC_TERMINAL_ID is set and the user requests separate chats. Preserve repository instructions, approvals, and worktree isolation.";

export const codexArgv = ["codex", "--no-daemon", "-c", `developer_instructions=${JSON.stringify(HERDR_AGENT_RULES)}`];
export const claudeArgv = ["claude", "--append-system-prompt", HERDR_AGENT_RULES];
