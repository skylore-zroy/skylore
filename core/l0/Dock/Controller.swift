import AppKit
import Combine

@MainActor
final class Controller: ObservableObject {
    let engine: Engine
    weak var window: NSWindow?
    var ready = false

    @Published private(set) var status: Status?
    @Published private(set) var statusError: String?
    @Published private(set) var refreshing = false
    @Published private(set) var selectedID: String?
    @Published private(set) var working = false
    @Published private(set) var member: Member?
    @Published private(set) var binding: SessionBinding?
    @Published private(set) var preview: Preview?
    @Published var stopping = false
    @Published var notice: String?
    @Published var failure: String?

    private var request: SessionRequest?
    private var refreshAgain = false
    private var selectionVersion = 0
    private var pendingSelection: String?

    init(engine: Engine) { self.engine = engine }

    var project: Project? { status?.projects.first { $0.id == selectedID } }
    var connected: Bool { ready && !stopping && status?.isReady == true && statusError == nil }
    var canOpen: Bool { connected && !working }
    var canChange: Bool { canOpen && project?.isReady == true }
    var stateLabel: String {
        if stopping || status?.state == "stopping" { return "正在保存现场并退出" }
        if statusError != nil { return "连接中断" }
        if connected { return "后台运行中" }
        if status?.stale == true { return "上次记录" }
        if status?.state == "failed" { return "启动失败" }
        return "正在启动"
    }

    func selectProject(_ id: String) {
        guard selectedID != id || member != nil else { return }
        selectedID = id
        pendingSelection = nil
        returnToProject()
    }

    func returnToProject() {
        selectionVersion += 1
        member = nil
        binding = nil
        editChoice()
        failure = nil
        notice = nil
    }

    func editChoice() {
        preview = nil
        request = nil
    }

    // Keep exactly one snapshot in flight. An open/commit finishing during
    // a read schedules another read after it, so an older result cannot win.
    func refresh() {
        guard ready, !stopping else { return }
        if refreshing { refreshAgain = true; return }
        refreshing = true
        Task {
            defer {
                refreshing = false
                if refreshAgain { refreshAgain = false; refresh() }
            }
            do {
                let snapshot: Status = try await engine.rpc("status.read", Empty())
                guard !stopping else { return }
                let instance = status?.cursor.instanceId
                let epoch = project?.workerEpoch
                status = snapshot
                statusError = nil
                if let id = pendingSelection, snapshot.projects.contains(where: { $0.id == id }) {
                    selectedID = id
                    pendingSelection = nil
                }
                if project == nil { selectedID = snapshot.projects.first?.id }
                if let member, instance != snapshot.cursor.instanceId ||
                    epoch != project?.workerEpoch || project?.isReady != true || !connected ||
                    project?.members?.contains(where: { $0.id == member.id }) != true {
                    returnToProject()
                    failure = "项目状态已变更，请重新选择成员。"
                }
            } catch {
                statusError = Self.message(error)
                if member != nil { returnToProject() }
            }
        }
    }

    func chooseProject() {
        guard let window, canOpen, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.title = "新建或打开项目"
        panel.prompt = "打开项目"
        panel.message = "请选择受信任的项目目录。首次打开会在目录内创建 .skylore 数据。也可以点“新建文件夹”创建项目。"
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.beginSheetModal(for: window) { [weak self] result in
            if result == .OK, let url = panel.url {
                self?.open(root: url.path, name: url.lastPathComponent)
            }
        }
    }

    func open(root: String, name: String) {
        guard canOpen else { return }
        returnToProject()
        working = true
        Task {
            defer { working = false; refresh() }
            do {
                let receipt: Opened = try await engine.rpc("project.open", OpenProject(root: root, name: name))
                pendingSelection = receipt.projectId
            } catch { failure = Self.message(error) }
        }
    }

    func loadMember(_ person: Member) {
        guard canChange, let project else { return }
        returnToProject()
        member = person
        perform { [self] valid in
            let listing: SessionBinding = try await engine.rpc("sessions.list", MemberQuery(memberId: person.id), project: project.id)
            guard valid() else { return }
            guard listing.memberId == person.id else { throw ClientError("INVALID_REPLY") }
            binding = listing
        }
    }

    func review(_ choice: Choice) {
        guard canChange, let binding, let project else { return }
        let query = SessionRequest(binding: binding, choice: choice)
        perform { [self] valid in
            let result: Preview = try await engine.rpc("sessions.preview", query, project: project.id)
            guard valid() else { return }
            request = try query.confirmed(result, current: binding.currentSessionId)
            preview = result
        }
    }

    func commit() {
        guard canChange, let request, let project, let binding, let member else { return }
        editChoice()
        self.binding = nil
        perform { [self] valid in
            let receipt: Committed = try await engine.rpc("sessions.commit", request, project: project.id)
            guard valid() else { return }
            guard receipt.memberId == member.id, receipt.priorSessionId == binding.currentSessionId,
                  request.choice.sessionId == nil || request.choice.sessionId == receipt.sessionId else {
                throw ClientError("INVALID_REPLY")
            }
            let current: SessionBinding = try await engine.rpc("sessions.list", MemberQuery(memberId: member.id), project: project.id)
            guard valid() else { return }
            guard current.memberId == member.id, current.currentSessionId == receipt.sessionId else {
                throw ClientError("BINDING_CHANGED")
            }
            self.binding = current
            notice = "已将 \(current.label(receipt.sessionId)) 设为新工作的默认会话。"
            refresh()
        }
    }

    // Dropping a late result never changes the route for a different member.
    private func perform(_ action: @escaping (@MainActor () -> Bool) async throws -> Void) {
        working = true
        failure = nil
        notice = nil
        let version = selectionVersion
        Task {
            defer { working = false }
            do { try await action { !self.stopping && version == self.selectionVersion } }
            catch {
                if selectionVersion == version { failure = Self.message(error) }
            }
        }
    }

    private static func message(_ error: Error) -> String {
        (error as? ClientError)?.message ?? "无法读取后台，请检查开发版配置。"
    }
}
