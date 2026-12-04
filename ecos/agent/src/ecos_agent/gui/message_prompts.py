"""Messages for the deterministic ECOS Agent GUI wizard."""

import json
import re
from typing import Any

from ecos_agent.workspace.contracts import (
    CTS_MAX_FANOUT_MAX,
    CTS_MAX_FANOUT_MIN,
    GUI_WORKSPACE_FLOW_STEPS,
)

# Choice option values cannot be empty through the desktop bridge validator.
# Handlers map this sentinel back to an empty free-text answer.
EMPTY_CHOICE_VALUE = "__empty__"


def language_for_text(value: str) -> str:
    return "zh" if re.search(r"[\u4e00-\u9fff]", value) else "en"


def resolve_emptyable_answer(message: str) -> str:
    stripped = message.strip()
    return "" if stripped in {"", EMPTY_CHOICE_VALUE} else message.strip()


def welcome_message(
    *,
    mode: str = "home",
    workspace: str = "",
    project: str = "",
) -> str:
    if mode == "workspace":
        parts: list[str] = []
        if project:
            parts.append(f"Project: {project}")
        elif workspace:
            parts.append("Project: (standalone — no project.json parent)")
        if workspace:
            parts.append(f"Workspace: {workspace}")
        location = f" {' · '.join(parts)}." if parts else ""
        if project:
            capabilities = (
                "update parameters, rerun a completed stage in an isolated workspace, "
                "continue an unfinished flow in place, or create another workspace in this project"
            )
        else:
            capabilities = (
                "update parameters, rerun a completed stage in an isolated workspace, "
                "or continue an unfinished flow in place"
            )
        return (
            "ECOS Agent is bound to the open workspace."
            f"{location}\n\n"
            f"It can {capabilities}."
        )
    return (
        "ECOS Agent helps you understand, run, and improve physical-design flows. "
        "Ask in natural language about IC/EDA concepts, ECOS Studio, or your current design; "
        "use controlled, reviewable actions to run RTL-to-GDS, rerun stages, update parameters, "
        "and optimize PPA."
    )


def operation_prompt(language: str) -> str:
    return _prompt(language, "请在下方选择操作。", "Choose an operation below.")


def home_ready_prompt(language: str) -> str:
    return _prompt(
        language,
        "可以直接提问，也可以从下方选择一项操作。",
        "Ask a question, or choose an action below.",
    )


def optimization_workspace_prompt(language: str) -> str:
    return _prompt(
        language,
        "请输入已完成至 Harden 的 baseline workspace 绝对路径。优化将在隔离候选 workspace 中执行。",
        "Enter the absolute path of a baseline workspace completed through Harden. Optimization runs in isolated candidate workspaces.",
    )


def optimization_objective_prompt(language: str) -> str:
    return _prompt(
        language,
        "请用自然语言描述优化目标，例如：降低布线线长，同时保持 DRC 和时序不退化。",
        "Describe the optimization goal in natural language, for example: reduce routed wirelength while preserving DRC and timing.",
    )


def optimization_objective_summary_message(
    language: str,
    *,
    primary_metric: str,
    preserve_metrics: tuple[str, ...],
    signoff_gates: tuple[str, ...],
    rationale_summary: str,
    objective_sha256: str,
    geometry_mode: str = "fixed",
    advanced_parameters_enabled: bool = True,
) -> str:
    preserve = ", ".join(preserve_metrics) if preserve_metrics else "(none)"
    gates = ", ".join(signoff_gates) if signoff_gates else "(fixed by ECOS)"
    return _prompt(
        language,
        "已将目标规范化并冻结：\n"
        f"- 目标理解：{rationale_summary}\n"
        f"- 主指标：{primary_metric}\n"
        "- 参数层：主要物理参数、策略开关、收敛参数\n"
        f"- 外形：{'固定（禁用两个 Floorplan 参数）' if geometry_mode == 'fixed' else '可变（允许 Floorplan 参数）'}\n"
        f"- 高级参数 density_weight：{'启用' if advanced_parameters_enabled else '禁用'}\n"
        f"- 保持指标：{preserve}\n"
        f"- 固定 signoff gates：{gates}\n"
        f"- objective_sha：{objective_sha256}",
        "Normalized and frozen objective:\n"
        f"- Interpretation: {rationale_summary}\n"
        f"- Primary metric: {primary_metric}\n"
        "- Parameter layers: physical, strategy, convergence\n"
        f"- Geometry: {geometry_mode} (Floorplan knobs {'disabled' if geometry_mode == 'fixed' else 'allowed'})\n"
        f"- Advanced density_weight: {'enabled' if advanced_parameters_enabled else 'disabled'}\n"
        f"- Preserve metrics: {preserve}\n"
        f"- Fixed signoff gates: {gates}\n"
        f"- objective_sha: {objective_sha256}",
    )


