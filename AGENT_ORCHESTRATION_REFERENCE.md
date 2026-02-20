# Agent Messaging, Lifecycle, and Orchestration — Implementation Reference

Patterns and techniques observed in prior multi-agent MCP systems. Use as reference for building a similar system in Node.js.

---

## 1. Progressive Tool Disclosure

**Source:** Prior art  
**File:** `src/claude_teams/server.py`  
**Lines:** 33–35, 91, 106, 125, 129, 141, 154, 279

```python
_TAG_BOOTSTRAP = "bootstrap"
_TAG_TEAM = "team"
_TAG_TEAMMATE = "teammate"

mcp.enable(tags={_TAG_BOOTSTRAP}, only=True, components={"tool"})

@mcp.tool(tags={_TAG_BOOTSTRAP})
async def team_create(...):
    ...
    await ctx.enable_components(tags={_TAG_TEAM}, components={"tool"})

@mcp.tool(tags={_TAG_BOOTSTRAP})
async def team_delete(...):
    await ctx.disable_components(tags={_TAG_TEAM, _TAG_TEAMMATE}, components={"tool"})

@mcp.tool(name="spawn_teammate", tags={_TAG_TEAM})
async def spawn_teammate_tool(...):
    ...
    if not ls["has_teammates"]:
        ls["has_teammates"] = True
        await ctx.enable_components(tags={_TAG_TEAMMATE}, components={"tool"})
```

**Pattern:** Three tiers: `bootstrap` (team_create, team_delete, read_config, list_backends), `team` (spawn, send_message, tasks, read_inbox), `teammate` (force_kill, poll_inbox, process_shutdown_approved, health_check). At startup only bootstrap tools are visible. `team_create` enables team tools; first spawn enables teammate tools. `team_delete` disables team and teammate. FastMCP sends `ToolListChangedNotification` when visibility changes.

---

## 2. Shutdown Protocol

**Source:** Multiple prior implementations  
**Files:**  
- `src/claude_teams/models.py` (ShutdownRequest, ShutdownApproved)  
- `src/claude_teams/messaging.py` (send_shutdown_request)  
- `src/claude_teams/server.py` (send_message types, process_shutdown_approved)

**Request — `messaging.py` lines 232–259:**
```python
def send_shutdown_request(team_name, recipient, reason="", base_dir=None) -> str:
    request_id = f"shutdown-{int(time.time() * 1000)}@{recipient}"
    payload = ShutdownRequest(
        request_id=request_id,
        from_="team-lead",
        reason=reason,
        timestamp=now_iso(),
    )
    send_structured_message(team_name, "team-lead", recipient, payload)
    return request_id
```

**Response — `models.py` lines 157–176:**
```python
class ShutdownRequest(BaseModel):
    type: Literal["shutdown_request"] = "shutdown_request"
    request_id: str
    from_: str
    reason: str
    timestamp: str

class ShutdownApproved(BaseModel):
    type: Literal["shutdown_approved"] = "shutdown_approved"
    request_id: str
    from_: str
    timestamp: str
    pane_id: str
    backend_type: str
    process_handle: str = ""
```

**Cleanup — `server.py` lines 871–886:**
```python
def process_shutdown_approved(team_name: str, agent_name: str, ctx: Context) -> dict:
    if agent_name == "team-lead":
        raise ToolError("Cannot process shutdown for team-lead")
    member = _find_teammate(team_name, agent_name)
    if member.tmux_pane_id:
        kill_tmux_pane(member.tmux_pane_id)
    teams.remove_member(team_name, agent_name)
    tasks.reset_owner_tasks(team_name, agent_name)
    return {"success": True, "message": f"{agent_name} removed from team."}
```

**Pattern:** Lead sends `shutdown_request` via inbox; agent replies with `shutdown_response` (approve=true → ShutdownApproved, approve=false → plain message). Lead calls `process_shutdown_approved` after confirming in inbox. One approach kills the tmux pane; an alternative only removes from config (agent expected to exit on its own).

---

## 3. Message Types and Structured Messaging

**Source:** Prior art  
**File:** `src/claude_teams/server.py` (lines 308–371), `src/claude_teams/models.py`

**Types in `send_message` tool:**
- `message` — direct (recipient, content, summary)
- `broadcast` — to all teammates (summary)
- `shutdown_request` — ask agent to stop (recipient; content = reason)
- `shutdown_response` — reply to shutdown (sender, request_id, approve)
- `plan_approval_response` — reply to plan approval (recipient, request_id, approve)

