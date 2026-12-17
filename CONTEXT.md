# ECOS Studio Context

External coding agents connect to the headless `ecos-agent mcp` server. Studio discovers the agent independently of ECC and exports client configuration through the Resource Manager ECC MCP card. See [ecos-agent](ecos-agent/README.md) for integration details.

## Language

**Dashboard Flow Status**:
The workspace-level view of the configured flow, including every configured step regardless of whether that step has started or produced artifacts.
_Avoid_: executed-step list, current-step subflow

**Project Management Flow Status**:
The current execution state of a Workspace's configured Flow, summarized for its Project Management row. Unavailable state is distinct from a Flow that has not started.
_Avoid_: last command exit status, Project registration state

**Visible Workspace**:
A Workspace whose row is currently rendered in an expanded Project list, including the current preview or search selection. Workspaces hidden by collapse, filtering, or preview limits are excluded.
_Avoid_: registered Workspace, selected Project's entire Workspace collection

**Step Subflow**:
The execution detail for the currently selected flow step, shown independently from the workspace-level flow status.
_Avoid_: complete flow, dashboard flow

**Flow Topology**:
The ordered set of steps configured for a Workspace, independent of which steps have started, completed, or produced artifacts.
_Avoid_: runtime snapshot steps, executed-step prefix

**Current Execution**:
The latest runtime operation for a Workspace whose events may contribute to recovering the visible execution state.
_Avoid_: historical operation, mixed execution events