def unmatched_operation_prompt(language: str) -> str:
    return _prompt(
        language,
        "未能识别为可执行操作。请点击下方选项，或说明要创建 Workspace、重跑、改参数等明确意图。",
        "That does not match an available operation. Use an option below, or clearly say you want to create a Workspace, rerun, or update parameters.",
    )


def project_mode_prompt(language: str) -> str:
    return _prompt(
        language,
        "请选择使用已有 Project，或新建 Project。",
        "Choose whether to use an existing Project or create a new Project.",
    )


def project_root_prompt(language: str, *, creating: bool = False) -> str:
    if creating:
        return _prompt(
            language,
            "请输入新 Project 的根目录（已存在的目录；将在此创建 project.json）。",
            "Enter the new Project Root — an existing directory where project.json will be created.",
        )
    return _prompt(
        language,
        "请输入已有 Project 的根目录（该目录下应有 project.json）。",
        "Enter an existing Project Root — a directory that already contains project.json.",
    )


def workspace_name_prompt(language: str, recommendation: str = "") -> str:
    if recommendation:
        return _prompt(
            language,
            "Workspace 名称是什么？这将是 Project 下的子目录名，例如 ws_0001。可点击使用下方推荐，或输入其他名称。",
            "What is the Workspace Name? This becomes the subdirectory under the Project, for example ws_0001. Use the suggestion below, or enter another name.",
        )
    return _prompt(
        language,
        "Workspace 名称是什么？这将是 Project 下的子目录名，例如 ws_0001。",
        "What is the Workspace Name? This becomes the subdirectory under the Project, for example ws_0001.",
    )


def design_name_prompt(language: str, recommendation: str = "") -> str:
    if recommendation:
        return _prompt(
            language,
            "设计名（Design Name）是什么？例如：gcd。这是设计标识，不必等于 Workspace 目录名。可点击使用下方推荐，或输入其他名称。",
            "What is the Design Name? For example: gcd. This is the design id, not necessarily the Workspace directory name. Use the suggestion below, or enter another name.",
        )
    return _prompt(
        language,
        "设计名（Design Name）是什么？例如：gcd。这是设计标识，不必等于 Workspace 目录名。",
        "What is the Design Name? For example: gcd. This is the design id, not necessarily the Workspace directory name.",
    )


def flow_end_prompt(language: str) -> str:
    return _prompt(
        language,
        "Flow 始终从 Synthesis 开始，并在所选阶段完成后停止。例如，选择 place 仅从 Synthesis 执行至 place；选择“执行全部步骤”则运行至 Harden。",
        "The flow always starts at Synthesis and stops after the selected stage. For example, choosing place runs Synthesis through place only; Run all steps continues through Harden.",
    )


def flow_end_choice(language: str, prompt_id: str) -> dict[str, Any]:
    labeled_values = (
        (_prompt(language, "执行全部步骤", "Run all steps"), "0"),
        *(
            (step, str(index))
            for index, step in enumerate(GUI_WORKSPACE_FLOW_STEPS, 1)
        ),
    )
    return _choice(
        prompt_id,
        _prompt(language, "选择终止阶段", "Choose the end step"),
        (),
        variant="list",
        labeled_values=labeled_values,
    )


def rtl_prompt(language: str, recommendation: str = "") -> str:
    if recommendation:
        return _prompt(
            language,
            "RTL 文件路径是什么？可点击使用下方推荐路径，或输入其他本地路径。",
            "What is the RTL file path? Use the recommended path below, or enter another local path.",
        )
    return _prompt(
        language,
        "RTL 文件路径是什么？请输入本地 .v / .sv 文件路径。",
        "What is the RTL file path? Enter a local .v / .sv file path.",
    )


def optional_file_prompt(language: str, label: str, extension: str, recommendation: str = "") -> str:
    if recommendation:
        return _prompt(
            language,
            f"可选 {label} 路径：点击下方使用推荐或跳过，也可输入后缀为 {extension} 的路径。",
            f"Optional {label} path: use the recommendation below, skip, or enter a path with suffix {extension}.",
        )
    return _prompt(
        language,
        f"可选 {label} 路径：点击下方跳过，也可输入后缀为 {extension} 的路径。",
        f"Optional {label} path: skip below, or enter a path with suffix {extension}.",
    )


def pdk_prompt(language: str, recommendation: str = "") -> str:
    if not recommendation:
        return _prompt(
            language,
            "PDK 路径是什么？请从下方选项中选择，或输入一个已存在的 PDK 目录。",
            "What is the PDK path? Choose an option below, or enter an existing PDK directory.",
        )
    return _prompt(
        language,
        "PDK 路径是什么？请从下方选项中选择（含推荐路径），或输入其他已存在的 PDK 目录。",
        "What is the PDK path? Choose an option below (including the recommended path), or enter another existing PDK directory.",
    )