**Structured payloads (Pydantic models):**
- `TaskAssignment` — task_id, subject, description, assigned_by, timestamp
- `ShutdownRequest` — request_id, from_, reason, timestamp
- `ShutdownApproved` — request_id, from_, timestamp, pane_id, backend_type, process_handle
- `IdleNotification` — from_, timestamp, idle_reason

**Pattern:** `send_structured_message` serializes a Pydantic model to JSON and stores it in `InboxMessage.text`. Receiver parses `text` to detect type and handle accordingly.

---

## 4. Task/Issue Model

**Source:** Prior art  
**File:** `src/claude_teams/models.py` (lines 112–124), `src/claude_teams/tasks.py`

```python
class TaskFile(BaseModel):
    id: str
    subject: str
    description: str
    active_form: str = ""
    status: Literal["pending", "in_progress", "completed", "deleted"] = "pending"
    blocks: list[str] = Field(default_factory=list)
    blocked_by: list[str] = Field(default_factory=list)
    owner: str | None = None
    metadata: dict[str, str | int | float | bool | None] | None = None
```

**Creation — `tasks.py` lines 88–133:**
```python
def create_task(team_name, subject, description, active_form="", metadata=None, base_dir=None) -> TaskFile:
    team_dir = _tasks_dir(base_dir) / team_name
    with file_lock(team_dir / ".lock"):
        task_id = next_task_id(team_name, base_dir)
        task = TaskFile(id=task_id, subject=subject, description=description, ...)
        fpath = team_dir / f"{task_id}.json"
        fpath.write_text(json.dumps(task.model_dump(by_alias=True, exclude_none=True)))
    return task
```

**Pattern:** Tasks stored as JSON files under `~/.claude/tasks/<team>/<id>.json`. IDs are auto-incrementing integers. Status transitions validated (pending → in_progress → completed; deleted removes file).

---

## 5. Task Dependency Management (blocks / blocked_by, Cycle Detection)

**Source:** Prior art  
**File:** `src/claude_teams/tasks.py` lines 30–66, 157–197, 284–313

**Cycle detection — BFS from blocker through blocked_by:**
```python
def _would_create_cycle(team_dir, from_id, to_id, pending_edges) -> bool:
    """True if making from_id blocked_by to_id creates a cycle."""
    visited, queue = set(), deque([to_id])
    while queue:
        current = queue.popleft()
        if current == from_id:
            return True
        if current in visited:
            continue
        visited.add(current)
        # Load from disk + merge pending_edges
        task = TaskFile(**json.loads((team_dir / f"{current}.json").read_text()))
        queue.extend(dep_id for dep_id in task.blocked_by if dep_id not in visited)
        queue.extend(dep_id for dep_id in pending_edges.get(current, set()) if dep_id not in visited)
    return False
```

**Bidirectional linking — `_link_dependency`:**
```python
def _link_dependency(task, task_id, dep_ids, forward_field, inverse_field, team_dir, pending_writes):
    # Add dep_ids to task.forward_field; add task_id to each dep's inverse_field
    # e.g. add_blocks: task.blocks += dep_ids; each dep.blocked_by += task_id
```

**Validation in `update_task`:** Rejects self-reference, nonexistent tasks, cycles (for both add_blocks and add_blocked_by), and starting a task while blocked by incomplete tasks.

---

## 6. Agent Identity/Naming

**Source:** Prior art  
**Files:** `src/claude_teams/spawner.py`, `src/claude_teams/teams.py`, `src/claude_teams/server.py`

**Identity format:** `{name}@{team_name}` (e.g. `worker@my-team`)

**Validation — `server.py` lines 193–200:**
```python
if not _VALID_NAME_RE.match(name):
    raise ToolError("Invalid agent name. Use only letters, numbers, hyphens, underscores.")
if len(name) > 64:
    raise ToolError("Agent name too long (max 64)")
if name == "team-lead":
    raise ToolError("Agent name 'team-lead' is reserved")
```

**Reserved:** `team-lead` is the lead agent; teammates get user-chosen names.

---

## 7. Color Assignment

**Source:** Prior art  
**File:** `src/claude_teams/models.py` (lines 19–28), `src/claude_teams/spawner.py` (lines 33–45)

```python
COLOR_PALETTE: list[str] = [
    "blue", "green", "yellow", "purple",
    "orange", "pink", "cyan", "red",
]

def assign_color(team_name: str, base_dir: Path | None = None) -> str:
    config = teams.read_config(team_name, base_dir)
    count = sum(1 for m in config.members if isinstance(m, TeammateMember))
    return COLOR_PALETTE[count % len(COLOR_PALETTE)]
```

