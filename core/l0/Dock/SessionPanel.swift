import SwiftUI

struct SessionPanel: View {
    @ObservedObject var controller: Controller
    let member: Member

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack {
                Button(action: controller.returnToProject) {
                    Label("项目概览", systemImage: "chevron.backward")
                }.buttonStyle(.borderless)
                Spacer()
                Button("重新读取") { controller.loadMember(member) }.disabled(!controller.canChange)
            }
            HStack {
                Image(systemName: "person.crop.circle.fill").font(.largeTitle).foregroundStyle(.secondary)
                VStack(alignment: .leading) {
                    Text(member.name).font(.title2.bold())
                    Text("成员 \(member.id)").font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
            if let binding = controller.binding {
                SessionEditor(controller: controller, listing: binding)
                    .id(binding.bindingRev)
                    .disabled(!controller.canChange)
            } else if controller.working {
                ProgressView("正在读取会话…").controlSize(.small)
            } else {
                Text("请重新读取以核对当前默认会话。").foregroundStyle(.secondary)
            }
        }
    }
}

private struct SessionEditor: View {
    @ObservedObject var controller: Controller
    let listing: SessionBinding
    @State private var draft: SessionDraft

    init(controller: Controller, listing: SessionBinding) {
        self.controller = controller
        self.listing = listing
        _draft = State(initialValue: SessionDraft(listing))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            GroupBox {
                VStack(alignment: .leading, spacing: 6) {
                    Text("新工作的默认会话").foregroundStyle(.secondary)
                    sessionDescription(listing.currentSessionId)
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(8)
            }
            if let preview = controller.preview {
                confirmation(preview)
            } else {
                Text("切换默认会话").font(.title3.bold())
                Picker("目标会话", selection: $draft.target) {
                    Text("新建会话").tag(String?.none)
                    ForEach(listing.sessionIds.filter { $0 != listing.currentSessionId }, id: \.self) { id in
                        Text((id == listing.previous ? "切回 " : "") + listing.label(id)).tag(Optional(id))
                    }
                }
                if let target = draft.target {
                    sessionDescription(target)
                    Text("继续使用该会话已有的记录。可用历史以当前连接支持的范围为准。")
                        .foregroundStyle(.secondary)
                } else { newSession }
                Divider()
                HStack {
                    Text("旧任务及在途回复保留原会话。").foregroundStyle(.secondary)
                    Spacer()
                    Button("预览切换") {
                        if let choice = draft.choice(in: listing) { controller.review(choice) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(draft.choice(in: listing) == nil)
                }
            }
        }
    }

    private func sessionDescription(_ id: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(listing.label(id)).fontWeight(.medium).textSelection(.enabled)
            if let item = listing.session(id) {
                let subtitle = [item.providerId, item.model].compactMap { $0 }.filter { !$0.isEmpty }
                if !subtitle.isEmpty { Text(subtitle.joined(separator: " · ")).foregroundStyle(.secondary) }
            }
            Text(id).font(.caption.monospaced()).textSelection(.enabled).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private var newSession: some View {
        if let options = listing.providers, !options.isEmpty {
            Picker("提供方", selection: $draft.providerID) {
                ForEach(options) { Text($0.name).tag($0.id) }
            }
            .onChange(of: draft.providerID) { _, _ in
                draft.model = ""
                if draft.context == .inherit { draft.context = .fresh }
            }
            if let provider = draft.provider(in: listing) {
                if provider.customModel {
                    HStack {
                        Text("模型")
                        TextField("留空使用连接默认模型", text: $draft.model)
                        if !provider.models.isEmpty {
                            Menu("选择") {
                                ForEach(provider.models, id: \.self) { name in
                                    Button(name) { draft.model = name }
                                }
                            }.fixedSize()
                        }
                    }
                } else {
                    Picker("模型", selection: $draft.model) {
                        Text("连接默认模型").tag("")
                        ForEach(provider.models, id: \.self) { Text($0).tag($0) }
                    }
                }
            }
        }
        Picker("上下文", selection: $draft.context) {
            ForEach(ContextMode.allCases, id: \.self) { mode in
                Text(mode.title).tag(mode).disabled(mode == .inherit && !draft.canInherit(listing))
            }
        }.pickerStyle(.segmented)
        Text(draft.context.detail).foregroundStyle(.secondary)
        if !draft.canInherit(listing) {
            Text("继承原生历史需要同一提供方支持，且当前会话有可核实的已完成轮次。")
                .font(.callout).foregroundStyle(.secondary)
        }
        if draft.context == .handoff {
            if let items = listing.references, !items.isEmpty {
                Text("最多选择 8 条记忆").font(.callout)
                ForEach(items) { item in
                    Toggle(item.title, isOn: Binding(get: { draft.memoryIDs.contains(item.id) }, set: {
                        if $0 { draft.memoryIDs.insert(item.id) }
                        else { draft.memoryIDs.remove(item.id) }
                    }))
                    .disabled(!draft.memoryIDs.contains(item.id) && draft.memoryIDs.count >= 8)
                }
            } else { Text("当前没有可交接的记忆。").foregroundStyle(.secondary) }
        }
    }

    private func confirmation(_ preview: Preview) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("确认切换").font(.title3.bold())
            if let target = draft.target {
                Text(target == listing.previous ? "切回已有会话" : "使用已有会话")
                sessionDescription(target)
            } else {
                Text("新建会话 · \(draft.context.title)").fontWeight(.semibold)
                if let provider = draft.provider(in: listing) {
                    Text("\(provider.name) · \(draft.model.isEmpty ? "连接默认模型" : draft.model)")
                }
                Text(draft.context.detail)
                if draft.context == .handoff {
                    ForEach((listing.references ?? []).filter { draft.memoryIDs.contains($0.id) }) { item in
                        Label(item.title, systemImage: "checkmark")
                    }
                }
            }
            Divider()
            Text("在途工作 \(preview.pinnedAttempts.count) 项，后续回复仍归原任务和原会话。")
            ForEach(preview.pinnedAttempts) { pinned in
                Text("任务 \(pinned.taskId) · 步骤 \(pinned.stepId) · 会话 \(pinned.sessionId)")
                    .font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
            }
            ForEach(preview.warnings.filter { $0 != "ATTEMPTS_PINNED" }, id: \.self) { warning in
                Label(Self.warnings[warning] ?? warning, systemImage: "info.circle")
                    .foregroundStyle(.secondary)
            }
            HStack {
                Button("返回修改", action: controller.editChoice)
                Spacer()
                Button("仅更改新工作的默认会话", action: controller.commit).buttonStyle(.borderedProminent)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private static let warnings = [
        "SELECTED_MEMORY_ONLY": "仅交接已选记忆。",
        "FORK_ON_FIRST_TURN": "第一次发送消息时才会创建原生分支。",
        "NATIVE_HISTORY_NOT_TRANSFERRED": "不会迁移原生历史。",
        "FRESH_CONTEXT": "新会话不带入旧工作内容。",
        "LOCAL_HISTORY_ONLY": "该会话仅有本地记录。",
        "PROVIDER_CHANGED": "新工作将使用不同的提供方。",
        "TOOL_STATE_NOT_TRANSFERRED": "工具状态不会迁移。",
        "ACCESS_RECHECK_REQUIRED": "需要重新核验目标连接的权限。"
    ]
}