def mpc_prompt(language: str) -> str:
    return _prompt(
        language,
        "是否使用当前 Project 已选择的 SoC-MPC 模板？请选择使用或不使用。",
        "Use the SoC-MPC template selected for this Project? Choose whether to use it.",
    )


def default_value_prompt(language: str, label: str, value: object) -> str:
    return _prompt(
        language,
        f"{label} 是什么？可点击使用下方默认值，或输入其他值。",
        f"What is {label}? Use the default below, or enter another value.",
    )


def number_prompt(language: str, label: str, value: object, lower: float, upper: float) -> str:
    return _prompt(
        language,
        f"{label} 是什么？范围 {lower:g}-{upper:g}；可点击使用下方默认值，或输入其他数值。",
        f"What is {label}? Range {lower:g}-{upper:g}; use the default below, or enter another value.",
    )


def max_fanout_prompt(language: str) -> str:
    return _prompt(
        language,
        f"Max Fanout 是什么？请输入 {CTS_MAX_FANOUT_MIN} 到 {CTS_MAX_FANOUT_MAX} 之间的整数，或使用下方默认值。",
        f"What is Max Fanout? Enter an integer from {CTS_MAX_FANOUT_MIN} to "
        f"{CTS_MAX_FANOUT_MAX}, or use the default below.",
    )


def invalid_choice(language: str) -> str:
    return _prompt(
        language,
        "请从下方选项中选择，或按提示输入有效内容。",
        "Choose one of the options below, or enter a valid value as prompted.",
    )


def invalid_value(language: str, label: str, rule: str) -> str:
    return _prompt(language, f"{label} 无效：{rule}", f"Invalid {label}: {rule}")


def cancellation_message(language: str) -> str:
    return _prompt(language, "已取消；未创建 workspace，也未执行 ECC。", "Cancelled; no workspace was created and ECC was not executed.")


def workspace_confirmation_prompt(language: str) -> str:
    return _prompt(
        language,
        "请审核 Spec：点击确认以创建 workspace 并执行流程，点击取消则返回；也可输入文本修正 Spec。",
        "Review the specification: confirm to create the workspace and run the flow, cancel to return, or enter text to correct the spec.",
    )


def workspace_execution_started(language: str) -> str:
    return _prompt(
        language,
        "已确认冻结合同；GUI 将创建 workspace 并通过固定 ECOS RPC 执行流程。",
        "The frozen contract is confirmed. The GUI will create the workspace and execute the flow through fixed ECOS RPC.",
    )


def workspace_creation_failed(language: str, error: str) -> str:
    return _prompt(
        language,
        f"Workspace 创建失败：{error}。请修正相关 Spec 后，再次点击确认。",
        f"Workspace creation failed: {error}. Correct the affected specification, then confirm again.",
    )


def contract_ready_message(language: str) -> str:
    return _prompt(
        language,
        "已解析执行合同；确认前不会运行 ECC。",
        "Execution contract resolved; ECC will not run until confirmation.",
    )


def rerun_design_prompt(language: str) -> str:
    return _prompt(
        language,
        "请输入需要重跑的 design name，例如 gcd：",
        "Enter the design name to rerun, for example, gcd:",
    )


def rerun_workspace_prompt(language: str, default_path: str | None) -> str:
    if default_path:
        return _prompt(
            language,
            "重跑源 workspace 路径是什么？可点击使用下方当前 GUI workspace，或输入其他已有路径。",
            "What is the source workspace path? Use the current GUI workspace below, or enter another existing path.",
        )
    return _prompt(
        language,
        "请输入已有的重跑源 workspace 路径。",
        "Enter an existing source workspace path for rerun.",
    )


def workspace_parameter_request_prompt(language: str) -> str:
    return _prompt(
        language,
        "请描述要保存到当前 workspace 的参数修改，例如降低 density 或关闭 routability optimization。",
        "Describe the parameter change to save in the current workspace, for example lower density or disable routability optimization.",
    )


def rerun_stage_prompt(language: str, stages: tuple[str, ...]) -> str:
    return _prompt(
        language,
        (
            "请选择重跑的起始阶段：这一阶及之后会在隔离 workspace 中重算；"
            "之前的阶段会沿用源 workspace 的结果，不会从 Synthesis 重新跑起。"
        ),
        (
            "Choose the start stage for rerun: that stage and later ones will be "
            "recomputed in an isolated workspace. Earlier stages keep the source "
            "workspace results — this does not restart from Synthesis."
        ),
    )


