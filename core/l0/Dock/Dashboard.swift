import SwiftUI

private func timestamp(_ value: Double) -> String {
    Date(timeIntervalSince1970: value / 1000).formatted(date: .omitted, time: .standard)
}

struct Dashboard: View {
    @ObservedObject var controller: Controller

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                sidebar.frame(width: 235)
                Divider()
                VStack(spacing: 0) {
                    if let error = controller.failure ?? controller.statusError {
                        feedback(error, error: true)
                    } else if let message = controller.notice { feedback(message, error: false) }
                    if let project = controller.project {
                        detail(project).id(project.id)
                    } else { placeholder }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(nsColor: .controlBackgroundColor))
            }
            .disabled(controller.stopping)
            Divider()
            footer
        }
        .frame(minWidth: 820, minHeight: 540)
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 38, height: 38)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Skylore").font(.title2.bold())
                    HStack(spacing: 5) {
                        Circle().fill(controller.connected ? Color.green : .orange).frame(width: 7, height: 7)
                        Text(controller.stateLabel).font(.callout).foregroundStyle(.secondary)
                    }
                }
            }.padding(17)
            HStack {
                Text("项目").font(.headline)
                Spacer()
                Button { controller.refresh() } label: { Image(systemName: "arrow.clockwise") }
                    .buttonStyle(.borderless).help("刷新状态  ⌘R").accessibilityLabel("刷新状态")
                    .disabled(controller.refreshing)
            }.padding(.horizontal, 19).padding(.bottom, 6)
            List(selection: Binding(get: { controller.selectedID },
                                    set: { if let id = $0 { controller.selectProject(id) } })) {
                ForEach(controller.status?.projects ?? []) { project in
                    HStack(spacing: 10) {
                        Image(systemName: project.isReady ? "folder.fill" : "folder")
                        VStack(alignment: .leading, spacing: 3) {
                            Text(project.name).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                            Text("\(project.stateTitle) · \(project.id.prefix(8))")
                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        if project.inFlightCount > 0 { Text("\(project.inFlightCount)").monospacedDigit() }
                    }
                    .padding(.vertical, 5).tag(project.id).help(project.root ?? project.id)
                }
            }.listStyle(.sidebar).disabled(controller.working)
            Button(action: controller.chooseProject) {
                Label("新建或打开项目…", systemImage: "folder.badge.plus").frame(maxWidth: .infinity)
            }
            .controlSize(.large).disabled(!controller.canOpen).padding(14)
        }
    }

    private var placeholder: some View {
        VStack(spacing: 13) {
            if controller.connected {
                Image(systemName: "folder.badge.plus").font(.system(size: 45, weight: .light)).foregroundStyle(.tint)
                Text("选择项目文件夹").font(.title2.bold())
                Text("使用现有文件夹，或在选择窗口中新建一个文件夹。").foregroundStyle(.secondary)
                Button("选择文件夹…", action: controller.chooseProject)
                    .buttonStyle(.borderedProminent).controlSize(.large).disabled(!controller.canOpen)
            } else if controller.statusError != nil {
                Button("重新读取", action: controller.refresh)
            } else {
                ProgressView().controlSize(.small)
                Text(controller.stateLabel).foregroundStyle(.secondary)
            }
        }
    }

    private func detail(_ project: Project) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                HStack {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(project.name).font(.largeTitle.bold()).lineLimit(2)
                        Text(project.root ?? project.id).font(.callout).foregroundStyle(.secondary)
                            .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    }
                    Spacer()
                    if project.isReady {
                        Label(project.stateTitle, systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    } else if let root = project.root, ["closed", "crashed", "unavailable"].contains(project.state) {
                        Button("打开此项目") { controller.open(root: root, name: project.name) }
                            .disabled(!controller.canOpen)
                    } else { Text(project.stateTitle).foregroundStyle(.orange) }
                }
                if project.stale || !controller.connected {
                    Label("上次记录 · \(timestamp(project.asOf))", systemImage: "clock").foregroundStyle(.secondary)
                }
                if let member = controller.member {
                    SessionPanel(controller: controller, member: member)
                } else {
                    if !project.stale {
                        summary(project)
                        if let items = project.approvals, !items.isEmpty { approvals(items) }
                        attempts(project)
                    }
                    members(project)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(26)
        }
    }

    private func summary(_ project: Project) -> some View {
        HStack(spacing: 0) {
            metric("执行中", project.active.filter { ["started", "progress"].contains($0.state) }.count)
            metric("待确认", project.active.filter { ["sent", "sending"].contains($0.state) }.count)
            metric("排队", project.queued)
            metric("暂停", project.paused)
            metric("待决定", project.pendingDecision)
            metric("待核实", project.reconcileCount)
        }
        .padding(.vertical, 16)
        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 12))
    }

    private func metric(_ title: String, _ count: Int) -> some View {
        VStack(spacing: 5) {
            Text("\(count)").font(.title.weight(.medium)).monospacedDigit()
            Text(title).foregroundStyle(.secondary).font(.callout)
        }
        .frame(maxWidth: .infinity).accessibilityElement(children: .combine)
    }

    private func approvals(_ items: [Approval]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("待审批 \(items.count) 项", systemImage: "person.badge.clock").font(.title3.bold())
            ForEach(items) { item in
                DisclosureGroup(item.summary) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("操作  \(item.op)")
                        Text("请求  \(item.id)")
                        if let id = item.stepId { Text("步骤  \(id)") }
                        if let id = item.attemptId { Text("尝试  \(id)") }
                        Text("请使用本地命令行核对并处理审批。")
                    }.font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    private func attempts(_ project: Project) -> some View {
        VStack(alignment: .leading, spacing: 11) {
            Text("在途与待核实").font(.title3.bold())
            if project.active.isEmpty {
                Label("本次记录中没有在途工作", systemImage: "tray").foregroundStyle(.secondary)
            }
            ForEach(project.active) { item in
                Divider()
                DisclosureGroup {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("任务  \(item.taskId)")
                        Text("步骤  \(item.stepId)")
                        Text("尝试  \(item.attemptId)")
                        Text("原会话  \(item.sessionId)")
                        if let reason = item.waitReason { Text("等待原因  \(reason)") }
                    }
                    .font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
                } label: {
                    HStack {
                        Text(project.memberName(item.memberId)).fontWeight(.medium)
                        Text("任务 \(item.taskId.prefix(8)) · 会话 \(item.sessionId.prefix(8))")
                            .foregroundStyle(.secondary).lineLimit(1)
                        Spacer()
                        Text(item.stateTitle).foregroundStyle(item.state == "unknown" ? Color.orange : .accentColor)
                        if let date = item.lastProgressAt {
                            Text(timestamp(date)).monospacedDigit().foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }

    private func members(_ project: Project) -> some View {
        VStack(alignment: .leading, spacing: 11) {
            Text("成员与会话").font(.title3.bold())
            if project.members?.isEmpty != false {
                Text(project.isReady ? "没有可查看的成员" : "项目就绪后可以管理会话。").foregroundStyle(.secondary)
            }
            ForEach(project.members ?? []) { person in
                Divider()
                HStack(spacing: 11) {
                    Image(systemName: "person.crop.circle.fill").font(.title).foregroundStyle(.secondary)
                    Text(person.name).fontWeight(.medium).lineLimit(1)
                    if let provider = person.provider {
                        Text(provider).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer()
                    Button("管理会话") { controller.loadMember(person) }.disabled(!controller.canChange)
                }
            }
        }
    }

    private func feedback(_ message: String, error: Bool) -> some View {
        HStack {
            Image(systemName: error ? "exclamationmark.triangle" : "checkmark.circle")
            Text(message).lineLimit(3)
            Spacer()
            if controller.statusError == nil {
                Button { controller.notice = nil; controller.failure = nil } label: { Image(systemName: "xmark") }
                    .buttonStyle(.plain).accessibilityLabel("关闭提示")
            }
        }.padding(12).background((error ? Color.orange : .green).opacity(0.12))
    }

    private var footer: some View {
        HStack(spacing: 10) {
            if controller.working || controller.stopping { ProgressView().controlSize(.small) }
            Text(controller.stopping ? controller.stateLabel : "关闭窗口后，后台继续运行。")
            Spacer()
            if let status = controller.status {
                Text("实例 \(status.cursor.instanceId.prefix(8)) · 更新于 \(timestamp(status.asOf))").monospacedDigit()
            }
            Button("退出 Skylore") { NSApp.terminate(nil) }.disabled(controller.stopping)
        }.font(.callout).foregroundStyle(.secondary).padding(.horizontal, 16).padding(.vertical, 9)
    }
}