**Pattern:** Round-robin by teammate count. Color passed to CLI via `--agent-color` and stored on `TeammateMember`; used for inbox message display (`targetColor` in routing).

---

## 8. Prompt Wrapping

**Source:** Prior art (OpenCode)  
**File:** `src/claude_teams/spawner.py` lines 16–32

```python
_OPENCODE_PROMPT_WRAPPER = """\
You are team member '{name}' on team '{team_name}'.

You have MCP tools from the claude-teams server for team coordination:
- read_inbox(team_name="{team_name}", agent_name="{name}") - Check for new messages
- send_message(team_name="{team_name}", type="message", sender="{name}", recipient="team-lead", ...)
- task_list(team_name="{team_name}") - View team tasks
...

Start by reading your inbox for instructions.

---

{prompt}"""
```

**Direct messages — `server.py` lines 361–369:**
```python
def _content_metadata(content: str, sender: str) -> str:
    return (
        f"{content}\n\n"
        f"<system_reminder>"
        f"This message was sent from {sender}. "
        f"Use your send_message tool to respond."
        f"</system_reminder>"
    )
```

**Pattern:** OpenCode: system context + tool hints + “read inbox” + user prompt. Claude: raw prompt in inbox; harness reads inbox. Direct messages wrapped with sender and reply reminder.

---

## 9. MCP Server Setup (FastMCP)

**Source:** Prior art  
**File:** `src/claude_teams/server.py` lines 83–91

```python
mcp = FastMCP(
    name="claude-teams",
    instructions=(
        "MCP server for orchestrating Claude Code agent teams. "
        "Manages team creation, teammate spawning, messaging, and task tracking."
    ),
    lifespan=app_lifespan,
)
mcp.enable(tags={_TAG_BOOTSTRAP}, only=True, components={"tool"})
```

**Pattern:** `name` and `instructions` set server metadata. No explicit version in FastMCP constructor; package version in `pyproject.toml` / `__version__`.

---

## 10. Health Check Implementation

**Source:** Prior art  
**File:** `src/claude_teams/backends/base.py` lines 441–470

```python
def health_check(self, handle: str) -> HealthStatus:
    panes = self.controller.list_panes()
    pane_exists = any(
        handle in (pane.get("id", ""), pane.get("formatted_id", ""))
        for pane in panes
    )
    if not pane_exists:
        return HealthStatus(alive=False, detail="tmux pane not found")

    output, code = self.controller._run_tmux_command(
        ["display-message", "-t", handle, "-p", "#{pane_dead}"]
    )
    if code == 0 and output.strip() == "1":
        return HealthStatus(alive=False, detail="process exited (pane retained)")

    return HealthStatus(alive=True, detail="tmux pane check")
```

**Pattern:** Checks tmux pane existence and `pane_dead`. Returns `{alive: bool, detail: string}`. Server tool delegates to backend’s `health_check(process_handle)`.

---

## 11. Inbox Message Format

**Source:** Prior art  
**File:** `src/claude_teams/models.py` (lines 126–135)

```python
class InboxMessage(BaseModel):
    model_config = ConfigDict(alias_generator=_to_camel, populate_by_name=True)

    from_: str      # alias: "from"
    text: str
    timestamp: str
    read: bool = False
    summary: str | None = None
    color: str | None = None
```

**JSON structure (camelCase):**
```json
{
  "from": "team-lead",
  "text": "{\"type\":\"task_assignment\",\"taskId\":\"1\",\"subject\":\"...\",\"assignedBy\":\"team-lead\",\"timestamp\":\"...\"}",
  "timestamp": "2026-02-06T17:18:04.701Z",
  "read": false,
  "summary": "task_assignment",
  "color": "blue"
}
```

**Storage:** Array of messages in `~/.claude/teams/<team>/inboxes/<agent>.json`.

---

## 12. File Locking for Concurrent Access

**Source:** Prior art  
**File:** `src/claude_teams/filelock.py`

```python
import fcntl
from contextlib import contextmanager

@contextmanager
def file_lock(lock_path: Path):
    lock_path.touch(exist_ok=True)
    with open(lock_path) as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
```

**Usage — `messaging.py` lines 88–106, 132–136:**
```python
lock_path = path.parent / ".lock"
with file_lock(lock_path):
    raw_list = json.loads(path.read_text())
    # ... modify ...
    path.write_text(json.dumps(serialized))
```

**Alternative:** Uses `filelock.FileLock` (third-party) instead of raw `fcntl`.

**Pattern:** Per-directory `.lock` file (e.g. `inboxes/.lock`). Exclusive lock for read-modify-write. Tasks use `tasks/<team>/.lock`.