def rerun_parameter_prompt(
    language: str, parameter_values: tuple[tuple[str, object], ...]
) -> str:
    if not parameter_values:
        return _prompt(
            language,
            "该阶段当前没有可配置的重跑参数；将保持现有配置继续。",
            "This stage has no tunable rerun parameters; the current configuration will be kept.",
        )
    title = "该阶段可修改的参数：" if language == "zh" else "Parameters available for this stage:"
    prompt = (
        "请输入要修改的参数和数值。"
        if language == "zh"
        else "Describe the parameter change and value."
    )
    rows = (
        ["| 参数名 | 当前值 |", "| --- | --- |"]
        if language == "zh"
        else ["| Parameter | Current value |", "| --- | --- |"]
    )
    rows.extend(
        f"| {knob_id} | {_parameter_value(value)} |" for knob_id, value in parameter_values
    )
    return "\n".join([title, *rows, prompt])


def rerun_no_parameters_prompt(language: str, flow_end: str) -> str:
    return _prompt(
        language,
        (
            "该阶段当前没有可配置的重跑参数，将保持现有配置。"
            f"请选择：只重跑该阶段后停止，或从该阶段继续跑到标准流程终点（{flow_end}）。"
        ),
        (
            "This stage has no tunable rerun parameters; the current configuration will be kept. "
            f"Choose: stop after this stage, or continue from it through the standard flow end ({flow_end})."
        ),
    )


def rerun_scope_prompt(language: str, flow_end: str) -> str:
    return _prompt(
        language,
        (
            "请选择执行范围：只重跑所选阶段后停止，"
            f"或从所选阶段继续跑到标准流程终点（{flow_end}），而不是源 workspace 原先规划的终点。"
        ),
        (
            "Choose the execution scope: stop after the selected stage, "
            f"or continue from it through the standard flow end ({flow_end}) — "
            "not the source workspace's original planned end."
        ),
    )


def source_run_prompt(language: str, run_ids: tuple[str, ...]) -> str:
    return _prompt(
        language,
        (
            "请确认重跑的源 workspace（将复制到隔离目录，不会覆盖源目录）。"
            "可使用当前路径，或输入其他已有 workspace。"
        ),
        (
            "Confirm the source workspace for rerun (it will be copied into an "
            "isolated directory; the source is not overwritten). Use the current "
            "path, or enter another existing workspace."
        ),
    )


def confirmation_menu(language: str) -> str:
    return _prompt(
        language,
        "请选择确认并开始运行，或取消。",
        "Choose Confirm and start, or cancel.",
    )


def workspace_continue_prompt(language: str, workspace: str) -> str:
    return _prompt(
        language,
        f"确认在当前 workspace 继续未完成的 flow？\n{workspace}\n\n请选择确认并开始运行，或取消。",
        f"Continue the unfinished flow in the current workspace?\n{workspace}\n\nChoose Confirm and start, or cancel.",
    )


def workspace_continue_title(language: str) -> str:
    return _prompt(language, "继续未完成的 flow", "Continue unfinished flow")


def workspace_signoff_inspection_prompt(language: str) -> str:
    return _prompt(
        language,
        "Flow 已完成 Harden，正在检查 signoff checklist。",
        "Harden completed. Checking the signoff checklist.",
    )


def workspace_signoff_confirmation_prompt(language: str, status: str) -> str:
    attention = status == "attention"
    return _prompt(
        language,
        "Signoff checklist 未发现 blocked 项，但存在 attention 项。是否导出 signoff 包？"
        if attention
        else "Signoff checklist 未发现 blocked 项。是否导出 signoff 包？",
        "The signoff checklist has no blocked items, but it has attention items. Export the signoff package?"
        if attention
        else "The signoff checklist has no blocked items. Export the signoff package?",
    )


def _choice(
    prompt_id: str,
    title: str,
    labels: tuple[str, ...],
    *,
    variant: str,
    allow_free_text: bool = False,
    labeled_values: tuple[tuple[str, str], ...] = (),
) -> dict[str, Any]:
    options = (
        [
            {"id": f"{prompt_id}-{index}", "label": label, "value": value}
            for index, (label, value) in enumerate(labeled_values, 1)
        ]
        if labeled_values
        else [
            {"id": f"{prompt_id}-{index}", "label": label, "value": str(index)}
            for index, label in enumerate(labels, 1)
        ]
    )
    return {
        "promptId": prompt_id,
        "title": title,
        "options": options,
        "allowFreeText": allow_free_text,
        "variant": variant,
    }


def _prompt(language: str, chinese: str, english: str) -> str:
    return chinese if language == "zh" else english


def _parameter_value(value: object) -> str:
    if isinstance(value, str):
        return value.replace("|", "\\|")
    return json.dumps(value, ensure_ascii=True).replace("|", "\\|")
