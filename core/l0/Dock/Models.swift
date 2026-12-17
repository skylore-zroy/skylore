import Foundation

// The CLI unwraps the management.v1 envelope. Keep versions lossless for the
// entire list → preview → commit exchange, including hash-valued revisions.
enum Revision: Codable, Equatable, Sendable {
    case number(UInt64), hash(String)

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if let n = try? value.decode(UInt64.self) { self = .number(n) }
        else { self = .hash(try value.decode(String.self)) }
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .number(let n): try value.encode(n)
        case .hash(let s): try value.encode(s)
        }
    }
}

struct Status: Decodable, Sendable {
    struct Cursor: Decodable, Sendable { let instanceId: String; let seq: UInt64 }
    let state: String
    let asOf: Double
    let cursor: Cursor
    let stale: Bool
    let projects: [Project]

    var isReady: Bool { state == "ready" && !stale }
}

struct Project: Decodable, Identifiable, Sendable {
    let projectId, name, state: String
    let workerEpoch: UInt64
    let asOf: Double
    let stale: Bool
    let root: String?
    let members: [Member]?
    let approvals: [Approval]?
    let attempts: [Attempt]
    let queued, paused, pendingDecision: Int
    let inFlight, needsReconcile: Int?

    var id: String { projectId }
    var isReady: Bool { state == "ready" && !stale }
    var stateTitle: String {
        switch state {
        case "ready": return stale ? "上次记录" : "运行中"
        case "starting": return "启动中"
        case "draining": return "保存中"
        case "closed": return "未启动"
        case "crashed": return "进程异常"
        case "needs_reconcile": return "待核实"
        case "unavailable": return "不可用"
        default: return "状态未知"
        }
    }
    var active: [Attempt] { attempts.filter { !["completed", "failed"].contains($0.state) } }
    var inFlightCount: Int { inFlight ?? active.filter { !["unknown", "retry_wait"].contains($0.state) }.count }
    var reconcileCount: Int { needsReconcile ?? active.filter { $0.state == "unknown" }.count }
    func memberName(_ id: String) -> String { members?.first { $0.id == id }?.name ?? id }
}

struct Approval: Decodable, Identifiable, Sendable {
    let challengeId, op, summary: String
    let attemptId, stepId: String?
    var id: String { challengeId }
}

struct Member: Decodable, Identifiable, Sendable {
    let id, name: String
    let provider: String?
}

struct Attempt: Decodable, Identifiable, Sendable {
    let taskId, stepId, attemptId, memberId, sessionId, state: String
    let waitReason: String?
    let lastProgressAt: Double?
    var id: String { attemptId }
    var stateTitle: String {
        switch state {
        case "sending": return "发送中"
        case "sent": return "已发待确认"
        case "delivered": return "已送达"
        case "started", "progress": return "执行中"
        case "retry_wait": return "等待重试"
        case "completed": return "已完成"
        case "failed": return "失败"
        default: return "待核实"
        }
    }
}

struct MemberQuery: Encodable, Sendable { let memberId: String }
struct OpenProject: Encodable, Sendable { let root, name: String }
struct Opened: Decodable, Sendable { let projectId: String }
struct Empty: Codable, Sendable {}

struct SessionBinding: Decodable, Sendable {
    let memberId, currentSessionId, bindingRev: String
    let routeRev: Revision
    let sessionIds: [String]
    let previousSessionId: String?
    let sessions: [Session]?
    let references: [Memory]?
    let providers: [Provider]?

    struct Session: Decodable, Sendable {
        let sessionId: String
        let name, providerId, model, contextMode, throughTurnId: String?
    }
    struct Memory: Decodable, Identifiable, Sendable {
        let entryId, title: String
        let revision: Revision
        var id: String { entryId }
    }
    struct Provider: Decodable, Identifiable, Sendable {
        let providerId, name: String
        let models: [String]
        let canInherit, customModel: Bool
        var id: String { providerId }
    }

    func session(_ id: String) -> Session? { sessions?.first { $0.sessionId == id } }
    func label(_ id: String) -> String {
        guard let name = session(id)?.name, !name.isEmpty, name != id else { return id }
        return "\(name) · \(id.prefix(8))"
    }
    var current: Session? { session(currentSessionId) }
    var previous: String? {
        guard let id = previousSessionId, id != currentSessionId, sessionIds.contains(id) else { return nil }
        return id
    }
}

