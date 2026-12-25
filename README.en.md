# OhMyDSH

OhMyDSH brings eight features to DSH.

- **Peak/valley routing** — swap the session's model seat to a per-window route inside configured hours, and to an off-peak route outside them.
- **Prompt candidates** — after a turn ends, ask the current model for a few one-click next prompts.
- **Drag to reference** — drag a sidebar session or workspace row onto the composer and it lands as a reference chip.
- **Session creation** — ask your agent to start a separate conversation with a task. Open it from the sidebar to continue.
- **Session messages** — let one conversation hand a message to another independent conversation; the receiver answers with the same tool.
- **Project directory** — point a project at a new directory and move every conversation stored under the old one with it; the old logs stay in a backup.
- **Workspace folder moves** — drag a workspace onto another tree, or choose **Move to target folder…** from its sidebar menu, confirm, and the project folder moves while DSH, Codex and Claude Code path settings and conversation records follow it.
- **Workspace status** — a sidebar workspace row shows one aggregate status dot for sessions in that workspace and its nested child workspaces; click it to open the session that needs attention most.

All settings live on one OhMyDSH page, with a switch for each feature.

↑ input recall is now built into DSH itself, so this plugin no longer takes it over and has no switch for it (see [Input history](#input-history)).

| Feature | What it does | Where | Switch |
| --- | --- | --- | --- |
| Peak/valley | Swaps the model seat per time window | Chip on the right of the composer; Settings → OhMyDSH → Peak/valley | Chip (per session) + the section's capsule switch |
| Prompt candidates | Suggests next prompts after a turn | Bar above the composer; Settings → OhMyDSH → Prompt candidates | The section's capsule switch |
| Drag to reference | Drags a sidebar row onto the composer as a reference | A hint line above the composer; Settings → OhMyDSH → Drag to reference | The section's capsule switch |
| Workspace status | Shows an aggregate status dot on a workspace row for its sessions and those of its nested child workspaces; clicking opens the session that needs attention most | After the title on sidebar workspace rows; Settings → OhMyDSH → Workspace status | The section's capsule switch |
| Session creation | Starts a user-visible conversation with an initial task | The `create_session` agent tool and the DSH sidebar | Settings → OhMyDSH → Session creation |
| Session messages | Passes a message between two independent conversations, with a reply channel | The `message_session` agent tool | Settings → OhMyDSH → Session messages |
| Project directory | Moves a project and its conversation logs to a new directory, keeping a backup | Settings → OhMyDSH → Project directory (agent side: the `relocate_workspace` tool) | The section's capsule switch |
| Workspace folder moves | Drags a workspace into another tree, or moves it to a target folder from its sidebar menu, after confirmation; updates DSH, Codex and Claude Code path settings and conversation records | Sidebar workspace row context/⋯ menu; drag between workspace rows; Settings → OhMyDSH → Workspace folder moves | The section's capsule switch |

## Install

Install the bundle into the current profile from a DSH session:

```json
{ "action": "install_bundle", "target": "/path/to/oh-my-dsh" }
```

Replace `target` with the absolute path of your checkout. The checkout includes the browser entry and needs no build at installation.

A newly installed bundle is loaded on the next DSH start; the running app cannot hot-load a new bundle row. Config and feature switches never need a restart.

## Configuration

Each feature has a section in the profile's `cordis.patch.yml`. Fields exposed in Settings are `volatile` and apply immediately.

```yaml
- id: oh-my-dsh
  name: oh-my-dsh
  config:
    peakValley:
      enabled: true
      timeZone: Asia/Shanghai
      peakWindows:
        - { start: '09:00', end: '12:00', provider: deepseek-account, model: deepseek-flash }
      offPeakRoute: { provider: deepseek-account, model: deepseek-flash }
      sessions: { <session-id>: true }
      lastToggle: { on: false, at: 0 }
    candidates:
      enabled: true
      maxSuggestions: 2
      historyMessages: 12
    sessionCreation:
      enabled: true
    sessionMessaging:
      enabled: true
    dragReference:
      enabled: true
    workspaceStatus:
      enabled: true
    workspaceMove:
      enabled: true
    workspaceTreeMove:
      enabled: true
```

| Section | Fields |
| --- | --- |
| `peakValley` | `enabled`, `timeZone`, `peakWindows[]`, `offPeakRoute`, `sessions`, `lastToggle` |
| `candidates` | `enabled`, `maxSuggestions` (1–5), `historyMessages` (1–40), `maxOutputTokens`, `timeoutMs`, `provider`, `model`, `debug` |
| `sessionCreation` | `enabled` (default `true`) |
| `sessionMessaging` | `enabled` (default `true`) |
| `dragReference` | `enabled` (default `true`). Dropping a row on the composer inserts a reference; sidebar rows stay draggable for reordering when it is off. |
| `workspaceStatus` | `enabled` (default `true`). Shows the aggregate status dot on sidebar workspace rows; turning it off leaves conversations and sidebar grouping unchanged. |
| `workspaceMove` | `enabled` (default `true`). Moving a project has no tunables: the target must exist, a project with a conversation running a turn is refused, and old logs always go to a backup. Conversations that are only loaded but idle do not block the move, but their write handles still point at the old directory, so restart DSH before using them again. |
| `workspaceTreeMove` | `enabled` (default `true`). Turning it off hides **Move to target folder…** from the workspace menu and leaves cross-tree drags to DSH, which still does native same-parent workspace reordering. The target parent must exist and the complete target path must not exist; DSH conversations running a turn and running third-party harnesses refuse the move; none of those checks are configurable. Its switch is independent of `workspaceMove`. |

## Starting a separate conversation

Ask “Open a new conversation called Documentation review and have it check the README installation steps.” The new conversation starts in the current project with its own history. Its first message identifies the sending agent. You can continue either conversation independently.

In a grouped sidebar, look under the destination workspace. **Last updated** shows pinned conversations first and orders ordinary conversations by creation time or the most recent user prompt. The workspaces keep their saved order. To see recent conversations across projects, choose **In one list** and **Last updated** in the sidebar view options. In **Manual** order, background creations follow the conversations you have already arranged.

The `create_session` tool takes a required `prompt` and an optional `title` and `workspace`. The title defaults to the opening words of the prompt. The conversation inherits the current directory, model, agent preset and permissions. When the user names another registered project, the tool accepts its exact name, path or ID and starts at that project's root. Moving write access outside the current sandbox requires DSH approval.

Creation requires an ordinary conversation and a turn initiated by its user. Subagents, plan mode and guest turns cannot start a conversation. The result includes the title, `sessionId` and whether the initial task was submitted (`started`). Turning the feature off stops new creations.

## Messaging another conversation

In conversation A, say "Ask the Documentation review conversation whether the README install steps are updated." A's agent calls `message_session` to deliver that sentence to the other conversation. The receiver gets an ordinary message marked as coming from A (not from the user), can act on it, and can answer. The answer goes back through `message_session` as well.

The tool takes a required `session` and `message`. `session` accepts a conversation ID or its **exact title**; when several conversations share the title the tool lists the candidates with their IDs, so pass one of them. The target must be an ordinary conversation — subagents still use DSH's own `send_message`, and an archived conversation has to be unarchived in the sidebar first.

Only a turn started by the conversation's own user can open a message. After an incoming relay, even mid-turn, the agent may only reply to the latest sender until the user speaks again. A relay chain stops after 8 hops: past that the tool refuses and asks you to continue in the target conversation, so two conversations cannot burn model quota on each other forever. One turn can send up to 4 messages. Failed deliveries release their slots. Retry excess messages in a later turn. Plan mode, guest turns and subagent sessions cannot use the tool.

The message lands in the receiver's inbox immediately: an idle conversation starts a turn, and a running one reads it at its next step boundary, so a conversation parked in `wait_agent` wakes up at once instead of waiting for its current turn to finish. This matches the built-in `session_send_message`; the tradeoff is that the message can arrive mid-turn. The result is `{ sessionId, title, messageId }`; `messageId` only means the inbox accepted the message, not that it has been processed or persisted yet.

## Moving a project to another directory

Settings → OhMyDSH → Project directory lists every project with its directory, how many conversations it holds, and how many are open right now. Pick one, type the new directory (or use **Choose…**) and confirm:

1. Rewritten logs are written under `<sessions root>/<project key of the new path>/`. Only the header frame is recompressed; event frames are copied byte for byte, so history content is never rewritten.
2. The old project directory is moved into `~/.dsh/backups/workspace-move/<timestamp>/`.
3. The project record's `path` is updated. Conversation ids, title, order and archive state are untouched.

Rules and limits:

- A project with a conversation running a turn cannot be moved — the move would interrupt the log it is writing. Wait for that turn to finish. "Running" counts only turns in progress: conversations that are merely loaded and idle (for example woken up once by a scheduled task that finished long ago) no longer block the move — otherwise such a project could never move. Their write handles still point at the old path though, so restart DSH after the move before continuing those conversations, or their log cannot be written.
- Only DSH's records move; the project folder on disk stays where it is. The new directory must already exist, must not already belong to another project, and must differ from the current one.
- Restart DSH afterwards to rebuild the index. The plugin realigns the in-memory index as far as it can; `reindexed: false` in the result means a restart is required.
- A failed move rolls back: new logs are removed, the backup is moved back, the record is untouched. If another program edits a file during recovery, the plugin preserves the external edit and reports the conflict. A successful move keeps the backup so the originals remain recoverable.

## Moving a workspace folder

- **Move to target folder**: choose **Move to target folder…** from a sidebar workspace row's context/⋯ menu. The dialog has separate fields for the target parent folder and the folder name: editing only the name renames it, while choosing another parent moves it; **Browse…** picks a parent folder. **Check and continue** opens a read-only preview, and only confirming moves anything. The parent must exist, and the complete target path must not exist yet.
- **Drag to another tree**: drag a workspace row onto a workspace row **under another parent** (for example a nested workspace onto a root workspace, or into another workspace's nested tree). A hint says “Release to migrate …”; releasing opens a read-only preview, and only confirming writes anything. Dragging among siblings keeps DSH's native reorder and never opens the migration dialog.
- The drag destination is `<target workspace directory>/<source directory name>`; the menu entry uses the complete path you typed. The actual project folder moves in one `rename`. Registered descendant workspaces move with it by path prefix, and deeper project directories inside the source subtree that have no workspace of their own move too. The target must not be inside the source, must not hold a same-named project, and must not belong to another registered workspace; a destination on another filesystem is refused (put the folder on the destination disk first).
- The preview lists the new path, every affected workspace and conversation count, and how many records DSH, Codex and Claude Code will update. A DSH conversation running a turn in the source subtree refuses the move (loaded-but-idle ones do not, but the result still asks for a restart). The plugin checks Codex, Claude Code, OpenCode, Aider, Gemini CLI and Goose processes whose working directory is inside the source tree; if any are using it, it names them with PIDs and asks you to close them and **Check again**. If the process list cannot be read, the dialog says so instead of claiming success.
- Confirmation updates DSH's workspace records, conversation log headers and in-memory indexes through the same core and backups as Project directory. For Codex it rewrites `config.toml` header keys, `.codex-global-state.json` and its SQLite copy, `threads.cwd`, `project_roots.path` and rollout JSONL in the highest `state_N.sqlite`; for Claude Code it updates `~/.claude.json`, the encoded `~/.claude/projects/` directories, `sessions-index.json`, JSONL and `history.jsonl`. Only path fields and path keys change, never prompts, command text or output. A path already registered for another project in Codex or Claude Code is reported as `harness-conflict`; other harnesses are only detected, their path settings are not rewritten.
- Any failure rolls back in this order: the project folder moves back, DSH records are restored from backup without removing sessions already in the destination, and external files roll back through the file transaction in reverse (including renamed Claude project directories and the SQLite undo). If another program edits a file during recovery, the plugin preserves the external edit and reports the conflict. A successful move keeps the backup under `~/.dsh/backups/workspace-move/<same timestamp>/`: DSH's old project directory keeps its project-key name, external originals are under `harness-files/files/`, and deeper-project backups are under `<timestamp>-extra/`. Restart DSH to rebuild the index; whenever deeper projects moved, `reindexed` is `false` because those sessions have no workspace record to reindex in place, so a restart is required. Reopen Codex and Claude Code to make them read the new paths.
- This moves the real project folder. Project directory under Settings only rewrites DSH records and leaves the folder where it is; the two entries serve different jobs.

## Dragging a session or workspace into a message

Drag a session row or a workspace row from the sidebar onto the composer. While the pointer is over the composer area a hint line above it says what will land, and releasing inserts a reference chip:

- A **session reference** uses DSH's own reference syntax, so the agent reads a snapshot of that conversation's recent turns.
- A **workspace reference** is a directory reference annotated with the workspace name and id.

Releasing counts when the drag last stopped over the composer, even if the browser never delivered the `drop` event; pressing Esc to cancel inserts nothing. Because a workspace or session row stays a reference target from the moment the drag starts, the hint line always names the row you are holding. The chip goes in at the caret (or at the end of the selection, which is left untouched), and copying the draft yields the reference text. Which row you dragged is decided when the drag starts; if the draft changed before you released, the plugin asks you to drag again instead of guessing. Referencing the current conversation is refused, a message may carry at most three session references, and a composer that is busy sending refuses drops until the turn is accepted.

## Workspace status

Each sidebar workspace row gets a status dot after its title, using the same states and colours as a session row: an amber warning when a session waits for you (approval, plan review or an answer), a spinner while work is running (including running subagents), red when an unread completion failed, and green for an unread completion.

- The dot combines the workspace's own sessions with sessions in every descendant workspace nested by directory path, whether the sidebar is grouped by workspace or shown as a workspace tree. Sessions outside every workspace have no workspace row to show them on.
- A row shows one dot, chosen by priority: waiting for you, then failed, then running, then unread completion. Hover to see how many sessions are in each state and which session a click will open. When several sessions share the highest-priority state, the most recently updated one is opened.
- Clicking the dot opens that session and does not expand or fold the workspace row. Blank New Session rows, archived sessions and hidden subagent or side conversations are left out (running subagents already make their parent session run).
- The dot follows changes to workspaces, sessions, session status, the interface language and the feature switch. Turning the feature off or removing a workspace row also removes the node the plugin injected.

The host offers no client slot on a workspace row, so the plugin appends this node to the host's row DOM, keyed by `data-row-key="workspace:<id>"`. It only appears where a workspace row is rendered: the sidebar must be open and the grouping must include workspace rows. A minimal profile without the session-status or workspace services simply shows no dot.

## Migrating from the three plugins

Back up both profile files. Run `python3 tools/migrate-profile.py <profile-directory> --dry-run` to validate a legacy profile without writing. Remove `--dry-run` to use a link to this checkout and default candidate settings. For custom candidate settings, migrate manually. Replace the `peak-valley-model` row with `oh-my-dsh`, move its `config` under `peakValley:` without the obsolete `enabled` and `timeline` keys, move the candidates config under `candidates:`, then drop the three old packages from `dsh.profile.bundles` and the profile's `dependencies`. Restart DSH. DSH now handles input history itself; the plugin has no `history` section, and a leftover old `history` config is ignored.

Keep `lastToggle`: it records whether the last manual action was "on" or "off" and decides what a new session inherits.

## Behavior notes

- **Peak/valley** ships with both windows pointing at the same route as off-peak, so a fresh install switches nothing until you edit the two windows into your second route. It is per session and off by default; `lastToggle` only seeds newly created sessions. Routes are applied by rewriting the session's model seat (`agent.model.select`), never by intercepting requests, and changing it here never rewrites the global default model. A manual model or reasoning effort change turns off routing for that session alone. Clearing overrides resets the inheritance start time while preserving the choice for future sessions. Alignment runs on mount, every 15s, at turn end and on switch change — never mid-turn. Subagent sessions are skipped.
- **Candidates** only generate when the session sits on a finished turn, deduped by log length; Tab is consumed inside the composer card only, and nothing is written to the session log.
- **Session messages** are a plugin-owned channel: DSH's `send_message` is scoped to one subagent tree, every ordinary conversation is its own tree, and no host setting widens it. Delivery therefore uses the host's own session entry point, while authorization and the hop cap are the plugin's responsibility; the sender is attributed through `source` (`agent-message` / `relay` / `senderSessionId`) and the text matches the host tool's two-block format.
- **Project directory** is an offline operation: it cannot move a project while any of its conversations is running a turn, it never moves the folder on disk, and the sidebar index rebuilds on the next DSH start.
- **Workspace folder moves** move the real project folder. The drag entry only applies when the destination has a different owning parent: DSH treats all root workspaces without a registered parent as siblings of one implicit parent, so root-to-root dragging remains native reordering and does not open the dialog. Use **Move to target folder…** from the sidebar menu to rename or move a root workspace. Automatic path rewriting currently covers DSH, Codex and Claude Code; other harnesses are only checked for a running process. A failed move rolls back and the backup stays under `~/.dsh/backups/workspace-move/<timestamp>/`.
- **Workspace status** is a client-side feature that fills the gap where DSH has no workspace-row slot. If DSH changes that row's DOM structure, the dot may break until the plugin is updated.
- **Drag to reference** only inserts inside the composer area: over the conversation body the hint line just says to drop the row into the composer, and over the settings page or the sidebar nothing happens at all. When the Host registers no reference source, or the row's record has left the list, the hint line says so and the drop inserts nothing. Which rows are draggable is DSH's call: even a row without reorder access can supply a session drag. The plugin checks the source again on release. It is a client-side feature that relies on the host's `@` reference source, so a profile without that source leaves it inert. Its reference cap only counts session chips already in the draft; typed `@[…](dsh-session:…)` text is not counted and DSH still refuses more than three.

### Input history

Input history is provided by DSH's own composer (`recallHistory`): ↑ recalls what you sent in this session when the draft is empty, and DSH's handler runs before plugin observers. The plugin's old key handler could never win, so it has been removed together with its `history` config and setting; any leftover `history` fields are ignored. Prompt candidates remain a read-only observer that makes one model call per finished turn and can be switched off on the OhMyDSH page.

## Development

See [architecture and module boundaries](docs/development.md#架构约束与改动落点) and [verification](docs/development.md#验证与门禁).

```bash
npm install
npm run build   # Regenerate client.js after editing browser sources or shared contracts
npm test
npm run check
python3 -B test/test_migrate_profile.py
```

Edit browser sources under `client/src/` and commit the generated `client.js` alongside them. The runtime connects feature views to scoped data access and shared controls. The host entry `index.js` connects modules in `lib/`. Directory and folder moves share `lib/base/workspace/` for workspace records, indexing, locking and rollback. The directory move also exposes `relocate_workspace`. `lib/workspace-tree-move/` holds workspace folder moves: target validation for the menu and drag entries, Codex / Claude Code path adapters, running-harness detection, file transactions and host orchestration. `lib/session-messaging/` registers `message_session`: target resolution, the per-turn authorization projection, delivery with a reply channel, and the relay caps. `lib/workspace-status/config.js` is the switch for the client-side workspace status dot. Tests cover pure routing helpers, the host logic with fakes and temporary directories, and the real client components under jsdom.

## License

MIT.