enum ContextMode: String, Codable, CaseIterable, Sendable {
    case fresh, handoff, inherit
    var title: String {
        switch self {
        case .fresh: return "全新开始"
        case .handoff: return "交接记忆"
        case .inherit: return "继承原生历史"
        }
    }
    var detail: String {
        switch self {
        case .fresh: return "保留成员身份和旧会话，新会话不带入以前的工作内容。"
        case .handoff: return "只带入下方选中的记忆，其他历史留在原会话。"
        case .inherit: return "从原会话已完成的轮次接续，后续消息分别保存。"
        }
    }
}

struct Choice: Encodable, Sendable {
    struct Reference: Encodable, Sendable { let entryId: String; let revision: Revision }
    let action: String
    var sessionId: String?
    var contextMode: ContextMode?
    var providerId, model: String?
    var references: [Reference]?
    var sourceSessionId, throughTurnId: String?
}

struct SessionDraft: Sendable {
    var target: String?
    var context: ContextMode = .fresh
    var providerID = ""
    var model = ""
    var memoryIDs = Set<String>()

    init(_ binding: SessionBinding) {
        providerID = binding.current?.providerId ?? binding.providers?.first?.id ?? ""
        model = binding.current?.model ?? ""
    }

    func provider(in binding: SessionBinding) -> SessionBinding.Provider? {
        binding.providers?.first { $0.id == providerID }
    }

    func canInherit(_ binding: SessionBinding) -> Bool {
        provider(in: binding)?.canInherit == true && binding.current?.providerId == providerID
            && binding.current?.throughTurnId?.isEmpty == false
    }

    func choice(in binding: SessionBinding) -> Choice? {
        if let target {
            guard target != binding.currentSessionId, binding.sessionIds.contains(target) else { return nil }
            return Choice(action: binding.previous == target ? "switchBack" : "select", sessionId: target)
        }
        var choice = Choice(action: "create", contextMode: context)
        if let options = binding.providers, !options.isEmpty {
            guard let selected = provider(in: binding) else { return nil }
            choice.providerId = selected.id
            let requested = model.trimmingCharacters(in: .whitespacesAndNewlines)
            if !requested.isEmpty {
                guard selected.customModel || selected.models.contains(requested) else { return nil }
                choice.model = requested
            }
        }
        switch context {
        case .fresh: break
        case .handoff:
            let items = (binding.references ?? []).filter { memoryIDs.contains($0.id) }
            guard (1...8).contains(items.count), items.count == memoryIDs.count else { return nil }
            choice.references = items.map { Choice.Reference(entryId: $0.id, revision: $0.revision) }
        case .inherit:
            guard canInherit(binding) else { return nil }
            choice.sourceSessionId = binding.currentSessionId
            choice.throughTurnId = binding.current?.throughTurnId
        }
        return choice
    }
}

struct SessionRequest: Encodable, Sendable {
    let memberId, bindingRev: String
    let expectedRouteRev: Revision
    let choice: Choice
    private(set) var previewHash: String?

    init(binding: SessionBinding, choice: Choice) {
        memberId = binding.memberId
        bindingRev = binding.bindingRev
        expectedRouteRev = binding.routeRev
        self.choice = choice
    }

    func confirmed(_ preview: Preview, current: String) throws -> Self {
        guard memberId == preview.memberId, expectedRouteRev == preview.routeRev,
              bindingRev == preview.bindingRev, current == preview.currentSessionId,
              !preview.previewHash.isEmpty else { throw ClientError("BINDING_CHANGED") }
        var copy = self
        copy.previewHash = preview.previewHash
        return copy
    }
}

struct Preview: Decodable, Sendable {
    struct Pinned: Identifiable, Decodable, Sendable {
        let taskId, stepId, attemptId, sessionId: String
        var id: String { attemptId }
    }
    let memberId, currentSessionId, bindingRev, previewHash: String
    let routeRev: Revision
    let pinnedAttempts: [Pinned]
    let warnings: [String]
}

struct Committed: Decodable, Sendable {
    let memberId, sessionId, priorSessionId: String
}
